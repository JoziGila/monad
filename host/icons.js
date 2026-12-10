// Icons: Lucide (ISC), shadcn's own set, from one JSON file. The page asks for /icons/<name>.svg;
// a present that names an icon that doesn't exist hears about it, with the nearest real names.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let set = null;
const lucide = () => (set ??= require("@iconify-json/lucide/icons.json"));

function resolve(name) {
  const { icons, aliases = {} } = lucide();
  for (let n = name, hops = 0; n && hops < 4; n = aliases[n]?.parent, hops++) if (icons[n]) return icons[n];
  return null;
}

/** The icon as an SVG document, or null. Strokes follow currentColor. */
export function iconSvg(name) {
  const icon = /^[a-z0-9-]+$/.test(name) ? resolve(name) : null;
  if (!icon) return null;
  const { width = 24, height = 24 } = lucide();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${icon.width ?? width} ${icon.height ?? height}" aria-hidden="true">${icon.body}</svg>`;
}

/** Real names close to one that isn't: shared words first, then shared start. */
export function nearbyIcons(name, n = 4) {
  const { icons, aliases = {} } = lucide();
  const words = name.split("-").filter(Boolean);
  const score = (k) => {
    const kw = k.split("-");
    let s = words.filter((w) => kw.includes(w)).length * 4;
    for (const w of words) if (kw.some((x) => x.length > 2 && (x.startsWith(w.slice(0, 4)) || w.startsWith(x.slice(0, 4))))) s += 1;
    return s - kw.length * 0.1;
  };
  return [...Object.keys(icons), ...Object.keys(aliases)]
    .map((k) => [k, score(k)]).filter(([, s]) => s > 0.5)
    .sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k);
}

/** Problems for every <m-icon name="..."> in the html that names no icon. */
export function iconProblems(html = "") {
  const missing = new Set();
  for (const m of html.matchAll(/<m-icon\b[^>]*?\bname\s*=\s*["']([^"']*)["']/g)) if (!iconSvg(m[1])) missing.add(m[1]);
  return [...missing].map((name) => {
    const near = nearbyIcons(name);
    return `<m-icon name="${name}"> is not a Lucide icon${near.length ? `; nearest: ${near.join(", ")}` : ""}.`;
  });
}
