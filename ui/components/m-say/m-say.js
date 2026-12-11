// <m-say>Your flight is booked.</m-say>
// One line for the person to hear. It appears as a caption above the input, then fades.
// Change its text to say something new. Attribute: hold (seconds to stay, default by length).
customElements.define("m-say", class extends HTMLElement {
  connectedCallback() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: "open" }).innerHTML = `
        <style>
          :host { position: fixed; left: 50%; bottom: var(--caption-bottom, 80px); transform: translate(-50%, 8px);
            width: max-content; max-width: min(720px, 88vw); z-index: 3; pointer-events: none;
            font-size: 16px; line-height: 1.4; font-weight: 500; letter-spacing: -0.01em; text-align: center;
            color: var(--foreground); opacity: 0; filter: blur(3px);
            transition: opacity 600ms var(--ease-out), transform 600ms var(--ease-out), filter 600ms var(--ease-out); }
          :host([data-on]) { opacity: 1; transform: translate(-50%, 0); filter: none; }
        </style><slot></slot>`;
      new MutationObserver(() => this.show()).observe(this, { childList: true, characterData: true, subtree: true });
    }
    this.show();
  }
  disconnectedCallback() { clearTimeout(this.timer); }
  show() {
    const text = this.textContent.trim();
    if (!text || text === this.said) return;
    this.said = text;
    document.dispatchEvent(new CustomEvent("monad:say", { detail: text }));
    requestAnimationFrame(() => this.setAttribute("data-on", ""));
    clearTimeout(this.timer);
    const hold = Number(this.getAttribute("hold")) || Math.min(12, 3 + text.split(/\s+/).length * 0.32);
    this.timer = setTimeout(() => this.removeAttribute("data-on"), hold * 1000);
  }
});
