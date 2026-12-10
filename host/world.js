// The world: one folder the agent lives in. The log only grows; screen/ is versioned with git.

import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, relative } from "node:path";

// what belongs to the person and the agent, never touched by an update
const OWN = /^(screen\/|mind\.md$|log\/|\.)/;
// Monad's own pieces (base styles, components, skills) are served from the app, so a fix reaches
// every world the moment Monad updates. Only the theme is copied in: it's the world's look.
// A copy the agent puts at the same path in its world wins (and so does screen/local/).
export const SHIPPED = /^ui\/(?!theme\.css$)/;

export function openWorld(dir, template) {
  const fresh = !existsSync(join(dir, "screen", "view.html"));
  if (fresh) cpSync(template, dir, { recursive: true, force: false, errorOnExist: false,
    filter: (src) => { const f = relative(template, src).split("\\").join("/"); return !f || !SHIPPED.test(f) || f === "ui"; } });
  mkdirSync(join(dir, ".monad"), { recursive: true });
  mkdirSync(join(dir, "log"), { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  const born = !existsSync(join(dir, ".git"));
  if (born) {
    writeFileSync(join(dir, ".gitignore"), ".monad/\nlog/\n");
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Monad");
    git("config", "user.email", "monad@localhost");
    git("add", "-A");
    git("commit", "-q", "-m", "A new world");
  }
  update(dir, template, git, born);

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

/**
 * Bring a world's own copy of Monad's files (prompt, theme, helpers) up to date, without
 * ever overwriting what the agent or the person changed. A file is replaced only while it
 * is still exactly what Monad last installed; the record of that is .monad/template.json,
 * or for older worlds the first commit, which is the template as it was copied. A world
 * born just now has installed nothing yet, so whatever it was seeded with stays. Copies of
 * shipped pieces that older worlds hold are removed while untouched, so the app's serve.
 */
function update(dir, template, git, born) {
  const recordPath = join(dir, ".monad", "template.json");
  const files = walk(template).filter((f) => !OWN.test(f) && !SHIPPED.test(f));
  const hash = (paths) => paths.length ? execFileSync("git", ["hash-object", "--stdin-paths"], { input: paths.join("\n"), encoding: "utf8" }).trim().split("\n") : [];
  const now = Object.fromEntries(hash(files.map((f) => join(template, f))).map((h, i) => [files[i], h]));

  let installed;
  try { installed = JSON.parse(readFileSync(recordPath, "utf8")); }
  catch {
    installed = {};
    if (!born) try {
      const root = git("rev-list", "--max-parents=0", "HEAD").split("\n")[0];
      for (const row of git("ls-tree", "-r", root).split("\n")) {
        const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(row);
        if (m && !OWN.test(m[2])) installed[m[2]] = m[1];
      }
    } catch {}
  }

  const current = (f) => existsSync(join(dir, f)) ? hash([join(dir, f)])[0] : null;
  let changed = false;
  for (const f of files) {
    const have = current(f);
    const untouched = have !== null && have === installed[f];
    if (have === now[f]) continue;
    if ((have === null && !(f in installed)) || untouched) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      cpSync(join(template, f), join(dir, f));
      changed = true;
    }
  }
  for (const f of Object.keys(installed)) {
    if (f in now || current(f) !== installed[f]) continue;
    rmSync(join(dir, f));
    try { const d = dirname(join(dir, f)); if (!readdirSync(d).length) rmSync(d, { recursive: true }); } catch {}
    changed = true;
  }
  writeFileSync(recordPath, JSON.stringify(now, null, 1));
  if (changed) {
    git("add", "-A");
    try { git("diff", "--cached", "--quiet"); } catch { git("commit", "-q", "-m", "Monad update"); }
  }
}

function walk(root, at = root) {
  return readdirSync(at, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(root, join(at, e.name)) : [relative(root, join(at, e.name)).split("\\").join("/")]);
}
