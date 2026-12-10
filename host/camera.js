// The camera: a headless browser that looks at the screen exactly as the person does (their
// window size, their light or dark), so the agent sees what it drew. It stays open as one
// more page on the screen, so a look is a wait and a screenshot, not a page load.
// Playwright is optional and loaded on first use; without it the agent simply works blind.

import { mkdirSync } from "node:fs";

export function createCamera({ url, screen, world }) {
  let browser, page, setup = "";

  async function open() {
    if (page) return page;
    let chromium;
    try { ({ chromium } = await import("playwright")); }
    catch { throw new Error("screen shot needs Playwright: run `npm i playwright && npx playwright install chromium` in the Monad folder"); }
    try { browser = await chromium.launch(); }
    catch (e) { throw new Error(`screen shot needs Chromium: run \`npx playwright install chromium\` (${String(e.message).split("\n")[0]})`); }
    page = await browser.newPage({ deviceScaleFactor: 1 });
    return page;
  }

  /** Point the camera at the live screen at this size and scheme; reload only when those change. */
  async function aim(size) {
    const p = await open();
    const [w, h] = screen.viewport.window ?? [1440, 900];
    const want = { width: size?.width ?? w, height: size?.height ?? h, scheme: screen.viewport.scheme ?? "dark" };
    const key = JSON.stringify(want);
    if (key !== setup) {
      await p.setViewportSize({ width: want.width, height: want.height });
      await p.emulateMedia({ colorScheme: want.scheme });
      await p.goto(`${url()}/?shot`, { waitUntil: "load" });
      setup = key;
    }
    await p.waitForFunction((v) => window.__monad?.v >= v, screen.version, { timeout: 8000 }).catch(() => {});
    await p.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));
    return p;
  }

  return {
    /** Save a png of the screen, for bin/screen shot. */
    async shot(size) {
      const p = await aim(size);
      mkdirSync(world.path(".monad", "shots"), { recursive: true });
      const path = world.path(".monad", "shots", `v${screen.version}.png`);
      await p.screenshot({ path });
      return path;
    },

    async close() { await browser?.close().catch(() => {}); },
  };
}
