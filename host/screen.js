// The screen: what the person sees. screen/view.html is the agent's draft; only `present`
// copies it here and sends it to every page. A present that carries its own HTML streams it
// to the pages while the model is still writing it, as a preview the final present settles.
// data.json is live: values change on screen as soon as the file does. The person's page (the
// one they used last, if several are open) reports how it rendered, and pictures itself on request.

import { iconProblems } from "./icons.js";
import { readFileSync } from "node:fs";

export function createScreen(world) {
  const pages = new Set();
  let seq = 0;
  const looks = new Map();            // look or proof id -> resolve
  // the person's page: the one they last touched, else the newest
  const theirs = () => [...pages].reduce((best, p) => (!best || (p.active ?? p.joined) >= (best.active ?? best.joined) ? p : best), null);
  let html = "", dataText = "", data = {}, v = 0, dataError = null;
  let viewport = { width: 1280, height: 640, window: [1440, 900], scheme: "dark" };
  const reports = new Map();          // version -> { promise, resolve }
  let lastReport = { v: 0, problems: [] };
  let overlay = null;                 // a system screen (sign-in) shown over the world's own
  let shownClass = null;              // the kind of screen the last present was seen on

  const read = (f) => { try { return readFileSync(world.path("screen", f), "utf8"); } catch { return ""; } };
  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const p of pages) p.send(s); };
  // what every page shows: the world's screen, or a system screen (sign-in) over it
  const current = () => (overlay ? { type: "view", v: -2, html: overlay, data: {} } : { type: "view", v, html, data });
  const streams = new Map();          // present call id -> { at, sent, html, timer }

  function slot(version) {
    if (!reports.has(version)) {
      let resolve;
      const promise = new Promise((r) => (resolve = r));
      reports.set(version, { promise, resolve });
      if (reports.size > 50) reports.delete(reports.keys().next().value);
    }
    return reports.get(version);
  }

  /** Read data.json; true if the values changed. A broken file keeps the last good values. */
  function readData() {
    const next = read("data.json");
    if (next === dataText) return false;
    dataText = next;
    try { data = next.trim() ? JSON.parse(next) : {}; dataError = null; return true; }
    catch (e) { dataError = `data.json is not valid JSON (${e.message}). The screen kept the last good values.`; return false; }
  }

  return {
    /** On start: pick up where the last run left off, at the version that was presented last. */
    restore() {
      const last = world.lastLines(100_000).filter((e) => e.type === "screen").at(-1);
      const shown = last?.commit ? world.screenAt(last.commit) : null;
      v = last?.v ?? 0;
      html = shown?.html ?? read("view.html");
      readData();                      // data.json is live, so the file is the truth
      if (!last) { v = 1; }
      shownClass = null;               // learnt from the first page that shows it
      slot(v);
    },

    /** Show the draft: every page gets screen/view.html and data.json as they are now. */
    present(stream) {
      readData();
      html = read("view.html"); v += 1;
      shownClass = sizeClass(viewport);
      slot(v);
      if (stream) this.settleStream(stream, false);
      if (!overlay) broadcast({ ...current(), stream });
      return v;
    },

    /** A present is still being written: send its HTML so far, a few times a second at most.
     *  `at` is the id of the element it fills; none means the whole stage. */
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

    /** The present landed (the view that follows settles it) or never will (pages roll back). */
    settleStream(id, cancel = true) {
      const s = streams.get(id);
      if (!s) return;
      clearTimeout(s.timer);
      streams.delete(id);
      if (cancel && s.sent) broadcast({ type: "stream", id, cancel: true });
    },

    /** data.json changed on disk: its values go out at once. */
    syncData() {
      if (readData() && !overlay) broadcast({ type: "data", data });
    },

    /** How a version rendered for the person: overflow, errors, missing pieces. Waits briefly. */
    reportFor(version) {
      const own = [dataError, ...iconProblems(html)].filter(Boolean);
      if (!pages.size) return Promise.resolve({ v: version, problems: own, unseen: true });
      const timeout = new Promise((r) => setTimeout(() => r({ v: version, problems: [] }), 2500));
      return Promise.race([slot(version).promise, timeout]).then((r) => ({ ...r, problems: [...own, ...r.problems] }));
    },

    get version() { return v; },
    get shownClass() { return shownClass; },
    set shownClass(c) { shownClass = c; },
    get dataError() { return dataError; },
    get viewport() { return viewport; },
    get lastReport() { return lastReport; },
    get html() { return html; },
    broadcast,
    current,

    attach(page) {
      page.joined = Date.now();
      pages.add(page);
      page.send(JSON.stringify(current()));
      return () => pages.delete(page);
    },

    /** A page told us how a version rendered; only the person's own counts. */
    rendered(report, page) {
      if (page !== theirs()) return;
      if (report.viewport) viewport = page.viewport = report.viewport;
      shownClass ??= sizeClass(viewport);
      lastReport = report;
      if (report.v === v) slot(v).resolve(report);
    },

    setViewport(vp, page) { if (!vp) return; page.viewport = vp; if (page === theirs()) viewport = vp; },

    /** They touched this page: it's the one they're looking at now. */
    touched(page) { page.active = Date.now(); if (page.viewport) viewport = page.viewport; },

    /** A picture of the screen as the person's own page shows it, drawn by that page: a jpeg
     *  data URL, or null if there's no page or it can't say in time. */
    look() {
      const page = theirs();
      if (!page) return Promise.resolve(null);
      const id = ++seq;
      page.send(JSON.stringify({ type: "look", id }));
      return new Promise((resolve) => {
        looks.set(id, resolve);
        setTimeout(() => { looks.delete(id); resolve(null); }, 6000);
      });
    },
    /** Lay a would-be screen out, unseen, in the person's page: what would be cut off. Empty when
     *  nothing would, or when no page can say in time. */
    proof(next) {
      const page = theirs();
      if (!page) return Promise.resolve([]);
      const id = ++seq;
      page.send(JSON.stringify({ type: "proof", id, html: next }));
      return new Promise((resolve) => {
        looks.set(id, resolve);
        setTimeout(() => { looks.delete(id); resolve([]); }, 3000);
      });
    },
    proved({ id, problems }) { looks.get(id)?.(Array.isArray(problems) ? problems.map(String) : []); looks.delete(id); },
    seen({ id, data }) { looks.get(id)?.(typeof data === "string" && data.startsWith("data:image/jpeg;base64,") ? data : null); looks.delete(id); },

    /** Show a system screen over the world's, or pass null to hand the screen back. */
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

/** Where the element with the given id sits in an HTML string: its open tag, its children and its end. */
function locate(source, id) {
  const open = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\bid\\s*=\\s*["']${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`);
  const m = open.exec(source);
  if (!m) return null;
  const tag = m[1].toLowerCase(), start = m.index, inner = start + m[0].length;
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  if (VOID.has(tag) || m[0].endsWith("/>")) return { start, inner, close: inner, end: inner, empty: true };
  const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "gi");
  re.lastIndex = inner;
  let depth = 1, t;
  while ((t = re.exec(source))) {
    if (t[1]) depth -= 1; else if (!t[2]) depth += 1;
    if (depth === 0) return { start, inner, close: t.index, end: t.index + t[0].length };
  }
  return null;
}

/** Replace the element with the given id in an HTML string, keeping everything else byte for byte. */
export function patchById(source, id, replacement) {
  const at = locate(source, id);
  return at ? source.slice(0, at.start) + replacement + source.slice(at.end) : null;
}

/** Replace what is inside the element with the given id, keeping the element itself. */
export function fillById(source, id, children) {
  const at = locate(source, id);
  return at && !at.empty ? source.slice(0, at.inner) + children + source.slice(at.close) : null;
}
