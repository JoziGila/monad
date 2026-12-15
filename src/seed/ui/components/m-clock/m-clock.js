// <m-clock></m-clock>  The time, large and quiet, with the date beneath. Ticks on its own.
// zone="Asia/Tokyo" (default: theirs), label="Tokyo" (before the date), seconds, size="sm" (compact).
customElements.define("m-clock", class extends HTMLElement {
  static observedAttributes = ["zone", "seconds", "label"];   // size is styled by :host([size]) alone
  connectedCallback() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" }).innerHTML = `
        <style>
          :host { display: grid; gap: .35em; justify-items: start; font-variant-numeric: tabular-nums; }
          .t { font-size: 5rem; font-weight: 250; letter-spacing: -0.045em; line-height: .95; }
          :host([size="sm"]) .t { font-size: 2.25rem; font-weight: 400; letter-spacing: -0.03em; }
          .s { opacity: .4; font-size: .5em; letter-spacing: -0.02em; margin-left: .08em; }
          .d { color: var(--muted-foreground); font-size: 1.25rem; letter-spacing: -0.01em; }
          :host([size="sm"]) .d { font-size: 0.875rem; }
        </style>
        <div aria-live="off" style="display: contents"><div class="t"></div><div class="d"></div></div>`;   // a tick is no news to a screen reader
    }
    this.tick();
    this.timer = setInterval(() => this.tick(), 1000);
  }
  disconnectedCallback() { clearInterval(this.timer); }
  attributeChangedCallback() { if (this.shadowRoot) this.tick(); }
  tick() {
    const zone = this.getAttribute("zone") || undefined, now = new Date();
    const parts = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: zone, hourCycle: "h23" }).formatToParts(now);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const sec = this.hasAttribute("seconds") ? `<span class="s">${get("second")}</span>` : "";
    const t = this.shadowRoot.querySelector(".t"), time = `${get("hour")}:${get("minute")}${sec}`;
    if (t.innerHTML !== time) t.innerHTML = time;
    const date = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: zone }).format(now);
    const label = this.getAttribute("label");
    this.shadowRoot.querySelector(".d").textContent = label ? `${label} · ${date}` : date;
  }
});
