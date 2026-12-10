#!/usr/bin/env node
// Monad: a chatless agent. You talk. It keeps a living screen.
//
//   monad [world] [--port 4747] [--model provider/id] [--extension path] [--no-open]
//   monad login <provider> [--api-key]
//
// The world defaults to ~/.monad/world and is created from the template on first run.

import { spawn } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { watch } from "chokidar";
import { openWorld } from "./world.js";
import { createScreen, patchById } from "./screen.js";
import { createAgent } from "./agent.js";
import { createHost } from "./server.js";
import { createCamera } from "./camera.js";
import { createConnect } from "./connect.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const flags = (name) => { const out = []; let i; while ((i = args.indexOf(`--${name}`)) >= 0) out.push(args.splice(i, 2)[1]); return out; };
const bool = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args.splice(i, 1), true) : false; };

const isMain = process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain && args[0] === "login") {
  // Sign-in belongs to pi: every provider it supports works here, stored in ~/.pi/agent/auth.json.
  const pi = join(dirname(createRequire(import.meta.url).resolve("@earendil-works/pi-coding-agent/package.json")), "dist", "cli.js");
  const child = spawn(process.execPath, [pi, "auth", "login", ...args.slice(1)], { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 0));
} else if (isMain) {
  await main();
}

async function main() {
  const port = Number(flag("port", process.env.MONAD_PORT || 4747));
  const model = flag("model", process.env.MONAD_MODEL);
  const extensions = flags("extension");
  const open = !bool("no-open") && process.stdout.isTTY;
  const dir = resolve(args[0] || process.env.MONAD_WORLD || join(homedir(), ".monad", "world"));
  const app = await startMonad({ dir, port, model, extensions });
  console.log(`\n  Monad  ${app.url}\n  world  ${dir}\n  model  ${app.model}\n`);
  if (open) openBrowser(app.url);
  const quit = async () => { await app.close(); process.exit(0); };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
}

/** Start a Monad: a world, its screen, an agent and the page server. */
export async function startMonad({ dir, port = 4747, model, extensions = [], modelRuntime }) {
  const world = openWorld(dir, join(root, "world"));
  const screen = createScreen(world);
  screen.sync();
  const camera = createCamera({ url: () => url, screen, world });

  let state = "idle", since = 0;
  const setState = (next) => {
    if (next === state) return;
    state = next; since = next === "working" ? Date.now() : 0;
    screen.broadcast({ type: "state", state, since });
  };
  const notice = ({ level, text }) => { screen.broadcast({ type: "notice", level, text }); if (level === "error") console.error(`  ! ${text}`); };

  let agent, connect, waiting = null;   // waiting: what the person said before a model was connected
  const needsAuth = () => { setState("idle"); connect.open(); };
  agent = await createAgent({ world, screen, here, model, extensions, modelRuntime, onState: setState, onNotice: notice, onNeedsAuth: needsAuth });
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

  // History: the screen is a pure function of the log, so any version can be shown again.
  const history = () => world.lastLines(10_000).filter((e) => e.type === "screen");

  const api = async (route, body) => {
    switch (route) {
      case "shot": return { path: await camera.shot(body.width && body.height ? body : undefined) };
      case "size": return screen.viewport;
      case "report": return screen.lastReport;
      case "patch": {
        const file = world.path("screen", "view.html");
        const next = patchById(readFileSync(file, "utf8"), body.id, body.html);
        if (next === null) throw new Error(`no element with id="${body.id}" in screen/view.html`);
        writeFileSync(file, next);
        screen.sync();
        const report = await screen.reportFor(screen.version);
        return { v: screen.version, problems: report.problems };
      }
      case "history": return history();
      default: throw new Error(`unknown route ${route}`);
    }
  };

  const onPage = async (msg, page) => {
    switch (msg.type) {
      case "hello":
        page.send(JSON.stringify({ type: "state", state, since }));
        break;
      case "say": {
        const text = String(msg.text || "").trim().slice(0, 8000);
        if (!text) return;
        if (page.scrub !== undefined) { page.scrub = undefined; page.send(JSON.stringify({ type: "view", v: screen.version, html: screen.html, data: safe(screen.dataText) })); page.send(JSON.stringify({ type: "scrubbed", live: true })); }
        if (text === "/connect" || text === "/model") { connect.open(); break; }
        const about = msg.about?.label ? { id: msg.about.id, label: String(msg.about.label).slice(0, 80) } : undefined;
        world.log({ type: "say", text, about });
        screen.broadcast({ type: "said", text });
        if (screen.overlaid || !(await connect.ready())) { waiting = text; setState("idle"); if (!screen.overlaid) connect.open(); break; }
        agent.say(about ? `${text}\n\n(They are looking at the opened card "${about.label}"${about.id ? ` #${about.id}` : ""}.)` : text);
        break;
      }
      case "event": {
        const { action, target, label, values, deliver } = msg;
        if (!action) return;
        if (action.startsWith("monad.")) { setState("idle"); connect.event(msg); break; }
        world.log({ type: "event", action, target, label, values, deliver: deliver === "later" ? "later" : undefined, v: msg.v });
        agent.event(msg);
        break;
      }
      case "stop":
        agent.stop();
        break;
      case "render":
        screen.rendered(msg, page);
        break;
      case "viewport":
        screen.setViewport(msg.viewport, page);
        break;
      case "scrub": {
        // walk the committed versions; the newest one is the live screen
        const list = history();
        const at = Math.max(0, (page.scrub ?? list.length - 1) + Math.sign(msg.step || 0));
        if (!list.length || at >= list.length - 1) {
          page.scrub = undefined;
          page.send(JSON.stringify({ type: "view", v: screen.version, html: screen.html, data: safe(screen.dataText) }));
          page.send(JSON.stringify({ type: "scrubbed", live: true }));
          break;
        }
        page.scrub = at;
        const snap = world.screenAt(list[at].commit);
        page.send(JSON.stringify({ type: "view", v: -1, html: snap.html ?? "", data: safe(snap.data) }));
        page.send(JSON.stringify({ type: "scrubbed", index: at, total: list.length, at: list[at].at }));
        break;
      }
    }
  };

  let url;
  const server = createHost({ root, world, screen, api, onPage });

  // Anything that writes to screen/ or ui/ counts, not just the agent's file tools.
  let timer;
  const watcher = watch([world.path("screen"), world.path("ui")], { ignoreInitial: true, awaitWriteFinish: false }).on("all", (_, path) => {
    if (/\.css$/.test(path)) return screen.broadcast({ type: "css" });
    if (/\.js$/.test(path)) return screen.broadcast({ type: "reload" });
    clearTimeout(timer);
    timer = setTimeout(() => screen.sync(), 30);
  });

  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  url = `http://localhost:${server.address().port}`;
  writeFileSync(world.path(".monad", "host.json"), JSON.stringify({ url, pid: process.pid }));

  return {
    url, world, screen, agent,
    get model() { return agent.model; },
    async close() { await camera.close(); agent.dispose(); server.closeAllConnections?.(); server.close(); await watcher.close(); },
  };
}

function safe(text) { try { return JSON.parse(text || "{}"); } catch { return {}; } }

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).on("error", () => {}).unref();
}
