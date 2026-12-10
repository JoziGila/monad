// The camera: a headless browser that looks at the screen exactly as the person does (their
// window size, their light or dark), so every present hands the agent a picture of what it
// said. It stays open as one more page on the screen, so a look is a wait and a screenshot.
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
    await p.waitForFunction((v) => window.__monad?.v >= v, screen.version, { timeout: 8000 }).catch(() => {});
    await p.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));
    return p;
  }

  return {
    /** Open the camera ahead of time, so the first present doesn't wait for a browser to start. */
    warm() { aim().catch(() => { blind = true; }); },

    /** The screen as a picture for the model, or null when there is no camera. */
    async look() {
      if (blind) return null;
      try {
        const p = await aim();
        return { type: "image", data: (await p.screenshot({ type: "jpeg", quality: 80 })).toString("base64"), mimeType: "image/jpeg" };
      } catch { blind = true; return null; }     // no Playwright or no Chromium: the agent works from the report alone
    },

    async close() { await browser?.close().catch(() => {}); },
  };
}
