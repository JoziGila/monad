// <m-chart type="bars"><table>...</table></m-chart>
// A quiet chart with labels on the data, drawn from the table you'd write anyway: the first column
// is the labels, each numeric column a series (its header is the name), the first one the story.
// The table stays inside, one tap away (the corner "Table" switch), and stays the data: change a
// cell and the chart moves. Or JSON inside the tag, or `el.value` from a script: an array of
// numbers, of {label, value}, or {labels, series: [{name, values}]}. New data tweens to new values.
// type: line (default, change over time), area, bar (columns), bars (a ranking: horizontal,
//   sorted, labels on the left; sort="none" keeps your order), spark (a tiny inline trend).
// format: percent, currency:EUR, compact, fixed:1 (fixed:0 for whole numbers).
// highlight: the label (or index) that gets the highlight colour; note: words on that mark.
// target="25" target-label="Bar to beat": a dashed line at a limit or goal, named on the chart.
// It fills its box: give it a height (style="height: 12rem") or put it in a .fill container.
// Hover shows values locally; it never wakes the agent.

const NS = "http://www.w3.org/2000/svg";
const format = (n, spec = "") => {
  const [kind, arg] = spec.split(":");
  const opts =
    kind === "percent" ? { style: "percent", maximumFractionDigits: Number(arg ?? 0) } :
    kind === "currency" ? { style: "currency", currency: arg || "USD", maximumFractionDigits: 0 } :
    kind === "compact" ? { notation: "compact", maximumFractionDigits: 1 } :
    kind === "fixed" ? { minimumFractionDigits: Number(arg ?? 1), maximumFractionDigits: Number(arg ?? 1) } :
    { notation: Math.abs(n) >= 1e5 ? "compact" : "standard", maximumFractionDigits: Math.abs(n) < 10 && !Number.isInteger(n) ? 2 : 1 };
  return new Intl.NumberFormat(undefined, opts).format(n);
};

const num = (s) => { const t = String(s).replace(/[^\d.,\-−]/g, "").replace("−", "-").replace(/,(?=\d{3}\b)/g, ""); return t && !isNaN(+t) ? +t : null; };
function fromTable(table) {
  const cell = (c) => (c?.textContent || "").trim().replace(/\s+/g, " ");
  const head = [...(table.tHead?.rows[0]?.cells ?? [])].map(cell);
  const rows = [...(table.tBodies[0]?.rows ?? [])].filter((r) => !r.hidden);
  if (!rows.length) return null;
  const width = Math.max(...rows.map((r) => r.cells.length));
  const series = [];
  for (let c = 1; c < width; c++) {
    const values = rows.map((r) => num(cell(r.cells[c])));
    if (values.some((v) => v !== null)) series.push({ name: head[c] || "", values: values.map((v) => v ?? 0) });
  }
  return series.length ? { labels: rows.map((r) => cell(r.cells[0])), series } : null;
}

function normalise(raw) {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    if (raw.every((x) => typeof x === "number")) return { labels: raw.map((_, i) => String(i + 1)), series: [{ name: "", values: raw }] };
    return { labels: raw.map((d) => String(d.label ?? "")), series: [{ name: "", values: raw.map((d) => +(d.value ?? 0)) }] };
  }
  if (raw.series) {
    const n = Math.max(...raw.series.map((s) => s.values.length));
    return { labels: (raw.labels || Array.from({ length: n }, (_, i) => i + 1)).map(String), series: raw.series.map((s) => ({ name: s.name || "", values: s.values.map(Number) })) };
  }
  return null;
}

// monotone cubic interpolation, so lines never overshoot the data
function curve(pts) {
  if (pts.length < 3) return pts.map((p, i) => `${i ? "L" : "M"}${p[0]},${p[1]}`).join("");
  const n = pts.length, d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((pts[i + 1][1] - pts[i][1]) / (pts[i + 1][0] - pts[i][0] || 1));
  m.push(d[0]);
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  let s = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = (pts[i + 1][0] - pts[i][0]) / 3;
    s += `C${pts[i][0] + h},${pts[i][1] + m[i] * h} ${pts[i + 1][0] - h},${pts[i + 1][1] - m[i + 1] * h} ${pts[i + 1][0]},${pts[i + 1][1]}`;
  }
  return s;
}

const el = (tag, attrs = {}, text) => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
};

customElements.define("m-chart", class extends HTMLElement {
  static observedAttributes = ["type", "format", "highlight", "note", "target", "target-label", "sort"];
  connectedCallback() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: block; position: relative; min-height: 6rem; height: 100%; min-width: 0; font-variant-numeric: tabular-nums; }
        :host([type="spark"]) { min-height: 2rem; height: 2.5rem; }
        svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
        text { font-family: var(--font-sans); font-size: 13px; fill: var(--muted-foreground); }
        .end { font-size: 13.5px; font-weight: 560; fill: var(--foreground); }
        .label { fill: var(--foreground); }
        .target { stroke: var(--muted-foreground); stroke-width: 1.25; stroke-dasharray: 4 4; }
        .note { font-size: 13px; fill: var(--highlight, var(--foreground)); font-weight: 560; }
        .note, .end, .target-label { paint-order: stroke; stroke: var(--background); stroke-width: 4px; stroke-linejoin: round; }
        slot { display: none; }
        :host([data-view="table"]) svg { display: none; }
        :host([data-view="table"]) slot { display: block; overflow: auto; height: 100%; }
        .switch { position: absolute; top: 0; right: 0; z-index: 1; font: 500 12px var(--font-sans); color: var(--muted-foreground);
          background: var(--background); border: 1px solid var(--border); border-radius: 6px; padding: 2px 8px; cursor: pointer; opacity: 0; transition: opacity .15s; }
        :host(:hover) .switch, .switch:focus-visible, :host([data-view="table"]) .switch { opacity: 1; }
        .grid { stroke: var(--border); stroke-width: 1; }
        .line { fill: none; stroke-width: 2.25; stroke-linecap: round; stroke-linejoin: round; }
        .draw { stroke-dasharray: 1; stroke-dashoffset: 1; animation: draw 1.1s var(--ease-out) forwards; }
        .fade { opacity: 0; animation: fade .9s var(--ease-out) .25s forwards; }
        .hover { opacity: 0; transition: opacity .15s; pointer-events: none; }
        :host(:hover) .hover.on { opacity: 1; }
        @keyframes draw { to { stroke-dashoffset: 0; } }
        @keyframes fade { to { opacity: 1; } }
      </style><button class="switch" part="switch" type="button" hidden>Table</button><svg></svg><slot></slot>`;
      this.svg = this.shadowRoot.querySelector("svg");
      this.switch = this.shadowRoot.querySelector(".switch");
      this.switch.onclick = (e) => {
        e.stopPropagation();
        const table = this.dataset.view !== "table";
        if (table) this.dataset.view = "table"; else delete this.dataset.view;
        this.switch.textContent = table ? "Chart" : "Table";
      };
      this.ro = new ResizeObserver(() => this.draw(this.shown, false));
      this.mo = new MutationObserver(() => { if (!this.bound) this.update(this.parse()); });
      this.addEventListener("pointermove", (e) => this.hover(e));
      this.addEventListener("pointerleave", () => this.svg.querySelectorAll(".hover").forEach((h) => h.classList.remove("on")));
    }
    this.ro.observe(this);
    this.mo.observe(this, { childList: true, characterData: true, subtree: true });
    this.update(this.parse(), !this.shown);
  }
  disconnectedCallback() {
    this.ro?.disconnect();
    this.mo?.disconnect();
    cancelAnimationFrame(this.raf);
  }
  attributeChangedCallback() { if (this.svg) this.draw(this.shown, false); }
  set value(v) { v = typeof v === "string" ? JSON.parse(v) : v; this.bound = true; if (this.svg) this.update(normalise(v)); else this.pending = v; }
  get value() { return this.shown; }
  parse() {
    if (this.pending !== undefined) { const p = this.pending; this.pending = undefined; this.bound = true; return normalise(p); }
    const table = this.querySelector("table");
    this.switch.hidden = !table;
    if (table) return fromTable(table);
    try { return normalise(JSON.parse(this.textContent.trim() || "null")); }
    catch { reportError(new Error("<m-chart> content is not JSON")); return null; }
  }

  update(next, first = false) {
    if (!next) return;
    const prev = this.shown;
    const same = prev && prev.series.length === next.series.length && prev.series.every((s, i) => s.values.length === next.series[i].values.length);
    if (!same || first || matchMedia("(prefers-reduced-motion: reduce)").matches) { this.shown = next; this.draw(next, !same || first); return; }
    cancelAnimationFrame(this.raf);
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 750), e = 1 - (1 - k) ** 3;
      this.shown = { labels: next.labels, series: next.series.map((s, i) => ({ name: s.name, values: s.values.map((v, j) => prev.series[i].values[j] + (v - prev.series[i].values[j]) * e) })) };
      this.draw(this.shown, false);
      if (k < 1) this.raf = requestAnimationFrame(step); else this.shown = next;
    };
    this.raf = requestAnimationFrame(step);
  }

  draw(d, animate) {
    if (!d?.series[0]?.values.length || !this.svg) return;   // no data, nothing to draw
    animate &&= !matchMedia("(prefers-reduced-motion: reduce)").matches;   // bars animate from script, which no CSS rule stops
    const W = this.clientWidth, H = this.clientHeight;
    if (!W || !H) return;
    const type = this.getAttribute("type") || "line", f = this.getAttribute("format") || "";
    if (type === "bars") return this.bars(d, animate, W, H, f);
    const spark = type === "spark", bar = type === "bar";
    const all = d.series.flatMap((s) => s.values);
    let lo = Math.min(...all), hi = Math.max(...all);
    if (bar || (lo >= 0 && lo < hi * 0.25)) lo = Math.min(0, lo);
    if (bar) hi = Math.max(0, hi);   // columns stand on zero, below it too
    if (hi === lo) { hi += 1; lo -= bar ? 0 : 1; }
    const span = hi - lo;
    if (!bar) { hi += span * 0.08; if (lo !== 0) lo -= span * 0.08; }
    const endLabel = (s) => `${s.name ? s.name + "  " : ""}${format(s.values.at(-1), f)}`;
    const right = spark || bar ? 4 : Math.min(W * 0.3, Math.max(...d.series.map((s) => endLabel(s).length)) * 7.2 + 14);
    const top = spark ? 3 : this.switch.hidden ? 18 : 30, bottom = spark ? 3 : 24, left = 2;   // room for the Table switch
    const n = d.labels.length, iw = W - left - right, ih = H - top - bottom;
    const x = (i) => left + (bar ? (i + 0.5) * (iw / n) : n === 1 ? iw / 2 : (i * iw) / (n - 1));
    const y = (v) => top + ih - ((v - lo) / (hi - lo)) * ih;
    this.geom = { x, n, W };   // what hover needs

    const svg = this.svg;
    svg.replaceChildren();
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    const hl = this.getAttribute("highlight");

    if (!spark) {
      svg.append(el("line", { class: "grid", x1: left, x2: W - right, y1: y(lo), y2: y(lo) }));
      const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 64))));
      d.labels.forEach((l, i) => {
        if (i % every && i !== n - 1) return;
        if (!bar && i !== n - 1 && n - 1 - i < every) return;
        const anchor = bar ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle";
        svg.append(el("text", { x: x(i), y: H - 6, "text-anchor": anchor }, l));
      });
    }

    if (bar) {
      const bw = Math.max(2, Math.min(48, (iw / n) * 0.62));
      const easing = this.easing;
      d.series[0].values.forEach((v, i) => {
        const on = hl !== null && (hl === String(i) || hl === d.labels[i]);
        const y0 = y(Math.max(0, lo)), y1 = y(v);
        const r = el("rect", { x: x(i) - bw / 2, y: Math.min(y0, y1), width: bw, height: Math.max(1, Math.abs(y0 - y1)), rx: Math.min(6, bw / 3), fill: on ? "var(--highlight, var(--primary))" : "var(--chart-1)", opacity: on || hl === null ? 1 : 0.55 });
        if (animate) r.animate([{ transform: `translateY(${ih}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 700, delay: i * 35, easing, fill: "backwards" });
        svg.append(r);
        const note = on && this.getAttribute("note");   // the note rides on its bar's value, so it never lands on a neighbour
        if (note || (n <= 16 && iw / n > 30)) svg.append(el("text", { x: x(i), y: Math.min(y0, y1) - 6, "text-anchor": !note ? "middle" : i > n * 0.7 ? "end" : i < n * 0.3 ? "start" : "middle", class: on ? "end" : "" }, format(v, f) + (note ? `  ${note}` : "")));
      });
    } else {
      d.series.forEach((s, si) => {
        const color = `var(--chart-${Math.min(5, si + 1)})`;
        const pts = s.values.map((v, i) => [x(i), y(v)]);
        const path = curve(pts);
        if ((type === "area" || spark) && si === 0) {
          const id = `g${Math.random().toString(36).slice(2, 8)}`;
          const g = el("linearGradient", { id, x1: 0, x2: 0, y1: 0, y2: 1 });
          g.append(el("stop", { offset: 0, "stop-color": color, "stop-opacity": spark ? 0.18 : 0.28 }), el("stop", { offset: 1, "stop-color": color, "stop-opacity": 0 }));
          svg.append(g, el("path", { d: `${path}L${pts.at(-1)[0]},${top + ih}L${pts[0][0]},${top + ih}Z`, fill: `url(#${id})`, class: animate ? "fade" : "" }));
        }
        svg.append(el("path", { d: path, class: `line${animate ? " draw" : ""}`, stroke: color, pathLength: 1, opacity: si === 0 ? 1 : 0.8 }));
        const last = pts.at(-1);
        svg.append(el("circle", { cx: last[0], cy: last[1], r: spark ? 2.5 : 3.5, fill: color, class: animate ? "fade" : "" }));
        if (!spark) svg.append(el("text", { x: last[0] + 10, y: last[1] + 4, class: `end${animate ? " fade" : ""}`, fill: si ? "var(--muted-foreground)" : undefined }, endLabel(s)));
      });
    }

    const target = this.target;
    if (!spark && target !== null && target >= lo && target <= hi) {
      svg.append(el("line", { class: "target", x1: left, x2: W - right, y1: y(target), y2: y(target) }));
      svg.append(el("text", { class: "target-label", x: W - right, y: y(target) - 6, "text-anchor": "end" }, this.getAttribute("target-label") || format(target, f)));
    }
    const note = this.getAttribute("note");
    if (!spark && !bar && note && hl !== null) {
      const i = d.labels.findIndex((l, k) => hl === l || hl === String(k));
      if (i >= 0) {
        const vy = y(d.series[0].values[i]);
        svg.append(el("text", { class: "note", x: x(i), y: Math.max(14, vy - 12), "text-anchor": i > n * 0.7 ? "end" : i < n * 0.3 ? "start" : "middle" }, note));
      }
    }

    if (!spark) {
      this.rule = el("line", { class: "hover grid", y1: top, y2: top + ih });
      this.tip = el("text", { class: "hover end", y: top - 6, "text-anchor": "middle" });
      svg.append(this.rule, this.tip);
    }
  }

  // A ranking: one bar per label on a shared scale from zero, longest first, values at the bar ends.
  get easing() { return getComputedStyle(this).getPropertyValue("--ease-out").trim() || "ease"; }   // theme.css's curve
  get target() { return this.hasAttribute("target") ? num(this.getAttribute("target")) : null; }

  bars(d, animate, W, H, f) {
    const svg = this.svg, hl = this.getAttribute("highlight"), note = this.getAttribute("note");
    const target = this.target;
    let items = d.labels.map((label, i) => ({ label, v: d.series[0].values[i], i }));
    if (this.getAttribute("sort") !== "none") items.sort((a, b) => b.v - a.v);
    svg.replaceChildren();
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    this.geom = null;
    const n = items.length, gap = 0.32, top = target !== null || !this.switch.hidden ? 24 : 2;
    const band = (H - top) / Math.max(1, n), bh = Math.max(4, Math.min(28, band * (1 - gap)));
    const labelW = Math.min(W * 0.42, Math.max(...items.map((it) => it.label.length)) * 7.4 + 12);
    const valueW = Math.max(...items.map((it) => format(it.v, f).length)) * 8 + 12;
    const lo = Math.min(0, ...items.map((it) => it.v)), hi = Math.max(target ?? -Infinity, ...items.map((it) => it.v), lo + 1);
    const x = (v) => labelW + ((v - lo) / (hi - lo)) * (W - labelW - valueW);
    const easing = this.easing;
    items.forEach((it, k) => {
      const on = hl !== null && (hl === String(it.i) || hl === it.label);
      const yc = top + band * (k + 0.5);
      svg.append(el("text", { x: labelW - 10, y: yc + 4.5, "text-anchor": "end", class: on ? "end" : "label" }, it.label));
      const r = el("rect", { x: x(Math.min(0, it.v)), y: yc - bh / 2, width: Math.max(1, Math.abs(x(it.v) - x(0))), height: bh, rx: Math.min(4, bh / 3),
        fill: on ? "var(--highlight, var(--primary))" : "var(--chart-1)", opacity: on || hl === null ? 1 : 0.5 });
      if (animate) r.animate([{ transform: "scaleX(0)" }, { transform: "none" }], { duration: 700, delay: k * 30, easing, fill: "backwards" }), r.style.transformOrigin = `${x(0)}px 0`;
      svg.append(r, el("text", { x: x(Math.max(0, it.v)) + 8, y: yc + 4.5, class: on ? "end" : "" }, format(it.v, f) + (on && note ? `  ${note}` : "")));
    });
    if (target !== null) {
      svg.append(el("line", { class: "target", x1: x(target), x2: x(target), y1: top - 4, y2: H }));
      svg.append(el("text", { x: x(target), y: 13, "text-anchor": "middle" }, this.getAttribute("target-label") || format(target, f)));
    }
  }

  hover(e) {
    if (!this.geom || !this.rule || !this.shown) return;
    const { x, n } = this.geom, r = this.getBoundingClientRect(), px = e.clientX - r.left;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    const f = this.getAttribute("format") || "";
    this.rule.setAttribute("x1", x(best)); this.rule.setAttribute("x2", x(best));
    this.tip.setAttribute("x", Math.min(Math.max(x(best), 40), this.geom.W - 40));
    this.tip.textContent = `${this.shown.labels[best]}  ${this.shown.series.map((s) => format(s.values[best], f)).join(" · ")}`;
    this.rule.classList.add("on"); this.tip.classList.add("on");
  }
});
