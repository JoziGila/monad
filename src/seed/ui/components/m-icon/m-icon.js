// <m-icon name="calendar"></m-icon>  A Lucide icon that takes the colour and size of its text.
const drawn = new Map();            // name -> Promise<svg text>, shared by every icon on the page
const glyph = (name) => {
  if (!drawn.has(name)) drawn.set(name, fetch(`/icons/${name}.svg`).then((r) => (r.ok ? r.text() : "")).catch(() => ""));
  return drawn.get(name);
};

customElements.define("m-icon", class extends HTMLElement {
  static observedAttributes = ["name", "label"];
  #internals = this.attachInternals();
  #name = null;
  constructor() {
    super();
    this.attachShadow({ mode: "open" }).innerHTML = `
      <style>
        :host { display: inline-block; flex: none; width: 1.15em; height: 1.15em; vertical-align: -0.2em; line-height: 0; }
        span, svg { display: block; width: 100%; height: 100%; overflow: visible; }
        g, path, circle, rect, line, polyline, polygon, ellipse { stroke-width: var(--icon-stroke, 1.75); }
      </style><span></span>`;
  }
  connectedCallback() { this.#draw(); }
  attributeChangedCallback() { if (this.isConnected) this.#draw(); }
  async #draw() {
    const label = this.getAttribute("label");
    this.#internals.role = label ? "img" : null;
    this.#internals.ariaLabel = label;
    this.#internals.ariaHidden = label ? null : "true";
    const name = this.getAttribute("name") ?? "";
    if (name === this.#name) return;
    this.#name = name;
    const svg = await glyph(name);
    if (this.getAttribute("name") !== name) return;
    this.shadowRoot.querySelector("span").innerHTML = svg;
  }
});
