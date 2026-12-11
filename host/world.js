// The world: the folder the agent lives in, which is a clone of Monad itself. Its code is
// versioned by the clone's own git; its life (screen, mind.md, the log) stays on this machine.
// The log only grows; every presented screen is a commit in .monad/history, a second git that
// sees only screen/, mind.md and skills/, so a screen commit can never sweep up a half-made code change.

import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const LIFE = ["screen", "mind.md", "skills"];   // skills/: know-how the agent distilled, when it has any

export function openWorld(dir, seed) {
  const fresh = !existsSync(join(dir, "screen", "view.html"));
  for (const d of ["screen", "log", ".monad"]) mkdirSync(join(dir, d), { recursive: true });
  for (const [from, to] of [["view.html", "screen/view.html"], ["data.json", "screen/data.json"], ["mind.md", "mind.md"]])
    if (!existsSync(join(dir, to))) copyFileSync(join(seed, from), join(dir, to));

  const history = join(dir, ".monad", "history");
  const git = (...args) => execFileSync("git", [`--git-dir=${history}`, `--work-tree=${dir}`, ...args],
    { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const add = () => { for (const p of LIFE) if (existsSync(join(dir, p))) try { git("add", "-A", "-f", p); } catch {} };   // an empty folder has nothing to add
  if (!existsSync(history)) {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Monad");
    git("config", "user.email", "monad@localhost");
    add();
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

    /** Commit the screen and mind.md after a run. Returns the short hash, or null if nothing changed. */
    commit(message) {
      add();
      try { git("diff", "--cached", "--quiet"); return null; } catch {}
      git("commit", "-q", "-m", message.slice(0, 200) || "turn");
      return git("rev-parse", "--short", "HEAD");
    },

    /** The current commit, short. */
    head() { try { return git("rev-parse", "--short", "HEAD"); } catch { return null; } },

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
