// End to end with a scripted model: the real host, the real page in a headless browser.
// Run: npm test   (the page tests need Playwright with Chromium; they skip without it)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, cpSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fillById, resolveScreenFile, createScreen } from "../src/screen.js";
import { openWorld } from "../src/world.js";
import { promote } from "../src/boot.js";
import { iconSvg, iconProblems } from "../src/icons.js";
import { startMonad } from "../src/monad.js";
import { meterLine, projectContext, shouldRebase } from "../src/context.js";
import { fauxRuntime, fauxAssistantMessage, fauxToolCall, lastInput } from "./faux.js";

const here = new URL("..", import.meta.url).pathname;
const seed = join(here, "src", "seed");
const present = (args = {}) => fauxToolCall("present", args);

test("fillById replaces element children and handles > in attributes and comments", () => {
  const src = `<main>\n  <div id="a" data-hint="a > b"><!-- <div> --><div>x</div><div>y</div></div>\n  <p id="b">keep</p>\n</main>`;
  assert.equal(fillById(src, "a", `<b>new</b>`), `<main>\n  <div id="a" data-hint="a > b"><b>new</b></div>\n  <p id="b">keep</p>\n</main>`);
  assert.equal(fillById(src, "nope", "x"), null);
});

test("resolveScreenFile normalizes ui/ filenames and rejects path traversal", () => {
  assert.equal(resolveScreenFile("flights"), "flights.html");
  assert.equal(resolveScreenFile("ui/budget.html"), "budget.html");
  assert.equal(resolveScreenFile("plans/day1.html"), "plans/day1.html");
  assert.equal(resolveScreenFile("../secret.html"), null);
  assert.equal(resolveScreenFile("a/../../b.html"), null);
});

test("icons are Lucide by name, and a wrong name comes back with the nearest real ones", () => {
  assert.match(iconSvg("calendar"), /^<svg [^>]*viewBox="0 0 24 24"[^>]*>.*currentColor/);
  assert.ok(iconSvg("check-circle"), "aliases resolve");
  assert.equal(iconSvg("../etc/passwd"), null);
  const [problem, ...rest] = iconProblems('<m-icon name="calender"></m-icon> <m-icon name="sun"></m-icon>');
  assert.equal(rest.length, 0);
  assert.match(problem, /calender.*nearest: calendar/);
});

test("Warm Episode + Screen Rebase: append-only while warm, folds + rebases on cold boundary", () => {
  let t = Date.UTC(2026, 11, 11, 9, 0);
  const exchange = (n, said) => [
    { role: "user", content: [{ type: "text", text: said }], timestamp: t += 60_000 },
    { role: "custom", customType: "monad_now", content: `Now: ${n}`, display: false, timestamp: t },
    { role: "assistant", content: [{ type: "toolCall", id: `p${n}`, name: "present", arguments: { file: "plan.html", html: `<h1>${n}</h1>` } }], timestamp: t },
    { role: "toolResult", toolCallId: `p${n}`, toolName: "present", details: { v: n, file: "plan.html" }, content: [{ type: "text", text: "shown" }], timestamp: t },
  ];
  const three = [...exchange(1, "plan dinner"), ...exchange(2, "make it vegan"), ...exchange(3, "add wine")];
  // warm: strictly append-only (only nowFirst reordering per turn)
  const warm = projectContext(three, { rebaseAt: 0 });
  assert.equal(warm.filter((m) => m.customType === "monad_record").length, 0);
  assert.equal(warm.length, three.length);
  // cold boundary trigger checks
  assert.equal(shouldRebase({ lastCallAt: 1000, contextTokens: 10_000, contextWindow: 200_000, now: 60_000, ttlMs: 300_000 }), false);
  assert.equal(shouldRebase({ lastCallAt: 1000, contextTokens: 10_000, contextWindow: 200_000, now: 400_000, ttlMs: 300_000 }), true);
  assert.equal(shouldRebase({ lastCallAt: 1000, contextTokens: 120_000, contextWindow: 200_000, now: 2000, ttlMs: 300_000 }), true);
  // rebase before exchange 3: exchanges 1 & 2 fold into 1-line records + snapshot, exchange 3 stays whole
  const rebased = projectContext(three, { rebaseAt: 8, snapshot: "Rebased snapshot" });
  const records = rebased.filter((m) => m.customType === "monad_record");
  assert.equal(records.length, 2);
  assert.match(records[0].content, /they said "plan dinner" → you showed v1 \(plan\.html\)/);
  assert.ok(rebased.some((m) => m.customType === "monad_rebase" && m.content === "Rebased snapshot"));
  assert.match(meterLine({ started: Date.now() - 5000, steps: [1], context: 20_000, wrote: 500, cost: 0.04, fresh: 2000, read: 18_000, cached: 0 }, 200_000), /\(90% cached\)/);
  assert.doesNotMatch(meterLine({ started: Date.now(), steps: [1], context: 20_000, wrote: 500, cost: 0, fresh: 20_000, read: 0, cached: 0 }, 200_000), /cached/);
});

test("MCP servers in the keys folder's mcp.json connect through pi, and scripts call their tools", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-mcp-")), keys = mkdtempSync(join(tmpdir(), "monad-keys-"));
  process.env.PI_CODING_AGENT_DIR = keys;
  writeFileSync(join(keys, "mcp.json"), JSON.stringify({ mcpServers: { notes: { command: process.execPath, args: [join(here, "test", "fixtures", "notes-mcp.mjs")], env: { NOTES_TOKEN: "${MCP_TEST_TOKEN}" } } } }));
  process.env.MCP_TEST_TOKEN = "secret";
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  f.faux.setResponses([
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
    assert.match(prompt, /^You are Monad\./);
    assert.match(prompt, /mcp__notes \(codemode\)/);
    const result = mcp.agent.session.messages.find((m) => m.role === "toolResult" && m.toolName === "codemode");
    const text = result.content.map((c) => c.text).join("");
    assert.match(text, /tides: 42 \(authorised\)/);
    assert.match(text, /"meterInside":false/);
    assert.match(text, /\[meter\]/);
  } finally { await mcp.close(); delete process.env.MCP_TEST_TOKEN; delete process.env.PI_CODING_AGENT_DIR; }
});

test("a world is its own plain git repo versioning ui/ and mind.md", () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-world-"));
  const world = openWorld(dir, seed);
  assert.deepEqual(world.pages(), ["home.html"]);
  assert.equal(world.commit("nothing"), null);
  writeFileSync(world.path("ui", "flights.html"), "<h1>Flights</h1>");
  const commit = world.commit("v2 flights.html: compare fares");
  assert.match(commit, /^[0-9a-f]{7,}$/);
  assert.equal(world.fileAt(commit, "flights.html"), "<h1>Flights</h1>");
  assert.deepEqual(world.pages(), ["flights.html", "home.html"]);
  const screens = world.screens();
  assert.equal(screens.at(-1).v, 2);
  assert.equal(screens.at(-1).file, "flights.html");
});

test("a new version takes over only if the running version's checks pass", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-promote-"));
  cpSync(here, dir, { recursive: true, filter: (p) => !/\/(node_modules|\.git|\.monad|world|screen|log)(\/|$)/.test(p.slice(here.length - 1)) });
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "this tree");
  writeFileSync(join(dir, "src", "server.js"), "export function createHost() { throw new Error('broken on purpose'); }\n");
  git("commit", "-qam", "broken");
  const bad = await promote({ repo: dir, root: here, sha: git("rev-parse", "HEAD"), whenIdle: () => assert.fail("a failing version never takes over") });
  assert.equal(bad.ok, false);
  assert.match(bad.why, /broken on purpose/);
  git("revert", "--no-edit", "HEAD");
  const good = await promote({ repo: dir, root: here, sha: git("rev-parse", "HEAD"), whenIdle: () => {} });
  assert.equal(good.ok, true, good.why);
});

test("after a restart the screen carries on from the last committed version and active file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-restart-"));
  const world = openWorld(dir, seed);
  writeFileSync(world.path("ui", "budget.html"), "<h1>Budget v7</h1>");
  world.commit("v7 budget.html: show budget");
  writeFileSync(world.path("ui", "budget.html"), "<h1>an unpresented draft</h1>");
  const screen = createScreen(world);
  screen.restore();
  assert.equal(screen.version, 7);
  assert.equal(screen.file, "budget.html");
  assert.equal(screen.html, "<h1>Budget v7</h1>");
  assert.equal((await screen.present()).v, 8);
});

// ---------------------------------------------------------------- end to end

let app, faux, browser, page;
const streamFrames = [];
const chromium = await import("playwright").then((m) => m.chromium, () => null);
const script = [];
const said = (text) => page.fill("#input", text).then(() => page.press("#input", "Enter"));
const settle = async () => { await new Promise((r) => setTimeout(r, 50)); await app.agent.session.waitForIdle(); await new Promise((r) => setTimeout(r, 400)); };
const toolResults = () => app.agent.session.messages.filter((m) => m.role === "toolResult").map((m) => m.content.map((c) => c.text).join(""));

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
  await page.goto(app.url);
  await page.waitForSelector("#stage m-clock");
});

after(async () => { await browser?.close(); await app?.close(); });

const e2e = test;

e2e("the person speaks, the agent writes ui/home.html, the screen morphs, and world/.git commits", async () => {
  script.push(() => fauxAssistantMessage([
    fauxToolCall("write", { path: "ui/home.html", content: `<main id="m"><h1 id="t">Hello</h1><button id="go" class="btn" data-variant="outline" data-action="go" data-target="x" data-pick="big">Go</button></main>` }),
    present(),
  ]));
  await said("hello");
  await page.waitForSelector("#t");
  await settle();
  const commits = execFileSync("git", ["log", "--format=%s"], { cwd: app.world.dir, encoding: "utf8" });
  assert.match(commits, /^v2 home\.html: hello$/m);
});

e2e("each step ends with one meter line, and web + promote are on PATH", async () => {
  script.push(() => fauxAssistantMessage([fauxToolCall("bash", { command: "command -v web && command -v promote" }), present()]));
  await said("meter");
  await settle();
  const [shell, shown] = toolResults().slice(-2);
  assert.match(shell, /bin\/web\n.*bin\/promote/);
  assert.doesNotMatch(shell, /\[meter\]/);
  assert.match(shown, /\[meter\] \d+s into this turn, step 1, context [\d.k]+( of [\d.k]+)? tokens/);
});

e2e("a tap reaches the agent as a ui_event", async () => {
  let seen = "";
  script.push((ctx) => { seen = lastInput(ctx); return fauxAssistantMessage([fauxToolCall("edit", { path: "ui/home.html", edits: [{ oldText: "Hello", newText: "Going" }] }), present()]); });
  await page.click("#go");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Going");
  await settle();
  assert.match(seen, /ui_event .*"action":"go".*"target":"x".*"pick":"big"/);
  assert.doesNotMatch(seen, /variant/);
});

e2e("free ui/ pages: create multiple pages and switch back by filename alone", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "flights.html", html: `<main id="m"><h1 id="t">Flights</h1><button class="btn" data-action="book">Book</button></main>` })]));
  await said("show flights");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Flights");
  await settle();
  assert.equal(app.screen.file, "flights.html");

  script.push(() => fauxAssistantMessage([present({ file: "budget.html", html: `<main id="m"><h1 id="t">Budget</h1><button class="btn" data-action="edit">Edit</button></main>` })]));
  await said("show budget");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Budget");
  await settle();
  assert.equal(app.screen.file, "budget.html");

  // switch back with zero HTML tokens
  script.push(() => fauxAssistantMessage([present({ file: "flights.html" })]));
  await said("back to flights");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Flights");
  await settle();
  assert.equal(app.screen.file, "flights.html");
  assert.ok(app.world.pages().includes("flights.html") && app.world.pages().includes("budget.html"));
});

e2e("live JSON updates: a page fetches /ui/stats.json and reacts to monad.on('change') with no model turn", async () => {
  writeFileSync(app.world.path("ui", "stats.json"), JSON.stringify({ n: 1200 }));
  const html = `<main id="m"><h1 id="n">0</h1><script>
    async function sync() { const d = await fetch("/ui/stats.json").then((r) => r.json()); document.getElementById("n").textContent = String(d.n); }
    sync();
    monad.on("change", (p) => { if (p === "/ui/stats.json") sync(); });
  </script></main>`;
  script.push(() => fauxAssistantMessage([present({ file: "stats.html", html })]));
  await said("live stats");
  await page.waitForFunction(() => document.querySelector("#n")?.textContent === "1200");
  await settle();
  const calls = faux.state.callCount;
  writeFileSync(app.world.path("ui", "stats.json"), JSON.stringify({ n: 1500 }));
  await page.waitForFunction(() => document.querySelector("#n")?.textContent === "1500");
  assert.equal(faux.state.callCount, calls);
});

e2e("a screen that doesn't fit is never shown: it is laid out unseen first, and the agent hears what to fix", async () => {
  const tall = Array.from({ length: 60 }, (_, i) => `<p>line ${i}</p>`).join("");
  const boxed = `<div class="card h-24"><section>${Array.from({ length: 12 }, (_, i) => `<p>row ${i}</p>`).join("")}</section></div>`;
  const versionBefore = app.screen.version, commitsBefore = app.world.screens().length;
  let nudge = "";
  script.push(() => fauxAssistantMessage([
    fauxToolCall("write", { path: "ui/overflow.html", content: `<main id="m" class="stack">${boxed}${tall}</main>` }),
    present({ file: "overflow.html" }),
  ]));
  script.push((ctx) => { nudge = lastInput(ctx); return fauxAssistantMessage([present({ file: "overflow.html", html: `<main id="m"><p id="fits">Fits</p><button>Dead</button></main>` })]); });
  await said("too much");
  await settle();
  const [refused, shown] = toolResults().slice(-2);
  assert.match(refused, /^Not shown: ui\/overflow\.html doesn't fit their/);
  assert.match(refused, /cut off: the screen is \d+px too tall/);
  assert.match(refused, /cut off: div\.card\.h-24 .*hides \d+px of what it holds/);
  assert.match(nudge, /no present ran/);
  assert.equal(app.screen.version, versionBefore + 1, "the screen that doesn't fit never went out");
  assert.equal(app.world.screens().length, commitsBefore + 1);
  assert.equal(await page.evaluate(() => !!document.getElementById("proof")), false);
  assert.equal(await page.textContent("#fits"), "Fits");          // the one that fits is what they see
  assert.match(shown, /1 button has no data-action/);
});

e2e("text is private thought, and a turn that never presents is nudged once", async () => {
  const nudgesBefore = app.agent.session.messages.filter((m) => m.customType === "monad_nudge").length;
  script.push(() => fauxAssistantMessage("Here is the answer in prose."));
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1 id="t">On screen</h1></main>` })]));
  await said("answer in text");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "On screen");
  await settle();
  const nudges = app.agent.session.messages.filter((m) => m.customType === "monad_nudge").length - nudgesBefore;
  assert.equal(nudges, 1);
});

e2e("Warm Episode stays strictly append-only; cold boundary rebases to 1-line records + live screen", async () => {
  const seen = [];
  for (let i = 0; i < 3; i++) {
    script.push((ctx) => { seen.push(structuredClone(ctx)); return fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1 id="t">Warm ${i}</h1></main>` })]); });
    await said(`warm ${i}`);
    await settle();
  }
  const story = (ctx) => ctx.messages.filter((m) => m.role !== "system");
  for (let i = 1; i < seen.length; i++) {
    const [before, after] = [story(seen[i - 1]), story(seen[i])];
    assert.equal(seen[i].systemPrompt, seen[i - 1].systemPrompt, "system prompt stays static");
    assert.equal(JSON.stringify(after.slice(0, before.length)), JSON.stringify(before), "warm turns strictly append to prefix");
  }

  // simulate cold boundary (TTL expired)
  app.agent.forceRebase();
  let afterRebase = null;
  script.push((ctx) => { afterRebase = structuredClone(ctx); return fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1 id="t">Fresh</h1></main>` })]); });
  await said("after a break");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Fresh");
  await settle();
  const serialized = JSON.stringify(afterRebase.messages);
  assert.match(serialized, /Earlier, \d\d:\d\d: they said/, "earlier turns folded to 1-line records");
  assert.match(serialized, /Rebased to current world state[\s\S]*Warm 2/, "rebase carries live screen snapshot");
});

e2e("tapping a card with detail opens it in place without waking the agent", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="m" class="grid"><article id="card"><h3>Card</h3><div class="detail"><p id="deep">Deep detail</p></div></article></main>` })]));
  await said("card");
  await page.waitForSelector("#card");
  await settle();
  const calls = faux.state.callCount;
  await page.click("#card h3");
  await page.waitForSelector("#zoom:not([hidden]) .zoomed .detail p");
  await page.waitForTimeout(300);
  assert.equal(faux.state.callCount, calls);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#zoom[hidden]", { state: "attached" });
});

e2e("looking back scrubs world/.git commits and returns to live", async () => {
  await page.keyboard.press("Alt+ArrowLeft");
  await page.waitForSelector("#stage[data-past]");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#stage:not([data-past]) #card");
});

e2e("draft edits stay private until present, which returns a screenshot", async () => {
  writeFileSync(app.world.path("ui", "home.html"), `<main id="m"><h1 id="t">Draft only</h1></main>`);
  await new Promise((r) => setTimeout(r, 400));
  assert.notEqual(await page.textContent("#stage"), "Draft only");
  script.push(() => fauxAssistantMessage([present()]));
  await said("show me");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Draft only");
  await settle();
  const result = app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
  assert.match(result.content[0].text, /They now see ui\/home\.html \(v\d+\) on a (desktop|tablet|phone)/);
  assert.equal(result.content.at(-1).type, "image");
});

e2e("pieces in ui/ are offered as skills, and present can set a wake-up", async () => {
  let prompt = "";
  script.push((ctx) => {
    prompt = JSON.stringify(ctx);
    return fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1 id="t">Timer set</h1></main>`, wake_in_minutes: 30, why: "see if the tea is ready" })]);
  });
  await said("remind me about the tea");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Timer set");
  await settle();
  assert.match(prompt, /m-chart\/SKILL\.md/);
  assert.match(prompt, /shadcn\/SKILL\.md/);
  assert.ok(existsSync(app.world.path(".state", "wake.json")));
  await page.waitForFunction(() => /back/.test(document.querySelector("#status")?.textContent || ""));

  let woke = "";
  script.push((ctx) => { woke = lastInput(ctx); return fauxAssistantMessage([fauxToolCall("edit", { path: "ui/home.html", edits: [{ oldText: "Timer set", newText: "Tea is ready" }] }), present()]); });
  app.agent.wakeNow();
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Tea is ready");
  await settle();
  assert.match(woke, /wake: .*tea is ready/);
  assert.equal(existsSync(app.world.path(".state", "wake.json")), false);
});

e2e("present carrying html streams in, then fills one part by id", async () => {
  const items = Array.from({ length: 12 }, (_, i) => `<li class="truncate" data-note="${"a long note that streams slowly ".repeat(4)}">Item ${i}</li>`).join("");
  script.push(() => fauxAssistantMessage([present({ file: "week.html", html: `<main id="m"><h1 id="t">Your week</h1><section id="today" aria-busy="true"><h3>Today</h3></section></main>` })]));
  await said("my week");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Your week");
  await settle();

  streamFrames.length = 0;
  script.push(() => fauxAssistantMessage([present({ at: "today", html: `<h3>Today</h3><ul id="list">${items}</ul>` })]));
  await said("fill today");
  await page.waitForFunction(() => document.querySelectorAll("#today li").length === 12);
  await settle();
  const ours = streamFrames.filter((f) => f.at === "today");
  assert.ok(ours.length >= 2, `streamed in ${ours.length} pieces`);
  assert.equal(await page.getAttribute("#today", "aria-busy"), null);
  const view = readFileSync(app.world.path("ui", "week.html"), "utf8");
  assert.match(view, /<h1 id="t">Your week<\/h1>/);
  assert.match(view, /<section id="today" aria-busy="true"><h3>Today<\/h3><ul id="list">/);
  const result = app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
  assert.ok(result.content.every((c) => c.type === "text"));
});

e2e("a present into an id that isn't there changes nothing and says so", async () => {
  const before = readFileSync(app.world.path("ui", "week.html"), "utf8");
  script.push(() => fauxAssistantMessage([present({ at: "nowhere", html: `<p id="lost">lost</p>` })]));
  await said("fill nowhere");
  await settle();
  const result = app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /no element with id="nowhere"/);
  assert.equal(readFileSync(app.world.path("ui", "week.html"), "utf8"), before);
  assert.equal(await page.$("#lost"), null);
});

e2e("a resize reflows by itself; only a new kind of screen wakes the agent", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="m" class="grid grid-cols-3 gap-4"><article id="a">a</article><article id="b">b</article><article id="c">c</article></main>` })]));
  await said("three across");
  await page.waitForSelector("#c");
  await settle();
  const calls = faux.state.callCount;
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.waitForTimeout(1500);
  assert.equal(faux.state.callCount, calls);

  let note = "";
  script.push((ctx) => { note = lastInput(ctx); return fauxAssistantMessage([present()]); });
  await page.setViewportSize({ width: 400, height: 800 });
  const columns = await page.evaluate(() => getComputedStyle(document.querySelector("#m")).gridTemplateColumns.split(" ").length);
  assert.equal(columns, 1);
  await new Promise((r) => setTimeout(r, 1500));
  await settle();
  assert.match(note, /from desktop to phone/);
  await page.setViewportSize({ width: 1280, height: 800 });
});

e2e("a view's script reruns when its text changes, and what it set survives later presents", async () => {
  const view = (n) => `<main id="m"><p id="out">-</p><p id="other">a</p><script>const n = ${n}; let at = document.getElementById("out"); at.textContent = String(n); at.style.color = "rgb(255, 0, 0)"; (window.__seen ??= []).push(n);</script></main>`;
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: view(1) })]));
  await said("one");
  await page.waitForFunction(() => document.getElementById("out")?.textContent === "1");
  await settle();
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: view(2) })]));
  await said("two");
  await page.waitForFunction(() => document.getElementById("out")?.textContent === "2");
  await settle();
  assert.deepEqual(await page.evaluate(() => window.__seen), [1, 2]);
  script.push(() => fauxAssistantMessage([present({ at: "other", html: "b" })]));
  await said("just the other part");
  await page.waitForFunction(() => document.getElementById("other")?.textContent === "b");
  await settle();
  assert.deepEqual(await page.evaluate(() => [document.getElementById("out").textContent, document.getElementById("out").style.color]), ["2", "rgb(255, 0, 0)"]);
  assert.deepEqual(await page.evaluate(() => window.__seen), [1, 2]);
});

e2e("the picture is drawn by the active page even with another page open", async () => {
  const other = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const asked = { mine: 0, other: 0 };
  const count = (who) => (ws) => ws.on("framereceived", (f) => { if (f.payload.includes('"look":true')) asked[who]++; });
  page.on("websocket", count("mine"));
  other.on("websocket", count("other"));
  await other.goto(app.url);
  await page.reload();
  await page.waitForSelector("#stage main");
  const box = `<main id="m"><div id="box" class="h-24"></div><script>document.getElementById("box").style.background = Math.random() < .5 ? "red" : "blue";</script></main>`;
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: box })]));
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
  await page.setViewportSize({ width: 400, height: 800 });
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

test("--extension is a path from where they typed it, not from inside the world", async () => {
  const at = mkdtempSync(join(tmpdir(), "monad-ext-"));
  writeFileSync(join(at, "mine.js"), `import { writeFileSync } from "node:fs"; export default () => writeFileSync(${JSON.stringify(join(at, "loaded"))}, "yes");`);
  const child = spawn(process.execPath, [join(here, "src", "monad.js"), "--no-open", "--port", "0", "--dir", join(at, "world"), "--extension", "mine.js"], { cwd: at, env: { ...process.env, MONAD_PORT: "", MONAD_MODEL: "", MONAD_KEYS: join(at, "keys"), PI_CODING_AGENT_DIR: join(at, "keys", "pi") }, stdio: "ignore" });
  try {
    for (let i = 0; i < 200 && !existsSync(join(at, "loaded")); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(existsSync(join(at, "loaded")));
  } finally { child.kill(); }
});
