// The screen: what the person sees. Any HTML page in world/ui/ can be presented; `file`
// tracks which page is live. Streaming sends partial HTML while the model writes; `present`
// settles it in one round-trip (morph → report + optional screenshot from the active tab).

import { existsSync, readFileSync } from "node:fs";
import { normalize } from "node:path";
import { iconProblems } from "./icons.js";

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

/** Resolve a requested screen filename inside world/ui/, rejecting traversal. */
export function resolveScreenFile(name) {
  if (!name) return null;
  let clean = String(name).trim().replace(/^\/+/, "").replace(/^ui\//, "");
  if (!clean) return null;
  if (!clean.endsWith(".html")) clean += ".html";
  const norm = normalize(clean).replaceAll("\\", "/");
  if (norm.startsWith("..") || norm.includes("/../") || norm.startsWith("/")) return null;
  return norm;
}

export function createScreen(world) {
  const pages = new Set();
  // the person's page: the one they last touched, else the newest
  const theirs = () => [...pages].reduce((best, p) => (!best || (p.active ?? p.joined) >= (best.active ?? best.joined) ? p : best), null);
  let html = "", file = "home.html", v = 0;
  let viewport = { width: 1280, height: 640, window: [1440, 900], scheme: "dark" };
  const reports = new Map();          // version -> { promise, resolve }
  let lastReport = { v: 0, problems: [] };
  let overlay = null;
  let shownClass = null;
  const streams = new Map();          // present call id -> { at, sent, html, timer }
  const asks = new Map();             // ask id -> resolve
  let seq = 0;

  const readUi = (f) => { try { return readFileSync(world.path("ui", f), "utf8"); } catch { return ""; } };
  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const p of pages) p.send(s); };
  const current = () => (overlay ? { type: "view", v: -2, html: overlay } : { type: "view", v, file, html });

  function slot(version) {
    if (!reports.has(version)) {
      let resolve;
      const promise = new Promise((r) => (resolve = r));
      reports.set(version, { promise, resolve });
      if (reports.size > 50) reports.delete(reports.keys().next().value);
    }
    return reports.get(version);
  }

  return {
    /** On start: pick up at the last committed screen version from world/.git. */
    restore() {
      const last = world.screens().at(-1);
      v = last?.v ?? 1;
      file = last?.file ?? "home.html";
      html = (last?.commit && world.fileAt(last.commit, file)) || readUi(file);
      shownClass = null;
      slot(v);
    },

    /** Show `targetFile` directly: sends one `view` (with `look`/`check` flags on the active tab) and waits for one `render` reply. */
    async present({ stream, file: targetFile = file, look = false, checkControls = true } = {}) {
      file = targetFile;
      html = readUi(file);
      v += 1;
      const version = v;
      shownClass = sizeClass(viewport);
      slot(version);
      if (stream) this.settleStream(stream, false);

      const own = iconProblems(html);
      if (!overlay && pages.size) {
        const active = theirs();
        const plain = JSON.stringify({ type: "view", v: version, file, html, stream });
        for (const p of pages) {
          p.send(p === active
            ? JSON.stringify({ type: "view", v: version, file, html, stream, look, checkControls })
            : plain);
        }
      }
      if (!pages.size) return { v: version, problems: own, unseen: true, image: null };
      const timeout = new Promise((r) => setTimeout(() => r({ v: version, problems: [], image: null }), look ? 7000 : 3000));
      const report = await Promise.race([slot(version).promise, timeout]);
      return { ...report, problems: [...own, ...(report.problems || [])] };
    },

    /** Ask the person's own page something and wait for its answer, or `none` if there is no
     *  page or it can't say in time. proof: lay a would-be screen out, unseen: what would be cut off. */
    ask(type, extra, none, ms) {
      const page = theirs();
      if (!page || overlay) return Promise.resolve(none);
      const id = ++seq;
      page.send(JSON.stringify({ type, id, ...extra }));
      return new Promise((resolve) => {
        asks.set(id, resolve);
        setTimeout(() => { asks.delete(id); resolve(none); }, ms);
      });
    },
    /** What the person sees right now, as a JPEG data URL. */
    look() { return this.ask("look", {}, null, 6000); },
    proof(html) { return this.ask("proof", { html }, [], 3000); },
    answered({ id, answer }) { asks.get(id)?.(answer); asks.delete(id); },

    /** A present is still being written: stream its HTML so far, throttled to ~30fps. */
    stream(id, at, text) {
      if (overlay || typeof text !== "string") return;
      const s = streams.get(id) ?? { sent: "", timer: null };
      streams.set(id, Object.assign(s, { at: typeof at === "string" ? at : null, html: text }));
      s.timer ??= setTimeout(() => {
        s.timer = null;
        if (!streams.has(id) || s.html === s.sent) return;
        const grows = s.html.startsWith(s.sent);
        broadcast({ type: "stream", id, at: s.at, chunk: grows ? s.html.slice(s.sent.length) : s.html, reset: !grows });
        s.sent = s.html;
      }, 30);
    },

    /** The present landed (the view that follows settles it) or errored (pages roll back). */
    settleStream(id, cancel = true) {
      const s = streams.get(id);
      if (!s) return;
      clearTimeout(s.timer);
      streams.delete(id);
      if (cancel && s.sent) broadcast({ type: "stream", id, cancel: true });
    },

    get version() { return v; },
    get file() { return file; },
    get shownClass() { return shownClass; },
    set shownClass(c) { shownClass = c; },
    get viewport() { return viewport; },
    get lastReport() { return lastReport; },
    get html() { return html; },
    hasFile(f) { return existsSync(world.path("ui", f)); },
    broadcast,
    current,

    attach(page) {
      page.joined = Date.now();
      pages.add(page);
      page.send(JSON.stringify(current()));
      return () => pages.delete(page);
    },

    /** A page reported how a version rendered (or viewport resized); only the active tab counts. */
    rendered(report, page) {
      if (report.viewport) page.viewport = report.viewport;
      if (page !== theirs()) return;
      if (report.viewport) viewport = report.viewport;
      shownClass ??= sizeClass(viewport);
      lastReport = report;
      if (report.v === v) slot(v).resolve(report);
    },

    setViewport(vp, page) {
      if (!vp) return;
      page.viewport = vp;
      if (page === theirs()) viewport = vp;
    },

    touched(page) {
      page.active = Date.now();
      if (page.viewport) viewport = page.viewport;
    },

    setOverlay(next) {
      overlay = next;
      broadcast(current());
    },
    get overlaid() { return overlay !== null; },
  };
}

/** The kind of screen, which can call for a different composition: phone, tablet or desktop. */
export function sizeClass(viewport) {
  const w = viewport?.window?.[0] ?? viewport?.width ?? 1440;
  return w < 640 ? "phone" : w < 1024 ? "tablet" : "desktop";
}

function tagEnd(s, from) {
  let q = null;
  for (let i = from + 1; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; }
    else if (c === '"' || c === "'") q = c;
    else if (c === ">") return i;
  }
  return -1;
}

/** Replace what is inside the element with the given id, keeping the element itself. */
export function fillById(source, id, children) {
  const esc = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wanted = new RegExp(`\\bid\\s*=\\s*(?:"${esc}"|'${esc}')`);
  let inner = -1, tag = "", depth = 0;
  for (let i = 0; (i = source.indexOf("<", i)) >= 0;) {
    if (source.startsWith("<!--", i)) { const e = source.indexOf("-->", i + 4); if (e < 0) return null; i = e + 3; continue; }
    const end = tagEnd(source, i);
    if (end < 0) return null;
    const raw = source.slice(i, end + 1);
    const m = /^<(\/?)([a-zA-Z][\w-]*)\b/.exec(raw);
    if (m) {
      const name = m[2].toLowerCase();
      if (inner < 0) {
        if (!m[1] && wanted.test(raw)) {
          if (VOID.has(name) || raw.endsWith("/>")) return null;
          tag = name;
          inner = end + 1;
          depth = 1;
        }
      } else if (name === tag) {
        if (m[1]) depth -= 1;
        else if (!raw.endsWith("/>")) depth += 1;
        if (depth === 0) return source.slice(0, inner) + children + source.slice(i);
      }
    }
    i = end + 1;
  }
  return null;
}
