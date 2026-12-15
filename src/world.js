// The world: one folder holding everything alive (ui/, bin/, mind/), inbox/ (a file there wakes
// Monad), and pi's sessions in .state/.
// It is its own plain git repository (world/.git), completely separate from Monad's engine repo.
// Every presented screen is a git commit, so history, restore, and Alt-arrow scrubbing come straight from git.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFile, execFileSync } from "node:child_process";
import { join } from "node:path";

const WORLD_IGNORE = ".state/\n";
// Never history: installed packages, caches and the inbox. Thousands of small files make every save crawl on a
// network disk. Kept in .git/info/exclude so the world's own .gitignore stays its own.
const NEVER = ["node_modules/", ".cache/", "__pycache__/", ".venv/", "inbox/"];
const READ_MS = 20_000, SAVE_MS = 120_000;
const SCREEN_MSG = /^v(\d+) ([^\s:]+)/;

/** Copy the seed into the world as plain new files (rw-r--r--); `again` replaces files already there.
 * Written by hand, not cpSync: Node copies by creating a write-only file and then chmod-ing it, and on
 * some network volumes that chmod silently does nothing, which left seed files unreadable. A mode given
 * at creation holds, so a broken file is removed and written again rather than chmod-ed. */
function plant(from, to, again) {
  mkdirSync(to, { recursive: true });
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name), dst = join(to, e.name);
    if (e.isDirectory()) { plant(src, dst, again); continue; }
    if (existsSync(dst)) { if (!again) continue; rmSync(dst, { force: true }); }
    writeFileSync(dst, readFileSync(src), { mode: 0o644 });
  }
}

export function openWorld(dir, seed) {
  for (const d of ["ui", "bin", "inbox", ".state"]) mkdirSync(join(dir, d), { recursive: true });
  // Reads are quick and synchronous, but bounded so a stuck git can't hang the server for good.
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: READ_MS, killSignal: "SIGKILL" }).trim();
  // Saves run beside the server, never blocking it, one at a time.
  const gitAsync = (...args) => new Promise((ok, fail) =>
    execFile("git", args, { cwd: dir, encoding: "utf8", timeout: SAVE_MS, killSignal: "SIGKILL", maxBuffer: 64 << 20 },
      (e, out) => (e ? fail(e) : ok(out.trim()))));
  if (!existsSync(join(dir, ".git"))) git("init", "-q", "-b", "main");
  // Nothing else touches this repo at start, so a lock left by a killed save is stale.
  const unlock = () => rmSync(join(dir, ".git", "index.lock"), { force: true });
  unlock();
  const exclude = join(dir, ".git", "info", "exclude");
  mkdirSync(join(dir, ".git", "info"), { recursive: true });
  const had = existsSync(exclude) ? readFileSync(exclude, "utf8").split("\n") : [];
  const missing = NEVER.filter((p) => !had.includes(p));
  if (missing.length) appendFileSync(exclude, (had.length && had.at(-1) !== "" ? "\n" : "") + missing.join("\n") + "\n");

  // A world with no first commit is new, or its first start died half way: (re)plant the seed and commit it.
  let born = true;
  try { git("rev-parse", "-q", "--verify", "HEAD"); } catch { born = false; }
  if (!born || !existsSync(join(dir, "ui", "home.html"))) for (const d of ["ui", "mind"]) plant(join(seed, d), join(dir, d), !born);
  if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), WORLD_IGNORE);
  if (!born) {
    git("config", "user.name", "Monad");
    git("config", "user.email", "monad@localhost");
    git("add", "-A");
    git("commit", "-q", "-m", "v1 home.html: A new world");
  }

  let saving = Promise.resolve();
  return {
    dir,
    path: (...p) => join(dir, ...p),

    /** Commit every change, in the background and in order. Resolves when saved; a failed or
     * timed-out save is logged and skipped, and the next one picks its changes up. */
    commit(message) {
      // a screen's commit is always made, even when an earlier save already took its changes:
      // history finds a screen by its version, so each one needs its own commit
      const screen = SCREEN_MSG.test(message);
      return (saving = saving.then(async () => {
        if (!screen && !(await gitAsync("status", "--porcelain"))) return;
        await gitAsync("add", "-A");
        await gitAsync("commit", "-q", ...(screen ? ["--allow-empty"] : []), "-m", message.slice(0, 200));
      }).catch((e) => {
        unlock();
        console.error(`monad: could not save "${message.slice(0, 60)}": ${e.killed ? "git took too long" : e.message.split("\n")[0]}`);
      }));
    },

    /** Every file in the world that git sees (its ignored ones left out), as paths inside it. */
    tree() {
      return git("ls-files", "-z", "--cached", "--others", "--exclude-standard")
        .split("\0").filter((p) => p && existsSync(join(dir, p))).sort();
    },

    /** Presented screen versions from git history, oldest first. */
    screens() {
      // the last 500 screens, not the last 500 commits: a turn's own commits would crowd old screens out
      return git("log", "-n", "500", "-E", "--grep=^v[0-9]+ ", "--reverse", "--format=%h%x00%aI%x00%s").split("\n").flatMap((row) => {
        const [commit, at, subject] = row.split("\0");
        const m = SCREEN_MSG.exec(subject);
        return m ? [{ commit, at, v: Number(m[1]), file: m[2] }] : [];
      });
    },

    /** The HTML of a screen file as it was at a commit. */
    fileAt(commit, file) {
      try { return git("show", `${commit}:ui/${file}`); } catch { return null; }
    },
  };
}
