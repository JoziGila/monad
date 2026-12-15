// Monad page runtime. Dumb on purpose: it morphs, streams, animates, and emits.
// It never decides what to show. That is the agent's job.

import { Idiomorph } from "/vendor/idiomorph.js";
import { VOID, oneLine, tagEnd } from "/page/html.js";
import { createZoom, ZOOMABLE } from "/page/zoom.js";
import { createReporter, overflow } from "/page/report.js";
import { createSessions, hm } from "/page/sessions.js";
import { createVoice } from "/page/voice.js";

const $ = (s) => document.querySelector(s);
const stage = $("#stage"), zoomLayer = $("#zoom"), input = $("#input");
const orb = $("#orb"), caption = $("#caption"), statusEl = $("#status"), composer = $("#composer");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
// theme.css's curve (a module runs only once the stylesheets before it have loaded); a theme
// without one gets CSS's own default, as the stylesheets do
const ease = getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() || "ease";
const motion = { duration: 420, easing: ease };

let ws, backoff = 400, version = 0, state = "offline", unsent = null;
const problems = [];

// ---------------------------------------------------------------- wire

function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => {
    backoff = 400; send({ type: "hello", viewport: reporter.viewport() });
    if (unsent) { send(unsent); unsent = null; presence("working"); }   // what they said while the line was down
  };
  ws.binaryType = "arraybuffer";
  ws.onmessage = (e) => (typeof e.data === "string" ? receive(JSON.parse(e.data)) : voice.play(e.data));
  ws.onclose = () => { presence("offline"); voice.left(); setTimeout(connect, backoff = Math.min(backoff * 2, 4000)); };
}
/** To the server: true if it went, false while the line is down. */
const send = (msg) => ws?.readyState === 1 && (ws.send(msg instanceof ArrayBuffer ? msg : JSON.stringify(msg)), true);

function receive(msg) {
  switch (msg.type) {
    case "view":
      streams.delete(msg.stream);
      if (past && !follow && msg.v >= 0 && !msg.report) return waiting(msg);
      return inOrder(async () => { await prepaint(msg.html); render(msg.html, msg); });
    case "stream": return streamed(msg);
    case "change": return changed(msg.path);
    case "state": return presence(msg.state, msg.wake);
    case "said": return say(msg.text, "you");
    case "notice": return say(msg.text, msg.level);
    case "reload": return location.reload();
    case "scrubbed": return scrubbed(msg);
    case "words": return words(msg);
    case "step": return step(msg.text);
    case "voice": return voice.receive(msg);
    case "proof": return inOrder(() => proof(msg));
    case "proof-drop": return dropProof?.();
    case "sessions": return sessions.show(msg.list);
  }
}

// ---------------------------------------------------------------- render

let chain = Promise.resolve();
const inOrder = (fn) => (chain = chain.then(fn).catch((e) => problems.push(`error: ${e.message}`)));

// Tailwind compiles a class only once it sees it: show it the new classes first and wait for its
// styles, so new markup never paints unstyled.
const known = new Set();
function prepaint(html) {
  const fresh = new Set();
  for (const m of html.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) for (const c of (m[1] ?? m[2]).split(/\s+/)) if (c && !known.has(c)) fresh.add(c);
  if (!fresh.size) return;
  for (const c of fresh) known.add(c);
  const probe = document.createElement("div");
  probe.hidden = true;
  probe.className = [...fresh].join(" ");
  return new Promise((resolve) => {
    const done = () => { watch.disconnect(); clearTimeout(timer); probe.remove(); resolve(); };
    const watch = new MutationObserver(done);
    watch.observe(document.head, { subtree: true, childList: true, characterData: true });
    const timer = setTimeout(done, 200);
    document.body.append(probe);
  });
}

let live = "";
function render(html, { v, look = false } = {}) {
  if (v >= 0) live = html;
  const before = measure();
  const added = morph(html);
  enter(added);
  glide(before);
  if (v >= 0 && !past) marked(added);
  else if (v < 0) revalued = [];   // a look back or an overlay: what changed there is no news
  delete stage.dataset.building;
  if (zoom.current && !zoom.current.src.isConnected) zoom.close(true);
  if (v !== -1 && past) scrubbed({ live: true });
  if (v >= 0) held = null;
  if (v === undefined) { runScripts(); return; }
  version = v;
  unbusy();
  runScripts();
  reporter.settle(v, { look });
}

// Streaming: cut only at complete elements so no half-sentence or empty box flashes.
const streams = new Map();
function streamed(msg) {
  if (msg.cancel) { if (streams.delete(msg.id) && !(past && !follow)) inOrder(() => render(live)); return; }   // looking back, the past stays
  if (past && !follow) return;
  let s = streams.get(msg.id);
  if (!s) streams.set(msg.id, (s = { text: "", cut: "", queued: false }));
  s.at = msg.at;
  s.text = msg.reset ? msg.chunk : s.text + msg.chunk;
  if (s.queued) return;
  s.queued = true;
  inOrder(async () => {
    s.queued = false;
    const cut = whole(s.text);
    if (!streams.has(msg.id) || cut === s.cut) return;
    const into = s.at ? stage.querySelector(`#${CSS.escape(s.at)}`) : stage;
    if (!into) return;
    await prepaint(cut);
    if (!streams.has(msg.id)) return;
    if (!s.cut) clear(into);
    s.cut = cut;
    const before = measure();
    const added = morph(cut, { into, partial: true });
    if (into !== stage) into.removeAttribute("aria-busy");
    enter(added);
    glide(before);
    marked(added);
  });
}

function clear(into) {
  if (into !== stage) return into.replaceChildren();
  stage.dataset.building = "";
  document.getElementById("ghost")?.remove();
  if (reduced || !stage.hasChildNodes()) return stage.replaceChildren();
  const ghost = document.createElement("div");
  ghost.id = "ghost";
  ghost.append(...stage.childNodes);
  for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id");
  stage.before(ghost);
  ghost.addEventListener("animationend", () => ghost.remove(), { once: true });
  setTimeout(() => ghost.remove(), 1000);
}

const ATOM = /^(p|h[1-6]|li|dt|dd|td|th|caption|figcaption|legend|label|button|a|span|strong|em|b|i|u|s|q|small|mark|abbr|sub|sup|kbd|code|pre|blockquote|time|output|summary|option|select|textarea|svg|math|canvas|video|audio|picture|script|style|template)$|-/;
const RAW = new Set(["script", "style", "textarea", "template"]);

function whole(text) {
  const open = [];
  let cut = 0, i = 0, atoms = 0;
  for (;;) {
    const lt = text.indexOf("<", i);
    if (lt < 0) break;
    if (text.startsWith("<!--", lt)) { const e = text.indexOf("-->", lt + 4); if (e < 0) break; i = e + 3; if (!atoms) cut = i; continue; }
    const end = tagEnd(text, lt);
    if (end < 0) break;
    const tag = text.slice(lt, end + 1), name = /^<\/?\s*([a-zA-Z][\w:-]*)/.exec(tag)?.[1]?.toLowerCase();
    i = end + 1;
    if (!name) continue;
    if (tag[1] === "/") {
      const k = open.findLastIndex((o) => o.name === name);
      if (k < 0) continue;
      for (const o of open.splice(k)) if (ATOM.test(o.name)) atoms--;
      if (name !== "svg") for (const o of open) o.filled = true;
    } else if (!VOID.has(name) && !tag.endsWith("/>")) {
      open.push({ name, filled: false });
      if (ATOM.test(name)) atoms++;
      if (RAW.has(name)) { const close = text.toLowerCase().indexOf(`</${name}`, i); if (close < 0) break; i = close; }
      continue;
    } else if (name === "img") for (const o of open) o.filled = true;
    if (!atoms && open.every((o) => o.filled)) cut = i;
  }
  return text.slice(0, cut);
}

// ---------------------------------------------------------------- motion

const FADE = [{ opacity: 0, filter: "blur(4px)" }, { opacity: 1, filter: "blur(0)" }];
const RISE = [{ transform: "translateY(6px)" }, { transform: "translateY(0)" }];

function enter(nodes) {
  if (reduced) return;
  const fresh = new Set(nodes);
  for (const n of nodes) {
    if (fresh.has(n.parentElement) || RAW.has(n.localName) || !n.isConnected) continue;
    n.animate(FADE, motion);
    n.animate(RISE, { ...motion, composite: "add" });
  }
}

// A short value that changes in place (a total, a count, a date) glows once, so the eye finds what moved.
let revalued = [];
const FIGURE = /\d/;
function marked(added) {
  const now = revalued; revalued = [];
  if (reduced) return;
  for (const el of now) {
    if (!el.isConnected || added.some((n) => n.contains(el))) continue;
    el.animate([{ backgroundColor: "color-mix(in oklab, var(--highlight) 24%, transparent)" }, { backgroundColor: "transparent" }],
      { duration: 1400, easing: ease });
  }
}

function measure() {
  const at = new Map();
  if (!reduced) for (const el of stage.querySelectorAll("[id]")) at.set(el, el.getBoundingClientRect());
  return at;
}

function glide(before) {
  const moved = new Map();
  for (const [el, a] of before) {
    if (!el.isConnected) continue;
    const b = el.getBoundingClientRect();
    let dx = a.left - b.left, dy = a.top - b.top;
    moved.set(el, [dx, dy]);
    for (let p = el.parentElement; p && p !== stage; p = p.parentElement) {
      const carried = moved.get(p);
      if (carried) { dx -= carried[0]; dy -= carried[1]; break; }
    }
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
    el._glide?.cancel();
    el._glide = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { ...motion, composite: "add" });
  }
}

// Translate shadcn/older Basecoat class spellings (btn-outline, badge-secondary) to data-variant/data-size
const SPELLED = /^(btn|badge)-(?:(xs|sm|lg|icon)(?:-(icon))?-?)?(primary|secondary|outline|ghost|link|destructive)?$/;
function variants(root, again = false) {
  for (const el of again ? [root] : root.querySelectorAll('[class*="btn-"], [class*="badge-"]')) {
    for (const c of [...el.classList]) {
      const m = c.match(SPELLED);
      if (!m || !(m[2] || m[4])) continue;
      const [, base, size, icon, variant] = m;
      el.classList.replace(c, base);
      // a page's own script that sets the class again (a filter marking its pick) means the new look
      if (again) { delete el.dataset.variant; delete el.dataset.size; }
      if (variant && variant !== "primary") el.dataset.variant ??= variant;
      if (size) el.dataset.size ??= icon ? `icon-${size}` : size;
    }
  }
}
new MutationObserver((records) => {
  for (const r of records) if (/\b(btn|badge)-/.test(r.target.className)) variants(r.target, true);
}).observe(stage, { subtree: true, attributes: true, attributeFilter: ["class"] });

// Keep local script/DOM mutations intact across morphs unless the new HTML explicitly changed them
const INERT = "text/x-monad";
function prepare(html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  variants(t.content);
  for (const sc of t.content.querySelectorAll("script")) { sc.dataset.type = sc.getAttribute("type") ?? ""; sc.type = INERT; }
  // whatever a tap reaches, a key reaches too: a tappable card or row joins the tab order
  for (const el of t.content.querySelectorAll(TAPPABLE)) {
    if (el.matches(NATIVE) || el.hasAttribute("tabindex")) continue;
    el.tabIndex = 0;
    if (el.localName !== "tr" && !el.hasAttribute("role")) el.setAttribute("role", "button");
  }
  return t.content;
}
const TAPPABLE = `[data-action], ${ZOOMABLE}`;
const NATIVE = "a[href], button, input, select, textarea, summary, form, m-timer";
const attrs = (el) => new Map([...el.attributes].map((a) => [a.name, a.value]));
const leafText = (el) => (el.childElementCount ? undefined : el.textContent);
function remember(root) {
  if (root.nodeType !== 1) return;
  for (const el of [root, ...root.querySelectorAll("*")]) { el._src = attrs(el); el._text = leafText(el); }
}
function keepLive(from, to) {
  if (from.nodeType !== 1 || from._src === undefined) return;
  const next = attrs(to), text = leafText(to);
  for (const name of new Set([...from._src.keys(), ...next.keys(), ...attrs(from).keys()])) {
    const was = from._src.get(name) ?? null, now = next.get(name) ?? null, have = from.getAttribute(name);
    if (was === now && have !== now) have === null ? to.removeAttribute(name) : to.setAttribute(name, have);
  }
  if (text !== undefined && from._text === text && leafText(from) !== text && !from.childElementCount) to.textContent = from.textContent;
  from._src = next;
  from._text = text;
}

function morph(html, { into = stage, partial = false } = {}) {
  const added = [];
  Idiomorph.morph(into, prepare(html), {
    morphStyle: "innerHTML",
    ignoreActiveValue: !!document.activeElement?.matches?.("#stage :is(input, textarea, select, [contenteditable])"),
    restoreFocus: true,
    callbacks: {
      afterNodeAdded(n) { remember(n); if (n.nodeType === 1) added.push(n); },
      beforeNodeMorphed(from, to) {
        keepLive(from, to);
        if (from.nodeType === 1 && !from.childElementCount && !to.childElementCount) {
          const was = from.textContent.trim(), now = to.textContent.trim();
          if (was && now && was !== now && now.length <= 40 && FIGURE.test(now)) revalued.push(from);
        }
        return true;
      },
      beforeAttributeUpdated: (name, el, how) => !(how === "remove" && (name === "aria-busy" || name === "data-tapped") && el.hasAttribute("data-tapped")),
    },
  });
  const auto = !partial && added.flatMap((n) => [n, ...n.querySelectorAll("*")]).find((n) => n.hasAttribute?.("autofocus"));
  if (auto) requestAnimationFrame(() => auto.focus({ preventScroll: true }));
  autoload();
  return added;
}

const CLASSIC = /^(|text\/javascript|application\/javascript)$/i;
function runScripts() {
  for (const old of stage.querySelectorAll("script")) {
    const type = old.dataset.type ?? old.type, key = `${type}|${old.src}|${old.textContent}`;
    if (old._ran === key) continue;
    old._ran = key;
    const s = document.createElement("script");
    for (const a of old.attributes) if (a.name !== "type" && a.name !== "data-type") s.setAttribute(a.name, a.value);
    if (type) s.type = type;
    const inline = !old.src, classic = CLASSIC.test(type.trim());
    s.textContent = inline && classic ? `{\n${old.textContent}\n}` : old.textContent;
    old.after(s);
    if (inline && classic) s.remove();
    else s.onload = s.onerror = () => s.remove();
  }
}

// ---------------------------------------------------------------- components

const loading = new Set();
function autoload(root = stage) {
  for (const el of root.querySelectorAll(":not(:defined)")) {   // custom elements nothing has defined yet
    const tag = el.localName;
    if (!tag.startsWith("m-") || loading.has(tag)) continue;
    loading.add(tag);
    import(`/ui/components/${tag}/${tag}.js`).catch(() => {
      loading.delete(tag);   // nothing will define it, so nothing should wait for it
      problems.push(`<${tag}> is not a component. Check ui/components/ or write ui/components/${tag}/${tag}.js.`);
    });
  }
}

// Fonts, components still loading and the images under root, for at most ms, then two frames so
// layout has settled.
async function loaded(root, ms) {
  const images = [...root.querySelectorAll("img")].map((i) => i.decode().catch(() => {}));
  const components = [...loading].map((t) => customElements.whenDefined(t).catch(() => {}));
  await Promise.race([Promise.all([document.fonts.ready, ...components, ...images]), new Promise((r) => setTimeout(r, ms))]);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

// ---------------------------------------------------------------- proof

// A page file laid out here, on a stage of the same size, unseen: what is cut off or broken in it.
// With hold (on the server's headless page only), it stays in view until the server has pictured it.
let dropProof = null;
async function proof({ id, html, hold }) {
  const layer = Object.assign(document.createElement("main"), { id: "proof" });
  try {
    await prepaint(html);
    layer.append(prepare(html));
    document.body.append(layer);
    autoload(layer);
    await loaded(layer, 1500);
    if (hold) layer.dataset.hold = "";
    send({ type: "answer", id, answer: overflow(layer) });
    if (hold) await new Promise((r) => { dropProof = r; setTimeout(r, 6000); });
  } finally {
    dropProof = null;
    layer.remove();
  }
}

// ---------------------------------------------------------------- zoom & reporter

const zoom = createZoom({ zoomLayer, event, placeholder, reduced, ease });
const reporter = createReporter({ stage, problems, send, loaded, getVersion: () => version, reduced });

// ---------------------------------------------------------------- events

// Every event has this shape: a tap, a form or a change wakes the agent now; an opened card waits
// for the next thing they say.
function event(action, { target, label, values = {} }, deliver = "now") {
  const sent = send({ type: "event", action, target, label, values, deliver, v: version, page: pageState() });
  if (sent && past && deliver === "now") follow = true;   // acting on an earlier screen brings it back: the answer lands here
  return sent;
}

// What they changed on the page: every named control not at the value it came with, and how each
// table is sorted and filtered. It goes with every tap and message, so Monad builds on their moves.
function pageState() {
  const out = {};
  const key = (el) => el.name || el.id || el.getAttribute("aria-label") || oneLine(el.labels?.[0]?.textContent, 40) || undefined;
  for (const el of stage.querySelectorAll("input, select, textarea")) {
    const k = key(el);
    if (!k || el.type === "hidden" || el.type === "submit") continue;
    if (el.type === "checkbox" || el.type === "radio") {
      if (el.checked === el.defaultChecked || (el.type === "radio" && !el.checked)) continue;
      out[k] = el.type === "radio" ? el.value : el.checked;
    } else if (el.localName === "select") {
      if ([...el.options].every((o) => o.selected === o.defaultSelected)) continue;
      out[k] = el.multiple ? [...el.selectedOptions].map((o) => o.value) : el.value;
    } else if (el.value !== el.defaultValue) out[k] = el.value.slice(0, 200);
    if (Object.keys(out).length >= 24) break;
  }
  for (const t of stage.querySelectorAll("m-table")) if (t.state) out[`table ${t.id || oneLine(t.querySelector("caption")?.textContent, 40) || ""}`.trim()] = t.state;
  return Object.keys(out).length ? out : undefined;
}

/** A tap's wait ends with the next screen or the end of the turn; a part the mind marked as still
 *  coming stays marked (a helper may still be on it) until something fills it. */
function unbusy() {
  for (const el of stage.querySelectorAll("[data-tapped]")) { el.removeAttribute("aria-busy"); delete el.dataset.tapped; }
}

function emit(el, values, busy = el) {
  const label = oneLine(el.getAttribute("aria-label") || el.textContent, 80);
  if (!event(el.dataset.action, { target: el.dataset.target || el.id || undefined, label: label || undefined, values })) return say("Not connected. Tap again once the line is back.", "info");
  if (busy) { busy.setAttribute("aria-busy", "true"); busy.dataset.tapped = ""; }   // only a tap's wait is cleared by the page
  if (!el.dataset.action.startsWith("monad.")) presence("working");
}

const PLUMBING = new Set(["tapped", "action", "target", "variant", "size", "side", "align", "tooltip", "zoom", "state", "orientation"]);
function valuesOf(el) {
  const out = {};
  for (const [k, v] of Object.entries(el.dataset)) if (!PLUMBING.has(k)) out[k] = v;
  if (typeof el.value === "string" && el.value) out.value = el.value;
  return out;
}

function listen(root) {
  root.addEventListener("keydown", (e) => {   // Enter or Space on a tappable card is a tap
    if ((e.key !== "Enter" && e.key !== " ") || e.target.matches(NATIVE) || !e.target.matches(TAPPABLE)) return;
    e.preventDefault();
    e.target.click();
  });
  root.addEventListener("click", (e) => {
    const link = e.target.closest("a[href]:not([data-action])");
    if (link) { e.preventDefault(); open(link.href, "_blank", "noopener"); return; }
    const el = e.target.closest("[data-action]");
    if (el && !el.matches("form, input, select, textarea")) {
      if (el.form?.matches("[data-action]") && el.type === "submit") return;
      e.preventDefault();
      return emit(el, valuesOf(el));
    }
    if (e.target.closest("a, button, input, select, textarea, label, summary, details")) return;
    const z = e.target.closest(ZOOMABLE);
    if (root === stage && z) zoom.open(z);
  });

  root.addEventListener("submit", (e) => {
    const form = e.target;
    e.preventDefault();
    if (!form.matches("[data-action]")) return;
    const values = valuesOf(form);
    const fd = new FormData(form, e.submitter?.name ? e.submitter : undefined);
    for (const k of new Set(fd.keys())) { const all = fd.getAll(k); values[k] = all.length > 1 ? all : all[0]; }
    for (const box of form.querySelectorAll("input[type=checkbox][name]")) if (!fd.has(box.name)) values[box.name] = false;
    emit(form, values, e.submitter || form);
  });

  root.addEventListener("change", (e) => {
    const el = e.target;
    if (!el.matches("input[data-action], select[data-action], textarea[data-action]")) return;
    emit(el, { ...valuesOf(el), name: el.name || undefined, value: el.type === "checkbox" ? el.checked : el.value }, null);
  });
}
listen(stage);
listen(zoomLayer);

// ---------------------------------------------------------------- telemetry & resize

let touched = 0;
for (const kind of ["focus", "pointerdown", "keydown"]) addEventListener(kind, () => {
  if (Date.now() - touched < 300) return;
  touched = Date.now();
  send({ type: "active" });
}, { capture: true, passive: true });

addEventListener("error", (e) => { problems.push(`error: ${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})`); });
addEventListener("unhandledrejection", (e) => { problems.push(`error: ${e.reason?.message || e.reason}`); });

let resizeTimer;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => reporter.report(), 250);
});

// ---------------------------------------------------------------- dock

let captionTimer, steps = 0;

function presence(next, wake) {
  if (next === "working" && state !== "working") steps = 0;
  const finished = state === "working" && next === "idle";
  state = next;
  orbState();
  composer.toggleAttribute("data-working", next === "working");
  placeholder();
  const back = next === "idle" && wake?.at;
  statusEl.toggleAttribute("data-on", !!back);
  statusEl.title = back ? "Monad will check back by itself then" : "";
  if (back) statusEl.textContent = `back ${hm(wake.at)}`;
  if (next === "idle") {
    unbusy();
    // a clear finish: the work line says so, then goes quiet
    if (finished && (caption.dataset.kind === "step" || caption.dataset.kind === "you")) say(steps > 1 ? `Done · ${steps} steps` : "Done", "done");
    if (caption.dataset.kind === "monad" && !paging) fadeCaption(4000 + caption.textContent.length * 30);
  }
}

// the line in the box: the conversation while there is one, else what words would do now
function placeholder() {
  input.placeholder = voice.line || (zoom.current ? "Ask about this"
    : state === "working" ? "Add to that"
    : state === "offline" ? "Reconnecting…" : "Say something");
}

// The work line: Monad's own words as it writes them (spoken too, while they talk), and between
// them the step it is on, in plain words. Nothing here is guessed: words and steps are real.
let wordsAt = 0, paging = false;
function words({ text, done }) {
  const line = text.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  if (!line) return;
  wordsAt = Date.now();
  // while it is being written, the latest words, as much as two lines hold; once done, all of it,
  // two lines at a time like subtitles (a short answer must never lose its end)
  if (!done) {
    paging = false;
    const tail = line.length > 170 ? `…${line.slice(-170).replace(/^\S*\s/, "")}` : line;
    return say(tail, "monad");
  }
  const pages = paginate(line.length > 600 ? `${line.slice(0, 600).replace(/\s\S*$/, "")}…` : line);
  const show = (i) => {
    say(pages[i], "monad");
    caption.title = line;
    paging = i < pages.length - 1;
    if (paging) captionTimer = setTimeout(() => show(i + 1), 1800 + pages[i].length * 45);
    else if (state !== "working") fadeCaption(4000 + pages[i].length * 30);
  };
  show(0);
}
/** Words split into captions that each fit the line's two rows. */
function paginate(line) {
  caption.dataset.kind = "monad";
  const out = [], words = line.split(" ");
  let page = "";
  for (const w of words) {
    const next = page ? `${page} ${w}` : w;
    caption.textContent = next;
    if (page && caption.scrollHeight > caption.clientHeight + 1) { out.push(page); page = w; }
    else page = next;
  }
  if (page) out.push(page);
  return out;
}
function step(text) {
  steps += 1;
  if (paging || (Date.now() - wordsAt < 4000 && caption.dataset.kind === "monad")) return;   // its own words lead
  say(text, "step");
}

function say(text, kind = "you") {
  clearTimeout(captionTimer);
  if (kind !== "monad") paging = false;
  caption.textContent = text;
  caption.dataset.kind = kind;
  caption.setAttribute("data-on", "");
  caption.title = text;
  if (kind === "info" || kind === "done") fadeCaption(5000);
  if (kind === "heard" || kind === "said") fadeCaption(4000 + text.length * 30);   // spoken words, with captions on
}

function fadeCaption(ms) { clearTimeout(captionTimer); captionTimer = setTimeout(() => caption.removeAttribute("data-on"), ms); }

function grow() { input.style.height = "auto"; input.style.height = input.scrollHeight + "px"; }
function clearInput() { input.value = ""; grow(); composer.removeAttribute("data-typing"); orbState(); }
// idle, the orb listens while they type in the box
function orbState() { orb.dataset.state = state === "idle" && document.activeElement === input && input.value ? "listening" : state; }

composer.addEventListener("submit", (e) => { e.preventDefault(); speak(); });
input.addEventListener("input", () => {
  grow();
  composer.toggleAttribute("data-typing", !!input.value.trim());
  orbState();
});
input.addEventListener("blur", orbState);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); speak(); }
  // what they type is the box's: a page's own keys (a game's space, WASD, arrows) never take it
  if (e.key !== "Escape" && !e.altKey && !e.metaKey && !e.ctrlKey) e.stopPropagation();
});

function speak() {
  const text = input.value.trim();
  if (!text) return;
  const msg = { type: "say", text, about: zoom.current?.about, page: pageState() };
  if (!send(msg)) { unsent = unsent ? { ...msg, text: `${unsent.text}\n${msg.text}` } : msg; say("Not connected. It goes as soon as the line is back.", "info-hold"); clearInput(); return; }
  say(text, "you");
  clearInput();
  presence("working");
}

// History scrubbing (Alt+← / Alt+→)
let past = false, follow = false, held = null;
function scrubbed(msg) {
  past = !msg.live;
  if (!past) follow = false;
  stage.toggleAttribute("data-past", past);
  if (past) say(`Looking back · ${msg.index + 1} of ${msg.total} · ${hm(msg.at)} · ${held ? "a new screen is waiting · " : ""}Alt → to return`, "info-hold");
  else if (caption.dataset.kind === "info-hold") fadeCaption(0);
}
// a new screen arrived while they look back: it waits, and returning shows it
function waiting(msg) {
  held = msg; live = msg.html; version = msg.v;
  say("A new screen is ready · Alt → or Esc to see it", "info-hold");
}

addEventListener("keydown", (e) => {
  const t = e.target;   // Alt+arrows jump words while there are words to jump: in the box or a field on the screen
  if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !(t.isContentEditable || (t.matches?.("input, textarea") && t.value))) {
    e.preventDefault();
    return send({ type: "scrub", step: e.key === "ArrowLeft" ? -1 : 1 });
  }
  if (e.key === "Escape") {   // one step back: their draft, an open card, the past, then the turn itself
    const typing = document.activeElement === input;
    if (typing && input.value) clearInput();
    else if (zoom.current) zoom.close();
    else if (past) send({ type: "scrub", step: 1e9 });
    else if (typing && state === "working") send({ type: "stop" });
    return;
  }
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;   // a key the screen's own script took stays its
  const at = document.activeElement;
  if (at === input || at?.matches?.("input, textarea, select, [contenteditable]")) return;
  if (e.key === " " && at !== document.body) return;   // Space presses the button or opens the summary it is on
  input.focus();
});

// ---------------------------------------------------------------- SDK
//   monad.on("change", fn)     fn("/ui/stats.json") the moment that file changes
//   monad.send(action, values) a page's own logic asks Monad, like a tap on a data-action control
//   monad.note(text)           tells Monad quietly; it hears it with the next thing they say
const listeners = new Set();
function changed(path) {
  for (const fn of listeners) try { fn(path); } catch (e) { problems.push(`error in monad.on("change"): ${e.message}`); }
}
window.monad = Object.freeze({
  on(kind, fn) { if (kind === "change") listeners.add(fn); return () => listeners.delete(fn); },
  send(action, values = {}) {
    if (!action) return;
    const sent = event(String(action), { label: String(action), values });
    if (sent && !String(action).startsWith("monad.")) presence("working");   // Monad's own actions start no turn
    return sent;
  },
  note(text) { if (text) send({ type: "note", text: String(text).slice(0, 1000) }); },
});

const sessions = createSessions({ send, done: () => input.focus() });
// Voice: the microphone, the speakers and the light around them (page/voice.js); the host does the rest.
const voice = createVoice({
  button: $("#mic"),
  hint: placeholder,
  send: (m) => send(m instanceof ArrayBuffer ? m : { type: "voice", ...m }),
  caption: say,
});

connect();
input.focus();
