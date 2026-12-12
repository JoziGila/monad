#!/usr/bin/env node
// Start Monad: run the version tagged `live`, never the working tree, so nothing half-made runs.
//
//   node src/boot.js [monad flags]       from inside the clone
//
// The running version hands over to a new one by exiting with HANDOVER after writing its commit
// to .monad/next. That commit becomes `live` after five quiet minutes; if it dies first, the
// last live one runs again and records the crash. boot.js itself runs from the live commit too.

import { spawn, execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

export const HANDOVER = 75;
const QUIET = Number(process.env.MONAD_QUIET_MS || 5 * 60_000);
const runAsync = promisify(execFile);

/** Check commit `sha` of the engine repo with the running version's checks/; if it passes, hand over when idle. */
export async function promote({ repo, root, sha, whenIdle }) {
  let candidate;
  try {
    candidate = checkout(repo, sha, join(root, "node_modules"));
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    await runAsync(process.execPath, ["--test", "--test-reporter=dot", join(root, "checks", "*.test.js")],
      { cwd: root, env: { ...env, MONAD_CANDIDATE: candidate }, timeout: 180_000, maxBuffer: 1 << 24 });
  } catch (e) {
    const why = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim() || e.message;
    return { ok: false, why: why.split("\n").slice(-40).join("\n") };
  }
  if (!process.env.MONAD_BOOTED) {
    return { ok: true, note: "Checks passed. Monad wasn't started by boot.js, so restart it to run this version." };
  }
  writeFileSync(join(repo, ".monad", "next"), sha);
  whenIdle(() => process.exit(HANDOVER));
  return { ok: true, note: "Checks passed. It takes over when this turn ends; if it fails in its first five minutes, this version comes back." };
}

/** A commit checked out on its own in .monad/gen/<sha>, sharing packages when the lockfile matches. */
export function checkout(repo, sha, packages) {
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const dir = join(repo, ".monad", "gen", sha);
  if (!existsSync(join(dir, "src"))) {
    rmSync(dir, { recursive: true, force: true });
    git("worktree", "prune");
    git("worktree", "add", "-q", "--detach", dir, sha);
  }
  if (!existsSync(join(dir, "node_modules"))) {
    const lock = (d) => { try { return readFileSync(join(d, "package-lock.json"), "utf8"); } catch { return null; } };
    if (packages && lock(dir) === lock(join(packages, ".."))) symlinkSync(packages, join(dir, "node_modules"), "dir");
    else execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir, stdio: "ignore" });
  }
  return dir;
}

/** Remove older checked-out generations once a new commit becomes live. */
function pruneGenerations(repo, keep) {
  const gen = join(repo, ".monad", "gen");
  if (!existsSync(gen)) return;
  for (const name of readdirSync(gen)) {
    if (name === keep) continue;
    rmSync(join(gen, name), { recursive: true, force: true });
  }
  try { execFileSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" }); } catch {}
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const repo = process.cwd();
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const tag = () => { try { return git("rev-parse", "live^{commit}"); } catch { return null; } };
  if (!tag()) git("tag", "live", "HEAD");
  mkdirSync(join(repo, ".monad"), { recursive: true });
  const self = join(repo, ".monad", "boot.js");
  if (import.meta.filename !== self) {                // run the live boot.js, not this one
    writeFileSync(self, git("show", "live:src/boot.js"));
    spawn(process.execPath, [self, ...process.argv.slice(2)], { stdio: "inherit" }).on("exit", (c) => process.exit(c ?? 1));
  } else {
    const packages = join(repo, "node_modules");
    const crashFile = join(repo, "world", ".state", "last-crash.json");
    let child;
    for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child?.kill(s));
    const run = (sha) => {
      child = spawn(
        process.execPath,
        [join(checkout(repo, sha, packages), "src", "monad.js"), ...process.argv.slice(2)],
        { stdio: "inherit", env: { ...process.env, MONAD_BOOTED: sha, MONAD_REPO: repo } },
      );
      const quiet = setTimeout(() => {
        if (sha !== tag()) {
          git("tag", "-f", "live", sha);
          pruneGenerations(repo, sha);
        }
      }, QUIET);
      child.on("exit", (code, signal) => {
        clearTimeout(quiet);
        if (code === HANDOVER) return run(readFileSync(join(repo, ".monad", "next"), "utf8").trim());
        if (code === 0 || signal === "SIGINT" || signal === "SIGTERM") process.exit(0);
        mkdirSync(dirname(crashFile), { recursive: true });
        writeFileSync(crashFile, JSON.stringify({ at: new Date().toISOString(), sha: sha.slice(0, 7), code, signal, back: tag().slice(0, 7) }));
        setTimeout(() => run(tag()), sha === tag() ? 2000 : 0);
      });
    };
    run(tag());
  }
}
