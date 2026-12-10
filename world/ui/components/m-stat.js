// <m-stat label="Revenue" value="48200" format="currency:EUR" delta="+12%" hint="vs last month"></m-stat>
// A number that matters, with its label on it. Bind it: data-bind="/revenue" (the value tweens).
const fmt = (n, f = "") => {
  const [k, a] = f.split(":");
  const o = k === "percent" ? { style: "percent", maximumFractionDigits: +(a ?? 0) }
    : k === "currency" ? { style: "currency", currency: a || "USD", maximumFractionDigits: 0 }
    : k === "compact" ? { notation: "compact", maximumFractionDigits: 1 }
    : k === "fixed" ? { minimumFractionDigits: +(a ?? 1), maximumFractionDigits: +(a ?? 1) }
    : { maximumFractionDigits: Number.isInteger(n) ? 0 : 2 };
  return new Intl.NumberFormat(undefined, o).format(n);
};

customElements.define("m-stat", class extends HTMLElement {
  static observedAttributes = ["label", "value", "unit", "delta", "hint", "format", "good", "size"];
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: flex; flex-direction: column; gap: .3em; min-width: 0; font-variant-numeric: tabular-nums; }
        .l { font-size: 0.75rem; font-weight: 560; letter-spacing: .09em; text-transform: uppercase; color: var(--muted-foreground); }
        .v { font-size: 2.25rem; font-weight: 560; letter-spacing: -0.035em; line-height: 1.05; white-space: nowrap; }
        :host([size="lg"]) .v { font-size: 3.25rem; }
        :host([size="xl"]) .v { font-size: 5rem; font-weight: 300; letter-spacing: -0.05em; }
        :host([size="sm"]) .v { font-size: 1.625rem; }
        :host(.focus) .v { color: var(--primary); }
        .u { font-size: .45em; font-weight: 500; color: var(--muted-foreground); margin-left: .25em; letter-spacing: 0; }
        .d { font-size: 0.875rem; color: var(--muted-foreground); display: flex; gap: .5em; align-items: baseline; }
        .d b { font-weight: 560; }
        .up { color: var(--positive); } .down { color: var(--destructive); }
        .d:empty { display: none; }
      </style>
      <div class="l"></div><div class="v"><span class="n"></span><span class="u"></span></div><div class="d"></div>`;
    this.render();
  }
  attributeChangedCallback(name, old, now) {
    if (name === "value" && this.shadowRoot && old !== null && !isNaN(+old) && !isNaN(+now)) return this.tween(+old, +now);
    this.render();
  }
  set value(v) { this.setAttribute("value", v); }
  get value() { return this.getAttribute("value"); }
  show(n) {
    const raw = this.getAttribute("value") ?? "";
    this.shadowRoot.querySelector(".n").textContent = raw !== "" && !isNaN(+raw) ? fmt(n ?? +raw, this.getAttribute("format") || "") : raw;
  }
  tween(from, to) {
    cancelAnimationFrame(this.raf);
    const t0 = performance.now(), whole = Number.isInteger(from) && Number.isInteger(to);
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 900), e = 1 - (1 - k) ** 3, v = from + (to - from) * e;
      this.show(k < 1 && whole ? Math.round(v) : k < 1 ? v : to);
      if (k < 1) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
  render() {
    const s = this.shadowRoot;
    if (!s) return;
    s.querySelector(".l").textContent = this.getAttribute("label") || "";
    s.querySelector(".u").textContent = this.getAttribute("unit") || "";
    this.show();
    const delta = this.getAttribute("delta"), hint = this.getAttribute("hint");
    const d = s.querySelector(".d");
    d.innerHTML = "";
    if (delta) {
      const up = !delta.trim().startsWith("-") && !delta.trim().startsWith("−");
      const good = (this.getAttribute("good") || "up") === "up" ? up : !up;
      const b = document.createElement("b");
      b.className = good ? "up" : "down";
      b.textContent = `${up ? "↑" : "↓"} ${delta.replace(/^[+\-−]/, "")}`;
      d.append(b);
    }
    if (hint) d.append(Object.assign(document.createElement("span"), { textContent: hint }));
  }
});
