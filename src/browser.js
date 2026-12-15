// One headless Chromium for everything on the server. The agent's tools (bin/web and scripts it
// writes) attach to it through MONAD_BROWSER instead of starting their own, and Monad keeps one
// page of its own in it, the probe: Monad's own page at the person's window size, where every
// screen is laid out, checked for fit and pictured before it is shown. So a screen is proofed and
// pictured with every tab closed, and a phone never lays out proofs or sends pictures.
//
// The probe signs in with a secret cookie known only to this process, from this machine. A cookie,
// not a header: Chromium sends it only to Monad, never to the other sites a screen loads from; and
// httpOnly, so no script on a screen can read it.
// Without Playwright or Chromium, there is no probe and the person's own page does the work.

import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const PROBE_COOKIE = "monad_probe";

export async function startBrowser({ url, log = () => {} }) {
  let chromium;
  try { ({ chromium } = require("playwright")); } catch { return null; }
  let server, browser;
  try {
    server = await chromium.launchServer({ headless: true, args: ["--disable-blink-features=AutomationControlled", "--disable-dev-shm-usage"] });
    browser = await chromium.connect(server.wsEndpoint());
  } catch (e) {
    await server?.close().catch(() => {});   // started but not reached: no Chromium left running
    log(`no headless Chromium (${e.message.split("\n")[0]}); the person's page proofs and pictures screens`);
    return null;
  }
  process.env.MONAD_BROWSER = server.wsEndpoint();
  const secret = randomBytes(24).toString("hex");
  let context = null, page = null, size = null, dark = null;

  // one fit at a time: two at once would each open a probe and leak the first
  let fitting = Promise.resolve();
  const fit = (viewport) => (fitting = fitting.catch(() => {}).then(() => fitNow(viewport)));

  /** Open (or re-fit) the probe at the person's window size and theme. */
  async function fitNow(viewport) {
    const want = { width: viewport.window[0], height: viewport.window[1] };
    const theme = viewport.dark ? "dark" : "light";
    if (!page || page.isClosed()) {
      await context?.close().catch(() => {});   // a probe that closed leaves its context behind
      context = await browser.newContext({ viewport: want, colorScheme: theme, deviceScaleFactor: 1 });
      await context.addCookies([{ name: PROBE_COOKIE, value: secret, url, httpOnly: true, sameSite: "Strict" }]);   // no page script reads it
      page = await context.newPage();
      await page.goto(`${url}/?probe=1`, { waitUntil: "load" });
    } else {
      if (size?.width !== want.width || size?.height !== want.height) await page.setViewportSize(want);
      if (dark !== theme) await page.emulateMedia({ colorScheme: theme });
    }
    size = want;
    dark = theme;
  }

  return {
    secret,
    fit,
    /** The stage (or a proof laid over it) as the person would see it, as a JPEG data URL. */
    async picture(at = "#stage") {
      if (!page || page.isClosed()) return null;
      const buf = await page.locator(at).screenshot({ type: "jpeg", quality: 80, animations: "disabled", timeout: 5000 });
      return `data:image/jpeg;base64,${buf.toString("base64")}`;
    },
    async close() {
      await context?.close().catch(() => {});
      await browser.close().catch(() => {});
      await server.close().catch(() => {});
      delete process.env.MONAD_BROWSER;
    },
  };
}
