// The world: one folder holding everything alive (ui/, mind.md, bin/, log/).
// It is its own plain git repository (world/.git), completely separate from Monad's engine repo.
// Every presented screen is a git commit, so history, restore, and Alt-arrow scrubbing come straight from git.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";

const WORLD_IGNORE = "log/\n.state/\n";
const SCREEN_MSG = /^v(\d+)\s+([^\s:]+)(?::\s*(.*))?$/;

export function openWorld(dir, seed) {
  const fresh = !existsSync(join(dir, "ui", "home.html"));
  for (const d of ["ui", "bin", "log", ".state"]) mkdirSync(join(dir, d), { recursive: true });
  if (fresh && seed && existsSync(join(seed, "ui"))) {
    cpSync(join(seed, "ui"), join(dir, "ui"), { recursive: true, force: false });
  }
  if (!existsSync(join(dir, "mind.md")) && seed && existsSync(join(seed, "mind.md"))) {
    cpSync(join(seed, "mind.md"), join(dir, "mind.md"));
  }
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
    fresh,
    path: (...p) => join(dir, ...p),

    /** Commit any changes in ui/, mind.md, and bin/. Returns the short hash, or null if clean. */
    commit(message) {
      git("add", "-A");
      try { git("diff", "--cached", "--quiet"); return null; } catch {}
      git("commit", "-q", "-m", String(message || "turn").slice(0, 200));
      return git("rev-parse", "--short", "HEAD");
    },

    /** The current commit, short. */
    head() { try { return git("rev-parse", "--short", "HEAD"); } catch { return null; } },

    /** Presented screen versions from git history, oldest first. */
    screens(limit = 500) {
      let raw = "";
      try { raw = git("log", "-n", String(limit), "--reverse", "--format=%h%x00%aI%x00%s"); } catch { return []; }
      return raw.split("\n").filter(Boolean).map((row) => {
        const [commit, at, subject] = row.split("\0");
        const m = SCREEN_MSG.exec(subject || "");
        return m ? { commit, at, v: Number(m[1]), file: m[2], note: m[3] || "" } : null;
      }).filter(Boolean);
    },

    /** The HTML of a screen file as it was at a commit. */
    fileAt(commit, file = "home.html") {
      try { return git("show", `${commit}:ui/${file}`); } catch { return null; }
    },

    /** List HTML pages currently in ui/. */
    pages() {
      const root = join(dir, "ui");
      const out = [];
      const walk = (d) => {
        if (!existsSync(d)) return;
        for (const entry of readdirSync(d, { withFileTypes: true })) {
          if (entry.name.startsWith(".") || entry.name === "components") continue;
          const full = join(d, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith(".html")) out.push(relative(root, full).replaceAll("\\", "/"));
        }
      };
      walk(root);
      return out.sort();
    },

    /** Read and clear any crash rollback note written by boot.js. */
    takeCrash() {
      const file = join(dir, ".state", "last-crash.json");
      if (!existsSync(file)) return null;
      try {
        const data = JSON.parse(readFileSync(file, "utf8"));
        rmSync(file, { force: true });
        return data;
      } catch {
        rmSync(file, { force: true });
        return null;
      }
    },
  };
}
