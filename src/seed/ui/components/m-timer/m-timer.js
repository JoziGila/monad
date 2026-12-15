// <m-timer id="tea" seconds="300" label="Tea"></m-timer>, or until="2026-12-10T21:00:00Z" (ISO).
// Counts down by itself with a ring; keep the same id and value so a redraw doesn't restart it.
// With data-action, it taps itself when it reaches zero. Size with style="--size: 8rem".
customElements.define("m-timer", class extends HTMLElement {
  static observedAttributes = ["seconds", "until", "label"];
  connectedCallback() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" }).innerHTML = `
        <style>
          :host { display: inline-grid; place-items: center; position: relative; width: var(--size, 12rem); aspect-ratio: 1; font-variant-numeric: tabular-nums; }
          svg { position: absolute; inset: 0; width: 100%; height: 100%; transform: rotate(-90deg); }
          circle { fill: none; stroke-width: 3; }
          .track { stroke: var(--muted); }
          .arc { stroke: var(--primary); stroke-linecap: round; transition: stroke-dashoffset 1s linear; }
          .c { display: grid; justify-items: center; gap: .2em; }
          .t { font-size: calc(var(--size, 12rem) / 4.2); font-weight: 300; letter-spacing: -0.04em; line-height: 1; }
          .l { font-size: 0.875rem; color: var(--muted-foreground); }
          :host([data-done]) .t { color: var(--primary); animation: pulse 1.6s ease-in-out infinite; }
          @keyframes pulse { 50% { opacity: .45; } }
          @media (prefers-reduced-motion: reduce) { :host([data-done]) .t { animation: none; } }
        </style>
        <svg viewBox="0 0 100 100"><circle class="track" cx="50" cy="50" r="47"/><circle class="arc" cx="50" cy="50" r="47" pathLength="100" stroke-dasharray="100"/></svg>
        <div class="c"><div class="t"></div><div class="l"></div></div>`;
    }
    this.start();
  }
  disconnectedCallback() { clearInterval(this.iv); }
  attributeChangedCallback() { if (this.shadowRoot && this.isConnected) this.start(); }
  start() {
    clearInterval(this.iv);
    const until = this.getAttribute("until");
    const secs = Number(this.getAttribute("seconds") || 0);
    const key = until || `${secs}`;
    if (key !== this.key) { this.key = key; this.end = until ? Date.parse(until) : Date.now() + secs * 1000; this.total = Math.max(1, this.end - Date.now()); this.fired = this.end <= Date.now(); }   // already over when drawn: no tap on each load
    this.shadowRoot.querySelector(".l").textContent = this.getAttribute("label") || "";
    if (Number.isNaN(this.end)) { this.shadowRoot.querySelector(".t").textContent = "—"; return; }   // a time it can't read: no count, no tap
    this.tick();
    this.iv = setInterval(() => this.tick(), 250);
  }
  tick() {
    const left = Math.max(0, this.end - Date.now()), s = Math.ceil(left / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    this.shadowRoot.querySelector(".t").textContent = h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
    this.shadowRoot.querySelector(".arc").style.strokeDashoffset = String(100 - (left / this.total) * 100);
    if (left === 0) {
      this.setAttribute("data-done", "");
      clearInterval(this.iv);
      // an opened card's copy keeps time but never taps: the timer on the screen does, once
      if (!this.fired && this.dataset.action && !this.closest("#zoom")) { this.fired = true; this.click(); }
    } else this.removeAttribute("data-done");
  }
});
