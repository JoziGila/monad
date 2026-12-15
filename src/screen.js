// The screen: what the person sees. Any HTML page in world/ui/ can be presented; `file`
// tracks which page is live. Streaming sends partial HTML while the model writes; `present`
// settles it in one round-trip (morph → report, and a picture from the server's probe, or from
// their own page when there is no probe).

import { readFileSync } from "node:fs";
import { normalize } from "node:path";
import { iconProblems } from "./icons.js";
import { VOID, tagEnd } from "./page/html.js";

/** Resolve a requested screen filename inside world/ui/, rejecting traversal. */
export function resolveScreenFile(name) {
  if (!name) return null;
  let clean = String(name).trim().replace(/^\/+/, "").replace(/^ui\//, "");
  if (!clean) return null;
  if (!clean.endsWith(".html")) clean += ".html";
  const norm = normalize(clean).replaceAll("\\", "/");
  if (norm.startsWith("..")) return null;   // normalize leaves ".." only in front, and the leading "/" is gone
  return norm;
}

export function createScreen(world) {
  const pages = new Set();
  // the server's own headless page (src/browser.js), when there is one: it lays out, checks and
  // pictures every screen at the person's size; it is never the person
  let probeTools = null;
  const probe = () => (probeTools ? [...pages].find((p) => p.probe) : null);
  const people = () => [...pages].filter((p) => !p.probe);
  // the probe at the person's size, opened (or reopened) if it is gone: its page, or null
  async function readyProbe() {
    if (!probeTools) return null;
    try { await probeTools.fit(viewport); } catch { return null; }
    for (let i = 0; i < 40 && !probe(); i++) await new Promise((r) => setTimeout(r, 50));
    return probe();
  }
  // the person's page: the one they last touched, else the newest
  const theirs = () => people().reduce((best, p) => (!best || (p.active ?? p.joined) >= (best.active ?? best.joined) ? p : best), null);
  const readUi = (f) => { try { return readFileSync(world.path("ui", f), "utf8"); } catch { return ""; } };
  // pick up at the last committed screen version in world/.git
  const last = world.screens().at(-1);
  let v = last?.v ?? 1, file = last?.file ?? "home.html";
  let html = (last && world.fileAt(last.commit, file)) || readUi(file);
  let viewport = { width: 1280, height: 640, window: [1440, 900] };
  let waiting = null;                 // the present awaiting its render report: { v, page, resolve }
  let lastReport = { v: 0, problems: [] };
  let overlay = null;
  let shownClass = null;
  const streams = new Map();          // present call id -> { at, sent, html, timer }
  const proofs = new Map();           // proof id -> resolve
  let seq = 0;

  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const p of pages) p.send(s); };
  const current = () => (overlay ? { type: "view", v: -2, html: overlay } : { type: "view", v, file, html });
  // a page's stage size; the person's own page sets the screen's
  const see = (vp, page) => {
    const whole = Array.isArray(vp?.window) && vp.window.length === 2 && [vp.width, vp.height, ...vp.window].every(Number.isFinite);
    if (!whole) return;   // a page's word: only a whole viewport counts
    page.viewport = vp;
    if (page === theirs()) viewport = vp;
  };

  return {
    /** Show `targetFile` directly: sends one `view` (the active tab marked to report, with `look`) and waits for one `render` reply. */
    async present({ stream, file: targetFile = file, look = false } = {}) {
      file = targetFile;
      html = readUi(file);
      v += 1;
      const version = v;
      shownClass = sizeClass(viewport);
      if (stream) this.settleStream(stream, false);

      const own = iconProblems(html);
      const checker = overlay ? null : await readyProbe();
      if (overlay || (!checker && !people().length)) return { v: version, problems: own, unseen: true, image: null };
      const active = checker ?? theirs();
      const view = { type: "view", v: version, file, html, stream }, plain = JSON.stringify(view);
      // the probe reports; the server takes the picture itself
      for (const p of pages) p.send(p === active ? JSON.stringify({ ...view, look: look && !checker, report: true }) : plain);
      const report = await new Promise((resolve) => {
        waiting = { v: version, page: active, resolve };
        setTimeout(() => resolve({ v: version, problems: [], image: null }), look ? 7000 : 3000);
      });
      const image = checker && look ? await probeTools.picture().catch(() => null) : report.image;
      return { ...report, image, problems: [...own, ...(report.problems || [])], ...(people().length ? {} : { unseen: true }) };
    },

    /** Lay a would-be screen out, unseen, at the person's size: { problems, image }. With picture,
     *  the server's headless page also pictures it (the person's own page never does). */
    async proof(html, { picture = false } = {}) {
      if (overlay) return { problems: [], image: null };
      const checker = await readyProbe(), page = checker ?? theirs();
      if (!page || overlay) return { problems: [], image: null };   // a sign-in may have come up while the probe woke
      const id = ++seq;
      const hold = picture && !!checker;
      page.send(JSON.stringify({ type: "proof", id, html, hold }));
      const problems = await new Promise((resolve) => {
        proofs.set(id, resolve);
        setTimeout(() => { proofs.delete(id); resolve([]); }, 3000);
      });
      if (!hold) return { problems, image: null };
      const image = await probeTools.picture("#proof").catch(() => null);
      page.send(JSON.stringify({ type: "proof-drop" }));
      return { problems, image };
    },
    answered({ id, answer }) { proofs.get(id)?.(answer); proofs.delete(id); },

    /** A present is still being written: stream its HTML so far, throttled to ~30fps. */
    stream(id, at, text) {
      if (overlay || typeof text !== "string") return;
      const s = streams.get(id) ?? { sent: "", timer: null };
      streams.set(id, Object.assign(s, { at, html: text }));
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
    broadcast,
    current,

    attach(page, vp) {
      page.joined = Date.now();
      pages.add(page);
      if (!page.probe) see(vp, page);
      page.send(JSON.stringify(current()));
      return () => pages.delete(page);
    },

    /** A page reported how a version rendered (or viewport resized); only the active tab counts. */
    rendered(report, page) {
      report = { ...report, problems: Array.isArray(report.problems) ? report.problems.map(String) : [] };
      if (page.probe) {
        // a resize also reports; only the answer to the view counts
        if (report.reply && report.v === waiting?.v && waiting.page === page) { lastReport = report; waiting.resolve(report); }
        return;
      }
      see(report.viewport, page);
      if (page !== theirs()) return;
      shownClass ??= sizeClass(viewport);
      lastReport = report;
      if (report.v === waiting?.v && !waiting.page.probe) waiting.resolve(report);
    },

    /** The server's headless browser tools ({ fit, picture }), once it has one. */
    useProbe(tools) { probeTools = tools; },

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
  const w = viewport.window[0];
  return w < 640 ? "phone" : w < 1024 ? "tablet" : "desktop";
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
