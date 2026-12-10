// The camera: a headless browser that looks at the screen exactly as the person does,
// so the agent can check its own work. Playwright is optional and loaded on first use.

import { mkdirSync } from "node:fs";

export function createCamera({ url, screen, world }) {
  let browser, page;

  async function open() {
    if (page) return page;
    let chromium;
    try { ({ chromium } = await import("playwright")); }
    catch { throw new Error("screen shot needs Playwright: run `npm i playwright && npx playwright install chromium` in the Monad folder"); }
    browser = await chromium.launch();
    page = await browser.newPage({ deviceScaleFactor: 1 });
    return page;
  }

  return {
    async shot(size) {
      const p = await open();
      const [w, h] = screen.viewport.window ?? [1440, 900];
      await p.setViewportSize({ width: size?.width ?? w, height: size?.height ?? h });
      await p.goto(`${url()}/?shot`, { waitUntil: "load" });
      await p.waitForFunction((v) => window.__monad?.v >= v, screen.version, { timeout: 8000 }).catch(() => {});
      await p.waitForTimeout(700);                     // let entrances finish
      mkdirSync(world.path(".monad", "shots"), { recursive: true });
      const path = world.path(".monad", "shots", `v${screen.version}.png`);
      await p.screenshot({ path });
      return path;
    },
    async close() { await browser?.close().catch(() => {}); },
  };
}
