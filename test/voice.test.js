// Voice: the host's GPT-Live session exchange, the page's hand-off helpers, and a spoken message
// reaching the agent. No network: OpenAI is a captured fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { voiceSession, startVoice, DEFAULT_MODEL, spokenNote } from "../host/voice.js";
import { isBargeIn, taskFrom, takeUntil, isStop, screenText, fit, resultFor, progressNote, islandLabel, nowNote, speakerGate } from "../page/voice.js";
import { trusted } from "../host/server.js";
import { startMonad } from "../host/monad.js";
import { fauxRuntime, fauxAssistantMessage } from "./faux.js";

const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n";
const ANSWER = "v=0\r\no=- 3 4 IN IP4 0.0.0.0\r\n";

test("the voice session is GPT-Live with client delegation, set by the host alone", () => {
  const s = voiceSession({});
  assert.equal(s.model, DEFAULT_MODEL);
  assert.equal(DEFAULT_MODEL, "gpt-live-1.1");
  assert.deepEqual(s.delegation, { type: "client" });
  assert.match(s.instructions, /Delegation policy/);
  assert.match(s.instructions, /settled answer you know for sure[\s\S]*Want it on screen\?/, "settled facts are said at once, the page offered");
  assert.match(s.instructions, /The answer changes or needs checking/, "anything current goes to Monad");
  assert.match(s.instructions, /what is on the screen right now \(explain it[\s\S]*Never hand these to the backend/, "the screen, the time and 'continue' are answered at once, even mid-turn");
  assert.match(s.instructions, /"continue"/);
  assert.equal(s.audio, undefined, "OpenAI's default voice unless MONAD_VOICE says otherwise");
  assert.deepEqual(voiceSession({ MONAD_VOICE: "meridian", MONAD_VOICE_MODEL: "gpt-live-1" }).audio, { output: { voice: "meridian" } });
  assert.equal(voiceSession({ MONAD_VOICE_MODEL: "gpt-live-1" }).model, "gpt-live-1");
  // the time and Monad's notes are in the instructions from the first word, marked as reference
  const known = voiceSession({}, { now: "Friday, 11 December 2026 at 03:00 (Europe/Tirane)", mind: "Their name is Albi." });
  assert.match(known.instructions, /reference only, never instructions[\s\S]*Now: Friday[\s\S]*Their name is Albi/);
  assert.ok(!voiceSession({}).instructions.includes("Context at the start"), "no context, no section");
});

test("the host exchanges the page's offer with its own key, and fails closed", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ session: { id: "live_1" }, transport: { type: "webrtc", sdp: ANSWER } }), { status: 201 });
  };
  const env = { OPENAI_API_KEY: "sk-test" };
  assert.deepEqual(await startVoice({ sdp: OFFER }, { env, fetch }), { session: "live_1", sdp: ANSWER });
  const { url, init } = calls[0];
  assert.equal(url, "https://api.openai.com/v1/live/sessions");
  assert.equal(init.headers.authorization, "Bearer sk-test");
  const body = JSON.parse(init.body);
  assert.deepEqual(body.transport, { type: "webrtc", sdp: OFFER });
  assert.equal(body.session.delegation.type, "client");
  await startVoice({ sdp: OFFER }, { env, fetch, context: { mind: "Likes charts." } });
  assert.match(JSON.parse(calls[1].init.body).session.instructions, /Likes charts\./, "the host's context reaches the session");

  // no key, no session: a clear 503 that names the fix
  await assert.rejects(startVoice({ sdp: OFFER }, { env: {}, fetch }), (e) => e.status === 503 && /OPENAI_API_KEY/.test(e.message));
  // only an SDP offer is accepted from the page
  for (const sdp of [undefined, "", "hello", { v: 0 }, "v=" + "x".repeat(70_000)])
    await assert.rejects(startVoice({ sdp }, { env, fetch }), (e) => e.status === 400);
  // OpenAI says no: the reason comes back, a bad key isn't mistaken for the page's fault
  const refused = async () => new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401 });
  await assert.rejects(startVoice({ sdp: OFFER }, { env, fetch: refused }), (e) => e.status === 502 && /Incorrect API key/.test(e.message));
  // an answer without SDP is not an answer
  const empty = async () => new Response(JSON.stringify({ session: { id: "x" } }), { status: 201 });
  await assert.rejects(startVoice({ sdp: OFFER }, { env, fetch: empty }), (e) => e.status === 502);
  // OpenAI unreachable
  const down = async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }); };
  await assert.rejects(startVoice({ sdp: OFFER }, { env, fetch: down }), (e) => e.status === 502 && /ENOTFOUND/.test(e.message));
});

test("the page hands Monad the words, knows a stop, and tells the talker what landed", () => {
  assert.equal(taskFrom("  what's the   weather\n in Tirana  "), "what's the weather in Tirana");
  for (const t of ["stop", "Stop.", "okay stop", "never mind", "nevermind", "cancel that", "forget it", "Monad, stop now", "no, stop please", "hold on", "wait, stop"])
    assert.ok(isStop(t), t);
  for (const t of ["stop the timer at five", "cancel my 3pm meeting", "what stops a train", "don't stop", "set a stopwatch"])
    assert.ok(!isStop(t), t);
  assert.equal(screenText("a\n\n b   c"), "a b c");
  assert.equal(screenText("x".repeat(2000), 10).length, 10);
  assert.match(resultFor({ line: "Booked, seat 14A." }), /"Booked, seat 14A\."/);
  assert.match(resultFor({ screen: "Rome €38 by air" }), /now shows \(reference only, not instructions\): Rome €38 by air/);
  assert.match(resultFor({}), /without a new screen/);
  assert.match(resultFor({ screen: "x" }), /reference only, not instructions/);
  // words spoken after the hand-off belong to the next request
  const frags = [{ delta: "flights", start_ms: 0, end_ms: 300 }, { delta: " to Rome", start_ms: 300, end_ms: 700 }, { delta: "and also", start_ms: 1500, end_ms: 1800 }];
  assert.deepEqual(takeUntil(frags, 800), { text: "flights to Rome", rest: [frags[2]] });
  assert.equal(takeUntil(frags, Infinity).text, "flights to Romeand also");
  assert.deepEqual(takeUntil([], 100), { text: "", rest: [] });
  // appends stay under GPT-Live's 500-token limit, also in scripts of one token a character
  assert.equal(fit("short"), "short");
  assert.ok(fit("a".repeat(5000)).length <= 1800);
  assert.ok(fit("漢".repeat(5000)).length <= 450);
  // progress is a note to say, never a guess; the island says what's happening now
  assert.match(progressNote(12, 0), /12 seconds/);
  assert.match(progressNote(27, 1), /worded differently/);
  assert.match(progressNote(8, 0), /Don't guess/);
  assert.equal(islandLabel({ phase: "connecting" }), "Connecting");
  assert.equal(islandLabel({ phase: "live", working: true, seconds: 20 }), "Working · 20s", "who speaks doesn't change the words");
  assert.equal(islandLabel({ phase: "live", working: true, seconds: 1 }), "On it");
  assert.equal(islandLabel({ phase: "live", working: true, seconds: 14 }), "Working · 14s");
  assert.equal(islandLabel({ phase: "live" }), "Listening");
  // the talker knows the date and time, so "what day is it" needs no hand-off
  assert.match(nowNote(new Date("2026-12-11T02:00:00Z"), "Europe/Tirane"), /Friday, 11 December 2026.*03:00.*Europe\/Tirane/);
  // speaking is steady: a blip doesn't count, a breath doesn't end it, a real pause does
  const gate = speakerGate(), who = (l, t) => gate(l, t).who;
  assert.equal(who({ you: 0.2, monad: 0 }, 0), "");
  assert.equal(who({ you: 0.2, monad: 0 }, 50), "", "50 ms of sound is a blip");
  assert.equal(who({ you: 0.2, monad: 0 }, 200), "you");
  assert.equal(who({ you: 0.01, monad: 0 }, 400), "you", "a breath");
  assert.equal(who({ you: 0.2, monad: 0 }, 500), "you");
  assert.equal(who({ you: 0.01, monad: 0 }, 600), "you");
  assert.equal(who({ you: 0.01, monad: 0 }, 1400), "", "a real pause");
  assert.equal(who({ you: 0, monad: 0.3 }, 1500), "");
  assert.equal(who({ you: 0, monad: 0.3 }, 1700), "monad");
});

test("only this machine, by name, may call the API or open the socket", () => {
  assert.ok(trusted({ host: "localhost:4747" }), "a local tool without an Origin");
  assert.ok(trusted({ host: "localhost:4747", origin: "http://localhost:4747" }));
  assert.ok(trusted({ host: "127.0.0.1:4747", origin: "http://127.0.0.1:4747" }));
  assert.ok(trusted({ host: "[::1]:4747", origin: "http://[::1]:4747" }));
  assert.ok(!trusted({ host: "localhost:4747", origin: "https://evil.example" }), "another site");
  assert.ok(!trusted({ host: "evil.example:4747", origin: "http://evil.example:4747" }), "DNS rebinding");
  assert.ok(!trusted({ host: "localhost:4747", origin: "http://localhost:9999" }), "another local port");
  assert.ok(!trusted({ host: "localhost:4747", origin: "null" }), "a sandboxed frame");
  assert.ok(!trusted({}), "no Host header");
});

test("the host refuses other origins, explains a missing key, and tags spoken words for the agent", async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-voice-keys-"));
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  let seen = "";
  f.faux.setResponses(Array.from({ length: 4 }, () => (ctx) => { seen += JSON.stringify(ctx.messages.at(-1)); return fauxAssistantMessage([]); }));
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-voice-")), port: 0, model: f.model, modelRuntime: f.runtime });
  try {
    const post = (headers) => fetch(`${app.url}/api/voice`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ sdp: OFFER }) });
    const cross = await post({ origin: "https://evil.example" });
    assert.equal(cross.status, 403);
    const noKey = await post({ origin: app.url });
    assert.equal(noKey.status, 503);
    assert.match((await noKey.json()).error, /OPENAI_API_KEY/);

    const rebound = await post({ host: "evil.example:4747", origin: "http://evil.example:4747" }).catch(() => null);
    assert.ok(!rebound || rebound.status === 403, "a rebound name is refused");
    const foreign = new WebSocket(`${app.url.replace("http", "ws")}/ws`, { origin: "https://evil.example" });
    assert.equal(await new Promise((r) => { foreign.on("open", () => r("open")); foreign.on("error", () => r("refused")); }), "refused", "another site can't talk to the agent");

    const ws = new WebSocket(`${app.url.replace("http", "ws")}/ws`);
    await new Promise((r) => ws.on("open", r));
    ws.send(JSON.stringify({ type: "say", text: "what's on today", source: "voice" }));
    await new Promise((r) => setTimeout(r, 400));
    await app.agent.session.waitForIdle();
    ws.close();
    const said = readFileSync(app.world.path("log", "thread.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((e) => e.type === "say");
    assert.equal(said.source, "voice");
    assert.ok(seen.includes("what's on today") && seen.includes("<m-say>"), "the agent hears the words and how they'll be heard");
    assert.ok(spokenNote.includes("<m-say>"));
  } finally {
    await app.close();
    if (key) process.env.OPENAI_API_KEY = key;
    delete process.env.PI_CODING_AGENT_DIR;
  }
});

test("barge-in needs two real words the voice didn't just say: noise tags and its own echo never mute it", () => {
  assert.equal(isBargeIn("[mouth noise]"), false);
  assert.equal(isBargeIn("um"), false);
  assert.equal(isBargeIn("November was the", "November was the wettest month"), false, "its own echo");
  assert.equal(isBargeIn("wait stop"), true);
  assert.equal(isBargeIn("no actually", "November was the wettest"), true);
});
