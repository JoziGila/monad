// The world: one folder the agent lives in. The log only grows; screen/ is versioned with git.

import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export function openWorld(dir, template) {
  const fresh = !existsSync(join(dir, "screen", "view.html"));
  if (fresh) cpSync(template, dir, { recursive: true, force: false, errorOnExist: false });
  mkdirSync(join(dir, ".monad"), { recursive: true });
  mkdirSync(join(dir, "log"), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  if (!existsSync(join(dir, ".git"))) {
    writeFileSync(join(dir, ".gitignore"), ".monad/\nlog/\n");
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Monad");
    git("config", "user.email", "monad@localhost");
    git("add", "-A");
    git("commit", "-q", "-m", "A new world");
  }

  const logPath = join(dir, "log", "thread.jsonl");

  return {
    dir,
    fresh,
    path: (...p) => join(dir, ...p),

    /** Append one line of truth. Only the host writes the log. */
    log(entry) {
      const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
      appendFileSync(logPath, line + "\n");
      return line;
    },

    /** Commit the whole world (screen, mind, pieces) after a run. Returns the short hash, or null if nothing changed. */
    commit(message) {
      git("add", "-A");
      try { git("diff", "--cached", "--quiet"); return null; } catch {}
      git("commit", "-q", "-m", message.slice(0, 200) || "turn");
      return git("rev-parse", "--short", "HEAD");
    },

    /** The screen as it was at a commit. */
    screenAt(commit) {
      const show = (f) => { try { return git("show", `${commit}:screen/${f}`); } catch { return null; } };
      return { html: show("view.html"), data: show("data.json") };
    },

    lastLines(n = 40) {
      if (!existsSync(logPath)) return [];
      return readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean).slice(-n).map((l) => JSON.parse(l));
    },
  };
}
