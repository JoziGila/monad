#!/usr/bin/env node
// Monad: a chatless agent. You talk. It keeps a living screen.
//
//   src/monad.js [--dir path] [--host 127.0.0.1] [--port 4747] [--model provider/id] [--thinking low] [--extension path] [--no-open]
//
// The world defaults to world/ in the repo; MONAD_KEYS moves the keys folder from ~/.monad/keys.
// The engine (this folder) runs as it is: it changes by a pull request, never from inside a turn.
// On the web, MONAD_ORIGIN and a login in front of it turn the lock on (src/lock.js).

import { spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { readFileSync, realpathSync, watch, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { openWorld } from "./world.js";
import { createScreen, sizeClass } from "./screen.js";
import { clock, createAgent } from "./agent.js";
import { createServer } from "./server.js";
import { createConnect, bridgePath } from "./auth.js";
import { lockFromEnv } from "./lock.js";
import { startBrowser } from "./browser.js";
import { startSearch } from "./search.js";
import { converse, journal, plain, stepNote } from "./voice.js";
import { loadKeys } from "./hush.js";

const src = import.meta.dirname;
const isMain = process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename;

if (isMain) await main();

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      dir: { type: "string", default: process.env.MONAD_WORLD || join(src, "..", "world") },
      host: { type: "string", default: process.env.MONAD_HOST || "127.0.0.1" }, port: { type: "string", default: process.env.MONAD_PORT || "4747" },
      model: { type: "string" }, thinking: { type: "string", default: "low" },
      extension: { type: "string", multiple: true, default: [] }, "no-open": { type: "boolean" },
    },
  });
  const dir = resolve(values.dir);
  const keys = resolve(process.env.MONAD_KEYS || join(homedir(), ".monad", "keys"));
  process.env.PI_CODING_AGENT_DIR ||= join(keys, "pi");
  process.env.MONAD_KEYS = keys;   // a path, not a secret: tools that need a key read it from there
  loadKeys(keys);
  let lock;
  try { lock = lockFromEnv(process.env, fetch, values.host); } catch (e) { console.error(`  ! ${e.message}`); process.exit(1); }   // fails closed
  const app = await startMonad({ dir, host: values.host, port: Number(values.port), model: values.model, thinking: values.thinking, extensions: values.extension.map((e) => resolve(e)), lock });
  console.log(`\n  Monad  ${process.env.MONAD_ORIGIN || app.url}\n  world  ${dir}\n  model  ${app.agent.model}\n`);
  if (!values["no-open"] && process.stdout.isTTY) openBrowser(app.url);
  // a redeploy drains first: no new turns, up to five minutes for the running one to end
  const quit = async () => { await app.drain(5 * 60_000); await app.close(); process.exit(0); };
  process.on("SIGINT", quit);
  process.on("SIGTERM", quit);
}

// what the server's own page may say: it lays screens out and reports how they look
const PROBE_SAYS = new Set(["hello", "render", "answer", "gone"]);

/** Start a Monad: a world, its screen, an agent, and the HTTP/WS server. */
export async function startMonad({ dir, host = "127.0.0.1", port, model, thinking, extensions = [], modelRuntime, lock, probe = process.env.MONAD_PROBE !== "0" }) {
  const world = openWorld(dir, join(src, "seed"));
  const screen = createScreen(world);
  const aloud = journal(world.path("log", "voice.jsonl"));
  let voice = null;                   // { page, talk }: the conversation going on, if any
  let opening = null;                 // { page }: the one being opened; a later tap, "off" or leaving cancels it

  let state = "idle", wake = null, missed = false, idle = [];
  const setState = (next, nextWake = null) => {
    const at = (next === "idle" && nextWake?.at) || null;
    if (next === state && at === (wake?.at ?? null)) return;
    state = next;
    wake = at && { at };
    screen.broadcast({ type: "state", state, wake });
    if (state !== "idle") return;
    if (missed) { missed = false; recheck(); }
    for (const fn of idle.splice(0)) fn();
  };
  const whenIdle = (fn) => (state === "idle" ? fn() : idle.push(fn));
  const notice = ({ level, text }) => {
    screen.broadcast({ type: "notice", level, text });
    if (level === "error") console.error(`  ! ${text}`);
  };

  let waiting = null;
  const needsAuth = () => { setState("idle", agent.wake); connect.open(); };
  const bridge = !modelRuntime && bridgePath();
  // fine-grained tool streaming lets Claude Code stream present's HTML while it is being written
  if (bridge) process.env.CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING ??= "1";
  // helpers load the same: without the bridge, a Claude sign-in alone leaves them no model
  const loaded = bridge ? [...extensions, bridge] : extensions;
  const agent = await createAgent({
    world, screen, src, model, thinking, extensions: loaded, modelRuntime,
    onState: setState, onNotice: notice, onNeedsAuth: needsAuth,
    // its words: spoken while they talk (the voice captions them as heard), else a caption above the box
    onSpeech: (e) => (voice ? voice.talk.speech(e) : screen.broadcast({ type: "words", id: e.id, text: e.done ? e.text.slice(0, 1200) : e.text.slice(-600), done: e.done })),
    onStep: ({ tool, args }) => { const text = stepNote(tool, args); if (text) screen.broadcast({ type: "step", text }); },
    listening: () => !!voice, onNews: (text) => !!voice?.talk.news(text),
  });
  const connect = createConnect({
    runtime: agent.models,
    agent,
    show: (html) => screen.setOverlay(html),
    done: (name) => {
      console.log(`  model  ${name}`);
      screen.setOverlay(null);
      notice({ level: "info", text: `Connected to ${name}.` });
      if (waiting) { const text = waiting; waiting = null; agent.say(text); }
    },
  });
  if (!(await connect.ready())) connect.open();

  let kindTimer, cutWoke = null;
  const resized = (page) => { if (page.scrub === undefined) recheck(); };
  function recheck() {
    clearTimeout(kindTimer);
    kindTimer = setTimeout(() => {
      const now = sizeClass(screen.viewport), was = screen.shownClass;
      const cut = (screen.lastReport.v === screen.version ? screen.lastReport.problems : []).filter((p) => p.startsWith("cut off"));
      // a screen that reflowed and still fits needs nobody: only one that no longer fits wakes the mind
      const newlyCut = cut.length && cutWoke !== screen.version;
      if (newlyCut && !screen.overlaid && state !== "idle") { missed = true; return; }   // looked at again once the turn ends
      screen.shownClass = now;
      if (!newlyCut || screen.overlaid) return;
      cutWoke = screen.version;
      const [w, h] = screen.viewport.window;
      const change = was && now !== was ? `Their screen changed from ${was} to ${now}` : `Their ${now} window changed size`;
      agent.window(`${change} (${w}×${h} window), and ui/${screen.file} (v${screen.version}) no longer fits: ${cut.join(" ")} They can't scroll, so recompose it for this screen and present again.`);
    }, 800);
  }

  // Another conversation over the same world. Opening an earlier one puts back the screen it
  // showed last; a new one starts on the opening screen.
  let switching = Promise.resolve();
  const openSession = (id) => (switching = switching.then(async () => {
    await agent.open(id);
    const last = agent.screens().at(-1);
    const file = last?.file ?? "home.html";
    writeFileSync(world.path("ui", file), (last && world.fileAt(last.commit, file)) ?? readFileSync(join(src, "seed", "ui", "home.html"), "utf8"));
    const shown = await screen.present({ file, look: Boolean(last) });
    await world.commit(`v${shown.v} ${file}: ${last ? "back to an earlier session" : "a new session"}`);
    if (last) agent.keepPicture(shown.image);
    screen.broadcast({ type: "sessions", list: await agent.sessions() });
  }).catch((e) => notice({ level: "error", text: e.message })));

  const backToLive = (page) => {
    page.scrub = undefined;
    page.send(JSON.stringify({ type: "scrubbed", live: true }));
    page.send(JSON.stringify(screen.current()));
  };
  // the earlier screen a page is looking back at, if it is
  const lookingBack = (page) => {
    const s = page.scrub !== undefined && agent.screens()[page.scrub];
    return s ? { v: s.v, file: s.file, at: s.at } : undefined;
  };
  const connected = async () => !screen.overlaid && (await connect.ready());   // a model to talk to, and no sign-in on their screen
  // what they changed on the page, in a line, told only when it changed since they last wrote
  const pageLine = (set) => set && typeof set === "object" && Object.keys(set).length
    ? Object.entries(set).slice(0, 24).map(([k, v]) => `${String(k).slice(0, 60)}: ${Array.isArray(v) ? v.join(", ") : String(v)}`.slice(0, 240)).join("; ")
    : "";

  // Voice: one conversation at a time, with the page whose mic was pressed last.
  async function openVoice(page) {
    const mine = opening = { page };
    const send = (m) => page.send(Buffer.isBuffer(m) ? m : JSON.stringify(m));
    if (!(await connected())) {
      if (opening === mine) { opening = null; send({ type: "voice", state: "off", reason: "Connect a model first." }); }
      return;
    }
    try {
      const { openSound } = await import("./sound.js");
      if (opening !== mine) return;
      opening = null;
      voice?.talk.close();
      mine.talk = converse({
        mind: { hear: (words) => agent.hear(words), helpers: () => agent.helpers() }, openSound, send, log: aloud.log,
        names: () => [...new Set(`Monad ${plain(screen.html)}`.match(/(?<![.!?]\s|^)\b\p{Lu}\p{Ll}{2,}\b/gmu) ?? [])].slice(0, 60),
        ended: () => { if (voice === mine) voice = null; },
      });
      voice = mine;
    } catch (e) { send({ type: "voice", state: "off", reason: e.message }); }
  }
  const onSound = (pcm, page) => { if (voice?.page === page) voice.talk.mic(pcm); };

  async function handle(msg, page) {
    if (page.probe && !PROBE_SAYS.has(msg.type)) return;
    switch (msg.type) {
      case "hello":
        page.send(JSON.stringify({ type: "state", state, wake }));
        resized(page);
        break;
      case "say": {
        const text = String(msg.text || "").trim().slice(0, 8000);
        if (!text) return;
        const back = lookingBack(page);
        if (back) backToLive(page);
        if (text === "/connect" || text === "/model") { connect.open(); break; }
        const about = msg.about?.label ? { id: msg.about.id ? String(msg.about.id).slice(0, 80) : undefined, label: String(msg.about.label).slice(0, 80) } : undefined;
        screen.broadcast({ type: "said", text });
        const line = pageLine(msg.page), fresh = line && line !== page.told;
        page.told = line;
        const context = [
          about && `They are looking at the opened card "${about.label}"${about.id ? ` #${about.id}` : ""}.`,
          back && `They wrote this while looking back at an earlier screen, ui/${back.file} (v${back.v}, ${clock(back.at)}).`,
          fresh && `On the page they have set: ${line}.`,
        ].filter(Boolean);
        const message = context.length ? `${text}\n\n(${context.join(" ")})` : text;
        if (!(await connected())) {
          waiting = message;
          setState("idle", agent.wake);
          page.send(JSON.stringify({ type: "state", state, wake }));   // the page set itself working
          if (!screen.overlaid) connect.open();
          break;
        }
        agent.say(message);
        break;
      }
      case "event": {
        if (typeof msg.action !== "string" || !msg.action) return;
        if (msg.action.startsWith("monad.")) { setState("idle", agent.wake); connect.event(msg); break; }
        const back = msg.deliver === "later" ? undefined : lookingBack(page);
        if (back) page.scrub = undefined;   // acting on an earlier screen brings it back: the next one lands on their page
        page.told = pageLine(msg.page);
        agent.event({ ...msg, page: page.told || undefined, back });
        break;
      }
      case "note":
        if (msg.text) agent.note(String(msg.text));
        break;
      case "voice":          // { on } opens or ends a conversation; { reply, played, gaps } is how much was heard, and the ms it stuttered
        if (msg.on === true) openVoice(page);
        else if (msg.on === false && opening?.page === page) opening = null;
        else if (voice?.page !== page) break;
        else if (msg.on === false) voice.talk.close();
        else if (Number.isInteger(msg.reply)) voice.talk.played(msg.reply, Math.max(0, Number(msg.played) || 0), Number(msg.gaps) || 0);
        break;
      case "gone":           // the page left
        if (opening?.page === page) opening = null;
        if (voice?.page === page) voice.talk.close();
        break;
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
      case "sessions":
        page.send(JSON.stringify({ type: "sessions", list: await agent.sessions() }));
        break;
      case "session":
        page.scrub = undefined;
        openSession(msg.id ? String(msg.id) : null);
        break;
      case "scrub": {
        const list = agent.screens();
        const step = Number.isFinite(msg.step) ? Math.trunc(msg.step) : 0;   // ±1 a screen; Escape sends a step past the end, back to live
        const at = Math.max(0, (page.scrub ?? list.length - 1) + step);
        if (!list.length || at >= list.length - 1) { backToLive(page); break; }
        page.scrub = at;
        const entry = list[at];
        page.send(JSON.stringify({ type: "view", v: -1, file: entry.file, html: world.fileAt(entry.commit, entry.file) ?? "" }));
        page.send(JSON.stringify({ type: "scrubbed", index: at, total: list.length, at: entry.at }));
        break;
      }
    }
  }
  // a message that fails is a notice on their screen, never an unhandled rejection that ends Monad
  const onPage = (msg, page) => handle(msg, page).catch((e) => notice({ level: "error", text: e.message }));

  let browser = null;
  const server = createServer({ src, world, screen, onPage, onSound, lock, extensions: loaded, probeSecret: () => browser?.secret });

  const timers = new Map();
  const watcher = watch(world.path("ui"), { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const rel = String(filename).replaceAll("\\", "/");
    if (rel.endsWith(".js")) return screen.broadcast({ type: "reload" });
    if (rel.endsWith(".json")) {
      clearTimeout(timers.get(rel));
      timers.set(rel, setTimeout(() => { timers.delete(rel); screen.broadcast({ type: "change", path: `/ui/${rel}` }); }, 30));
    }
  });

  await new Promise((r) => server.listen(port, host, r));
  const url = `http://localhost:${server.address().port}`;
  writeFileSync(world.path(".state", "server.json"), JSON.stringify({ url }));
  const search = await startSearch({ state: world.path(".state"), log: (text) => console.log(`  ${text}`) }).catch(() => null);
  if (probe) {
    browser = await startBrowser({ url, log: (text) => console.log(`  ${text}`) });
    screen.useProbe(browser);
    browser?.fit(screen.viewport).catch((e) => console.log(`  ! the probe page didn't open: ${e.message}`));
  }

  return {
    url, world, screen, agent,
    /** Resolves when no turn is running, or after `ms`. */
    drain: (ms) => new Promise((r) => { const t = setTimeout(r, ms); whenIdle(() => { clearTimeout(t); r(); }); }),
    async close() {
      for (const t of timers.values()) clearTimeout(t);
      clearTimeout(kindTimer);
      opening = null;
      watcher.close();
      voice?.talk.close();
      await agent.dispose();
      await browser?.close();
      search?.close();
      server.closeAllConnections();
      server.close();
    },
  };
}

function openBrowser(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  spawn(cmd, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).on("error", () => {}).unref();
}
