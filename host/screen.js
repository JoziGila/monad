// The screen: reads screen/ from disk, pushes each new version to every page,
// and hears back how it rendered. The files are the truth; this is just the wire.

import { readFileSync } from "node:fs";

export function createScreen(world) {
  const pages = new Set();
  let html = "", dataText = "", data = {}, v = 0, dataError = null;
  let viewport = { width: 1280, height: 640, window: [1440, 900] };
  const reports = new Map();          // version -> { promise, resolve }
  let lastReport = { v: 0, problems: [] };
  let overlay = null;                 // a system screen (sign-in) shown over the world's own

  const read = (f) => { try { return readFileSync(world.path("screen", f), "utf8"); } catch { return ""; } };
  const broadcast = (msg) => { const s = JSON.stringify(msg); for (const p of pages) p.send(s); };

  function slot(version) {
    if (!reports.has(version)) {
      let resolve;
      const promise = new Promise((r) => (resolve = r));
      reports.set(version, { promise, resolve });
      if (reports.size > 50) reports.delete(reports.keys().next().value);
    }
    return reports.get(version);
  }

  /** Read screen/ and push whatever changed. Cheap enough to call after every tool. */
  function sync() {
    const nextHtml = read("view.html"), nextDataText = read("data.json");
    let dataChanged = false;
    if (nextDataText !== dataText) {
      dataText = nextDataText;
      try { data = nextDataText.trim() ? JSON.parse(nextDataText) : {}; dataError = null; dataChanged = true; }
      catch (e) { dataError = `data.json is not valid JSON (${e.message}). The screen kept the last good values.`; }
    }
    if (nextHtml !== html) {
      html = nextHtml; v += 1;
      slot(v);
      if (!overlay) broadcast({ type: "view", v, html, data });
    } else if (dataChanged && !overlay) {
      broadcast({ type: "data", data });
    }
  }

  /** How a version rendered: overflow, errors, missing pieces. Waits briefly for the page. */
  function reportFor(version) {
    const own = [dataError].filter(Boolean);
    if (![...pages].some((p) => !p.shot)) return Promise.resolve({ v: version, problems: own, unseen: true });
    const timeout = new Promise((r) => setTimeout(() => r({ v: version, problems: [] }), 2500));
    return Promise.race([slot(version).promise, timeout]).then((r) => ({ ...r, problems: [...own, ...r.problems] }));
  }

  return {
    sync,
    reportFor,
    get version() { return v; },
    get dataText() { return dataText; },
    get dataError() { return dataError; },
    get viewport() { return viewport; },
    get lastReport() { return lastReport; },
    get html() { return html; },
    broadcast,

    attach(page) {
      pages.add(page);
      page.send(JSON.stringify(overlay ? { type: "view", v: -2, html: overlay, data: {} } : { type: "view", v, html, data }));
      return () => pages.delete(page);
    },

    /** A page told us how a version rendered. */
    rendered(report, page) {
      if (page.shot) return;
      if (report.viewport) viewport = report.viewport;
      lastReport = report;
      if (report.v === v) slot(v).resolve(report);
    },

    setViewport(vp, page) { if (!page.shot && vp) viewport = vp; },

    /** Show a past version without touching the files (scrubbing history). */
    preview(snapshot) { broadcast({ type: "view", v: -1, html: snapshot.html ?? "", data: safeJson(snapshot.data) }); },
    restoreLive() { broadcast({ type: "view", v, html, data }); },

    /** Show a system screen over the world's, or pass null to hand the screen back. */
    setOverlay(next) {
      overlay = next;
      broadcast(overlay ? { type: "view", v: -2, html: overlay, data: {} } : { type: "view", v, html, data });
    },
    get overlaid() { return overlay !== null; },

    /** A partial view while the agent is still writing it. */
    partial(id, partialHtml) { broadcast({ type: "partial", id, html: partialHtml }); },
  };
}

function safeJson(text) { try { return JSON.parse(text || "{}"); } catch { return {}; } }

/** Replace the element with the given id in an HTML string, keeping everything else byte for byte. */
export function patchById(source, id, replacement) {
  const open = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*\\bid\\s*=\\s*["']${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`);
  const m = open.exec(source);
  if (!m) return null;
  const tag = m[1].toLowerCase(), start = m.index;
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  if (VOID.has(tag) || m[0].endsWith("/>")) return source.slice(0, start) + replacement + source.slice(start + m[0].length);
  const re = new RegExp(`<(/?)${tag}\\b[^>]*?(/?)>`, "gi");
  re.lastIndex = start + m[0].length;
  let depth = 1, t;
  while ((t = re.exec(source))) {
    if (t[1]) depth -= 1; else if (!t[2]) depth += 1;
    if (depth === 0) return source.slice(0, start) + replacement + source.slice(t.index + t[0].length);
  }
  return null;
}
