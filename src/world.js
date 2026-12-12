// The world: one folder holding everything alive (ui/, mind.md, bin/, log/).
// It is its own plain git repository (world/.git), completely separate from Monad's engine repo.
// Every presented screen is a git commit, so history, restore, and Alt-arrow scrubbing come straight from git.

import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const WORLD_IGNORE = "log/\n.state/\n";
const SCREEN_MSG = /^v(\d+) ([^\s:]+)/;

export function openWorld(dir, seed) {
  const fresh = !existsSync(join(dir, "ui", "home.html"));
  for (const d of ["ui", "bin", "log", ".state"]) mkdirSync(join(dir, d), { recursive: true });
  if (fresh) cpSync(join(seed, "ui"), join(dir, "ui"), { recursive: true, force: false });
  if (!existsSync(join(dir, "mind.md"))) cpSync(join(seed, "mind.md"), join(dir, "mind.md"));
  if (!existsSync(join(dir, ".gitignore"))) writeFileSync(join(dir, ".gitignore"), WORLD_IGNORE);

  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  if (!existsSync(join(dir, ".git"))) {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Monad");
    git("config", "user.email", "monad@localhost");
    git("add", "-A");
    git("commit", "-q", "-m", "v1 home.html: A new world");
  }

  return {
    dir,
    path: (...p) => join(dir, ...p),

    /** Commit any changes in ui/, mind.md, and bin/. */
    commit(message) {
      if (!git("status", "--porcelain")) return;
      git("add", "-A");
      git("commit", "-q", "-m", message.slice(0, 200));
    },

    /** Presented screen versions from git history, oldest first. */
    screens() {
      return git("log", "-n", "500", "--reverse", "--format=%h%x00%aI%x00%s").split("\n").flatMap((row) => {
        const [commit, at, subject] = row.split("\0");
        const m = SCREEN_MSG.exec(subject);
        return m ? [{ commit, at, v: Number(m[1]), file: m[2] }] : [];
      });
    },

    /** The HTML of a screen file as it was at a commit. */
    fileAt(commit, file) {
      try { return git("show", `${commit}:ui/${file}`); } catch { return null; }
    },

    /** HTML pages in ui/, leaving out components/ and dot-folders. */
    pages() {
      return readdirSync(join(dir, "ui"), { recursive: true })
        .map((f) => f.replaceAll("\\", "/"))
        .filter((f) => f.endsWith(".html") && !f.split("/").some((part) => part.startsWith(".") || part === "components"))
        .sort();
    },
  };
}
