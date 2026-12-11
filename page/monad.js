// Monad page runtime. Dumb on purpose: it morphs, binds, animates and emits.
// It never decides what to show. That is the agent's job.

import { Idiomorph } from "/vendor/idiomorph.js";
import { createVoice } from "/page/voice.js";

const $ = (s) => document.querySelector(s);
const stage = $("#stage"), zoomLayer = $("#zoom"), input = $("#input");
const orb = $("#orb"), caption = $("#caption"), statusEl = $("#status");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const ease = "cubic-bezier(0.22, 1, 0.36, 1)";

let ws, backoff = 400, version = 0, data = {}, state = "offline";
const problems = [];               // errors gathered between renders

// ---------------------------------------------------------------- wire

function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => { backoff = 400; send({ type: "hello", viewport: viewport() }); };
  ws.onmessage = (e) => receive(JSON.parse(e.data));
  ws.onclose = () => { presence("offline"); setTimeout(connect, backoff = Math.min(backoff * 2, 4000)); };
}
const send = (msg) => ws?.readyState === 1 && ws.send(JSON.stringify(msg));

function receive(msg) {
  switch (msg.type) {
    case "view": streams.delete(msg.stream); return inOrder(async () => { await prepaint(msg.html); render(msg.html, { v: msg.v, data: msg.data }); });
    case "stream": return streamed(msg);
    case "data": return inOrder(() => bind(msg.data));
    case "state": return presence(msg.state, msg.since, msg.wake);
    case "said": return say(msg.text, "you");
    case "notice": return say(msg.text, msg.level);
    case "css": return refreshCss();
    case "reload": return location.reload();
    case "scrubbed": return scrubbed(msg);
    case "thought": return thought(msg.text);
    case "step": return fire("step", { text: String(msg.text || ""), lane: msg.lane ? String(msg.lane) : "" });
    case "look": return look(msg.id);
    case "proof": return inOrder(() => proof(msg));
  }
}

// ---------------------------------------------------------------- render

// Views and data apply in the order they arrive, even when a view waits for its styles.
let chain = Promise.resolve();
const inOrder = (fn) => (chain = chain.then(fn).catch((e) => problems.push(`error: ${e.message}`)));

// Tailwind compiles classes when they appear in the document, a moment after. So a view with
// classes never seen before shows them first to the compiler, off screen, and morphs in only
// once the styles exist: no flash of unstyled screen.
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

// A present lands still: what didn't change doesn't move. What arrives fades up into place,
// pieces the agent named (ids) that shift glide there from where they were, what goes simply goes.
let live = "";                     // the last presented screen, to fall back to
function render(html, { v, data: d } = {}) {
  if (v >= 0) live = html;
  const before = measure();
  enter(morph(html, d));
  glide(before);
  delete stage.dataset.building;
  if (zoomed && !zoomed.src.isConnected) closeZoom(true);
  if (v !== -1 && past) scrubbed({ live: true });
  if (v === undefined) return;
  version = v;
  for (const el of stage.querySelectorAll("[aria-busy]")) el.removeAttribute("aria-busy");
  runScripts();
  fire("view", v);
  settle(v);
}

// While a present is still being written, it streams here. Each tick shows the longest stretch
// that is whole, cut where no text-bearing element is left open and every open box already holds
// something, so a heading or a sentence arrives complete and no empty frame ever shows. A part
// (at) is refilled in place. A whole screen builds from the top of a clean stage: the screen
// before lifts off into a fading layer out of flow. The present that lands settles it; one that never lands is taken back.
const streams = new Map();         // present call id -> { at, text, cut, queued }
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
    const added = morph(cut, null, { into, partial: true });
    if (into !== stage) into.removeAttribute("aria-busy");
    enter(added);
    glide(before);
  });
}
function clear(into) {
  if (into !== stage) return into.replaceChildren();
  stage.dataset.building = "";                // builds from the top; settles into balance when it lands
  document.getElementById("ghost")?.remove();
  if (reduced || !stage.hasChildNodes()) return stage.replaceChildren();
  const ghost = document.createElement("div");
  ghost.id = "ghost";
  ghost.className = stage.className;
  ghost.append(...stage.childNodes);         // the very nodes, so charts and canvases fade as they were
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
      continue;                      // an opening tag alone is never a place to cut
    } else if (name === "img") for (const o of open) o.filled = true;
    if (!atoms && open.every((o) => o.filled)) cut = i;   // and no box shows before something is in it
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
    if (fresh.has(n.parentElement) || !n.animate || RAW.has(n.localName) || !n.isConnected) continue;   // its parent carries it
    n.animate(FADE, { duration: 420, easing: ease });
    n.animate(RISE, { duration: 420, easing: ease, composite: "add" });   // on top of any transform of its own
  }
}
function measure() {
  const at = new Map();
  if (!reduced) for (const el of stage.querySelectorAll("[id]")) at.set(el, el.getBoundingClientRect());
  return at;
}
function glide(before) {
  const moved = new Map();          // element -> how far it jumped on screen
  for (const [el, a] of before) {
    if (!el.isConnected) continue;
    const b = el.getBoundingClientRect();
    let dx = a.left - b.left, dy = a.top - b.top;
    moved.set(el, [dx, dy]);
    for (let p = el.parentElement; p && p !== stage; p = p.parentElement) {
      const carried = moved.get(p);
      if (carried) { dx -= carried[0]; dy -= carried[1]; break; }    // its parent's glide carries the rest
    }
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) continue;
    el._glide?.cancel();
    el._glide = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 420, easing: ease, composite: "add" });
  }
}

// Models write Basecoat's variants the way shadcn and older Basecoat spelled them: class="btn
// btn-outline btn-sm", "btn-sm-ghost", "badge-secondary". This Basecoat reads data-variant and
// data-size, so those classes would silently render as the primary button; translate them.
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

// A morph changes only what the agent changed. Every node remembers its source (attributes,
// text) as last presented; where the new source says the same thing, whatever a script or a
// piece set there since stays. And the view's scripts arrive inert: runScripts decides when they run.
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

function morph(html, d, { into = stage, partial = false } = {}) {
  const added = [];
  Idiomorph.morph(into, prepare(html), {
    morphStyle: "innerHTML",
    ignoreActiveValue: !!document.activeElement?.matches?.("#stage :is(input, textarea, select, [contenteditable])"),
    restoreFocus: true,
    callbacks: {
      afterNodeAdded(n) { remember(n); if (n.nodeType === 1) added.push(n); },
      beforeNodeMorphed(from, to) {
        keepLive(from, to);
        // a bound value belongs to data.json, not to the view's placeholder text
        if (from.nodeType === 1 && from.hasAttribute("data-bind") && from.dataset.bind === to.dataset?.bind) {
          if (from.localName.includes("-")) { if (from.hasAttribute("value")) to.setAttribute("value", from.getAttribute("value")); }
          else to.textContent = from.textContent;
        }
        return true;
      },
      beforeAttributeUpdated: (name, _el, how) => !(how === "remove" && (name === "aria-busy" || name === "data-changed")),
    },
  });
  if (d) data = d;
  bind(data, { animate: false });
  const auto = !partial && added.flatMap((n) => [n, ...n.querySelectorAll("*")]).find((n) => n.hasAttribute?.("autofocus"));
  if (auto) requestAnimationFrame(() => auto.focus({ preventScroll: true }));
  autoload();
  return added;
}

// Scripts in the view run once, and again whenever their text changes. A classic script runs in
// a block of its own, so its const and let never collide with its last run (var and functions
// still reach the page, as in any script). It runs where it stands, then goes; the view keeps
// its inert copy.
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

function mark(el) {
  if (!el || el === stage || !stage.contains(el)) return;
  el.removeAttribute("data-changed"); void el.offsetWidth;
  el.setAttribute("data-changed", "");
  clearTimeout(el._mark);
  el._mark = setTimeout(() => el.removeAttribute("data-changed"), 2500);
}

// ---------------------------------------------------------------- data

const pointer = (obj, path) => path.split("/").slice(1)
  .reduce((o, k) => (o == null ? undefined : o[k.replace(/~1/g, "/").replace(/~0/g, "~")]), obj);

function bind(next, { animate = true } = {}) {
  const changed = next !== data;
  data = next ?? {};
  if (changed) fire("data", data);
  for (const el of stage.querySelectorAll("[data-bind]")) {
    const v = pointer(data, el.dataset.bind);
    if (v === undefined) continue;
    if (el.localName.includes("-")) { give(el, v); continue; }             // components take values
    if (el.matches("input, select, textarea")) { if (el !== document.activeElement) el.value = v; continue; }
    if (el.matches("progress, meter")) { el.value = v; continue; }
    if (typeof v === "number") { tween(el, v, animate); continue; }
    const text = String(v);
    if (el.textContent !== text) { el.textContent = text; if (animate) mark(el); }
  }
}

/** Hand a value to a component, waiting for it to load: a property set before then would hide its setter. */
function give(el, v) {
  if (customElements.get(el.localName)) { el.value = v; return; }
  el._pending = v;
  customElements.whenDefined(el.localName).then(() => { if ("_pending" in el) { const p = el._pending; delete el._pending; el.value = p; } });
}

function format(el, n) {
  const f = el.dataset.format || "";
  const [kind, arg] = f.split(":");
  const opts =
    kind === "percent" ? { style: "percent", maximumFractionDigits: Number(arg ?? 0) } :
    kind === "currency" ? { style: "currency", currency: arg || "USD", maximumFractionDigits: 0 } :
    kind === "compact" ? { notation: "compact", maximumFractionDigits: 1 } :
    kind === "fixed" ? { minimumFractionDigits: Number(arg ?? 1), maximumFractionDigits: Number(arg ?? 1) } :
    kind === "int" ? { maximumFractionDigits: 0 } :
    { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 };
  return new Intl.NumberFormat(undefined, opts).format(n);
}

function tween(el, to, animate) {
  const from = el._n;
  el._n = to;
  if (from === undefined || from === to || !animate || reduced) { el.textContent = format(el, to); return; }
  mark(el);
  const t0 = performance.now(), dur = 900, whole = Number.isInteger(from) && Number.isInteger(to);
  cancelAnimationFrame(el._raf);
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    const v = from + (to - from) * e;
    el.textContent = format(el, k < 1 && whole ? Math.round(v) : k < 1 ? v : to);
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}

// ---------------------------------------------------------------- components

const loading = new Set();
function autoload(root = stage) {
  for (const el of root.querySelectorAll("*")) {
    const tag = el.localName;
    if (!tag.startsWith("m-") || loading.has(tag) || customElements.get(tag)) continue;
    loading.add(tag);
    import(`/components/${tag}.js`).catch(() => {
      problems.push(`<${tag}> is not a component. See the skills list, or write screen/local/${tag}/${tag}.js.`);
      report();
    });
  }
}
const ready = () => Promise.all([...loading].map((t) => customElements.whenDefined(t).catch(() => {})));

function refreshCss() {
  for (const l of document.querySelectorAll("link[data-world]")) l.href = l.href.split("?")[0] + "?t=" + Date.now();
}

// ---------------------------------------------------------------- events

function emit(el, values, busy = el) {
  const label = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const deliver = el.dataset.deliver === "later" ? "later" : "now";
  send({ type: "event", action: el.dataset.action, target: el.dataset.target || el.id || undefined, label: label || undefined, values, deliver, v: version });
  if (deliver === "now") { busy?.setAttribute("aria-busy", "true"); if (!el.dataset.action.startsWith("monad.")) presence("working"); }
}

// data-* that only style or wire an element; the rest are the agent's own values
const PLUMBING = new Set(["action", "target", "deliver", "bind", "format", "variant", "size", "side", "align", "tooltip", "zoom", "changed", "entering", "state", "orientation"]);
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
      if (el.form?.matches("[data-action]") && el.type === "submit") return;   // the form will speak
      e.preventDefault();
      return emit(el, valuesOf(el));
    }
    if (e.target.closest("a, button, input, select, textarea, label, summary, details, m-table th")) return;
    const z = e.target.closest(ZOOMABLE);
    if (root === stage && z && stage.contains(z)) openZoom(z);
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

// ---------------------------------------------------------------- zoom
// One level of depth with no round trip: a card with a .detail (or data-zoom) opens large
// in place. The agent hears about it quietly, as context for the next thing you say.

const ZOOMABLE = "[data-zoom], :has(> .detail)";
let zoomed = null;

const titleOf = (el) => (el.querySelector("h1, h2, h3, h4, strong, [label]")?.getAttribute?.("label") || el.querySelector("h1, h2, h3, h4, strong")?.textContent || el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60);

function openZoom(src) {
  if (zoomed) closeZoom(true);
  const from = src.getBoundingClientRect();
  const clone = src.cloneNode(true);
  clone.removeAttribute("id");
  for (const a of ["data-changed", "style"]) clone.removeAttribute(a);
  clone.classList.add("zoomed");
  clone.style.position = "relative";
  const close = Object.assign(document.createElement("button"), { className: "m-close", textContent: "×", ariaLabel: "Close" });
  close.addEventListener("click", () => closeZoom());
  clone.prepend(close);
  zoomLayer.removeAttribute("data-closing");
  zoomLayer.replaceChildren(clone);
  zoomLayer.hidden = false;
  src.setAttribute("data-zoom-source", "");
  zoomed = { src, clone, about: { id: src.id || undefined, label: titleOf(src) } };
  if (!reduced) {
    clone.animate(morphFrames(from, clone.getBoundingClientRect(), clone), { duration: 440, easing: ease });
  }
  send({ type: "event", action: "zoom", target: zoomed.about.id, label: zoomed.about.label, values: {}, deliver: "later", v: version });
  input.placeholder = "Ask about this";
}

function closeZoom(instant = false) {
  if (!zoomed) return;
  const { src, clone } = zoomed;
  zoomed = null;
  const done = () => { zoomLayer.hidden = true; zoomLayer.replaceChildren(); src.removeAttribute("data-zoom-source"); };
  input.placeholder = state === "working" ? "Add to that, or press Esc to stop" : "Say something";
  if (instant || reduced || !src.isConnected) return done();
  zoomLayer.setAttribute("data-closing", "");
  clone.animate(morphFrames(src.getBoundingClientRect(), clone.getBoundingClientRect(), clone).reverse(), { duration: 300, easing: ease, fill: "forwards" }).finished.then(done);
}

/** Frames that grow a card from a small rect into the big one without stretching its text:
 *  one uniform scale (by width) and a clip that reveals the extra height. */
function morphFrames(small, big, el) {
  const k = small.width / big.width, radius = getComputedStyle(el).borderRadius;
  const hidden = Math.max(0, big.height - small.height / k);
  return [
    { transformOrigin: "top left", transform: `translate(${small.left - big.left}px, ${small.top - big.top}px) scale(${k})`, clipPath: `inset(0 0 ${hidden}px 0 round ${radius})`, opacity: 0.6 },
    { transformOrigin: "top left", transform: "none", clipPath: `inset(0 0 0 0 round ${radius})`, opacity: 1 },
  ];
}

zoomLayer.addEventListener("click", (e) => { if (e.target === zoomLayer) closeZoom(); });

// ---------------------------------------------------------------- self-report

function viewport() {
  const cs = getComputedStyle(stage), r = stage.getBoundingClientRect();
  return {
    width: Math.round(r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)),
    height: Math.round(r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)),
    window: [innerWidth, innerHeight],
    scheme: document.documentElement.classList.contains("dark") ? "dark" : "light",
  };
}

function describe(el) {
  let s = el.localName;
  if (el.id) s += `#${el.id}`;
  else if (el.classList.length) s += "." + [...el.classList].filter((c) => !c.startsWith("data-")).slice(0, 2).join(".");
  const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 32);
  return text ? `${s} "${text}${text.length === 32 ? "…" : ""}"` : s;
}

// A few pixels past the stage's padding only edge into the dock's margin; nothing is hidden. The
// unseen proof and the real page can differ by that much (late fonts, scripts), so it isn't a cut.
const SPILL = 6;
function overflow(root = stage) {
  const cs = getComputedStyle(root), r = root.getBoundingClientRect();
  const bottom = r.bottom - parseFloat(cs.paddingBottom) + 1, right = r.right - parseFloat(cs.paddingRight) + 1;
  const over = (el) => { const b = el.getBoundingClientRect(); return (b.width || b.height) && (b.bottom > bottom || b.right > right) ? b : null; };
  const clipped = (el) => { for (let p = el.parentElement; p && p !== root; p = p.parentElement) { const o = getComputedStyle(p); if (o.overflowY !== "visible" && p.scrollHeight > p.clientHeight + 1 && o.overflowY !== "hidden" || o.position === "fixed") return true; } return false; };
  const cut = [];
  let worstY = 0, worstX = 0;
  for (const el of root.querySelectorAll("*")) {
    const b = over(el);
    if (!b || getComputedStyle(el).position === "fixed" || clipped(el)) continue;
    worstY = Math.max(worstY, b.bottom - bottom); worstX = Math.max(worstX, b.right - right);
    if (!cut.some((c) => c.contains(el))) cut.push(el);
  }
  const found = [];
  if (cut.length && (worstY > SPILL || worstX > SPILL)) {
    const v = viewport(), parts = [];
    if (worstY > SPILL) parts.push(`${Math.round(worstY)}px too tall`);
    if (worstX > SPILL) parts.push(`${Math.round(worstX)}px too wide`);
    found.push(`cut off: the screen is ${parts.join(" and ")} for the ${v.width}×${v.height} stage (${cut.slice(0, 4).map(describe).join("; ")}).`);
  }
  // inside the stage too: a box that hides part of what it holds, by clipping or by scrolling.
  // Text truncated on purpose (ellipsis, line clamp) is a choice, not a cut.
  const hidden = [];
  for (const el of root.querySelectorAll("*")) {
    const o = getComputedStyle(el);
    if (o.overflowX === "visible" && o.overflowY === "visible") continue;
    if (o.textOverflow === "ellipsis" || (o.webkitLineClamp && o.webkitLineClamp !== "none")) continue;
    const dy = el.scrollHeight - el.clientHeight, dx = el.scrollWidth - el.clientWidth;
    if ((dy < 3 && dx < 3) || hidden.some((h) => h.contains(el))) continue;
    hidden.push(el);
    if (hidden.length <= 4) found.push(`cut off: ${describe(el)} hides ${dy >= 3 ? `${Math.round(dy)}px of what it holds` : `${Math.round(dx)}px of its width`}${/auto|scroll/.test(o.overflowY + o.overflowX) ? " behind a scrollbar" : ""}.`);
  }
  return found;
}

let settleTimer;
async function settle(v) {
  clearTimeout(settleTimer);
  // images too, so the report (and the agent's picture) shows them loaded or names them broken
  const images = [...stage.querySelectorAll("img")].map((i) => i.decode().catch(() => {}));
  await Promise.race([Promise.all([document.fonts.ready, ready(), ...images]), new Promise((r) => setTimeout(r, images.length ? 3000 : 800))]);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  settleTimer = setTimeout(() => report(v), reduced ? 0 : 60);
}
function report(v = version) {
  const found = [...new Set(problems.splice(0))];
  found.push(...overflow());
  for (const i of stage.querySelectorAll("img")) {
    if (i.complete && !i.naturalWidth) found.push(`image didn't load: ${i.getAttribute("src").slice(0, 120)}`);
  }
  send({ type: "render", v, problems: found, viewport: viewport() });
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
  } catch (e) { found = []; }
  layer.remove();
  send({ type: "answer", id, answer: found.map(String) });
}

// ---------------------------------------------------------------- look

// The agent's picture of the screen is drawn here, in the page the person is looking at, from
// what it shows right now: what scripts drew, live values, components' insides, canvases. Once
// the stage is still, the page is cloned into an image by the same browser that shows it.
let shooter;
async function look(id) {
  let data = null;
  try {
    shooter ??= import("/vendor/screenshot.js");
    const { domToJpeg } = await shooter;
    const moving = stage.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity);
    await Promise.race([Promise.all(moving.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]);
    data = await domToJpeg(document.body, {
      width: innerWidth, height: innerHeight, scale: 1, quality: 0.8,
      backgroundColor: getComputedStyle(document.body).backgroundColor,
      filter: (n) => n.id !== "dock" && n.id !== "thought",   // the screen, not the controls
    });
  } catch (e) { problems.push(`error: couldn't picture the screen (${e.message})`); }
  send({ type: "answer", id, answer: typeof data === "string" && data.startsWith("data:image/jpeg;base64,") ? data : null });
}

// the page they touched last is the one they're looking at
let touched = 0;
for (const kind of ["focus", "pointerdown", "keydown"]) addEventListener(kind, () => {
  if (Date.now() - touched < 300) return;
  touched = Date.now();
  send({ type: "active" });
}, { capture: true, passive: true });

addEventListener("error", (e) => { problems.push(`error: ${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})`); });
addEventListener("unhandledrejection", (e) => { problems.push(`error: ${e.reason?.message || e.reason}`); });

let resizeTimer;
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => send({ type: "viewport", viewport: viewport() }));
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { send({ type: "viewport", viewport: viewport() }); report(); }, 250);
});

// ---------------------------------------------------------------- dock

let since = 0, clock, captionTimer;

function presence(next, at, wake) {
  if (next !== state) queueMicrotask(() => fire("state", next));
  if (next === "working" && state !== "working") thoughtEl.hidden = true;   // a new run (words or a tap) makes the last thought stale
  state = next;
  if (next === "working") since = at || since || Date.now(); else since = 0;
  orb.dataset.state = next === "idle" && document.activeElement === input && input.value ? "listening" : next;
  $("#composer").toggleAttribute("data-working", next === "working");
  input.placeholder = next === "working" ? "Add to that, or press Esc to stop" : next === "offline" ? "Reconnecting…" : "Say something";
  clearInterval(clock);
  statusEl.removeAttribute("data-on"); statusEl.title = "";
  if (next === "working") clock = setInterval(tick, 1000);
  if (next === "idle") {
    if (wake?.at) {   // the agent will look again by itself; say when, quietly
      statusEl.textContent = `back ${hm(wake.at)}`;
      statusEl.setAttribute("data-on", "");
      statusEl.title = "Monad will check back by itself then";
    }
    for (const el of stage.querySelectorAll("[aria-busy]")) el.removeAttribute("aria-busy");
    if (caption.dataset.kind === "you") fadeCaption(2500);
  }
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
  if (kind === "voice") fadeCaption(4000);   // what the voice said, while it says it
}
// the agent's own line (<m-say>) takes the caption slot, so the echo of their words steps aside
document.addEventListener("monad:say", () => fadeCaption(0));
// 24-hour, like the clock on the screen
const hm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function fadeCaption(ms) {
  clearTimeout(captionTimer);
  captionTimer = setTimeout(() => caption.removeAttribute("data-on"), ms);
}

function grow() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 110) + "px";
}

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
    if (zoomed && !input.value) { closeZoom(); return; }
    if (input.value) { input.value = ""; grow(); orb.dataset.state = state; }
    else if (state === "working") send({ type: "stop" });
  }
});

function speak() {
  const text = input.value.trim();
  if (!text || ws?.readyState !== 1) return;
  send({ type: "say", text, about: zoomed?.about });
  say(text, "you");
  input.value = ""; grow(); $("#composer").removeAttribute("data-typing");
  presence("working", state === "working" ? since : Date.now());
}

// Looking back: Alt+← and Alt+→ walk through every version of the screen.
// Nothing changes on disk; the screen is a pure function of the log.
let past = false;
function scrubbed(msg) {
  past = !msg.live;
  stage.toggleAttribute("data-past", past);
  if (past) {
    const when = hm(msg.at);
    say(`Looking back · ${msg.index + 1} of ${msg.total} · ${when} · Alt → to return`, "info-hold");
  } else if (caption.dataset.kind === "info-hold") fadeCaption(0);
}

// The inner voice: the agent's plain text is private thought. Alt+T (or ?thoughts) shows the
// latest one faintly at the edge, for the curious; it never takes part in the screen.
const thoughtEl = $("#thought");
let thoughtsOn = new URLSearchParams(location.search).has("thoughts") || localStorage.getItem("monad.thoughts") === "1";
let thoughtTimer;
function thought(text) {
  if (!thoughtsOn) return;
  thoughtEl.textContent = text.replace(/\*\*|__|`/g, "");   // markdown marks read as noise in plain mono
  thoughtEl.hidden = false;
  thoughtEl.removeAttribute("data-fading");
  clearTimeout(thoughtTimer);
  thoughtTimer = setTimeout(() => thoughtEl.setAttribute("data-fading", ""), 12000);
}

// Typing anywhere talks to Monad, unless you are typing into the screen.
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
  if (e.key === "Escape" && zoomed && document.activeElement !== input) { closeZoom(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
  const t = document.activeElement;
  if (t === input || t?.matches?.("input, textarea, select, [contenteditable]")) return;
  input.focus();
});

// ---------------------------------------------------------------- SDK
// For the agent's own scripts: everything the attributes do, from JavaScript.
//   monad.send("pick", { id: 3 })              a tap: wakes the agent now
//   monad.send("seen", { id: 3 }, "later")     quiet context for the next thing they say
//   monad.data, monad.state, monad.version     read-only views of the live screen
//   monad.on("data" | "view" | "state", fn)    subscribe; returns an unsubscribe function
const listeners = { data: new Set(), view: new Set(), state: new Set(), step: new Set() };
const fire = (kind, value) => { for (const fn of listeners[kind]) try { fn(value); } catch (e) { problems.push(`error in monad.on("${kind}"): ${e.message}`); } };
window.monad = Object.freeze({
  send(action, values = {}, deliver = "now") {
    send({ type: "event", action: String(action), values, deliver: deliver === "later" ? "later" : "now", v: version });
    if (deliver !== "later") presence("working");
  },
  on(kind, fn) { listeners[kind]?.add(fn); return () => listeners[kind]?.delete(fn); },
  get data() { return structuredClone(data); },
  get state() { return state; },
  get version() { return version; },
});

// Voice: GPT-Live talks while Monad works (page/voice.js). Spoken words reach Monad like typed ones.
createVoice({
  button: $("#mic"),
  island: $("#voicebar"),
  ask(text) {
    if (ws?.readyState !== 1) return false;
    send({ type: "say", text, source: "voice" });
    say(text, "you");
    presence("working", state === "working" ? since : Date.now());
    return true;
  },
  stop: () => send({ type: "stop" }),
  stage: () => stage.innerText,
  line: () => stage.querySelector("m-say")?.textContent,
  note: (what, details) => send({ type: "voice", what, ...details }),
  caption: say,
  on: (kind, fn) => listeners[kind]?.add(fn),
});

connect();
input.focus();
