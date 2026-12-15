// End to end with a scripted model: the real server, the real page in a headless browser.
// Run: npm test   (the page tests need Playwright with Chromium; they skip without it)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fillById, resolveScreenFile, createScreen } from "../src/screen.js";
import { openWorld } from "../src/world.js";
import { iconSvg, iconProblems } from "../src/icons.js";
import { startMonad } from "../src/monad.js";
import { heading, helpersIn, scriptLimit } from "../src/agent.js";
import { noteSteps, stepsFile } from "../src/steps.js";
import { standIns } from "../src/hush.js";
import { fauxRuntime, fauxAssistantMessage, fauxToolCall, lastInput, pause, until } from "./faux.js";

const here = new URL("..", import.meta.url).pathname;
const seed = join(here, "src", "seed");
const present = (args = {}) => fauxToolCall("present", args);

test("fillById replaces element children and handles > in attributes and comments", () => {
  const src = `<main>\n  <div id="a" data-hint="a > b"><!-- <div> --><div>x</div><div>y</div></div>\n  <p id="b">keep</p>\n</main>`;
  assert.equal(fillById(src, "a", `<b>new</b>`), `<main>\n  <div id="a" data-hint="a > b"><b>new</b></div>\n  <p id="b">keep</p>\n</main>`);
});

test("resolveScreenFile normalizes ui/ filenames and rejects path traversal", () => {
  assert.equal(resolveScreenFile("flights"), "flights.html");
  assert.equal(resolveScreenFile("ui/budget.html"), "budget.html");
  assert.equal(resolveScreenFile("plans/day1.html"), "plans/day1.html");
  assert.equal(resolveScreenFile("../secret.html"), null);
  assert.equal(resolveScreenFile("a/../../b.html"), null);
});

test("a codemode script keeps a large output unless it sets its own limit; other tools are untouched", () => {
  assert.match(scriptLimit("codemode", { code: "return 1" }).code, /^\/\/ @options: \{"max_output_tokens": 25000\}\nreturn 1$/);
  const own = '// @options: {"max_output_tokens": 5}\nreturn 1';
  assert.equal(scriptLimit("codemode", { code: own }).code, own);
  assert.deepEqual(scriptLimit("bash", { command: "ls" }), { command: "ls" });
});

test("icons are Lucide by name, and a wrong name comes back with the nearest real ones", () => {
  assert.match(iconSvg("calendar"), /^<svg /);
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
    () => fauxAssistantMessage([fauxToolCall("codemode", { code: `const r = await tools.mcp__notes__lookup({ topic: "tides" });
return { note: r.content[0].text, meterInside: JSON.stringify(r).includes("[meter]") }` })]),
    () => fauxAssistantMessage([]), () => fauxAssistantMessage([]), () => fauxAssistantMessage([]),
  ]);
  const mcp = await startMonad({ dir, port: 0, model: f.model, modelRuntime: f.runtime });
  try {
    mcp.agent.say("look it up");
    const result = await until("the script's result", () => mcp.agent.session.messages.find((m) => m.role === "toolResult" && m.toolName === "codemode"));
    await mcp.agent.session.waitForIdle();
    const text = result.content.map((c) => c.text).join("");
    assert.match(text, /tides: 42 \(authorised\)/);
    assert.match(text, /"meterInside":false/);
    // the server's whole guide is in the prompt, not only its first line
    const prompt = JSON.stringify(mcp.agent.session.messages);
    assert.match(prompt, /<mcp_guides>.*mcp__notes.*ask which notebook they mean/);
  } finally { await mcp.close(); delete process.env.MCP_TEST_TOKEN; delete process.env.PI_CODING_AGENT_DIR; }
});

test("after a restart the screen carries on from the last committed version and active file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-restart-"));
  const world = openWorld(dir, seed);
  writeFileSync(world.path("ui", "budget.html"), "<h1>Budget v7</h1>");
  await world.commit("v7 budget.html: show budget");
  writeFileSync(world.path("ui", "budget.html"), "<h1>an unpresented draft</h1>");
  const screen = createScreen(world);
  assert.equal(screen.version, 7);
  assert.equal(screen.file, "budget.html");
  assert.equal(screen.html, "<h1>Budget v7</h1>");
  assert.equal((await screen.present()).v, 8);
});

test("closing Monad ends each page's line, so the page knows it is offline", async () => {
  const { default: WebSocket } = await import("ws");
  const f = await fauxRuntime();
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-close-")), port: 0, model: f.model, modelRuntime: f.runtime });
  const ws = new WebSocket(`${app.url.replace("http", "ws")}/ws`, { origin: app.url });
  await new Promise((r) => ws.on("open", r));
  const closed = new Promise((r) => ws.on("close", () => r(true)));
  await app.close();
  assert.equal(await Promise.race([closed, new Promise((r) => setTimeout(r, 1000, false))]), true);
});

test("a wake-up that came due while Monad was down wakes the agent on start, knowing why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monad-wake-"));
  mkdirSync(join(dir, ".state"));
  writeFileSync(join(dir, ".state", "wake.json"), JSON.stringify({ at: Date.now() - 60_000, why: "see if the tea is ready" }));
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  let woke = "";
  f.faux.setResponses(Array.from({ length: 4 }, () => (ctx) => { woke ||= lastInput(ctx); return fauxAssistantMessage([]); }));
  const app = await startMonad({ dir, port: 0, model: f.model, modelRuntime: f.runtime });
  try {
    await until("the wake", () => woke);
    assert.match(woke, /wake: .*see if the tea is ready/);
  } finally { await app.close(); }
});

// ---------------------------------------------------------------- end to end

let app, faux, browser, page;
const streamFrames = [];
const chromium = await import("playwright").then((m) => m.chromium, () => null);
const script = [];
const said = (text) => page.fill("#input", text).then(() => page.press("#input", "Enter"));
const desktop = async () => { await page.setViewportSize({ width: 1280, height: 800 }); await until("the desktop window", () => app.screen.viewport.window[0] === 1280); };
const NOT_WOKEN = 1100;   // the server looks again 800 ms after a resize (monad.js): a wake would come within this
// the page's orb turns idle only when the server says the whole turn is over, nudges included
const settle = async () => { await page.waitForFunction(() => document.querySelector("#orb").dataset.state === "idle"); await app.agent.session.waitForIdle(); };
const lastPresent = () => app.agent.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "present").at(-1);
const toolResults = () => app.agent.session.messages.filter((m) => m.role === "toolResult").map((m) => m.content.map((c) => c.text).join(""));

describe("end to end", { skip: !chromium && !process.env.CI && "Playwright is not installed" }, () => {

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
  page = await mainPage();
  await page.waitForSelector("#stage m-clock");
});

/** Their page, watched: a page error fails the test, and stream frames are kept. */
async function mainPage() {
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  p.on("pageerror", (e) => { throw e; });
  p.on("websocket", (ws) => ws.on("framereceived", (f) => { if (f.payload.includes('"type":"stream"')) streamFrames.push(JSON.parse(f.payload)); }));
  await p.goto(app.url);
  return p;
}

after(async () => { await browser?.close(); await app?.close(); });

const e2e = test;
const WIDE = `<main id="m"><div style="width:900px;height:40px">wide</div></main>`;   // fits a desktop, cut on a phone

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

e2e("each step ends with one meter line, and web, proof and pi are on PATH", async () => {
  script.push(() => fauxAssistantMessage([fauxToolCall("bash", { command: "command -v web proof pi office" }), present()]));
  await said("meter");
  await settle();
  const [shell, shown] = toolResults().slice(-2);
  assert.match(shell, /bin\/web/);
  assert.match(shell, /bin\/proof/);
  assert.match(shell, /bin\/pi/);
  assert.match(shell, /bin\/office/);
  assert.doesNotMatch(shell, /\[meter\]/);
  assert.match(shown, /\[meter\]/);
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

  script.push(() => fauxAssistantMessage([present({ file: "flights.html" })]));
  await said("back to flights");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Flights");
  await settle();
  assert.equal(app.screen.file, "flights.html");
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
  await page.waitForTimeout(300);
  assert.equal(faux.state.callCount, calls, "data changing under a screen wakes nobody");
});

e2e("a screen that doesn't fit stays in view, faded, and the agent is told and nudged until it fits", async () => {
  const tall = Array.from({ length: 60 }, (_, i) => `<p>line ${i}</p>`).join("");
  const boxed = `<div class="card h-24"><section>${Array.from({ length: 12 }, (_, i) => `<p>row ${i}</p>`).join("")}</section></div>`;
  const versionBefore = app.screen.version;
  let nudge = "";
  script.push(() => fauxAssistantMessage([
    fauxToolCall("write", { path: "ui/overflow.html", content: `<main id="m" class="stack">${boxed}${tall}</main>` }),
    present({ file: "overflow.html" }),
  ]));
  script.push((ctx) => { nudge = lastInput(ctx); return fauxAssistantMessage([present({ file: "overflow.html", html: `<main id="m"><p id="fits">Fits</p><button>Dead</button></main>` })]); });
  await said("too much");
  await settle();
  const [cut, shown] = toolResults().slice(-2);
  assert.match(cut, /NOT FITTING/);
  assert.match(cut, /cut off: the screen is \d+px too tall/);
  assert.match(cut, /cut off: div\.card\.h-24 .*hides \d+px of what it holds/);
  assert.match(nudge, /still cut off/);
  assert.equal(app.screen.version, versionBefore + 2, "the cut screen was shown too");
  assert.equal(await page.textContent("#fits"), "Fits");
  assert.equal(await page.getAttribute("#stage", "data-cut"), null);
  assert.doesNotMatch(shown, /data-action|can be tapped/, "a plain answer is not asked for buttons");
});

e2e("plain text is a caption above the box, never the screen, and needs no present", async () => {
  const calls = faux.state.callCount;
  script.push(() => fauxAssistantMessage("Here is the answer in prose."));
  await said("answer in text");
  await settle();
  assert.equal(faux.state.callCount, calls + 1, "words alone are an answer: no nudge");
  assert.match(await page.textContent("#caption"), /Here is the answer in prose/);
  assert.doesNotMatch(await page.textContent("#stage"), /Here is the answer/);
});

e2e("long words page through the caption two lines at a time, ending whole", async () => {
  const long = Array.from({ length: 30 }, (_, i) => `Sentence ${i + 1} carries a few more words.`).join(" ");
  script.push(() => fauxAssistantMessage(long));
  await said("long answer");
  await settle();
  const first = await page.textContent("#caption");
  assert.match(first, /^Sentence 1 /);
  assert.ok(first.length < long.length, "one page, not all of it");
  assert.equal(await page.getAttribute("#caption", "title"), long, "the whole of it on hover");
  const fits = await page.evaluate(() => { const c = document.querySelector("#caption"); return c.scrollHeight <= c.clientHeight + 1; });
  assert.ok(fits, "a page fits its two lines");
});

e2e("a table whose filter hides every row is reported empty", async () => {
  const html = `<m-table id="bikes"><table><thead><tr><th>Bike</th><th>Range</th></tr></thead><tbody><tr><td>Trek FX+ 2</td><td>65 km</td></tr><tr><td>B</td><td>not stated</td></tr><tr><td>C</td><td>90 km</td></tr></tbody></table></m-table>
<script>customElements.whenDefined("m-table").then(() => bikes.filter((r) => r.Range >= 500))</script>`;
  script.push(() => fauxAssistantMessage([present({ file: "bikes.html", html })]));
  await said("bikes");
  await settle();
  const result = lastPresent();
  assert.match(result.content.map((c) => c.text).join(""), /shows 0 of 3 rows/);
  const range = await page.evaluate(() => bikes.rows.map((r) => r.Range));
  assert.deepEqual(range, [65, null, 90], "a gap doesn't turn the column into text");
  assert.equal(await page.evaluate(() => bikes.querySelector("th").dataset.sort), "text", "a digit inside a name isn't a number");
});

e2e("a page message that fails is a notice, never the end of Monad", async () => {
  const { WebSocket } = await import("ws");
  const ws = new WebSocket(`${app.url.replace("http", "ws")}/ws`);
  await new Promise((r, j) => { ws.on("open", r); ws.on("error", j); });
  ws.send(JSON.stringify({ type: "event", action: 1 }));
  ws.send("null");
  ws.send(JSON.stringify({ type: "hello", viewport: {} }));
  ws.send(JSON.stringify({ type: "render", v: app.screen.version }));
  await pause(1000);   // the refit check runs 800 ms after a render
  ws.close();
  assert.equal((await fetch(`${app.url}/healthz`)).status, 200, "still up");
  assert.equal(heading("<h1>Mail &#99999999; &amp; more</h1>"), "Mail &#99999999; & more", "a code point past Unicode is left as written");
});

e2e("a screen's script that taps on load is heard once, from their page, never from the server's own", async () => {
  const pings = () => app.agent.session.messages.filter((m) => m.customType === "ui_event" && m.details?.action === "ping").length;
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main><h1 id="pinged">Ping</h1><script>monad.send("ping")</script></main>` })]));
  await said("ping on load");
  await page.waitForSelector("#pinged");
  await until("the tap", pings);
  await page.waitForTimeout(1000);   // the probe lays the screen out too, and would tap by now
  await settle();
  assert.equal(pings(), 1);
  script.length = 0;
});

e2e("a turn with no words and no present is nudged once", async () => {
  let nudge = "";
  script.push(() => fauxAssistantMessage([]));
  script.push((ctx) => { nudge = lastInput(ctx); return fauxAssistantMessage("Done."); });
  await said("silent");
  await settle();
  assert.match(nudge, /Nothing reached them/);
});

e2e("a file dropped in inbox/ wakes the agent with what it says, and is gone", async () => {
  let heard = "";
  script.push((ctx) => { heard = lastInput(ctx); return fauxAssistantMessage("Noted."); });
  writeFileSync(app.world.path("inbox", "flights"), "flights are done: files/flights.md");
  await until("the inbox news", () => heard);
  await settle();
  assert.match(heard, /inbox\/flights: flights are done: files\/flights\.md/);
  assert.equal(existsSync(app.world.path("inbox", "flights")), false);
});

e2e("no shell holds a key: the mind's bash and every helper's start without them", async () => {
  process.env.TEST_SECRET_API_KEY = "sekret";
  const hush = process.env.MONAD_HUSH;
  process.env.MONAD_HUSH = "TEST_SECRET_API_KEY";
  try {
    script.push(() => fauxAssistantMessage([fauxToolCall("bash", { command: 'echo "[$TEST_SECRET_API_KEY]"' }), present()]));
    await said("show me your env");
    await settle();
    const shell = toolResults().at(-2);
    assert.match(shell, /\[\]/);
    assert.doesNotMatch(shell, /sekret/);
  } finally { delete process.env.TEST_SECRET_API_KEY; process.env.MONAD_HUSH = hush ?? ""; }
});

e2e("keys stay with Monad: its door adds a key only for that key's own service, and a helper gets stand-ins", async () => {
  const http = await import("node:http");
  const seen = [];
  const upstream = http.createServer((req, res) => { seen.push(req.headers.authorization); res.end("ok"); });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  process.env.FAKE_API_KEY = "real-secret";
  process.env.MONAD_KEY_HOSTS = "FAKE_API_KEY=127.0.0.1";
  try {
    const door = `${app.url}/keys/${process.env.MONAD_TOKEN}/http/127.0.0.1:${upstream.address().port}/v1`;
    const ok = await fetch(door, { headers: { authorization: "Bearer monad-key:FAKE_API_KEY" } });
    assert.equal(await ok.text(), "ok");
    assert.deepEqual(seen, ["Bearer real-secret"]);
    const elsewhere = await fetch(door, { headers: { authorization: "Bearer monad-key:OPENROUTER_API_KEY" } });
    assert.equal(elsewhere.status, 403, "a key never goes to another service");
    const stranger = await fetch(door.replace(process.env.MONAD_TOKEN, "0000"), { headers: { authorization: "Bearer monad-key:FAKE_API_KEY" } });
    assert.notEqual(stranger.status, 200);
    assert.equal(seen.length, 1);
    const helper = await (await fetch(`${app.url}/helper`, { headers: { "x-monad-token": process.env.MONAD_TOKEN } })).json();
    assert.ok(helper.keys.includes("FAKE_API_KEY"));
    assert.deepEqual(standIns({ FAKE_API_KEY: "held" }), { FAKE_API_KEY: "monad-key:FAKE_API_KEY" });
  } finally { upstream.close(); delete process.env.FAKE_API_KEY; delete process.env.MONAD_KEY_HOSTS; }
});

e2e("a helper in the background that fails says so in the inbox, never ready", async () => {
  let heard = "";
  script.push((ctx) => { heard = lastInput(ctx); return fauxAssistantMessage("It failed."); });
  const bin = new URL("../src/bin/pi", import.meta.url).pathname;
  const out = await new Promise((done) => execFile(bin, ["--bg", "nowhere", "-p", "--model", "nope/nope", "hi"], { cwd: app.world.dir, encoding: "utf8" }, (e, o) => done(o)));
  assert.match(out, /nowhere is on it/);
  await until("the shell's answer", () => /nowhere/.test(heard), 20000);
  assert.match(heard, /inbox\/nowhere: nowhere failed/);
  for (const f of ["pid", "out", "err", "steps"]) assert.equal(existsSync(app.world.path(".state", "helpers", `nowhere.${f}`)), false, `no .${f} left once its news is in`);
  await settle();
});

test("a helper's steps are a few words each, and only steps of its own; the mind sees who is at work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "steps-")), on = {};
  noteSteps({ on: (event, fn) => { on[event] = fn; } }, stepsFile(dir, "prices"));
  on.tool_execution_start({ toolName: "bash", args: { command: 'export KEY=sk-123; web search "gpu prices" -n 5' } });
  on.tool_execution_start({ toolName: "bash", args: { command: "web read https://lambdalabs.com/pricing" }, parentToolCallId: "x" });
  on.tool_execution_start({ toolName: "read", args: { path: "mind/office.md" } });
  on.tool_execution_start({ toolName: "bash", args: { command: "web read https://www.lambdalabs.com/pricing" } });
  writeFileSync(join(dir, "prices.pid"), "1");
  assert.deepEqual(helpersIn(dir), [{ name: "prices", steps: ['Searching the web for "gpu prices"', "Reading lambdalabs.com"] }]);
  assert.ok(!readFileSync(stepsFile(dir, "prices"), "utf8").includes("sk-123"), "a command never reaches the file");
  assert.deepEqual(helpersIn(join(dir, "none")), []);
  writeFileSync(join(dir, "gone.pid"), String(spawnSync("true").pid));   // a watcher that died without cleaning up
  assert.deepEqual(helpersIn(dir).map((h) => h.name), ["prices"], "only helpers whose process is there: a dead one never keeps the voice open");
});

test("one helper to a name: a second with a live one's name is refused, and the first keeps its pid", async () => {
  const world = mkdtempSync(join(tmpdir(), "helper-"));
  mkdirSync(join(world, ".state", "helpers"), { recursive: true });
  writeFileSync(join(world, ".state", "helpers", "report.pid"), String(process.pid));
  const bin = new URL("../src/bin/pi", import.meta.url).pathname;
  const { code, err } = await new Promise((done) => execFile(bin, ["--bg", "report", "-p", "hi"], { cwd: world, encoding: "utf8" }, (e, o, err) => done({ code: e?.code ?? 0, err })));
  assert.equal(code, 1);
  assert.match(err, /report is still at work/);
  assert.equal(readFileSync(join(world, ".state", "helpers", "report.pid"), "utf8"), String(process.pid));
});

e2e("proof checks a page file against their stage, and can picture it, without showing it", async () => {
  writeFileSync(app.world.path("ui", "draft.html"), `<main id="m">${Array.from({ length: 80 }, (_, i) => `<p>line ${i}</p>`).join("")}</main>`);
  writeFileSync(app.world.path("ui", "small.html"), `<main id="m"><h1>Small</h1></main>`);
  const bin = new URL("../src/bin/proof", import.meta.url).pathname;
  // never execFileSync here: proof calls back into this very process
  const run = (args) => new Promise((done) => execFile(bin, args, { cwd: app.world.dir, encoding: "utf8" }, (e, out) => done({ out, code: e?.code ?? 0 })));
  const bad = await run(["draft"]);
  assert.equal(bad.code, 2, bad.out);
  assert.match(bad.out, /cut off/);
  const good = await run(["small.html", "--picture", "files/small.jpg"]);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /Fits their \d+×\d+ stage/);
  assert.match(good.out, /Picture: files\/small\.jpg/);
  assert.deepEqual([...readFileSync(app.world.path("files", "small.jpg")).subarray(0, 2)], [0xff, 0xd8]);
  assert.notEqual(app.screen.file, "draft.html");
});

e2e("the prompt stays byte-stable and each turn only appends, so the cache keeps hitting", async () => {
  const seen = [];
  for (let i = 0; i < 3; i++) {
    script.push((ctx) => { seen.push(structuredClone(ctx)); return fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1 id="t">Warm ${i}</h1></main>` })]); });
    await said(`warm ${i}`);
    await settle();
  }
  for (let i = 1; i < seen.length; i++) {
    const [before, after] = [seen[i - 1].messages, seen[i].messages];
    assert.equal(JSON.stringify(after.slice(0, before.length)), JSON.stringify(before));
  }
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

e2e("looking back while a new screen settles never reports the past screen as the new one", async () => {
  const empty = `<m-table id="t"><table><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table></m-table>
<script>customElements.whenDefined("m-table").then(() => t.filter(() => false))</script>`;
  // two screens with that problem: the one a step back depends on whether the new one is committed yet
  for (const file of ["empty.html", "empty2.html"]) {
    script.push(() => fauxAssistantMessage([present({ file, html: empty })]));
    await said(`show ${file}`);
    await settle();
    assert.match(lastPresent().content.map((c) => c.text).join(""), /shows 0 of 1 rows/);
  }
  // an image that never answers holds the new screen's report for 2.5 s: time enough to look back
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="slow"><h1>Slow</h1><img src="http://10.255.255.1/x.png" alt=""></main>` })]));
  await page.evaluate(() => {
    const send = (window.realSend = WebSocket.prototype.send);
    window.sentReports = [];
    WebSocket.prototype.send = function (d) { if (typeof d === "string" && d.includes('"type":"render"')) window.sentReports.push(d); return send.call(this, d); };
  });
  await said("a slow screen");
  await page.waitForSelector("#stage #slow");
  await page.keyboard.press("Alt+ArrowLeft");
  await page.waitForSelector("#stage[data-past] m-table");
  await settle();
  await pause(300);   // their page's report, had it gone, comes 2.5 s after the view: in by now
  assert.doesNotMatch(lastPresent().content.map((c) => c.text).join(""), /shows 0 of 1 rows/, "the past screen's problem isn't the new screen's");
  // with a probe the server goes by the probe's report, so their page's own reports are what show it
  const sent = await page.evaluate(() => { WebSocket.prototype.send = window.realSend; return window.sentReports; });
  assert.ok(!sent.some((r) => r.includes("shows 0 of 1 rows")), "their page reported the past screen as the new one");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#stage:not([data-past]) #slow");
});

e2e("draft edits stay private until present, which returns a screenshot", async () => {
  writeFileSync(app.world.path("ui", "home.html"), `<main id="m"><h1 id="t">Draft only</h1></main>`);
  await pause(400);
  assert.notEqual(await page.textContent("#stage"), "Draft only");
  script.push(() => fauxAssistantMessage([present()]));
  await said("show me");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Draft only");
  await settle();
  const result = lastPresent();
  assert.equal(result.content.at(-1).type, "image");
});

e2e("present can set a wake-up, and the screen says when it checks back", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1 id="t">Timer set</h1></main>`, wake_in_minutes: 30, why: "see if the tea is ready" })]));
  await said("remind me about the tea");
  await page.waitForFunction(() => document.querySelector("#t")?.textContent === "Timer set");
  await settle();
  await page.waitForFunction(() => /back/.test(document.querySelector("#status")?.textContent || ""));
});

e2e("a wake holds through a turn about something else, and the agent is reminded of it", async () => {
  let note = "";
  script.push((ctx) => { note = JSON.stringify(ctx.messages); return fauxAssistantMessage([present()]); });
  await said("unrelated: what's 15% of 84?");
  await settle();
  assert.ok(app.agent.wake, "the wake is still set");
  assert.match(note, /You asked to be woken at .*see if the tea is ready/);
  script.push(() => fauxAssistantMessage([present({ wake_in_minutes: 0 })]));
  await said("forget the tea");
  await settle();
  assert.equal(app.agent.wake, null, "wake_in_minutes 0 clears it");
});

e2e("an old button spelling set again by a page's own script still looks like a button", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><button id="f" class="btn-sm-outline">40+ km</button></main>` })]));
  await said("filters");
  await settle();
  assert.equal(await page.evaluate(() => [document.querySelector("#f").className, document.querySelector("#f").dataset.variant].join("|")), "btn|outline");
  await page.evaluate(() => { document.querySelector("#f").className = "btn-sm-ghost"; });
  await page.waitForFunction(() => document.querySelector("#f").className === "btn");
  assert.equal(await page.evaluate(() => [document.querySelector("#f").dataset.variant, document.querySelector("#f").dataset.size].join("|")), "ghost|sm");
});

e2e("a tap carries what they set on the page, and a table's sort and filter", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><input id="kg" type="range" min="10" max="30" value="30">
    <m-table id="bikes"><table><thead><tr><th>Bike</th><th>Weight</th></tr></thead><tbody><tr><td>A</td><td>18</td></tr><tr><td>B</td><td>24</td></tr><tr><td>C</td><td>21</td></tr></tbody></table></m-table>
    <button id="ask" class="btn" data-action="pick">Pick one</button></main>` })]));
  await said("bikes");
  await page.waitForFunction(() => customElements.get("m-table") && document.querySelector("#bikes")?.rows?.length === 3);
  await settle();
  await page.evaluate(() => { const kg = document.querySelector("#kg"); kg.value = "21"; document.querySelector("#bikes").filter((r) => r.Weight <= 21); document.querySelector("#bikes").sort("Weight", "ascending"); });
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("#bikes tbody tr:not([hidden])")].map((r) => r.cells[0].textContent).join("")), "AC");
  let seen = "";
  script.push((ctx) => { seen = lastInput(ctx); return fauxAssistantMessage([present()]); });
  await page.click("#ask");
  await settle();
  assert.match(seen, /ui_event .*"action":"pick"/);
  assert.match(seen, /On the page they have set: kg: 21; table bikes: sorted by Weight ascending, 2 of 3 rows shown/);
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
  assert.match(view, /<ul id="list">/);
  const result = lastPresent();
  assert.ok(result.content.every((c) => c.type === "text"));
});

e2e("a present into an id that isn't there changes nothing and says so", async () => {
  const before = readFileSync(app.world.path("ui", "week.html"), "utf8");
  script.push(() => fauxAssistantMessage([present({ at: "nowhere", html: `<p id="lost">lost</p>` })]));
  await said("fill nowhere");
  await settle();
  const result = lastPresent();
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /no element with id="nowhere"/);
  assert.equal(readFileSync(app.world.path("ui", "week.html"), "utf8"), before);
  assert.equal(await page.$("#lost"), null);
});

e2e("a part a helper built fills its element by id, unjudged", async () => {
  mkdirSync(app.world.path("ui", "parts"), { recursive: true });
  writeFileSync(app.world.path("ui", "parts", "today.html"), `<h3>Today</h3><p id="ready">Built elsewhere</p>`);
  script.push(() => fauxAssistantMessage([present({ at: "today", part: "parts/today.html" })]));
  await said("the part is ready");
  await page.waitForSelector("#today #ready");
  await settle();
  assert.match(readFileSync(app.world.path("ui", "week.html"), "utf8"), /Built elsewhere/);
  const result = lastPresent();
  assert.ok(result.content.every((c) => c.type === "text"));
});

e2e("a resize reflows by itself; only a screen that no longer fits wakes the agent", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main id="m" class="grid grid-cols-3 gap-4"><article id="a">a</article><article id="b">b</article><article id="c">c</article></main>` })]));
  await said("three across");
  await page.waitForSelector("#c");
  await settle();
  const calls = faux.state.callCount;
  await page.setViewportSize({ width: 1100, height: 700 });
  await until("the 1100 window", () => app.screen.viewport.window[0] === 1100);
  await page.waitForTimeout(NOT_WOKEN);
  assert.equal(faux.state.callCount, calls);

  await page.setViewportSize({ width: 400, height: 800 });
  const columns = await page.evaluate(() => getComputedStyle(document.querySelector("#m")).gridTemplateColumns.split(" ").length);
  assert.equal(columns, 1);
  await until("the 400 window", () => app.screen.viewport.window[0] === 400);
  await page.waitForTimeout(NOT_WOKEN);
  assert.equal(faux.state.callCount, calls, "it reflowed to one column and still fits: nobody woken");
  await desktop();

  let note = "";
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: WIDE })]));
  await said("wide");
  await settle();
  script.push((ctx) => { note = lastInput(ctx); return fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1 id="t">Narrow</h1></main>` })]); });
  await page.setViewportSize({ width: 400, height: 800 });
  await until("the refit note", () => note);
  await settle();
  assert.match(note, /from desktop to phone.*no longer fits/);
  await desktop();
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

e2e("the server pictures the screen in its own headless page; no open page is asked to draw it", async () => {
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
  const result = lastPresent();
  assert.equal(result.content.at(-1).type, "image");
  assert.deepEqual(asked, { mine: 0, other: 0 });
});

e2e("with every page closed, a screen is still laid out, checked and pictured", async () => {
  await page.close();
  try {
    script.push(() => fauxAssistantMessage([present({ file: "home.html", html: `<main><h1>Nobody watching</h1><button data-action="go">Go</button></main>` })]));
    app.agent.say("while away");
    const result = await until("the present, with nobody watching", () => app.agent.session.messages.find((m) => m.role === "toolResult" && m.toolName === "present" && /isn't open right now/.test(m.content[0].text)));
    await app.agent.session.waitForIdle();
    assert.equal(result.content.at(-1).type, "image");
  } finally {
    page = await mainPage();
    await page.waitForSelector("#stage main");
  }
});

e2e("a resize during a turn is heard once the turn ends", async () => {
  const heard = [];
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: WIDE })]));
  await said("wide again");
  await settle();
  script.push(() => fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 2" })]));
  for (let i = 0; i < 3; i++) script.push((ctx) => { heard.push(lastInput(ctx)); return fauxAssistantMessage(/no longer fits/.test(lastInput(ctx)) ? [present({ file: "home.html", html: `<main id="m"><h1>Narrow</h1></main>` })] : "ok"); });
  await said("take a while");
  await until("the long turn", () => app.agent.session.isStreaming);
  await page.setViewportSize({ width: 400, height: 800 });
  await until("the refit, once the turn ended", () => heard.some((t) => /no longer fits/.test(t)), 8000);
  await settle();
  await desktop();
  await settle();
  script.length = 0;
});

e2e("a second page opened at another kind of size wakes the agent", async () => {
  script.push(() => fauxAssistantMessage([present({ file: "home.html", html: WIDE })]));
  await said("wide once more");
  await settle();
  let note = "";
  script.push((ctx) => { note = lastInput(ctx); return fauxAssistantMessage([present({ file: "home.html", html: `<main id="m"><h1>Narrow</h1></main>` })]); });
  const phone = await browser.newPage({ viewport: { width: 390, height: 800 } });
  await phone.goto(page.url());
  await until("the refit note", () => note);
  await settle();
  assert.match(note, /no longer fits/);
  await phone.close();
  script.length = 0;
});

e2e("a new session starts fresh on the opening screen, and the drawer brings the earlier one back", async () => {
  await page.keyboard.press("Alt+n");
  await page.waitForSelector("#stage m-clock");
  script.push(() => fauxAssistantMessage([present({ html: `<main><h1 id="tides">Tide tables</h1></main>` })]));
  await said("show the tides");
  await settle();
  const tides = toolResults().at(-1);
  const first = app.agent.session.sessionId;

  await page.keyboard.press("Alt+n");
  await page.waitForSelector("#stage m-clock");
  let context = "";
  script.push((ctx) => { context = JSON.stringify(ctx.messages); return fauxAssistantMessage([]); });
  await said("hello");
  await settle();
  assert.notEqual(app.agent.session.sessionId, first);
  assert.doesNotMatch(context, /show the tides/);

  await page.keyboard.press("Control+Backslash");
  const earlier = page.locator("#sessions[data-open] .row:not([aria-current])").first();   // newest first
  // the drawer shows the list it last had until the fresh one arrives
  await page.waitForFunction(() => document.querySelector("#sessions[data-open] .row:not([aria-current]) .name")?.textContent === "Tide tables", null, { timeout: 5000 }).catch(() => {});
  assert.equal(await earlier.locator(".name").textContent(), "Tide tables", JSON.stringify([tides, (await app.agent.sessions()).map((x) => x.title)]));
  await earlier.click();
  await page.waitForSelector("#stage #tides");
  await page.waitForSelector("#sessions", { state: "hidden" });
  assert.equal(app.agent.session.sessionId, first);
  script.length = 0;
});
});

test("--extension is a path from where they typed it, not from inside the world", async () => {
  const at = mkdtempSync(join(tmpdir(), "monad-ext-"));
  writeFileSync(join(at, "mine.js"), `import { writeFileSync } from "node:fs"; export default () => writeFileSync(${JSON.stringify(join(at, "loaded"))}, "yes");`);
  const child = spawn(process.execPath, [join(here, "src", "monad.js"), "--no-open", "--port", "0", "--dir", join(at, "world"), "--extension", "mine.js"], { cwd: at, env: { ...process.env, MONAD_PORT: "", MONAD_MODEL: "", MONAD_KEYS: join(at, "keys"), PI_CODING_AGENT_DIR: join(at, "keys", "pi") }, stdio: "ignore" });
  try {
    await until("the extension loaded", () => existsSync(join(at, "loaded")), 10_000);
  } finally { child.kill(); }
});

test("typing in the box reaches the box, even when the page has keys of its own", { skip: !chromium && !process.env.CI && "Playwright is not installed" }, async () => {
  const f = await fauxRuntime();
  const dir = mkdtempSync(join(tmpdir(), "monad-keys-world-"));
  const app = await startMonad({ dir, port: 0, model: f.model, modelRuntime: f.runtime });
  writeFileSync(app.world.path("ui", "game.html"), `<main><p>game</p><script>onkeydown = (e) => { if (e.key === " " || e.key === "d") e.preventDefault(); };</script></main>`);
  await app.screen.present({ file: "game.html" });
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(app.url);
    await page.click("#input");
    await page.keyboard.type("remove the screen");
    assert.equal(await page.inputValue("#input"), "remove the screen");
  } finally { await browser?.close(); await app.close(); }
});

test("one voice conversation at a time: taps that race, and an off before it opens, never leave one running", async () => {
  const f = await fauxRuntime();
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-race-voice-")), port: 0, model: f.model, modelRuntime: f.runtime });
  const ws = new WebSocket(app.url.replace(/^http/, "ws").replace(/\/?$/, "/ws"));
  const voice = [];
  ws.onmessage = (e) => { if (typeof e.data === "string" && JSON.parse(e.data).type === "voice") voice.push(JSON.parse(e.data)); };
  try {
    await new Promise((r) => { ws.onopen = r; });
    ws.send(JSON.stringify({ type: "voice", on: true })); ws.send(JSON.stringify({ type: "voice", on: false }));
    await pause(1500);
    assert.deepEqual(voice, [], "an off before it opened: nothing opens");
    ws.send(JSON.stringify({ type: "voice", on: true })); ws.send(JSON.stringify({ type: "voice", on: true }));
    await until("the voice opens or says why not", () => voice.some((m) => m.state), 20_000);
    await pause(1500);
    assert.equal(voice.filter((m) => m.state === "live" || m.state === "off").length, 1, "two quick taps open one conversation");
  } finally { ws.close(); await app.close(); }
});

test("pi --bg takes no flag for a name: --bg -p would drop -p", async () => {
  const world = mkdtempSync(join(tmpdir(), "helper-flag-"));
  const bin = new URL("../src/bin/pi", import.meta.url).pathname;
  const { code, err } = await new Promise((done) => execFile(bin, ["--bg", "-p", "hi"], { cwd: world, encoding: "utf8" }, (e, o, err) => done({ code: e?.code ?? 0, err })));
  assert.equal(code, 1);
  assert.match(err, /name the helper/);
  assert.equal(existsSync(join(world, ".state", "helpers", "-p.pid")), false);
});

test("screen pieces hold up: a sort survives a redraw, charts take empty or early data, a past timer never taps, a card opened mid-close stays open, Alt+← in a field jumps words", { skip: !chromium && !process.env.CI && "Playwright is not installed" }, async () => {
  const f = await fauxRuntime();
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-pieces-")), port: 0, model: f.model, modelRuntime: f.runtime });
  const table = (rows) => `<m-table id="t"><table><thead><tr><th>Bike</th><th>Kg</th></tr></thead><tbody>${rows.map(([b, k]) => `<tr><td>${b}</td><td>${k}</td></tr>`).join("")}</tbody></table></m-table>`;
  const html = (rows) => `<main><h1>Pieces</h1>${table(rows)}<m-timer id="old" until="2020-01-01T00:00:00Z" data-action="rang"></m-timer>
    <m-chart id="none" style="height: 8rem">[]</m-chart>
    <div class="card" id="c" data-zoom><h3>Card</h3><p class="detail">More</p></div><div class="card" id="d" data-zoom><h3>Other</h3><p class="detail">More</p></div><input id="f" value="two words"></main>`;
  writeFileSync(app.world.path("ui", "home.html"), html([["A", 18], ["B", 24], ["C", 21]]));
  await app.screen.present({ file: "home.html" });
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }), errors = [], sent = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("websocket", (ws) => ws.on("framesent", (fr) => typeof fr.payload === "string" && sent.push(JSON.parse(fr.payload))));
    await page.goto(app.url);
    await page.waitForFunction(() => customElements.get("m-table") && document.querySelector("#t")?.rows?.length === 3);
    const order = () => page.evaluate(() => [...document.querySelectorAll("#t tbody tr")].map((r) => r.cells[0].textContent).join(""));
    await page.evaluate(() => document.querySelector("#t").sort("Kg", "ascending"));
    assert.equal(await order(), "ACB");
    writeFileSync(app.world.path("ui", "home.html"), html([["A", 18], ["B", 24], ["C", 21], ["D", 20]]));
    await app.screen.present({ file: "home.html" });
    await page.waitForFunction(() => document.querySelectorAll("#t tbody tr").length === 4);
    await until("sorted again after the redraw", async () => (await order()) === "ADCB");

    await page.evaluate(async () => {
      await customElements.whenDefined("m-chart");
      const early = document.createElement("m-chart"); early.id = "early"; early.style.height = "8rem"; early.value = "[1,2,3]";   // set before it is on the page
      document.querySelector("main").append(early);
    });
    await page.waitForFunction(() => document.querySelector("#early").shadowRoot?.querySelector("path"));
    await pause(300);
    assert.ok(!sent.some((m) => m.type === "event" && m.action === "rang"), "a timer already over when drawn never taps");

    await page.focus("#c");
    await page.keyboard.press("Enter");
    await page.waitForSelector("#zoom:not([hidden]) .zoomed");
    assert.equal(await page.evaluate(() => document.activeElement.className), "m-close", "an opened card takes the keys");
    await page.keyboard.press("Escape");
    await page.focus("#d");
    await page.keyboard.press("Enter");
    await pause(500);
    assert.equal(await page.evaluate(() => !document.querySelector("#zoom").hidden && document.querySelector("#zoom .zoomed h3")?.textContent), "Other", "another card opened while one closes stays open");
    assert.equal(await page.evaluate(() => document.querySelector("#c").hasAttribute("data-zoom-source")), false);
    await page.keyboard.press("Escape");

    await page.click("#f");
    await page.keyboard.press("End");
    await page.keyboard.press("Alt+ArrowLeft");
    await pause(300);
    assert.ok(!sent.some((m) => m.type === "scrub"), "Alt+← in a field with words is theirs");
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await app.close(); }
});
