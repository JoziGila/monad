// The voice hand-off in a real page: GPT-Live's data channel is faked (no mic, no OpenAI), the rest
// is Monad as it runs. A spoken request reaches the agent, the screen lands, and the talker is told
// Monad's line for the ear under the delegation it came from. A spoken "stop" stops a turn.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMonad } from "../host/monad.js";
import { fauxRuntime, fauxAssistantMessage, fauxToolCall } from "./faux.js";

const chromium = await import("playwright").then((m) => m.chromium, () => null);

// A stand-in for RTCPeerConnection and the mic: the test plays GPT-Live through window.__live().
const FAKE = () => {
  window.__sent = [];
  const dc = { readyState: "open", listeners: {}, send: (s) => window.__sent.push(JSON.parse(s)), addEventListener(t, fn) { this.listeners[t] = fn; }, close() {} };
  window.__live = (event) => dc.listeners.message?.({ data: JSON.stringify(event) });
  window.RTCPeerConnection = class {
    iceGatheringState = "complete"; connectionState = "new";
    createDataChannel() { return dc; } addTrack() {} addEventListener() {} removeEventListener() {}
    async createOffer() { return { type: "offer", sdp: "v=0\r\n" }; }
    async setLocalDescription(d) { this.localDescription = d; }
    async setRemoteDescription(d) { window.__answer = d.sdp; }
    close() {}
  };
  navigator.mediaDevices.getUserMedia = async () => ({ getAudioTracks: () => [], getTracks: () => [] });
};

test("a spoken request reaches Monad, and Monad's line comes back to the talker", { skip: !chromium && "no browser" }, async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-vp-keys-"));
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  let asked = "";
  f.faux.setResponses(Array.from({ length: 10 }, () => (ctx) => {
    const last = ctx.messages.at(-1);
    if (last.role === "toolResult") return fauxAssistantMessage([]);
    asked += JSON.stringify(last);
    return fauxAssistantMessage([fauxToolCall("present", { html: `<main><h1 id="t">€38 by air</h1><m-say>Cheapest is €38 by air.</m-say></main>` })]);
  }));
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-vp-")), port: 0, model: f.model, modelRuntime: f.runtime });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(FAKE);
    await page.route("**/api/voice", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ session: "live_t", sdp: "v=0\r\nanswer" }) }));
    await page.goto(app.url);
    await page.waitForFunction(() => document.querySelector("#orb")?.dataset.state === "idle");

    await page.click("#mic");
    await page.waitForFunction(() => window.__answer === "v=0\r\nanswer");
    await page.evaluate(() => window.__live({ type: "session.started", session: { id: "live_t" } }));
    assert.equal(await page.getAttribute("#mic", "data-state"), "live");
    assert.ok(await page.isVisible("#voicebar"), "the live island shows");
    // the island holds a mode for at least 1.2 s, so "Connecting" gives way to "Listening" shortly after
    await page.waitForFunction(() => document.querySelector("#voicebar .label").textContent === "Listening", null, { timeout: 3000 });
    assert.equal(await page.getAttribute("#composer", "data-voice"), "live");
    assert.equal(await page.getAttribute("body", "data-voice"), "live", "the aura lights the window");
    assert.equal(await page.evaluate(() => window.__sent.length), 1, "one update at the start, nothing to interrupt the voice");
    // the talker learns what the screen shows at the start
    assert.ok(await page.evaluate(() => window.__sent.some((e) => e.type === "session.thinking.append" && e.delegation_id === null)));

    await page.evaluate(() => {
      window.__live({ type: "session.input_transcript.delta", delta: "cheapest way", start_ms: 0, end_ms: 400 });
      window.__live({ type: "session.input_transcript.delta", delta: " to Rome", start_ms: 400, end_ms: 800 });
      window.__live({ type: "session.delegation.created", offset_ms: 900, delegation: { id: "d1", type: "delegation", target: "client" } });
    });
    await page.waitForSelector("#stage #t", { timeout: 20_000 });
    await app.agent.session.waitForIdle();
    const result = await page.waitForFunction(() => window.__sent.find((e) => e.type === "session.commentary.append" && e.delegation_id === "d1"), null, { timeout: 10_000 });
    const { content } = await result.jsonValue();
    assert.match(content, /Cheapest is €38 by air\./, "the talker gets Monad's line for the ear");
    await new Promise((r) => setTimeout(r, 13_000));   // past the first progress note
    assert.equal(await page.evaluate(() => window.__sent.filter((e) => e.type === "session.commentary.append" && e.delegation_id === "d1").length), 1, "said once, as its screen landed");
    assert.match(asked, /cheapest way to Rome/, "the words reached the agent");
    assert.ok(await page.evaluate(() => window.__sent.some((e) => e.type === "session.thinking.append" && /^It is now /.test(e.content))), "the time is refreshed at each hand-off");
    assert.match(asked, /<m-say>/, "and the agent knew they'd be heard");

    // "stop" while idle: nothing to stop, and the talker is told so under its delegation
    await page.evaluate(() => {
      window.__live({ type: "session.input_transcript.delta", delta: "never mind", start_ms: 2000, end_ms: 2400 });
      window.__live({ type: "session.delegation.created", offset_ms: 2500, delegation: { id: "d2", type: "delegation" } });   // no target: still ours
    });
    const stopped = await page.waitForFunction(() => window.__sent.find((e) => e.delegation_id === "d2"), null, { timeout: 5000 });
    assert.match((await stopped.jsonValue()).content, /Nothing was running/);

    // a script on the screen can't open the microphone: only a real click counts
    await page.evaluate(() => window.__live({ type: "session.closed", reason: "close_requested" }));
    assert.equal(await page.getAttribute("#mic", "data-state"), "off");
    await page.evaluate(() => document.querySelector("#mic").click());
    assert.equal(await page.getAttribute("#mic", "data-state"), "off", "a scripted click is ignored");

    // cancelling while connecting leaves nothing open: the late answer is never applied
    let release;
    await page.unroute("**/api/voice");
    await page.route("**/api/voice", async (r) => { await new Promise((ok) => (release = ok)); r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ session: "live_late", sdp: "v=0\r\nlate" }) }); });
    await page.click("#mic");
    await page.waitForFunction(() => document.querySelector("#mic").dataset.state === "connecting");
    await page.click("#mic");
    release();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await page.getAttribute("#mic", "data-state"), "off");
    assert.notEqual(await page.evaluate(() => window.__answer), "v=0\r\nlate", "the cancelled session's answer was not applied");

    // start again and end the conversation gracefully
    await page.unroute("**/api/voice");
    await page.route("**/api/voice", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ session: "live_2", sdp: "v=0\r\nanswer2" }) }));
    await page.click("#mic");
    await page.waitForFunction(() => window.__answer === "v=0\r\nanswer2");
    await page.evaluate(() => window.__live({ type: "session.started", session: { id: "live_2" } }));
    // ending the conversation (from the island's End) closes the session gracefully
    await page.click("#voicebar .end");
    assert.ok(await page.evaluate(() => window.__sent.some((e) => e.type === "session.close")));
    await page.evaluate(() => window.__live({ type: "session.closed", reason: "close_requested" }));
    assert.equal(await page.getAttribute("#mic", "data-state"), "off");
    assert.ok(!(await page.isVisible("#voicebar")), "the island leaves with the conversation");
    assert.equal(await page.getAttribute("body", "data-voice"), null, "and so does the aura");
    const log = readFileSync(app.world.path("log", "thread.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "voice");
    assert.ok(log.some((e) => e.what === "delegated" && e.id === "d1" && e.chars > 0), "hand-offs are in Monad's log");
    assert.ok(log.some((e) => e.what === "stop" && e.id === "d2"));
    assert.ok(log.some((e) => e.what === "ended" && e.events?.["session.delegation.created"] >= 2), "a session's event counts are logged when it ends");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await app.close();
    delete process.env.PI_CODING_AGENT_DIR;
  }
});
