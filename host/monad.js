#!/usr/bin/env node
// Monad: a chatless agent. You talk. It keeps a living screen.
//
//   monad [--dir path] [--port 4747] [--model provider/id] [--thinking low] [--extension path] [--no-open]
//   monad login <provider> [--api-key]
//
// The world is this clone: run `node boot.js` in it to run the live version with handovers,
// or this file directly to run the working tree as it is.

import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { watch } from "chokidar";
import { openWorld } from "./world.js";
import { createScreen, patchById, sizeClass } from "./screen.js";
import { createAgent } from "./agent.js";
import { createHost } from "./server.js";
import { createConnect } from "./connect.js";
import { bridgePath } from "./claude-code.js";
import { promote } from "./handover.js";
import { converse, plain, stepNote } from "./voice.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const args = process.argv.slice(2);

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
  const { values } = parseArgs({
    args,
    options: {
      dir: { type: "string" }, port: { type: "string" }, model: { type: "string" }, thinking: { type: "string" },
      extension: { type: "string", multiple: true }, "no-open": { type: "boolean" },
    },
  });
  const port = Number(values.port || process.env.MONAD_PORT || 4747);
  const model = values.model || process.env.MONAD_MODEL;
  // conversation wants quick replies; models that think adaptively still go deep when it matters
  const thinking = values.thinking || process.env.MONAD_THINKING || "low";
  const extensions = values.extension || [];
  const open = !values["no-open"] && process.stdout.isTTY;
  const dir = resolve(values.dir || process.env.MONAD_WORLD || root);
  // logins and secrets live in ~/.monad/keys, never in the world: keys/env (TAVILY_API_KEY and the
  // like), and pi's own folder keys/pi (model logins, mcp.json, MCP sign-ins)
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

/** Start a Monad: a world, its screen, an agent and the page server. */
export async function startMonad({ dir, port = 4747, model, thinking, extensions = [], modelRuntime }) {
  const world = openWorld(dir, join(root, "seed"));
  const screen = createScreen(world);
  let voice = null;                   // { page, talk, about, queue }: the conversation going on, if any
  const mind = () => { try { return readFileSync(world.path("mind.md"), "utf8").trim().slice(0, 6000); } catch { return ""; } };
  screen.restore();

  let state = "idle", since = 0, wake = null, missed = false, recheck = () => {}, landed = () => {}, idle = [];
  const setState = (next, nextWake = null) => {
    const at = nextWake?.at ?? null;
    if (next === state && at === (wake?.at ?? null)) return;
    state = next; since = next === "working" ? Date.now() : 0; wake = next === "idle" && at ? { at } : null;
    screen.broadcast({ type: "state", state, since, wake });
    if (state === "idle" && missed) { missed = false; recheck(); }   // a resize that came mid-turn
    if (state === "idle") { landed(); for (const fn of idle.splice(0)) fn(); }
  };
  const whenIdle = (fn) => (state === "idle" ? fn() : idle.push(fn));
  const notice = ({ level, text }) => { screen.broadcast({ type: "notice", level, text }); if (level === "error") console.error(`  ! ${text}`); };

  let agent, connect, waiting = null;   // waiting: what the person said before a model was connected
  const needsAuth = () => { setState("idle", agent?.wake); connect.open(); };
  // Claude plans through Claude Code, when pi-claude-bridge is installed (tests pass their own list)
  const bridge = modelRuntime ? null : bridgePath();
  const all = bridge && !extensions.some((e) => e.includes("pi-claude-bridge")) ? [...extensions, bridge] : extensions;
  agent = await createAgent({
    world, screen, here, model, thinking, extensions: all, modelRuntime,
    onState: setState, onNotice: notice, onNeedsAuth: needsAuth,
    onThought: (text) => screen.broadcast({ type: "thought", text: text.slice(0, 600) }),
    onStep: (tool, args) => { const text = stepNote(tool, args); if (text) voice?.talk.step(text); },
  });
  connect = createConnect({
    runtime: agent.runtime,
    session: agent.session,
    show: (html) => screen.setOverlay(html),
    done: (name) => {
      console.log(`  model  ${name}`);
      agent.remember(name);
      screen.setOverlay(null);
      notice({ level: "info", text: `Connected to ${name}.` });
      if (waiting) { const text = waiting; waiting = null; agent.say(text); }
    },
  });
  if (!(await connect.ready())) connect.open();

  // History: every presented screen is a commit, so any version can be shown again.
  const history = () => world.lastLines(10_000).filter((e) => e.type === "screen");

  const api = async (route, body) => {
    switch (route) {
      case "size": return screen.viewport;
      case "patch": {         // edits the draft; present shows it
        const file = world.path("screen", "view.html");
        const next = patchById(readFileSync(file, "utf8"), body.id, body.html);
        if (next === null) throw new Error(`no element with id="${body.id}" in screen/view.html`);
        writeFileSync(file, next);
        return { ok: true };
      }
      case "history": return history();
      case "promote": return promote({ world, root, sha: String(body.sha), whenIdle: (exit) => whenIdle(() => self.close().then(exit)) });
      default: throw new Error(`unknown route ${route}`);
    }
  };

  // The screen fits any size by itself (fluid styles), so a resize needs no turn, unless the
  // kind of screen changed (desktop, tablet, phone) or the screen no longer fits. Then the idle
  // agent hears about it once, with what is cut off if anything, and recomposes.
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
      screen.shownClass = now;          // once per change; the next present confirms it
      if (cut.length) cutWoke = screen.version;
      const [w, h] = screen.viewport.window ?? [];
      world.log({ type: "window", from: was, to: now, size: `${w}×${h}`, cut: cut.length || undefined });
      const change = newKind ? `Their screen changed from ${was} to ${now}` : `Their ${now} window changed size`;
      agent.window(cut.length
        ? `${change} (${w}×${h} window), and v${screen.version} no longer fits: ${cut.join(" ")} They can't scroll, so recompose it for this screen and present again.`
        : `${change} (${w}×${h} window). It reflowed and everything still fits; recompose only if this kind of screen deserves a different layout.`);
    }, 800);
  };

  // a page that was looking back returns to the live screen
  const backToLive = (page) => {
    page.scrub = undefined;
    page.send(JSON.stringify(screen.current()));
    page.send(JSON.stringify({ type: "scrubbed", live: true }));
  };

  // Voice: one conversation at a time, with the page whose mic was pressed last.
  let building = "", shownAt = 0, next = [];       // what the screen's Monad is on; what comes after it
  const seen = () => plain(screen.html);
  const build = (request) => {
    building = request.split("\n")[0].slice(0, 120); shownAt = screen.version;
    world.log({ type: "say", text: request, source: "voice" });
    screen.broadcast({ type: "said", text: building });
    agent.say(`${request}\n\n(Asked aloud.)`);
  };
  const builder = {
    get busy() { return state === "working"; },
    get about() { return building || "the screen"; },
    seen,
    look: () => screen.look(),
    stop() { next = []; shownAt = Infinity; agent.stop(); },
    show(request, how) {
      if (how === "add" && state === "working") return void next.push(`${request}\n(Add it beside what is on the screen: each its own card, opening large on tap; keep the others as they are.)`);
      if (state !== "working") return build(request);
      builder.stop(); whenIdle(() => build(`${request}\n(It takes the place of what was being built.)`));
    },
  };
  landed = () => {
    if (voice && screen.version > shownAt) voice.talk.news(`(The screen is ready: "${builder.about}".)`);
    shownAt = Infinity;
    if (next.length) setTimeout(() => state === "idle" && next.length && build(next.shift()), 50);
  };
  async function openVoice(page) {
    voice?.talk.close();
    const send = (m) => page.send(Buffer.isBuffer(m) ? m : JSON.stringify(m));
    if (screen.overlaid || !(await connect.ready())) return send({ type: "voice", state: "off", reason: "Connect a model first." });
    try {
      const { openSound } = await import("./sound.js");
      const mine = { page };
      const story = () => world.lastLines(200).filter((e) => ["say", "spoken", "lookup"].includes(e.type)).slice(-14)
        .map((e) => (e.type === "spoken" ? `${e.who === "them" ? "They" : "You"}: ${e.text}` : e.type === "say" ? `They asked for: ${e.text}` : `You looked up "${e.task}": ${e.text ?? "nothing"}`).slice(0, 400)).join("\n");
      mine.talk = converse({
        spawn: agent.spawn, builder, openSound, send, story, mind, log: (e) => world.log(e),
        names: () => [...new Set(`Monad ${mind()} ${seen()}`.match(/(?<![.!?]\s|^)\b\p{Lu}\p{Ll}{2,}\b/gmu) ?? [])].slice(0, 60),
        ended: () => { if (voice === mine) voice = null; },
      });
      voice = mine;
    } catch (e) { send({ type: "voice", state: "off", reason: e.message }); }
  }
  const onSound = (pcm, page) => { if (voice?.page === page) voice.talk.mic(pcm); };

  const onPage = async (msg, page) => {
    switch (msg.type) {
      case "hello":
        page.send(JSON.stringify({ type: "state", state, since, wake }));
        resized(page);          // a page opened at another kind of size
        break;
      case "say": {
        const text = String(msg.text || "").trim().slice(0, 8000);
        if (!text) return;
        if (page.scrub !== undefined) backToLive(page);
        if (text === "/connect" || text === "/model") { connect.open(); break; }
        const about = msg.about?.label ? { id: msg.about.id, label: String(msg.about.label).slice(0, 80) } : undefined;
        world.log({ type: "say", text, about });
        screen.broadcast({ type: "said", text });
        voice?.talk.note(`(They typed to the Monad with the screen: "${text.slice(0, 400)}")`);
        const message = about ? `${text}\n\n(They are looking at the opened card "${about.label}"${about.id ? ` #${about.id}` : ""}.)` : text;
        building = text;
        if (screen.overlaid || !(await connect.ready())) {
          waiting = message;
          setState("idle", agent?.wake);
          page.send(JSON.stringify({ type: "state", state, since, wake }));   // the page set itself working
          if (!screen.overlaid) connect.open();
          break;
        }
        agent.say(message);
        break;
      }
      case "event": {
        const { action, target, label, values, deliver } = msg;
        if (!action) return;
        if (action.startsWith("monad.")) { setState("idle", agent?.wake); connect.event(msg); break; }
        world.log({ type: "event", action, target, label, values, deliver: deliver === "later" ? "later" : undefined, v: msg.v });
        if (deliver !== "later") building = String(label || action).slice(0, 120);
        voice?.talk.note(`(They used "${String(label || action).slice(0, 120)}" on the screen${values && Object.keys(values).length ? `, with ${JSON.stringify(values).slice(0, 300)}` : ""}.)`);
        agent.event(msg);
        break;
      }
      case "voice":          // { on } opens or ends a conversation; { reply, played, gaps } is how much was heard, and the ms it stuttered
        if (msg.on === true) openVoice(page);
        else if (voice?.page !== page) break;
        else if (msg.on === false) voice.talk.close();
        else if (Number.isInteger(msg.reply)) voice.talk.played(msg.reply, Math.max(0, Number(msg.played) || 0), Number(msg.gaps) || 0);
        break;
      case "gone":           // the page left
        if (voice?.page === page) voice.talk.close();
        break;
      case "stop":
        agent.stop();
        break;
      case "render":
        screen.rendered(msg, page);
        break;
      case "active":
        screen.touched(page);
        resized(page);
        break;
      case "answer":
        screen.answered(msg);
        break;
      case "viewport":
        screen.setViewport(msg.viewport, page);
        resized(page);
        break;
      case "scrub": {
        // walk the committed versions; the newest one is the live screen
        const list = history();
        const at = Math.max(0, (page.scrub ?? list.length - 1) + Math.sign(msg.step || 0));
        if (!list.length || at >= list.length - 1) { backToLive(page); break; }
        page.scrub = at;
        const snap = world.screenAt(list[at].commit);
        page.send(JSON.stringify({ type: "view", v: -1, html: snap.html ?? "", data: safe(snap.data) }));
        page.send(JSON.stringify({ type: "scrubbed", index: at, total: list.length, at: list[at].at }));
        break;
      }
    }
  };

  let url;
  const server = createHost({ root, world, screen, api, onPage, onSound });

  // Live parts, whoever writes them (a background script counts): data.json values,
  // styles and pieces. view.html is the draft and waits for present.
  let timer;
  const watcher = watch(world.path("screen"), { ignoreInitial: true, awaitWriteFinish: false }).on("all", (_, path) => {
    if (/\.css$/.test(path)) return screen.broadcast({ type: "css" });
    if (/\.js$/.test(path)) return screen.broadcast({ type: "reload" });
    if (/data\.json$/.test(path)) { clearTimeout(timer); timer = setTimeout(() => screen.syncData(), 30); }
  });

  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  url = `http://localhost:${server.address().port}`;
  writeFileSync(world.path(".monad", "host.json"), JSON.stringify({ url, pid: process.pid }));

  const self = {
    url, world, screen, agent,
    get model() { return agent.model; },
    async close() { voice?.talk.close(); await agent.dispose(); server.closeAllConnections?.(); server.close(); await watcher.close(); },
  };
  return self;
}

function safe(text) { try { return JSON.parse(text || "{}"); } catch { return {}; } }

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).on("error", () => {}).unref();
}
