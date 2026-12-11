// <m-empty>Nothing here yet.</m-empty>  A calm, centred placeholder.
customElements.define("m-empty", class extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: grid; place-items: center; height: 100%; text-align: center; }
        div { display: grid; gap: .6rem; justify-items: center; }
        i { width: .5rem; height: .5rem; border-radius: 50%; background: var(--muted-foreground); opacity: .35; }
        slot { display: block; color: var(--muted-foreground); font-size: 1.25rem; letter-spacing: -0.01em; }
      </style>
      <div><i></i><slot></slot></div>`;
  }
});
