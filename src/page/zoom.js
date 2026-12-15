// Depth without a round trip: any card with `.detail` or `data-zoom` opens large in place.
// The agent hears about it quietly (`deliver: "later"`) as context for the next thing you say.

import { oneLine } from "/page/html.js";

export const ZOOMABLE = "[data-zoom], :has(> .detail)";

const titleOf = (el) => oneLine(el.querySelector("h1, h2, h3, h4, strong")?.textContent || el.getAttribute("aria-label") || el.textContent, 60);

/** Uniform scale (by width) + clipPath reveal so card text never stretches during zoom. */
function morphFrames(small, big, el) {
  const k = small.width / big.width;
  const radius = getComputedStyle(el).borderRadius;
  const hidden = Math.max(0, big.height - small.height / k);
  return [
    { transformOrigin: "top left", transform: `translate(${small.left - big.left}px, ${small.top - big.top}px) scale(${k})`, clipPath: `inset(0 0 ${hidden}px 0 round ${radius})`, opacity: 0.6 },
    { transformOrigin: "top left", transform: "none", clipPath: `inset(0 0 0 0 round ${radius})`, opacity: 1 },
  ];
}

export function createZoom({ zoomLayer, event, placeholder, reduced, ease }) {
  let zoomed = null;

  function open(src) {
    if (zoomed) close(true);
    const from = src.getBoundingClientRect();
    const clone = src.cloneNode(true);
    clone.removeAttribute("id");
    clone.removeAttribute("style");
    clone.classList.add("zoomed");
    const closeBtn = Object.assign(document.createElement("button"), { className: "m-close", textContent: "×", ariaLabel: "Close" });
    closeBtn.addEventListener("click", () => close());
    clone.prepend(closeBtn);
    zoomLayer.removeAttribute("data-closing");
    zoomLayer.replaceChildren(clone);
    zoomLayer.hidden = false;
    closeBtn.focus({ preventScroll: true });   // keys go to the card, not the stage behind it
    src.setAttribute("data-zoom-source", "");
    zoomed = { src, clone, about: { id: src.id || undefined, label: titleOf(src) } };
    if (!reduced) {
      clone.animate(morphFrames(from, clone.getBoundingClientRect(), clone), { duration: 440, easing: ease });
    }
    event("zoom", { target: zoomed.about.id, label: zoomed.about.label }, "later");
    placeholder();
  }

  function close(instant = false) {
    if (!zoomed) return;
    const { src, clone } = zoomed;
    zoomed = null;
    const refocus = zoomLayer.contains(document.activeElement);
    const done = () => {
      if (zoomed?.src !== src) src.removeAttribute("data-zoom-source");
      if (refocus && !zoomed) src.focus?.({ preventScroll: true });
      if (zoomed) return;   // another card opened while this one closed: it keeps the layer
      zoomLayer.hidden = true;
      zoomLayer.replaceChildren();
    };
    placeholder();
    if (instant || reduced || !src.isConnected) return done();
    zoomLayer.setAttribute("data-closing", "");
    clone.animate(morphFrames(src.getBoundingClientRect(), clone.getBoundingClientRect(), clone).reverse(), { duration: 300, easing: ease, fill: "forwards" }).finished.then(done);
  }

  zoomLayer.addEventListener("click", (e) => { if (e.target === zoomLayer) close(); });

  return {
    open,
    close,
    get current() { return zoomed; },
  };
}
