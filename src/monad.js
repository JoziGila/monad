#!/usr/bin/env node
// Monad: a chatless agent. You talk. It keeps a living screen.
//
//   monad [--dir path] [--port 4747] [--model provider/id] [--thinking low] [--extension path] [--no-open]
//   monad login <provider> [--api-key]
//
// Run `node src/boot.js` to run the `live` tag with self-updating handovers,
// or this file directly to run the working tree as it is.

import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { realpathSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { openWorld } from "./world.js";
import { createScreen, sizeClass } from "./screen.js";
import { createAgent } from "./agent.js";
import { createHost } from "./server.js";
import { createConnect, bridgePath } from "./auth.js";
import { promote } from "./boot.js";

const src = dirname(fileURLToPath(import.meta.url));
const repo = resolve(process.env.MONAD_REPO || join(src, ".."));
const args = process.argv.slice(2);
const isMain = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain && args[0] === "login") {
  const pi = join(dirname(createRequire(import.meta.url).resolve("@earendil-works/pi-coding-agent/package.json")), "dist", "cli.js");
  const child = spawn(process.execPath, [pi, "auth", "login", ...args.slice(1)], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
} else if (isMain) {
  await main();
}

async function main() {
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" }, port: { type: "string" }, model: { type: "string" }, thinking: { type: "string" },
      extension: { type: "string", multiple: true }, "no-open": { type: "boolean" },
    },
  });
  const port = Number(values.port || process.env.MONAD_PORT || 4747);
  const model = values.model || process.env.MONAD_MODEL;
  const thinking = values.thinking || process.env.MONAD_THINKING || "low";
  const extensions = values.extension || [];
  const open = !values["no-open"] && process.stdout.isTTY;
  const dir = resolve(values.dir || process.env.MONAD_WORLD || join(repo, "world"));
  const keys = resolve(process.env.MONAD_KEYS || join(homedir(), ".monad", "keys"));
  process.env.PI_CODING_AGENT_DIR ||= join(keys, "pi");
  try { process.loadEnvFile(join(keys, "env")); } catch (e) { if (e.code !== "ENOENT") throw e; }
  const app = await startMonad({ dir, port, model, thinking, extensions });
  console.log(`\n  Monad  ${app.url}\n  world  ${dir}\n  model  ${app.model}\n`);
  if (open) openBrowser(app.url);
  const quit = async () => { await app.close(); process.exit(0); };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
}

/** Start a Monad: a world, its screen, an agent, and the HTTP/WS server. */
export async function startMonad({ dir, port = 4747, model, thinking, extensions = [], modelRuntime, repoDir = repo }) {
  const world = openWorld(dir, join(src, "seed"));
  const screen = createScreen(world);
  screen.restore();

  let state = "idle", since = 0, wake = null, missed = false, recheck = () => {}, idle = [];
  const setState = (next, nextWake = null) => {
    const at = nextWake?.at ?? null;
    if (next === state && at === (wake?.at ?? null)) return;
    state = next;
    since = next === "working" ? Date.now() : 0;
    wake = next === "idle" && at ? { at } : null;
    screen.broadcast({ type: "state", state, since, wake });
    if (state === "idle" && missed) { missed = false; recheck(); }
    if (state === "idle") for (const fn of idle.splice(0)) fn();
  };
  const whenIdle = (fn) => (state === "idle" ? fn() : idle.push(fn));
  const notice = ({ level, text }) => {
    screen.broadcast({ type: "notice", level, text });
    if (level === "error") console.error(`  ! ${text}`);
  };

  let agent, connect, waiting = null;
  const needsAuth = () => { setState("idle", agent?.wake); connect.open(); };
  const bridge = modelRuntime ? null : bridgePath();
  const all = bridge && !extensions.some((e) => e.includes("pi-claude-bridge")) ? [...extensions, bridge] : extensions;
  agent = await createAgent({
    world, screen, src, model, thinking, extensions: all, modelRuntime,
    onState: setState, onNotice: notice, onNeedsAuth: needsAuth,
    onThought: (text) => screen.broadcast({ type: "thought", text: text.slice(0, 600) }),
  });
  connect = createConnect({
    runtime: agent.runtime,
    session: agent.session,
    show: (html) => screen.setOverlay(html),
    done: (name) => {
      console.log(`  model  ${name}`);
      screen.setOverlay(null);
      notice({ level: "info", text: `Connected to ${name}.` });
      if (waiting) { const text = waiting; waiting = null; agent.say(text); }
    },
  });
  if (!(await connect.ready())) connect.open();

  const api = async (route, body) => {
    if (route === "promote") {
      return promote({
        repo: repoDir,
        root: join(src, ".."),
        sha: String(body.sha),
        whenIdle: (exit) => whenIdle(() => self.close().then(exit)),
      });
    }
    throw new Error(`unknown route ${route}`);
  };

  let kindTimer, cutWoke = null;
  const resized = (page) => { if (page.scrub === undefined) recheck(); };
  recheck = () => {
    clearTimeout(kindTimer);
    kindTimer = setTimeout(() => {
      const now = sizeClass(screen.viewport), was = screen.shownClass;
      const cut = (screen.lastReport?.v === screen.version ? screen.lastReport.problems : []).filter((p) => p.startsWith("cut off"));
      const newKind = was && now !== was, newlyCut = cut.length && cutWoke !== screen.version;
      if (!(newKind || newlyCut) || screen.overlaid) return;
      if (state !== "idle") return void (missed = true);
      screen.shownClass = now;
      if (cut.length) cutWoke = screen.version;
      const [w, h] = screen.viewport.window ?? [];
      const change = newKind ? `Their screen changed from ${was} to ${now}` : `Their ${now} window changed size`;
      agent.window(cut.length
        ? `${change} (${w}×${h} window), and ui/${screen.file} (v${screen.version}) no longer fits: ${cut.join(" ")} They can't scroll, so recompose it for this screen and present again.`
        : `${change} (${w}×${h} window). It reflowed and everything still fits; recompose only if this kind of screen deserves a different layout.`);
    }, 800);
  };

  const backToLive = (page) => {
    page.scrub = undefined;
    page.send(JSON.stringify(screen.current()));
    page.send(JSON.stringify({ type: "scrubbed", live: true }));
  };

  const onPage = async (msg, page) => {
    switch (msg.type) {
      case "hello":
        page.send(JSON.stringify({ type: "state", state, since, wake }));
        resized(page);
        break;
      case "say": {
        const text = String(msg.text || "").trim().slice(0, 8000);
        if (!text) return;
        if (page.scrub !== undefined) backToLive(page);
        if (text === "/connect" || text === "/model") { connect.open(); break; }
        const about = msg.about?.label ? { id: msg.about.id, label: String(msg.about.label).slice(0, 80) } : undefined;
        screen.broadcast({ type: "said", text });
        if (screen.overlaid || !(await connect.ready())) {
          waiting = text;
          setState("idle", agent?.wake);
          if (!screen.overlaid) connect.open();
          break;
        }
        agent.say(about ? `${text}\n\n(They are looking at the opened card "${about.label}"${about.id ? ` #${about.id}` : ""}.)` : text);
        break;
      }
      case "event": {
        if (!msg.action) return;
        if (msg.action.startsWith("monad.")) { setState("idle", agent?.wake); connect.event(msg); break; }
        agent.event(msg);
        break;
      }
      case "stop":
        agent.stop();
        break;
      case "answer":
        screen.answered(msg);
        break;
      case "render":
        screen.rendered(msg, page);
        resized(page);
        break;
      case "active":
        screen.touched(page);
        resized(page);
        break;
      case "scrub": {
        const list = world.screens();
        const at = Math.max(0, (page.scrub ?? list.length - 1) + Math.sign(msg.step || 0));
        if (!list.length || at >= list.length - 1) { backToLive(page); break; }
        page.scrub = at;
        const entry = list[at];
        page.send(JSON.stringify({ type: "view", v: -1, file: entry.file, html: world.fileAt(entry.commit, entry.file) ?? "" }));
        page.send(JSON.stringify({ type: "scrubbed", index: at, total: list.length, at: entry.at }));
        break;
      }
    }
  };

  const server = createHost({ src, world, screen, api, onPage });

  // Live file watcher on world/ui/ (native fs.watch, no chokidar):
  //   *.json -> notify pages so scripts can re-fetch updated data
  //   *.css  -> refresh world theme override
  //   *.js   -> reload components
  const timers = new Map();
  const watcher = watch(world.path("ui"), { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const rel = String(filename).replaceAll("\\", "/");
    if (rel.endsWith(".css")) return screen.broadcast({ type: "css" });
    if (rel.endsWith(".js")) return screen.broadcast({ type: "reload" });
    if (rel.endsWith(".json")) {
      clearTimeout(timers.get(rel));
      timers.set(rel, setTimeout(() => { timers.delete(rel); screen.broadcast({ type: "change", path: `/ui/${rel}` }); }, 30));
    }
  });

  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  const url = `http://localhost:${server.address().port}`;
  writeFileSync(world.path(".state", "host.json"), JSON.stringify({ url, pid: process.pid, repo: repoDir }));

  const self = {
    url, world, screen, agent,
    get model() { return agent.model; },
    async close() {
      for (const t of timers.values()) clearTimeout(t);
      watcher.close();
      await agent.dispose();
      server.closeAllConnections?.();
      server.close();
    },
  };
  return self;
}

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).on("error", () => {}).unref();
}
