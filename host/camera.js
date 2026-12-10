// The camera: a headless browser that pictures the person's screen at their window size and in
// their light or dark, so every present hands the agent a picture of what it said. It renders
// nothing itself: the person's page mirrors its stage (DOM as it stands, components' insides,
// canvas pixels) and the camera shows exactly that, so a random or timed script can't differ.
// Playwright is optional and loaded on first use; without it the agent works from the report.

export function createCamera({ url, screen }) {
  let browser, page, setup = "", blind = false;

  async function open() {
    if (page) return page;
    let chromium;
    try { ({ chromium } = await import("playwright")); }
    catch { throw new Error("seeing the screen needs Playwright: run `npm i playwright && npx playwright install chromium` in the Monad folder"); }
    try { browser = await chromium.launch(); }
    catch (e) { throw new Error(`seeing the screen needs Chromium: run \`npx playwright install chromium\` (${String(e.message).split("\n")[0]})`); }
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
    return p;
  }

  return {
    /** Open the camera ahead of time, so the first present doesn't wait for a browser to start. */
    warm() { aim().catch(() => { blind = true; }); },

    /** The person's screen, as their page mirrored it, as a picture for the model; null without a camera. */
    async look(mirror) {
      if (blind || !mirror) return null;
      try {
        const p = await aim();
        await p.evaluate((m) => window.__mirror(m), mirror);
        return { type: "image", data: (await p.screenshot({ type: "jpeg", quality: 80 })).toString("base64"), mimeType: "image/jpeg" };
      } catch { blind = true; return null; }     // no Playwright or no Chromium: the agent works from the report alone
    },

    async close() { await browser?.close().catch(() => {}); },
  };
}
