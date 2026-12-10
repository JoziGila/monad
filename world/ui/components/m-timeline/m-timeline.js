// <m-timeline><div data-time="07:40">Leave home</div><div data-time="09:15" data-state="now">Board</div></m-timeline>
// A day or a plan, top to bottom. data-state="now" marks the present; past items quiet down.
const css = `
m-timeline { display: grid; grid-template-columns: max-content 1.6em minmax(0, 1fr); font-size: 1rem; min-width: 0; }
m-timeline > * { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; align-items: start; }
m-timeline > *::before { content: attr(data-time); grid-column: 1; grid-row: 1; color: var(--muted-foreground); font-variant-numeric: tabular-nums; text-align: right; padding: .5em 0; white-space: nowrap; }
m-timeline > *::after {
  content: ""; grid-column: 2; grid-row: 1; align-self: stretch; justify-self: center; width: .8em;
  --dot: color-mix(in oklab, var(--muted-foreground) 60%, transparent);
  background:
    radial-gradient(circle at 50% calc(.5em + .72em), var(--dot) .2em, transparent .24em) no-repeat,
    linear-gradient(var(--border), var(--border)) no-repeat 50% calc(.5em + 1.1em) / 1px 100%;
}
m-timeline > :last-child::after { background: radial-gradient(circle at 50% calc(.5em + .72em), var(--dot) .2em, transparent .24em) no-repeat; }
m-timeline > * > .m-tl { grid-column: 3; grid-row: 1; padding: .5em 0; min-width: 0; }
m-timeline > [data-state="past"] { opacity: .5; }
m-timeline > [data-state="now"] .m-tl { font-weight: 560; color: var(--foreground); }
m-timeline > [data-state="now"]::before { color: var(--primary); }
m-timeline > [data-state="now"]::after { --dot: var(--primary); filter: drop-shadow(0 0 4px color-mix(in oklab, var(--primary) 70%, transparent)); }
m-timeline small { display: block; font-size: 0.875rem; }
`;
if (!document.getElementById("m-timeline-css")) document.head.append(Object.assign(document.createElement("style"), { id: "m-timeline-css", textContent: css }));

customElements.define("m-timeline", class extends HTMLElement {
  connectedCallback() { this.wrap(); this.mo = new MutationObserver(() => this.wrap()); this.mo.observe(this, { childList: true, subtree: true, characterData: true }); }
  disconnectedCallback() { this.mo?.disconnect(); }
  // each item's content goes into one cell, so the grid can place it beside the time
  wrap() {
    this.mo?.disconnect();
    for (const c of this.children) {
      if (c.childNodes.length === 1 && c.firstElementChild?.classList.contains("m-tl")) continue;
      const s = c.querySelector(":scope > .m-tl") || document.createElement("span");
      s.className = "m-tl";
      for (const n of [...c.childNodes]) if (n !== s) s.append(n);
      c.append(s);
    }
    this.mo?.observe(this, { childList: true, subtree: true, characterData: true });
  }
});
