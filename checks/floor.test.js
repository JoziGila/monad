// The floor a new version must stand on before it may take over. The running version runs these
// against the candidate (MONAD_CANDIDATE, a checkout of its commit), on a scripted model in a
// throwaway world, so no tokens, logins or real screens are touched. Changing this file lowers or
// raises the bar for every later version, so it changes only with the person's yes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const candidate = process.env.MONAD_CANDIDATE || join(import.meta.dirname, "..");
const { startMonad } = await import(join(candidate, "host", "monad.js"));
const { fauxRuntime, fauxAssistantMessage, fauxToolCall } = await import(join(candidate, "test", "faux.js"));
const chromium = await import("playwright").then((m) => m.chromium, () => null);

test("the candidate starts, serves its page, speaks through present and hears a tap", async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-floor-keys-"));
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  let heard = "";
  const screen = `<main id="m"><h1 id="t">Floor</h1><button id="b" class="btn" data-action="tap">Tap</button></main>`;
  let presented = false;
  f.faux.setResponses(Array.from({ length: 20 }, () => (ctx) => {
    const last = ctx.messages.at(-1);
    if (last.role === "toolResult") return fauxAssistantMessage([]);
    if (presented) { heard += JSON.stringify(last); return fauxAssistantMessage([]); }
    presented = true;
    return fauxAssistantMessage([fauxToolCall("present", { html: screen })]);
  }));
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-floor-")), port: 0, model: f.model, modelRuntime: f.runtime });
  const browser = await chromium?.launch();
  try {
    const res = await fetch(app.url);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<main id="stage"|id="stage"/);
    if (!browser) return;                        // no browser here: the page loads, that's the floor
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(app.url);
    await page.fill("#input", "hello");
    await page.press("#input", "Enter");
    await page.waitForSelector("#stage #t", { timeout: 20_000 });
    await app.agent.session.waitForIdle();
    const shown = app.agent.session.messages.find((m) => m.role === "toolResult" && m.toolName === "present");
    assert.ok(shown && !shown.isError, "present returned without error");
    assert.ok(shown.content.some((c) => c.type === "image"), "present hands back a picture of their screen");
    await page.click("#b");
    await new Promise((r) => setTimeout(r, 1500));
    await app.agent.session.waitForIdle();
    assert.match(heard, /tap/, "a tap reaches the agent");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await app.close();
  }
});

test("a sleep never changes what they see: no present, and the draft is put back", async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-floor-keys-"));
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  f.faux.setResponses(Array.from({ length: 10 }, () => (ctx) => ctx.messages.at(-1).role === "toolResult"
    ? fauxAssistantMessage([])
    : fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: "<main><h1>changed in sleep</h1></main>" }), fauxToolCall("present", {})])));
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-floor-")), port: 0, model: f.model, modelRuntime: f.runtime });
  try {
    const draft = readFileSync(app.world.path("screen", "view.html"), "utf8"), v = app.screen.version;
    assert.equal(app.agent.sleepNow(), true, "the candidate can sleep");
    await new Promise((r) => setTimeout(r, 200));
    await app.agent.session.waitForIdle();
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(app.agent.session.messages.some((m) => m.role === "toolResult" && m.toolName === "write"), "the sleep ran and wrote the draft");
    assert.equal(app.screen.version, v, "nothing was presented");
    assert.equal(readFileSync(app.world.path("screen", "view.html"), "utf8"), draft, "the draft is as they left it");
  } finally {
    await app.close();
  }
});
