// Monad page runtime. Dumb on purpose: it morphs, streams, animates, and emits.
// It never decides what to show. That is the agent's job.

import { Idiomorph } from "/vendor/idiomorph.js";
import { createZoom, ZOOMABLE } from "/page/zoom.js";
import { createReporter, overflow } from "/page/report.js";
import { createVoice } from "/page/voice.js";

const $ = (s) => document.querySelector(s);
const stage = $("#stage"), zoomLayer = $("#zoom"), input = $("#input");
const orb = $("#orb"), caption = $("#caption"), statusEl = $("#status"), thoughtEl = $("#thought");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = "cubic-bezier(0.22, 1, 0.36, 1)";

let ws, backoff = 400, version = 0, activeFile = "home.html", state = "offline";
const problems = [];

// ---------------------------------------------------------------- wire

function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => { backoff = 400; send({ type: "hello", viewport: reporter.viewport() }); };
  ws.binaryType = "arraybuffer";
  ws.onmessage = (e) => (typeof e.data === "string" ? receive(JSON.parse(e.data)) : voice.play(e.data));
  ws.onclose = () => { presence("offline"); voice.left(); setTimeout(connect, backoff = Math.min(backoff * 2, 4000)); };
}
const send = (msg) => ws?.readyState === 1 && ws.send(JSON.stringify(msg));

function receive(msg) {
  switch (msg.type) {
    case "view": streams.delete(msg.stream); return inOrder(async () => { await prepaint(msg.html); render(msg.html, msg); });
    case "stream": return streamed(msg);
    case "change": return fire("change", msg.path);
    case "css": return refreshWorldCss();
    case "state": return presence(msg.state, msg.since, msg.wake);
    case "said": return say(msg.text, "you");
    case "notice": return say(msg.text, msg.level);
    case "reload": return location.reload();
    case "scrubbed": return scrubbed(msg);
    case "thought": return thought(msg.text);
    case "voice": return voice.receive(msg);
    case "look": return reporter.capture().then((answer) => send({ type: "answer", id: msg.id, answer }));
    case "proof": return inOrder(() => proof(msg));
  }
}

// ---------------------------------------------------------------- render

let chain = Promise.resolve();
const inOrder = (fn) => (chain = chain.then(fn).catch((e) => problems.push(`error: ${e.message}`)));

const known = new Set();
function prepaint(html) {
  const fresh = new Set();
  for (const m of html.matchAll(/\bclass\s*=\s*["']([^"']*)["']/g)) for (const c of m[1].split(/\s+/)) if (c && !known.has(c)) fresh.add(c);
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
function render(html, { v, file, look = false, checkControls = false } = {}) {
  if (v >= 0) { live = html; if (file) activeFile = file; }
  const before = measure();
  enter(morph(html));
  glide(before);
  delete stage.dataset.building;
  if (zoom.current && !zoom.current.src.isConnected) zoom.close(true);
  if (v !== -1 && past) scrubbed({ live: true });
  if (v === undefined) { runScripts(); return; }
  version = v;
  for (const el of stage.querySelectorAll("[aria-busy]")) el.removeAttribute("aria-busy");
  runScripts();
  fire("view", { v, file: activeFile });
  reporter.settle(v, { look, checkControls });
}

// Streaming: cut only at complete elements so no half-sentence or empty box flashes.
const streams = new Map();
function streamed(msg) {
  if (msg.cancel) { if (streams.delete(msg.id)) inOrder(() => render(live)); return; }
  if (past) return;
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
    if (!into || !stage.contains(into)) return;
    await prepaint(cut);
    if (!streams.has(msg.id)) return;
    if (!s.cut) clear(into);
    s.cut = cut;
    const before = measure();
    const added = morph(cut, { into, partial: true });
    if (into !== stage) into.removeAttribute("aria-busy");
    enter(added);
    glide(before);
  });
}

function clear(into) {
  if (into !== stage) return into.replaceChildren();
  stage.dataset.building = "";
  document.getElementById("ghost")?.remove();
  if (reduced || !stage.hasChildNodes()) return stage.replaceChildren();
  const ghost = document.createElement("div");
  ghost.id = "ghost";
  ghost.className = stage.className;
  ghost.append(...stage.childNodes);
  for (const el of ghost.querySelectorAll("[id]")) el.removeAttribute("id");
  stage.before(ghost);
  ghost.addEventListener("animationend", () => ghost.remove(), { once: true });
  setTimeout(() => ghost.remove(), 1000);
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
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

// ---------------------------------------------------------------- motion

const FADE = [{ opacity: 0, filter: "blur(4px)" }, { opacity: 1, filter: "blur(0)" }];
const RISE = [{ transform: "translateY(6px)" }, { transform: "translateY(0)" }];

function enter(nodes) {
  if (reduced) return;
  const fresh = new Set(nodes);
  for (const n of nodes) {
    if (fresh.has(n.parentElement) || !n.animate || RAW.has(n.localName) || !n.isConnected) continue;
    n.animate(FADE, { duration: 420, easing: ease });
    n.animate(RISE, { duration: 420, easing: ease, composite: "add" });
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
    el._glide = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 420, easing: ease, composite: "add" });
  }
}

// Translate shadcn/older Basecoat class spellings (btn-outline, badge-secondary) to data-variant/data-size
const SPELLED = /^(btn|badge)-(?:(xs|sm|lg|icon)(?:-(icon))?-?)?(primary|secondary|outline|ghost|link|destructive)?$/;
function variants(root) {
  for (const el of root.querySelectorAll('[class*="btn-"], [class*="badge-"]')) {
    for (const c of [...el.classList]) {
      const m = c.match(SPELLED);
      if (!m || !(m[2] || m[4])) continue;
      const [, base, size, icon, variant] = m;
      el.classList.replace(c, base);
      if (variant && variant !== "primary") el.dataset.variant ??= variant;
      if (size) el.dataset.size ??= icon ? `icon-${size}` : size;
    }
  }
}

// Keep local script/DOM mutations intact across morphs unless the new HTML explicitly changed them
const INERT = "text/x-monad";
function prepare(html) {
  const t = document.createElement("template");
  t.innerHTML = html;
  variants(t.content);
  for (const sc of t.content.querySelectorAll("script")) { sc.dataset.type = sc.getAttribute("type") ?? ""; sc.type = INERT; }
  return t.content;
}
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
      beforeNodeMorphed(from, to) { keepLive(from, to); return true; },
      beforeAttributeUpdated: (name, _el, how) => !(how === "remove" && name === "aria-busy"),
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

// ---------------------------------------------------------------- components & world CSS

const loading = new Set();
function autoload(root = stage) {
  for (const el of root.querySelectorAll("*")) {
    const tag = el.localName;
    if (!tag.startsWith("m-") || loading.has(tag) || customElements.get(tag)) continue;
    loading.add(tag);
    import(`/components/${tag}.js`).catch(() => {
      problems.push(`<${tag}> is not a component. Check ui/components/ or write ui/components/${tag}/${tag}.js.`);
      reporter.report();
    });
  }
}
const ready = () => Promise.all([...loading].map((t) => customElements.whenDefined(t).catch(() => {})));

function refreshWorldCss() {
  let link = document.querySelector("link[data-ui-theme]");
  if (!link) {
    link = Object.assign(document.createElement("link"), { rel: "stylesheet" });
    link.dataset.uiTheme = "";
    document.head.append(link);
  }
  link.href = `/ui/theme.css?t=${Date.now()}`;
}

// ---------------------------------------------------------------- proof

// Before a screen is shown, it is laid out here, unseen, on a stage of the same size: if it
// doesn't fit, it never reaches them, and the agent hears what to fix.
async function proof({ id, html }) {
  let found = [];
  const layer = document.createElement("main");
  layer.id = "proof";
  layer.setAttribute("aria-hidden", "true");
  try {
    await prepaint(html);
    layer.append(prepare(html));
    document.body.append(layer);
    autoload(layer);
    const images = [...layer.querySelectorAll("img")].map((i) => i.decode().catch(() => {}));
    await Promise.race([Promise.all([document.fonts.ready, ready(), ...images]), new Promise((r) => setTimeout(r, 1500))]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    found = overflow(layer);
  } catch { found = []; }
  layer.remove();
  send({ type: "answer", id, answer: found.map(String) });
}

// ---------------------------------------------------------------- zoom & reporter

const zoom = createZoom({ zoomLayer, hint, send, getVersion: () => version, reduced, ease });
const reporter = createReporter({ stage, problems, send, ready, getVersion: () => version, reduced });

// ---------------------------------------------------------------- events

function emit(el, values, busy = el) {
  const label = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const deliver = el.dataset.deliver === "later" ? "later" : "now";
  send({ type: "event", action: el.dataset.action, target: el.dataset.target || el.id || undefined, label: label || undefined, values, deliver, v: version });
  if (deliver === "now") { busy?.setAttribute("aria-busy", "true"); if (!el.dataset.action.startsWith("monad.")) presence("working"); }
}

const PLUMBING = new Set(["action", "target", "deliver", "variant", "size", "side", "align", "tooltip", "zoom", "changed", "state", "orientation"]);
function valuesOf(el) {
  const out = {};
  for (const [k, v] of Object.entries(el.dataset)) if (!PLUMBING.has(k)) out[k] = v;
  if (el.value !== undefined && el.value !== "" && !(el instanceof HTMLButtonElement && !el.hasAttribute("value"))) out.value = el.value;
  return out;
}

function listen(root) {
  root.addEventListener("click", (e) => {
    const link = e.target.closest("a[href]:not([data-action])");
    if (link && root.contains(link)) { e.preventDefault(); open(link.href, "_blank", "noopener"); return; }
    const el = e.target.closest("[data-action]");
    if (el && root.contains(el) && !el.matches("form, input, select, textarea")) {
      if (el.form?.matches("[data-action]") && el.type === "submit") return;
      e.preventDefault();
      return emit(el, valuesOf(el));
    }
    if (e.target.closest("a, button, input, select, textarea, label, summary, details, m-table th")) return;
    const z = e.target.closest(ZOOMABLE);
    if (root === stage && z && stage.contains(z)) zoom.open(z);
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
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => reporter.report());
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => reporter.report(), 250);
});

// ---------------------------------------------------------------- dock

let since = 0, clockIv, captionTimer;

function presence(next, at, wake) {
  if (next !== state) queueMicrotask(() => fire("state", next));
  if (next === "working" && state !== "working") thoughtEl.hidden = true;
  state = next;
  if (next === "working") since = at || since || Date.now(); else since = 0;
  orb.dataset.state = next === "idle" && document.activeElement === input && input.value ? "listening" : next;
  $("#composer").toggleAttribute("data-working", next === "working");
  hint();
  clearInterval(clockIv);
  statusEl.removeAttribute("data-on"); statusEl.title = "";
  if (next === "working") clockIv = setInterval(tick, 1000);
  if (next === "idle") {
    if (wake?.at) {
      statusEl.textContent = `back ${hm(wake.at)}`;
      statusEl.setAttribute("data-on", "");
      statusEl.title = "Monad will check back by itself then";
    }
    for (const el of stage.querySelectorAll("[aria-busy]")) el.removeAttribute("aria-busy");
    if (caption.dataset.kind === "you") fadeCaption(2500);
  }
}

// the line in the box: the conversation while there is one, else what words would do now
function hint() {
  input.placeholder = voice.line || (zoom.current ? "Ask about this" : state === "working" ? "Add to that, or press Esc to stop" : state === "offline" ? "Reconnecting…" : "Say something");
}

function tick() {
  const s = Math.round((Date.now() - since) / 1000);
  if (s >= 8) { statusEl.textContent = `${s}s`; statusEl.setAttribute("data-on", ""); }
}

function say(text, kind = "you") {
  clearTimeout(captionTimer);
  caption.textContent = text;
  caption.dataset.kind = kind;
  caption.setAttribute("data-on", "");
  caption.title = text;
  if (kind === "info") fadeCaption(5000);
  if (kind === "heard" || kind === "said") fadeCaption(4000 + text.length * 30);   // spoken words, with captions on
}

const hm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function fadeCaption(ms) { clearTimeout(captionTimer); captionTimer = setTimeout(() => caption.removeAttribute("data-on"), ms); }

function grow() { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 110) + "px"; }

$("#composer").addEventListener("submit", (e) => { e.preventDefault(); speak(); });
input.addEventListener("input", () => {
  grow();
  $("#composer").toggleAttribute("data-typing", !!input.value.trim());
  if (state === "idle") orb.dataset.state = input.value ? "listening" : "idle";
});
input.addEventListener("blur", () => { if (state === "idle") orb.dataset.state = "idle"; });
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); speak(); }
  if (e.key === "Escape") {
    if (zoom.current && !input.value) { zoom.close(); return; }
    if (input.value) { input.value = ""; grow(); orb.dataset.state = state; }
    else if (state === "working") send({ type: "stop" });
  }
});

function speak() {
  const text = input.value.trim();
  if (!text || ws?.readyState !== 1) return;
  send({ type: "say", text, about: zoom.current?.about });
  say(text, "you");
  input.value = ""; grow(); $("#composer").removeAttribute("data-typing");
  presence("working", state === "working" ? since : Date.now());
}

// History scrubbing (Alt+← / Alt+→)
let past = false;
function scrubbed(msg) {
  past = !msg.live;
  stage.toggleAttribute("data-past", past);
  if (past) say(`Looking back · ${msg.index + 1} of ${msg.total} · ${hm(msg.at)} · Alt → to return`, "info-hold");
  else if (caption.dataset.kind === "info-hold") fadeCaption(0);
}

// Inner voice (Alt+T)
let thoughtsOn = new URLSearchParams(location.search).has("thoughts") || localStorage.getItem("monad.thoughts") === "1";
let thoughtTimer;
function thought(text) {
  if (!thoughtsOn) return;
  thoughtEl.textContent = text.replace(/\*\*|__|`/g, "");
  thoughtEl.hidden = false;
  thoughtEl.removeAttribute("data-fading");
  clearTimeout(thoughtTimer);
  thoughtTimer = setTimeout(() => thoughtEl.setAttribute("data-fading", ""), 12000);
}

addEventListener("keydown", (e) => {
  if (e.altKey && e.code === "KeyT") {
    e.preventDefault();
    thoughtsOn = !thoughtsOn;
    localStorage.setItem("monad.thoughts", thoughtsOn ? "1" : "0");
    if (!thoughtsOn) thoughtEl.hidden = true;
    say(thoughtsOn ? "Showing Monad's inner voice · Alt T to hide" : "Inner voice hidden", "info");
    return;
  }
  if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !input.value) {
    e.preventDefault();
    return send({ type: "scrub", step: e.key === "ArrowLeft" ? -1 : 1 });
  }
  if (e.key === "Escape" && past) return send({ type: "scrub", step: 1e9 });
  if (e.key === "Escape" && zoom.current && document.activeElement !== input) { zoom.close(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
  const t = document.activeElement;
  if (t === input || t?.matches?.("input, textarea, select, [contenteditable]")) return;
  input.focus();
});

// ---------------------------------------------------------------- SDK
//   monad.send("pick", { id: 3 })                 wakes the agent now
//   monad.send("seen", { id: 3 }, "later")        quiet context for the next turn
//   monad.on("change" | "view" | "state", fn)     subscribe (change fires with "/ui/foo.json")
//   monad.state, monad.version, monad.file
const listeners = { change: new Set(), view: new Set(), state: new Set() };
const fire = (kind, value) => { for (const fn of listeners[kind]) try { fn(value); } catch (e) { problems.push(`error in monad.on("${kind}"): ${e.message}`); } };
window.monad = Object.freeze({
  send(action, values = {}, deliver = "now") {
    send({ type: "event", action: String(action), values, deliver: deliver === "later" ? "later" : "now", v: version });
    if (deliver !== "later") presence("working");
  },
  on(kind, fn) { listeners[kind]?.add(fn); return () => listeners[kind]?.delete(fn); },
  get state() { return state; },
  get version() { return version; },
  get file() { return activeFile; },
});

// Voice: the microphone, the speakers and the light around them (page/voice.js); the host does the rest.
const voice = createVoice({
  button: $("#mic"),
  hint,
  send: (m) => ws?.readyState === 1 && (ws.send(m instanceof ArrayBuffer ? m : JSON.stringify({ type: "voice", ...m })), true),
  caption: say,
});

connect();
input.focus();
