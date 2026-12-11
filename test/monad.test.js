// End to end with a scripted model: the real host, the real page in a headless browser.
// Run: npm test   (the page tests need Playwright with Chromium; they skip without it)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { patchById, createScreen } from "../host/screen.js";
import { openWorld } from "../host/world.js";
import { promote } from "../host/handover.js";
import { iconSvg, iconProblems } from "../host/icons.js";
import { startMonad } from "../host/monad.js";
import { folded, outline } from "../host/agent.js";
import { fauxRuntime, fauxAssistantMessage, fauxToolCall, lastInput } from "./faux.js";

const here = new URL("..", import.meta.url).pathname;
const present = (args = {}) => fauxToolCall("present", args);
const run = promisify(execFile);

test("patchById replaces one element and keeps the rest byte for byte", () => {
  const src = `<main>\n  <div id="a"><div>x</div><div>y</div></div>\n  <p id="b">keep</p>\n  <img id="c" src="1.png">\n</main>`;
  assert.equal(patchById(src, "a", `<b id="a">new</b>`), `<main>\n  <b id="a">new</b>\n  <p id="b">keep</p>\n  <img id="c" src="1.png">\n</main>`);
  assert.equal(patchById(src, "c", `<img id="c" src="2.png">`).includes(`src="2.png"`), true);
  assert.equal(patchById(src, "nope", "x"), null);
});

test("icons are Lucide by name, and a wrong name comes back with the nearest real ones", () => {
  assert.match(iconSvg("calendar"), /^<svg [^>]*viewBox="0 0 24 24"[^>]*>.*currentColor/);
  assert.ok(iconSvg("check-circle"), "aliases resolve");
  assert.equal(iconSvg("../etc/passwd"), null);
  const [problem, ...rest] = iconProblems('<m-icon name="calender"></m-icon> <m-icon name="sun"></m-icon>');
  assert.equal(rest.length, 0);
  assert.match(problem, /calender.*nearest: calendar/);
});

test("MCP servers in the keys folder's mcp.json connect through pi, and scripts call their tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-mcp-")), keys = mkdtempSync(join(tmpdir(), "monad-keys-"));
  process.env.PI_CODING_AGENT_DIR = keys;
  writeFileSync(join(keys, "mcp.json"), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [join(here, "test", "fixtures", "notes-mcp.mjs")], env: { NOTES_TOKEN: "${MCP_TEST_TOKEN}" } } } }));
  process.env.MCP_TEST_TOKEN = "secret";
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  f.faux.setResponses([
    // the script reads the structured result itself: a nested call's result must reach it whole
    () => fauxAssistantMessage([fauxToolCall("codemode", { code: `const r = await tools.mcp__notes__lookup({ topic: "tides" });
return { note: r.content[0].text, meterInside: JSON.stringify(r).includes("[meter]") }` })]),
    () => fauxAssistantMessage([]), () => fauxAssistantMessage([]), () => fauxAssistantMessage([]),
  ]);
  const mcp = await startMonad({ dir, port: 0, model: f.model, modelRuntime: f.runtime });
  try {
    mcp.agent.say("look it up");
    await new Promise((r) => setTimeout(r, 300));
    await mcp.agent.session.waitForIdle();
    const prompt = mcp.agent.session.agent.state.systemPrompt;
    assert.match(prompt, /mcp__notes \(codemode\)/);
    const result = mcp.agent.session.messages.find((m) => m.role === "toolResult" && m.toolName === "codemode");
    const text = result.content.map((c) => c.text).join("");
    assert.match(text, /tides: 42 \(authorised\)/);
    // the meter rides on the step's own result, never inside the script's data
    assert.match(text, /"meterInside":false/);
    assert.match(text, /\[meter\]/);
  } finally { await mcp.close(); delete process.env.MCP_TEST_TOKEN; delete process.env.PI_CODING_AGENT_DIR; }
});

test("folded context: earlier exchanges become one line each, the same every time, and the last two stay whole", () => {
  let t = Date.UTC(2026, 11, 11, 9, 0);
  const exchange = (n, said) => [
    { role: "user", content: [{ type: "text", text: said }], timestamp: t += 60_000 },
    { role: "custom", customType: "monad_now", content: `Now: ${n}`, display: false, timestamp: t },
    { role: "assistant", content: [{ type: "toolCall", id: `w${n}`, name: "write", arguments: { path: "mind.md", content: "x" } }, { type: "toolCall", id: `p${n}`, name: "present", arguments: { html: `<h1>${n}</h1>` } }], timestamp: t },
    { role: "toolResult", toolCallId: `w${n}`, toolName: "write", content: [{ type: "text", text: "ok" }], timestamp: t },
    { role: "toolResult", toolCallId: `p${n}`, toolName: "present", details: { v: n }, content: [{ type: "text", text: "shown" }], timestamp: t },
  ];
  const three = [...exchange(1, "find  ramen\nnear me"), ...exchange(2, "the second one"), ...exchange(3, "book it")];
  const four = [...three, ...exchange(4, "thanks")];
  const a = folded(three, 1), b = folded(four, 1);
  assert.equal(a[0].customType, "monad_record");
  assert.match(a[0].content, /^Earlier, \d\d:\d\d: they said "find ramen near me" → you showed v1, 1 tool call, mind\.md changed\.$/);
  assert.deepEqual(a.slice(1), three.slice(5));                       // the last two exchanges, whole
  assert.deepEqual(b.slice(0, 1), a.slice(0, 1));                     // a record never changes: the story only grows
  assert.equal(b.filter((m) => m.customType === "monad_record").length, 2);
  const none = folded(four, 0);                                        // the radical one: only this exchange stays whole
  assert.equal(none.filter((m) => m.customType === "monad_record").length, 3);
  assert.deepEqual(none.slice(3), four.slice(15));
  assert.match(outline(`<main id="m"><h1>Ramen near you</h1><section id="list"><button data-action="book">Book</button></section></main>`), /^main#m, h1 "Ramen near you", section#list, button\[book\]$/);
});

test("a world keeps an append-only log and versions its screen", () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-world-"));
  const world = openWorld(dir, join(here, "seed"));
  world.log({ type: "say", text: "hi" });
  world.log({ type: "say", text: "again" });
  assert.deepEqual(world.lastLines().map((e) => e.text), ["hi", "again"]);
  assert.equal(world.commit("nothing"), null);
  writeFileSync(world.path("screen", "view.html"), "<h1>v2</h1>");
  const commit = world.commit("changed");
  assert.match(commit, /^[0-9a-f]{7,}$/);
  assert.equal(world.screenAt(commit).html, "<h1>v2</h1>");
});

test("a screen commit never takes code with it: the world's life has its own history", () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-clone-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  writeFileSync(join(dir, ".gitignore"), "/screen/\n/mind.md\n/log/\n/.monad/\n");
  writeFileSync(join(dir, "code.js"), "1");
  git("add", "-A"); git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "code");
  const world = openWorld(dir, join(here, "seed"));
  writeFileSync(join(dir, "code.js"), "half-made");
  writeFileSync(world.path("screen", "view.html"), "<h1>v2</h1>");
  assert.ok(world.commit("v2"));
  assert.equal(git("status", "--porcelain"), "M code.js");          // the code change is still only a change
  assert.equal(git("log", "--format=%s"), "code");
});

test("a new version takes over only if the running version's checks pass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-promote-"));
  cpSync(here, dir, { recursive: true, filter: (p) => !/\/(node_modules|\.git|\.monad|screen|log)(\/|$)/.test(p.slice(here.length - 1)) });
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "this tree");
  const world = openWorld(dir, join(here, "seed"));
  writeFileSync(join(dir, "host", "server.js"), "export function createHost() { throw new Error('broken on purpose'); }\n");
  git("commit", "-qam", "broken");
  const bad = await promote({ world, root: here, sha: git("rev-parse", "HEAD"), whenIdle: () => assert.fail("a failing version never takes over") });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /broken on purpose/);
  git("revert", "--no-edit", "HEAD");
  const good = await promote({ world, root: here, sha: git("rev-parse", "HEAD"), whenIdle: () => {} });
  assert.equal(good.ok, true, good.why);
  assert.deepEqual(world.lastLines().map((e) => [e.type, e.ok]), [["promote", false], ["promote", true]]);
});

test("after a restart the screen carries on from the version last presented", () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-restart-"));
  const world = openWorld(dir, join(here, "seed"));
  writeFileSync(world.path("screen", "view.html"), "<h1>seven</h1>");
  world.log({ type: "screen", v: 7, commit: world.commit("v7") });
  writeFileSync(world.path("screen", "view.html"), "<h1>an unpresented draft</h1>");
  const screen = createScreen(world);
  screen.restore();
  assert.equal(screen.version, 7);
  assert.equal(screen.html, "<h1>seven</h1>");
  assert.equal(screen.present(), 8);
});

// ---------------------------------------------------------------- end to end

let app, faux, browser, page;
const streamFrames = [];
const chromium = await import("playwright").then((m) => m.chromium, () => null);
const script = [];        // (ctx) => message, consumed in order of what the model is asked
const said = (text) => page.fill("#input", text).then(() => page.press("#input", "Enter"));
const settle = async () => { await new Promise((r) => setTimeout(r, 50)); await app.agent.session.waitForIdle(); await new Promise((r) => setTimeout(r, 400)); };
const log = () => readFileSync(app.world.path("log", "thread.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type !== "turn");   // turn timings aside
const toolResults = () => app.agent.session.messages.filter((m) => m.role === "toolResult").map((m) => m.content.map((c) => c.text).join(""));

// one host, one page and one scripted model for every end-to-end test, in order
describe("end to end", { skip: !chromium && "Playwright is not installed" }, () => {

before(async () => {
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  faux = f.faux;
  faux.setResponses(Array.from({ length: 100 }, () => (ctx) => {
    if (ctx.messages.at(-1).role === "toolResult") return fauxAssistantMessage([]);
    const next = script.shift();
    return next ? next(ctx) : fauxAssistantMessage([]);
  }));
  app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-e2e-")), port: 0, model: f.model, modelRuntime: f.runtime });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (e) => { throw e; });
  page.on("websocket", (ws) => ws.on("framereceived", (f) => { if (f.payload.includes('"type":"stream"')) streamFrames.push(JSON.parse(f.payload)); }));
  if (process.env.DEBUG_WS) page.on("websocket", (ws) => { ws.on("framesent", (f) => console.log(">", f.payload.slice(0, 90))); ws.on("framereceived", (f) => console.log("<", f.payload.slice(0, 90))); });
  await page.goto(app.url);
  await page.waitForSelector("#stage m-clock");
});

after(async () => { await browser?.close(); await app?.close(); });

const e2e = test;

e2e("the person speaks, the agent writes, the screen morphs, the run is committed", async () => {
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: `<main id="m"><h1 id="t">Hello</h1><button id="go" class="btn" data-variant="outline" data-action="go" data-target="x" data-pick="big">Go</button></main>` }), present()]));
  await said("hello");
  await page.waitForSelector("#t");
  await settle();
  const entries = log();
  assert.deepEqual(entries.map((e) => e.type), ["say", "screen"]);
  const commits = execFileSync("git", ["--git-dir=.monad/history", "log", "--format=%s"], { cwd: app.world.dir, encoding: "utf8" });
  assert.match(commits, /^hello$/m);
});

e2e("each step ends with one meter line, and the world's bin/ is on the shell's PATH", async () => {
  script.push(() => fauxAssistantMessage([fauxToolCall("bash", { command: "command -v web && command -v screen" }), present()]));
  await said("meter");
  await settle();
  const [shell, shown] = toolResults().slice(-2);
  assert.match(shell, /bin\/web\n.*bin\/screen/);
  assert.doesNotMatch(shell, /\[meter\]/);
  assert.match(shown, /\[meter\] \d+s into this turn, step 1, context [\d.k]+( of [\d.k]+)? tokens/);
});

e2e("a tap reaches the agent as a ui_event and is logged", async () => {
  let seen = "";
  script.push((ctx) => { seen = lastInput(ctx); return fauxAssistantMessage([fauxToolCall("edit", { path: "screen/view.html", edits: [{ oldText: "Hello", newText: "Going" }] }), present()]); });
  await page.click("#go");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Going");
  await settle();
  assert.match(seen, /ui_event .*"action":"go".*"target":"x".*"pick":"big"/);
  assert.doesNotMatch(seen, /variant/);   // styling attributes aren't the agent's values
  assert.equal(log().at(-2).action, "go");
});

e2e("data.json values bind into the view and tween", async () => {
  script.push(() => fauxAssistantMessage([
    fauxToolCall("write", { path: "screen/data.json", content: `{"n": 1200}` }),
    fauxToolCall("write", { path: "screen/view.html", content: `<main id="m"><h1 id="t"><span id="n" data-bind="/n" data-format="int">0</span></h1></main>` }),
    present(),
  ]));
  await said("show n");
  await page.waitForFunction(() => document.querySelector("#n")?.textContent.replace(/\D/g, "") === "1200");
  await settle();
  writeFileSync(app.world.path("screen", "data.json"), `{"n": 1500}`);
  await page.waitForFunction(() => document.querySelector("#n")?.textContent.replace(/\D/g, "") === "1500");
});

e2e("a screen that doesn't fit is never shown: it is laid out unseen first, and the agent hears what to fix", async () => {
  const tall = Array.from({ length: 60 }, (_, i) => `<p>line ${i}</p>`).join("");
  const boxed = `<div class="card h-24"><section>${Array.from({ length: 12 }, (_, i) => `<p>row ${i}</p>`).join("")}</section></div>`;
  const before = await page.textContent("#stage");
  let nudge = "";
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: `<main id="m" class="stack">${boxed}${tall}</main>` }), present()]));
  script.push((ctx) => { nudge = lastInput(ctx); return fauxAssistantMessage([]); });
  await said("too much");
  await settle();
  const result = toolResults().at(-1);
  assert.match(result, /^Not shown: it doesn't fit their/);
  assert.match(result, /cut off: the screen is \d+px too tall/);
  assert.match(result, /cut off: div\.card\.h-24 .*hides \d+px of what it holds/);
  assert.equal(await page.textContent("#stage"), before);          // they never saw it
  assert.equal(await page.evaluate(() => !!document.getElementById("proof")), false);
  assert.match(nudge, /no present ran/);
});

e2e("text is private thought: it is logged, and a turn that never presents is nudged once", async () => {
  const nudgesBefore = app.agent.session.messages.filter((m) => m.customType === "monad_nudge").length;
  script.push(() => fauxAssistantMessage("Here is the answer in prose."));
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: `<main id="m"><h1 id="t">On screen</h1></main>` }), present()]));
  await said("answer in text");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "On screen");
  await settle();
  const nudges = app.agent.session.messages.filter((m) => m.customType === "monad_nudge").length - nudgesBefore;
  assert.equal(nudges, 1);
  assert.equal(log().filter((e) => e.type === "thought").at(-1).text, "Here is the answer in prose.");
});

e2e("the model's context only grows between steps, so the prompt cache holds; at a step, old copies of the screen shrink to stubs", { skip: process.env.MONAD_CONTEXT === "fold" && "the folded context has no window" }, async () => {
  const seen = [];
  for (let i = 0; i < 5; i++) {
    script.push((ctx) => { seen.push(structuredClone(ctx)); return fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: `<main id="m"><h1 id="t">Draft ${i}</h1></main>` }), present()]); });
    await said(`draft ${i}`);
    await settle();
  }
  const story = (ctx) => ctx.messages.filter((m) => m.role !== "system");
  const prompt = (ctx) => JSON.stringify([ctx.systemPrompt, ctx.messages.filter((m) => m.role === "system")]);
  const steps = [];
  for (let i = 1; i < seen.length; i++) {
    const [before, after] = [story(seen[i - 1]), story(seen[i])];
    assert.equal(prompt(seen[i]), prompt(seen[i - 1]), "the system prompt never changes between runs");
    assert.match(JSON.stringify(after.at(-2)), /Now: .*They see screen v\d+/, "a note of now comes just before their words");
    assert.match(JSON.stringify(after.at(-1)), new RegExp(`draft ${i}`));
    if (JSON.stringify(after.slice(0, before.length)) !== JSON.stringify(before)) steps.push(i);   // anything but an append
  }
  assert.equal(steps.length, 1, "four runs in a row change the history once, at the step");
  const ctx = seen[steps[0]];
  const writes = ctx.messages.flatMap((m) => (m.role === "assistant" ? m.content : [])).filter((c) => c.type === "toolCall" && c.name === "write" && /view\.html$/.test(c.arguments.path));
  assert.ok(writes.length >= 3);
  assert.ok(writes.slice(0, -1).every((c) => c.arguments.content.startsWith("[an earlier draft")));
  assert.ok(!writes.at(-1).arguments.content.startsWith("[an earlier draft"));
  const pictures = ctx.messages.filter((m) => m.role === "toolResult" && m.toolName === "present" && m.content.some((c) => c.type === "image"));
  assert.ok(pictures.length <= 1);   // only the latest look costs tokens
  const turn = readFileSync(app.world.path("log", "thread.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "turn").at(-1);
  assert.deepEqual(Object.keys(turn.input), ["fresh", "cacheRead", "cacheWrite"]);   // what each turn read from cache, for the lab
});

e2e("tapping a card with detail opens it in place without waking the agent", async () => {
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: `<main id="m" class="grid"><article id="card"><h3>Card</h3><div class="detail"><p id="deep">Deep detail</p></div></article></main>` }), present()]));
  await said("card");
  await page.waitForSelector("#card");
  await settle();
  const calls = faux.state.callCount;
  await page.click("#card h3");
  await page.waitForSelector("#zoom:not([hidden]) .zoomed .detail p");
  await page.waitForTimeout(300);
  assert.equal(faux.state.callCount, calls);
  assert.equal(log().at(-1).action, "zoom");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#zoom[hidden]", { state: "attached" });
});

e2e("looking back shows an earlier screen and returns to the live one", async () => {
  await page.keyboard.press("Alt+ArrowLeft");
  await page.waitForSelector("#stage[data-past]");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#stage:not([data-past]) #card");
});

e2e("the draft stays private until present, which shows it whole and returns what they see", async () => {
  writeFileSync(app.world.path("screen", "view.html"), `<main id="m"><h1 id="t">Draft only</h1></main>`);
  await new Promise((r) => setTimeout(r, 500));
  assert.notEqual(await page.textContent("#stage"), "Draft only");
  script.push(() => fauxAssistantMessage([present()]));
  await said("show me");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Draft only");
  await settle();
  const result = app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
  assert.match(result.content[0].text, /They now see v\d+ on a (desktop|tablet|phone) \(\d+×\d+ stage, (dark|light)\)/);
  assert.equal(result.content.at(-1).type, "image");
  assert.equal(log().at(-1).type, "screen");
});

e2e("pieces are offered as skills, and present can set a wake-up", async () => {
  let prompt = "";
  script.push((ctx) => {
    prompt = JSON.stringify(ctx);
    return fauxAssistantMessage([
      fauxToolCall("write", { path: "screen/view.html", content: `<main id="m"><h1 id="t">Timer set</h1></main>` }),
      present({ wake_in_minutes: 30, why: "see if the tea is ready" }),
    ]);
  });
  await said("remind me about the tea");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Timer set");
  await settle();
  assert.match(prompt, /m-chart\/SKILL\.md/);
  assert.match(prompt, /shadcn\/SKILL\.md/);
  assert.ok(existsSync(app.world.path(".monad", "wake.json")));
  await page.waitForFunction(() => /back/.test(document.querySelector("#status")?.textContent || ""));

  let woke = "";
  script.push((ctx) => { woke = lastInput(ctx); return fauxAssistantMessage([fauxToolCall("edit", { path: "screen/view.html", edits: [{ oldText: "Timer set", newText: "Tea is ready" }] }), present()]); });
  app.agent.wakeNow();
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Tea is ready");
  await settle();
  assert.match(woke, /wake: .*tea is ready/);
  assert.equal(existsSync(app.world.path(".monad", "wake.json")), false);
  assert.equal(log().filter((e) => e.type === "wake").length, 1);
});

e2e("a present carrying html streams in as it's written, then fills one part by id", async () => {
  const items = Array.from({ length: 12 }, (_, i) => `<li class="truncate" data-note="${"a long note that streams slowly ".repeat(4)}">Item ${i}</li>`).join("");
  script.push(() => fauxAssistantMessage([present({ html: `<main id="m"><h1 id="t">Your week</h1><section id="today" aria-busy="true"><h3>Today</h3></section></main>` })]));
  await said("my week");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Your week");
  await settle();
  assert.match(readFileSync(app.world.path("screen", "view.html"), "utf8"), /<h1 id="t">Your week<\/h1>/);

  streamFrames.length = 0;
  script.push(() => fauxAssistantMessage([present({ at: "today", html: `<h3>Today</h3><ul id="list">${items}</ul>` })]));
  await said("fill today");
  await page.waitForFunction(() => document.querySelectorAll("#today li").length === 12);
  await settle();
  const ours = streamFrames.filter((f) => f.at === "today");
  assert.ok(ours.length >= 2, `streamed in ${ours.length} pieces`);
  assert.equal(await page.getAttribute("#today", "aria-busy"), null);
  const view = readFileSync(app.world.path("screen", "view.html"), "utf8");
  assert.match(view, /<h1 id="t">Your week<\/h1>/);                      // the rest of the screen stays
  assert.match(view, /<section id="today" aria-busy="true"><h3>Today<\/h3><ul id="list">/);
  const result = app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
  assert.ok(result.content.every((c) => c.type === "text"));              // a filled part comes back in words
});

e2e("a present into an id that isn't there changes nothing and says so", async () => {
  const before = readFileSync(app.world.path("screen", "view.html"), "utf8");
  script.push(() => fauxAssistantMessage([present({ at: "nowhere", html: `<p id="lost">lost</p>` })]));
  await said("fill nowhere");
  await settle();
  const result = app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /no element with id="nowhere"/);
  assert.equal(readFileSync(app.world.path("screen", "view.html"), "utf8"), before);
  assert.equal(await page.$("#lost"), null);
});

e2e("a resize reflows by itself; only a new kind of screen wakes the agent", async () => {
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: `<main id="m" class="grid grid-cols-3 gap-4"><article id="a">a</article><article id="b">b</article><article id="c">c</article></main>` }), present()]));
  await said("three across");
  await page.waitForSelector("#c");
  await settle();
  const calls = faux.state.callCount;
  await page.setViewportSize({ width: 1100, height: 700 });          // still a desktop: no turn
  await page.waitForTimeout(1500);
  assert.equal(faux.state.callCount, calls);

  let note = "";
  script.push((ctx) => { note = lastInput(ctx); return fauxAssistantMessage([present()]); });
  await page.setViewportSize({ width: 400, height: 800 });           // a phone
  const columns = await page.evaluate(() => getComputedStyle(document.querySelector("#m")).gridTemplateColumns.split(" ").length);
  assert.equal(columns, 1);                                           // already one column, before any turn
  await page.waitForFunction(() => true);
  await new Promise((r) => setTimeout(r, 1500));
  await settle();
  assert.match(note, /from desktop to phone/);
  assert.equal(log().filter((e) => e.type === "window").length, 1);
  await page.setViewportSize({ width: 1280, height: 800 });
});


e2e("a view's script reruns when its text changes, and what it set survives later presents", async () => {
  const view = (n) => `<main id="m"><p id="out">-</p><p id="other">a</p><script>const n = ${n}; let at = document.getElementById("out"); at.textContent = String(n); at.style.color = "rgb(255, 0, 0)"; (window.__seen ??= []).push(n);</script></main>`;
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: view(1) }), present()]));
  await said("one");
  await page.waitForFunction(() => document.getElementById("out")?.textContent === "1");
  await settle();
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: view(2) }), present()]));
  await said("two");
  await page.waitForFunction(() => document.getElementById("out")?.textContent === "2");
  await settle();
  assert.deepEqual(await page.evaluate(() => window.__seen), [1, 2]);       // once each, no collision
  script.push(() => fauxAssistantMessage([present({ at: "other", html: "b" })]));
  await said("just the other part");
  await page.waitForFunction(() => document.getElementById("other")?.textContent === "b");
  await settle();
  assert.deepEqual(await page.evaluate(() => [document.getElementById("out").textContent, document.getElementById("out").style.color]), ["2", "rgb(255, 0, 0)"]);
  assert.deepEqual(await page.evaluate(() => window.__seen), [1, 2]);
});

e2e("the picture is drawn by the page the person is using, even with another page open", async () => {
  const other = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const asked = { mine: 0, other: 0 };
  const count = (who) => (ws) => ws.on("framereceived", (f) => { if (f.payload.includes('"type":"look"')) asked[who]++; });
  page.on("websocket", count("mine"));
  other.on("websocket", count("other"));
  await other.goto(app.url);                                   // opened later, never touched
  await page.reload();                                         // so this page's socket is counted too
  await page.waitForSelector("#stage main");
  const box = `<main id="m"><div id="box" class="h-24"></div><script>document.getElementById("box").style.background = Math.random() < .5 ? "red" : "blue";</script></main>`;
  script.push(() => fauxAssistantMessage([fauxToolCall("write", { path: "screen/view.html", content: box }), present()]));
  await said("a box");
  await page.waitForSelector("#box");
  await settle();
  await other.close();
  const result = app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
  assert.equal(result.content.at(-1).type, "image");
  assert.deepEqual(asked, { mine: 1, other: 0 });
});

e2e("a resize during a turn is heard once the turn ends", async () => {
  const heard = [];
  script.push(() => fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 3" })]));
  for (let i = 0; i < 3; i++) script.push((ctx) => { heard.push(lastInput(ctx)); return fauxAssistantMessage(/phone/.test(lastInput(ctx)) ? [present()] : []); });
  await said("take a while");
  await page.waitForTimeout(500);
  await page.setViewportSize({ width: 400, height: 800 });           // a phone, while the agent works
  await settle();
  await page.waitForTimeout(2500);
  await settle();
  assert.ok(heard.some((t) => /from desktop to phone/.test(t)), heard.join("\n---\n"));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(1500);
  await settle();
  script.length = 0;
});

e2e("a second page opened at another kind of size wakes the agent", async () => {
  let note = "";
  script.push((ctx) => { note = lastInput(ctx); return fauxAssistantMessage([present()]); });
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 } });
  await phone.goto(page.url());
  await phone.waitForTimeout(2000);
  await settle();
  assert.match(note, /from desktop to phone/);
  await phone.close();
  script.length = 0;
});

e2e("sleep is a quiet turn of its own: it distills a skill, the screen stays, nobody is nudged, and their words wake it", async () => {
  let note = "", orb = "";
  const v = app.screen.version;
  script.push((ctx) => { note = lastInput(ctx); return fauxAssistantMessage([
    fauxToolCall("write", { path: "skills/tides/SKILL.md", content: "---\nname: tides\ndescription: Read when they ask about tides or the sea\n---\nThe harbour table is right; the app is not.\n" }),
    fauxToolCall("write", { path: "screen/view.html", content: "<main><h1>Rearranged in my sleep</h1></main>" }),
    fauxToolCall("bash", { command: "sleep 1.5" }),
    present(),
  ]); });
  const before = readFileSync(app.world.path("screen", "view.html"), "utf8");
  assert.equal(app.agent.sleepNow(), true);
  await page.waitForTimeout(700);
  orb = await page.getAttribute("#orb", "data-state");
  await settle();
  assert.match(note, /^sleep: .*nobody is watching/);
  assert.match(note, /log\/thread\.jsonl from line 1\b/);
  assert.match(note, /it is ~\d+ tokens; keep it under 2000/);
  assert.equal(orb, "sleeping");
  assert.equal(app.screen.version, v);
  assert.equal(readFileSync(app.world.path("screen", "view.html"), "utf8"), before);   // the draft is theirs too
  assert.ok(!(await page.textContent("#stage")).includes("Rearranged"));
  assert.ok(!app.agent.session.messages.some((m) => m.customType === "monad_nudge" && m.timestamp > Date.now() - 5000));
  assert.equal(log().filter((e) => e.type === "sleep").length, 1);
  const commits = execFileSync("git", ["--git-dir=.monad/history", "log", "-1", "--name-only", "--format=%s"], { cwd: app.world.dir, encoding: "utf8" });
  assert.match(commits, /^notes: sleep\n+skills\/tides\/SKILL\.md/m);

  // the skill it distilled is offered from the next run on; and their words during a sleep make the turn theirs
  let prompt = "";
  script.push((ctx) => { prompt = JSON.stringify(ctx); return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 2" })]); });
  script.push(() => fauxAssistantMessage([present({ html: `<main id="m"><h1>Low tide at 4</h1></main>` })]));
  assert.equal(app.agent.sleepNow(), true);
  await page.waitForTimeout(500);
  await said("when is low tide?");
  await page.waitForSelector("text=Low tide at 4");
  await settle();
  assert.match(prompt, /skills\/tides\/SKILL\.md/);
  assert.equal(prompt.match(/nobody is watching/g).length, 1);              // an earlier sleep leaves no trace in the story
  assert.equal(prompt.match(/Rearranged in my sleep/g), null);
  assert.ok(app.screen.version > v);
  script.length = 0;
});
});

test("the mind chosen on the connect screen is kept for the next start", async () => {
  const keys = mkdtempSync(join(tmpdir(), "monad-mind-keys-"));
  process.env.PI_CODING_AGENT_DIR = keys;
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  writeFileSync(join(keys, "monad-model"), `${f.model}\n`);
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-mind-")), port: 0, modelRuntime: f.runtime });
  try {
    assert.equal(app.model, f.model, "started on the remembered mind without a flag");
    app.agent.remember("claude-bridge/claude-opus-5-5");
    assert.equal(readFileSync(join(keys, "monad-model"), "utf8").trim(), "claude-bridge/claude-opus-5-5");
  } finally { await app.close(); delete process.env.PI_CODING_AGENT_DIR; }
  // an unknown remembered mind is ignored rather than fatal
  process.env.PI_CODING_AGENT_DIR = keys;
  writeFileSync(join(keys, "monad-model"), "nowhere/nothing\n");
  const g = await fauxRuntime({ tokensPerSecond: 5000 });
  const again = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-mind-")), port: 0, modelRuntime: g.runtime });
  await again.close();
  delete process.env.PI_CODING_AGENT_DIR;
});
