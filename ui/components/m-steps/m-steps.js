// <m-steps current="2"><span>Search</span><span>Pick</span><span>Pay</span></m-steps>
// Where they are in a multi-step task. One step at a time.
const css = `
m-steps { display: flex; align-items: center; gap: 0.75rem; counter-reset: m-step; font-size: 0.875rem; flex-wrap: wrap; }
m-steps > * { counter-increment: m-step; display: inline-flex; align-items: center; gap: 0.5rem; color: var(--muted-foreground); white-space: nowrap; }
m-steps > *::before { content: counter(m-step); display: inline-grid; place-items: center; width: 1.6em; height: 1.6em; border-radius: 50%; border: 1px solid var(--border); font-size: .8em; font-variant-numeric: tabular-nums; transition: all var(--dur-2) var(--ease-out); }
m-steps > :not(:last-child)::after { content: ""; width: 2.5em; height: 1px; background: var(--border); margin-left: 0.25rem; }
m-steps > [data-state="done"]::before { content: "✓"; background: var(--muted); color: var(--foreground); }
m-steps > [data-state="done"] { color: var(--foreground); }
m-steps > [data-state="current"] { color: var(--foreground); font-weight: 560; }
m-steps > [data-state="current"]::before { background: var(--primary); color: var(--primary-foreground); border-color: transparent; box-shadow: 0 0 0 4px color-mix(in oklab, var(--primary) 20%, transparent); }
`;
if (!document.getElementById("m-steps-css")) document.head.append(Object.assign(document.createElement("style"), { id: "m-steps-css", textContent: css }));

customElements.define("m-steps", class extends HTMLElement {
  static observedAttributes = ["current"];
  connectedCallback() {
    this.paint();
    this.mo = new MutationObserver(() => this.paint());
    this.mo.observe(this, { childList: true });
  }
  disconnectedCallback() { this.mo?.disconnect(); }
  attributeChangedCallback() { this.paint(); }
  paint() {
    const cur = Number(this.getAttribute("current") || 1);
    [...this.children].forEach((c, i) => {
      const s = i + 1 < cur ? "done" : i + 1 === cur ? "current" : "todo";
      if (c.dataset.state !== s) c.dataset.state = s;
    });
  }
});
