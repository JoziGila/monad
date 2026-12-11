// Depth without a round trip: any card with `.detail` or `data-zoom` opens large in place.
// The agent hears about it quietly (`deliver: "later"`) as context for the next thing you say.

export const ZOOMABLE = "[data-zoom], :has(> .detail)";

const titleOf = (el) =>
  (el.querySelector("h1, h2, h3, h4, strong, [label]")?.getAttribute?.("label") ||
    el.querySelector("h1, h2, h3, h4, strong")?.textContent ||
    el.getAttribute("aria-label") ||
    el.textContent ||
    "").trim().replace(/\s+/g, " ").slice(0, 60);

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

export function createZoom({ zoomLayer, input, send, getState, getVersion, reduced, ease }) {
  let zoomed = null;

  function open(src) {
    if (zoomed) close(true);
    const from = src.getBoundingClientRect();
    const clone = src.cloneNode(true);
    clone.removeAttribute("id");
    clone.removeAttribute("style");
    clone.classList.add("zoomed");
    clone.style.position = "relative";
    const closeBtn = Object.assign(document.createElement("button"), { className: "m-close", textContent: "×", ariaLabel: "Close" });
    closeBtn.addEventListener("click", () => close());
    clone.prepend(closeBtn);
    zoomLayer.removeAttribute("data-closing");
    zoomLayer.replaceChildren(clone);
    zoomLayer.hidden = false;
    src.setAttribute("data-zoom-source", "");
    zoomed = { src, clone, about: { id: src.id || undefined, label: titleOf(src) } };
    if (!reduced) {
      clone.animate(morphFrames(from, clone.getBoundingClientRect(), clone), { duration: 440, easing: ease });
    }
    send({ type: "event", action: "zoom", target: zoomed.about.id, label: zoomed.about.label, values: {}, deliver: "later", v: getVersion() });
    input.placeholder = "Ask about this";
  }

  function close(instant = false) {
    if (!zoomed) return;
    const { src, clone } = zoomed;
    zoomed = null;
    const done = () => { zoomLayer.hidden = true; zoomLayer.replaceChildren(); src.removeAttribute("data-zoom-source"); };
    input.placeholder = getState() === "working" ? "Add to that, or press Esc to stop" : "Say something";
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
