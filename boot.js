#!/usr/bin/env node
// Start Monad: run the version tagged `live`, never the working tree, so nothing half-made runs.
//
//   node boot.js [monad flags]       from inside the clone, which is the world
//
// The running version hands over to a new one by exiting with HANDOVER after writing its commit
// to .monad/next. That commit becomes `live` after five quiet minutes; if it dies first, the
// last live one runs again and the log says why. boot.js itself runs from the live commit too.

import { spawn, execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const HANDOVER = 75;
const QUIET = Number(process.env.MONAD_QUIET_MS || 5 * 60_000);

/** A commit checked out on its own in .monad/gen/<sha>, sharing packages when the lockfile matches. */
export function checkout(world, sha, packages) {
  const git = (...a) => execFileSync("git", a, { cwd: world, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const dir = join(world, ".monad", "gen", sha);
  if (!existsSync(join(dir, "host"))) { rmSync(dir, { recursive: true, force: true }); git("worktree", "prune"); git("worktree", "add", "-q", "--detach", dir, sha); }
  if (!existsSync(join(dir, "node_modules"))) {
    const lock = (d) => { try { return readFileSync(join(d, "package-lock.json"), "utf8"); } catch { return null; } };
    if (packages && lock(dir) === lock(join(packages, ".."))) symlinkSync(packages, join(dir, "node_modules"), "dir");
    else execFileSync("npm", ["ci", "--no-audit", "--no-fund"], { cwd: dir, stdio: "ignore" });
  }
  return dir;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const world = process.cwd();
  const git = (...a) => execFileSync("git", a, { cwd: world, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const tag = () => { try { return git("rev-parse", "live^{commit}"); } catch { return null; } };
  if (!tag()) git("tag", "live", "HEAD");
  for (const d of [".monad", "log"]) mkdirSync(join(world, d), { recursive: true });
  const self = join(world, ".monad", "boot.js");
  if (import.meta.filename !== self) {                // run the live boot.js, not this one
    writeFileSync(self, git("show", "live:boot.js"));
    spawn(process.execPath, [self, ...process.argv.slice(2)], { stdio: "inherit" }).on("exit", (c) => process.exit(c ?? 1));
  } else {
    const packages = join(world, "node_modules");
    const note = (entry) => appendFileSync(join(world, "log", "thread.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
    let child;
    for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => child.kill(s));
    const run = (sha) => {
      child = spawn(process.execPath, [join(checkout(world, sha, packages), "host", "monad.js"), "--dir", world, ...process.argv.slice(2)],
        { stdio: "inherit", env: { ...process.env, MONAD_BOOTED: sha } });
      const quiet = setTimeout(() => sha !== tag() && git("tag", "-f", "live", sha), QUIET);
      child.on("exit", (code, signal) => {
        clearTimeout(quiet);
        if (code === HANDOVER) return run(readFileSync(join(world, ".monad", "next"), "utf8").trim());
        if (code === 0 || signal === "SIGINT" || signal === "SIGTERM") process.exit(0);
        note({ type: "crash", sha: sha.slice(0, 7), code, signal, back: tag().slice(0, 7) });
        setTimeout(() => run(tag()), sha === tag() ? 2000 : 0);
      });
    };
    run(tag());
  }
}
