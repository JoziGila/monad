// The page's half of voice in a real browser: its microphone and speakers, with a stand-in host.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMonad } from "../src/monad.js";
import { fauxRuntime, pause, until } from "./faux.js";

const chromium = await import("playwright").then((m) => m.chromium, () => null);

test("a real click opens the microphone, speech plays and is accounted for, and End closes it all", { skip: !chromium && !process.env.CI && "no browser" }, async () => {
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-vp-")), port: 0, model: f.model, modelRuntime: f.runtime });
  let browser;
  try {
    browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [], got = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let host, frames = 0, heard = 0;
    await page.routeWebSocket("**/ws", (ws) => {          // everything passes but voice, which is ours here
      const server = ws.connectToServer(); host = ws;
      ws.onMessage((m) => { if (typeof m !== "string") { frames++; assert.equal(m.length, 1280); for (let i = 0; i < 1280; i += 2) heard = Math.max(heard, Math.abs(m.readInt16LE(i))); return; } const x = JSON.parse(m); x.type === "voice" ? got.push(x) : server.send(m); });
      server.onMessage((m) => ws.send(m));
    });
    const tell = (m) => host.send(JSON.stringify({ type: "voice", ...m }));
    const speech = (reply, seconds) => { const b = Buffer.alloc(4 + seconds * 48_000); b.writeUInt32LE(reply); for (let i = 0; i < seconds * 24_000; i++) b.writeInt16LE(Math.sin(i / 10) * 9000, 4 + i * 2); host.send(b); };
    const mic = () => page.getAttribute("#mic", "data-state");
    await page.goto(app.url);
    await page.waitForFunction(() => document.querySelector("#orb")?.dataset.state === "idle");

    await page.evaluate(() => document.querySelector("#mic").click());
    assert.equal(await mic(), "off", "a script on the screen can't open it");

    await page.click("#mic");
    await until("the request", () => got.some((m) => m.on === true));
    assert.equal(await mic(), "connecting");
    await pause(300);   // the microphone runs from here: seven chunks would have gone by now
    assert.equal(frames, 0, "nothing is sent before the host listens");
    tell({ state: "live" });
    await until("sound from the microphone", () => frames > 10);
    assert.equal(await page.getAttribute("body", "data-voice"), "live");
    const line = () => page.getAttribute("#input", "placeholder");
    assert.equal(await line(), "Listening");
    tell({ thinking: true });
    await until("that it is thinking", async () => (await line()) === "Thinking");
    await page.click("#mute");
    assert.equal(await line(), "Muted");
    await page.evaluate(() => document.querySelector("#mute").click());
    assert.equal(await line(), "Muted", "a script can't unmute it");
    const loudest = async (ms) => { heard = 0; await pause(ms); return heard; };
    await loudest(300);   // what was on its way before the mute
    assert.equal(await loudest(1300), 0, "muted, only silence leaves the page");
    await page.keyboard.press("Alt+KeyM");
    heard = 0;
    await until("sound again, unmuted", () => heard > 500);

    speech(1, 0.4); tell({ end: 1 });
    const whole = await until("the account of reply 1", () => got.find((m) => m.reply === 1));
    assert.ok(Math.abs(whole.played - 400) < 40, `all of it played: ${whole.played}`);

    speech(2, 3); await pause(500); tell({ drop: 2 });
    const cut = await until("the account of reply 2", () => got.find((m) => m.reply === 2));
    assert.ok(cut.played > 200 && cut.played < 900, `cut where it was: ${cut.played}`);

    tell({ words: "Not shown" });
    await pause(200);
    assert.doesNotMatch(await page.textContent("#caption"), /Not shown/, "captions off: their words stay off the screen");
    await page.click("#captions");
    tell({ words: "Who was Roosevelt?" });
    await page.waitForFunction(() => /Roosevelt/.test(document.querySelector("#caption").textContent));

    await page.click("#mic");
    assert.ok(got.some((m) => m.on === false));
    assert.equal(await mic(), "off");
    assert.equal(await page.getAttribute("body", "data-voice"), null);
    const after = frames; await pause(300);
    assert.equal(frames, after, "the microphone is closed");

    await page.click("#mic");
    await until("a second request", () => got.filter((m) => m.on === true).length === 2);
    tell({ state: "off", reason: "Connect a model first." });
    await page.waitForFunction(() => document.querySelector("#mic").dataset.state === "off");
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await app.close(); }
});
