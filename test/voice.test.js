// Voice without sound: the conversation (src/voice.js) with made-up ears, mouth, mind and screen,
// and the helpers on both sides. Free, offline, no models.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { converse, heardOf, journal, plain, speakable, stepNote } from "../src/voice.js";
import { betterMic, lineOf, playedOf, speakerGate } from "../src/page/voice.js";
import { trusted } from "../src/server.js";
import { startMonad } from "../src/monad.js";
import { fauxRuntime, fauxAssistantMessage, fauxText, fauxToolCall } from "./faux.js";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 4000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(10)) { const v = fn(); if (v) return v; } assert.fail(`never: ${what}`); };

/** A conversation in which the mind answers by `answer(words, tools)`: an array of { text } and { step }. */
function talk(answer, { look = async () => "Bajram Begaj." } = {}) {
  const t = { told: [], spoken: [], sent: [], log: [], dropped: [], shown: [], closed: 0, stopped: 0 };
  t.builder = { busy: false, about: "", seen: () => "", look: async () => t.shot, show: (request, how) => t.shown.push([request, how]), stop: () => { t.builder.busy = false; t.shown.push(["stop"]); } };
  const spawn = async ({ tools = [] }) => {
    const voice = tools.length > 0, act = Object.fromEntries(tools.map((x) => [x.name, (args) => x.execute("id", args).then((r) => r.content[0].text)]));
    return {
      async *say(words) {
        if (/microphone is opening/.test(words)) return yield { text: "[waiting]" };
        if (!voice) return yield { text: await look(words) };
        t.told.push(words);
        yield* answer(words, act, () => tools.find((x) => x.name === "look").execute("id", {}).then((r) => r.content));
      },
      stop: () => t.stopped++, close: () => t.closed++,
    };
  };
  const openSound = ({ on }) => { t.on = on; setTimeout(() => on({ ready: true })); return {
    hear: (pcm, speaking) => { t.speaking = speaking; },
    say: (reply, part, text) => { t.spoken.push(text); on({ reply, pcm: new Int16Array(1920) }); on({ reply, part, ms: 1000 }); },
    drop: (id) => t.dropped.push(id), close() { t.soundClosed = true; } }; };
  t.talk = converse({ spawn, builder: t.builder, openSound, log: (e) => t.log.push(e), story: () => "", mind: () => "Their name is Albi.", names: () => [], ended: (why) => { t.ended = why; },
    send: (m) => { t.sent.push(m); if (m.drop) setTimeout(() => t.talk.played(m.drop, t.heard ?? 500)); } });
  t.say = (text) => t.on({ ear: { type: "words", text, took: { pause: 320, words: 200 } } });
  t.sounded = () => t.sent.filter(Buffer.isBuffer).length;
  t.over = () => { const end = t.sent.findLast((m) => m.end); if (end) t.talk.played(end.end, 60_000); };
  return t;
}

test("their words are answered aloud, and the story keeps what was heard", async () => {
  const t = talk(async function* () { yield { text: "The 26th president, " }; yield { text: "from 1901 to 1909. Want him on the screen?" }; });
  t.say("Who was Theodore Roosevelt?");
  await until("the end of the reply", () => t.sent.some((m) => m.end));
  assert.deepEqual(t.spoken, ["The 26th president, from 1901 to 1909.", "Want him on the screen?"], "each sentence goes out whole, as soon as it is written");
  assert.match(t.told[0], /Who was Theodore Roosevelt\?$/);
  t.over();
  assert.deepEqual(t.log.filter((e) => e.type === "spoken").map((e) => [e.who, e.text]), [["them", "Who was Theodore Roosevelt?"], ["monad", "The 26th president, from 1901 to 1909. Want him on the screen?"]]);
  assert.ok(t.log.some((e) => e.type === "spoke" && e.total >= 520), "every reply's timing is logged");
  t.talk.close();
});

test("talking over it stops it, and the next words say how much was heard", async () => {
  const t = talk(async function* (words) { yield { text: /stop/.test(words) ? "Of course." : "First, the price. Then the plan for spring. " }; });
  t.heard = 1000;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "sound" } });
  assert.deepEqual(t.dropped, [], "a sound alone changes nothing");
  t.on({ ear: { type: "floor" } });
  assert.deepEqual(t.dropped, [1]);
  t.say("Wait, stop");
  await until("the second turn", () => t.told[1]);
  assert.match(t.told[1], /^\(You were cut off\. They heard: "First, the price\."[\s\S]*Wait, stop$/);
  assert.equal(t.log.find((e) => e.who === "monad").cut, true);
  t.talk.close();
});

test("a nod leaves it talking", async () => {
  const t = talk(async function* () { yield { text: "It is a long story. " }; });
  t.say("Tell me");
  await until("sound", () => t.sounded());
  t.on({ ear: { type: "sound" } }); t.on({ ear: { type: "nod" } });
  assert.deepEqual(t.dropped, []);
  t.talk.close();
});

test("going on before any sound starts over with nothing to repair, and [waiting] is never spoken", async () => {
  const t = talk(async function* (words) { if (/branch on that repo and$/.test(words)) { yield { text: "[wait" }; yield { text: "ing]" }; return; } await pause(80); yield { text: "Done. " }; });
  t.say("Open a branch on that repo and");
  await until("the first turn", () => t.told[0]); await pause(30);
  t.say("push the spec there"); await pause(20);
  t.say("please");
  await until("an answer", () => t.spoken.length);
  assert.deepEqual(t.spoken, ["Done."]);
  assert.ok(!t.told.some((w) => /cut off/.test(w)), "nothing was heard, so nothing was cut");
  t.talk.close();
});

test("a lookup works beside it and is told at the next quiet moment; what it says after acting isn't repeated", async () => {
  let back;
  const t = talk(async function* (words, act) {
    if (!/president now/.test(words)) return yield { text: "Bajram Begaj. " };
    yield { text: "Let me check." }; yield { step: "spawn", args: {} };
    await act.spawn({ task: "Who is president of Albania?" });
    yield { text: "I have started checking. " };
  }, { look: () => new Promise((r) => { back = r; }) });
  t.say("Who is president now?");
  await until("the end", () => t.sent.some((m) => m.end));
  assert.deepEqual(t.spoken, ["Let me check."]);
  back("Bajram Begaj, says Wikipedia.");
  await pause(300);
  assert.equal(t.told.length, 1, "not while it is still speaking");
  t.over();
  await until("the news", () => t.told[1], 3000);
  assert.match(t.told[1], /\(Looked up "Who is president of Albania\?": Bajram Begaj, says Wikipedia\.\)/);
  t.talk.close();
});

test("three lookups at most, and a failed one is said to have failed", async () => {
  const answers = [];
  const t = talk(async function* (words, act) { if (/go$/.test(words)) for (let i = 0; i < 4; i++) answers.push(await act.spawn({ task: `q${i}` })); yield { text: "[waiting]" }; }, { look: async (q) => { await pause(60); if (q === "q0") throw new Error("offline"); return "ok"; } });
  t.say("go");
  await until("four answers", () => answers.length === 4);
  assert.match(answers[3], /3 lookups are running already/);
  await until("the news", () => t.told[1], 3000);
  assert.match(t.told[1], /The lookup "q0" failed: offline/);
  t.talk.close();
});

test("the screen: free, it builds; busy, it asks first and changes nothing; stop stops it", async () => {
  const got = [];
  const t = talk(async function* (_, act) { got.push(await act.screen({ request: "Roosevelt" })); t.builder.busy = true; t.builder.about = "Roosevelt"; got.push(await act.screen({ request: "Albania" }), await act.screen({ request: "Albania", how: "add" }), await act.stop({ what: "screen" }), await act.stop({ what: "lookups" })); yield { text: "Right. " }; });
  t.say("build");
  await until("the answers", () => got.length === 5);
  assert.match(got[1], /Not started: "Roosevelt" is being built\. Ask them/);
  assert.deepEqual(t.shown, [["Roosevelt", undefined], ["Albania", "add"], ["stop"]]);
  assert.deepEqual(got.slice(3), ["Stopped.", "Nothing was running."]);
  t.talk.close();
});

test("it can look at the screen, and hears what they did there with their next words, not before", async () => {
  const got = [];
  const t = talk(async function* (words, act, see) { if (/look/.test(words)) got.push(await see()); yield { text: "Right. " }; });
  t.talk.note('(They used "His career" on the screen.)');
  await pause(300);
  assert.equal(t.told.length, 0, "a tap alone doesn't make it speak up");
  t.shot = "data:image/jpeg;base64,QUJD";
  t.say("look at it");
  await until("a picture", () => got.length);
  assert.deepEqual(got[0], [{ type: "image", data: "QUJD", mimeType: "image/jpeg" }]);
  assert.match(t.told[0], /\(They used "His career" on the screen\.\)[\s\S]*look at it$/);
  t.shot = null;
  await until("the end", () => t.sent.some((m) => m.end)); t.over();
  t.say("look again");
  await until("an answer", () => got.length === 2);
  assert.match(got[1][0].text, /No picture came back/);
  t.talk.close();
});

test("a mind that fails says so, a sound process that dies ends it, and the microphone takes only its own frames", async () => {
  const t = talk(async function* () { throw new Error("rate limit"); });
  t.talk.mic(Buffer.alloc(1280)); t.talk.mic(Buffer.alloc(99));
  t.say("hello");
  await until("an apology", () => /trouble thinking/.test(t.spoken[0] ?? ""));
  assert.ok(t.log.some((e) => e.failed === "rate limit"));
  t.on({ gone: true });
  assert.match(t.ended, /Voice stopped/);
  assert.deepEqual(t.sent.at(-1).state, "off");
  await pause(0);
  assert.equal(t.closed, 1, "its mind goes with it");
});

test("what was heard, to the word; what can be spoken; a screen as words", () => {
  const parts = [{ text: "First, the price.", ms: 1000 }, { text: "Then the plan for spring.", ms: 2000 }, { text: "Not made yet" }];
  assert.deepEqual(heardOf(parts, 0), { text: "", all: false });
  assert.deepEqual(heardOf(parts, 1000), { text: "First, the price.", all: false });
  assert.deepEqual(heardOf(parts, 2000), { text: "First, the price. Then the", all: false });
  assert.deepEqual(heardOf(parts.slice(0, 2), 3000), { text: "First, the price. Then the plan for spring.", all: true });
  assert.deepEqual(speakable("Yes. And then"), [["Yes."], " And then"]);
  assert.deepEqual(speakable("He was president, from")[0], [], "half a sentence would be said as if it ended there");
  assert.equal(speakable("It is 3.5")[0].length, 0, "a decimal is not an end");
  assert.equal(plain("<main><style>a{}</style><h1>Rome &amp; back</h1><p>€38</p><script>x()</script></main>"), "Rome & back €38");
  assert.equal(playedOf([[1, 0.5], [1.5, 0.5]], 1.75), 750);
  assert.equal(playedOf([[1, 0.5]], 0.5), 0);
});

test("Monad's steps become a few true words; housekeeping and secrets stay out", () => {
  assert.equal(stepNote("bash", { command: 'web search "rainfall Tirana 2026" -n 5' }), 'Searching the web for "rainfall Tirana 2026"');
  assert.equal(stepNote("bash", { command: "bin/web read https://www.meteoblue.com/x https://en.wikipedia.org/wiki/Tirana --max 4000" }), "Reading meteoblue.com, en.wikipedia.org");
  assert.equal(stepNote("bash", { command: 'curl -s -H "Authorization: Bearer sk-secret" https://api.open-meteo.com/v1/forecast?x=1' }), "Fetching data from api.open-meteo.com");
  assert.equal(stepNote("bash", { command: "ls -la screen/" }), "");
  assert.equal(stepNote("present", { html: "<main/>" }), "Putting it on the screen");
});

test("the line in the box says what matters, and who speaks stays steady through short gaps", () => {
  assert.equal(lineOf({ phase: "off" }), "", "no conversation, the box speaks for itself");
  assert.equal(lineOf({ phase: "connecting" }), "Waking up");
  assert.equal(lineOf({ phase: "live" }), "Listening");
  assert.equal(lineOf({ phase: "live", doing: ["Building Roosevelt", "Looking up: x"] }), "Building Roosevelt, and 1 more");
  assert.equal(lineOf({ phase: "live", muted: true, doing: ["Building Roosevelt"] }), "Muted", "what matters most first");
  const gate = speakerGate();
  gate({ you: 0, monad: 0.5 }, 0);
  assert.equal(gate({ you: 0, monad: 0.5 }, 200).who, "monad");
  assert.equal(gate({ you: 0, monad: 0 }, 300).who, "monad", "a breath is not a stop");
});

test("only this machine's own page reaches the host", async () => {
  assert.ok(trusted({ host: "localhost:4747", origin: "http://localhost:4747" }));
  for (const h of [{ host: "evil.example:4747" }, { host: "localhost:4747", origin: "https://evil.example" }, { host: "localhost:4747", origin: "http://localhost:3000" }]) assert.ok(!trusted(h));
});

test("a copy of Monad: same prompt, its own tools, words as they come, gone when closed; the screen's Monad hears what was said aloud", async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-spawn-keys-"));
  const f = await fauxRuntime({ tokensPerSecond: 5000 }), heard = [];
  f.faux.setResponses(Array.from({ length: 8 }, () => (ctx) => { heard.push(ctx.messages); return ctx.messages.at(-1).role === "toolResult" || !/look/.test(JSON.stringify(ctx.messages.at(-1))) ? fauxAssistantMessage([fauxText("Begaj, says Wikipedia.")]) : fauxAssistantMessage([fauxToolCall("bash", { command: "echo hi" })]); }));
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-spawn-")), port: 0, model: f.model, modelRuntime: f.runtime });
  try {
    const copy = await app.agent.spawn({ note: "You are a copy.", use: ["bash"] }), got = [];
    for await (const e of copy.say("look it up")) got.push(e);
    assert.equal(got[0].step, "bash");
    assert.equal(got.filter((e) => e.text).map((e) => e.text).join(""), "Begaj, says Wikipedia.");
    assert.match(JSON.stringify(heard[0][0]), /You are Monad\. You and the person share one surface[\s\S]*You are a copy\./);
    let again = ""; for await (const e of copy.say("and now?")) again += e.text ?? "";
    assert.equal(again, "Begaj, says Wikipedia.", "it stays for the next words");
    copy.close();
    assert.equal(app.agent.session.messages.length, 0, "the Monad with the screen never heard it");

    journal(app.world.path("log", "voice.jsonl")).log({ type: "spoken", who: "them", text: "I'm vegetarian" });
    await app.agent.say("plan my dinners");
    assert.match(JSON.stringify(heard.at(-1)), /Said aloud lately[\s\S]*they: I'm vegetarian/);

    const foreign = new WebSocket(`${app.url.replace("http", "ws")}/ws`, { origin: "https://evil.example" });
    assert.equal(await new Promise((r) => { foreign.on("open", () => r("open")); foreign.on("error", () => r("refused")); }), "refused");
  } finally { await app.close(); delete process.env.PI_CODING_AGENT_DIR; }
});

test("headphones keep their sound: the computer's own microphone listens instead of theirs", () => {
  const mics = [{ kind: "audiooutput", label: "MacBook Air Speakers" }, { kind: "audioinput", label: "Albi's AirPods Pro" }, { kind: "audioinput", label: "MacBook Air Microphone (Built-in)", deviceId: "mac" }];
  assert.equal(betterMic(mics, "Default - Albi's AirPods Pro (Bluetooth)").deviceId, "mac");
  assert.equal(betterMic(mics, "MacBook Air Microphone (Built-in)"), null);
  assert.equal(betterMic(mics, "Yeti Stereo Microphone"), null, "a microphone they plugged in is theirs to choose");
  assert.equal(betterMic(mics.slice(0, 2), "Albi's AirPods Pro"), null, "nothing better, nothing changes");
});
