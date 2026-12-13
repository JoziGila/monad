// Voice without sound: the conversation (src/voice.js) with made-up ears, mouth, mind and screen,
// and the helpers on both sides. Free, offline, no models.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";
import { converse, heardOf, plain, speakable, stepNote } from "../src/voice.js";
import { betterMic, lineOf, playedOf, speakerGate } from "../src/page/voice.js";
import { trusted } from "../src/server.js";
import { conversations, report, score } from "../src/score.js";
import { startMonad } from "../src/monad.js";
import { createAgent } from "../src/agent.js";
import { openWorld } from "../src/world.js";
import { createScreen } from "../src/screen.js";
import { fauxRuntime, fauxAssistantMessage, fauxText, fauxToolCall, lastInput } from "./faux.js";

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 4000) => { for (const t = Date.now(); Date.now() - t < ms; await pause(10)) { const v = fn(); if (v) return v; } assert.fail(`never: ${what}`); };

/** A conversation with a made-up Monad: `answer(words)` yields what it says, a piece at a time ("[go on]": earlier "back"). */
function talk(answer, { work = null, clock = Date.now } = {}) {
  const t = { told: [], spoken: [], sent: [], log: [], dropped: [] };
  let n = 0;
  const mind = { get jobs() { return work ? [work.name] : []; }, progress: () => (work ? [{ name: work.name, steps: work.steps.splice(0) }] : []), async hear(words) {
    t.told.push(words);
    const id = `say${++n}`;
    let text = "", any = false;
    t.talk.speech({ begun: true });                    // the model's first word, as the agent reports it
    for await (const piece of answer(words)) {
      any = true;
      if (piece === "[go on]") { t.talk.speech({ id, back: true, done: true }); return true; }
      if (piece === "[settle]") { t.talk.speech({ id, settled: true }); continue; }
      t.talk.speech({ id, text: text += piece });
    }
    if (any) t.talk.speech({ id, text, done: true });
    return any;
  } };
  const openSound = ({ on }) => { t.on = on; setTimeout(() => on({ ready: true })); return {
    hear: (pcm, speaking) => { t.speaking = speaking; },
    say: (reply, part, text) => { t.spoken.push(text); on({ reply, part, pcm: new Int16Array(24_000).fill(part + 1) }); on({ reply, part, ms: 1000 }); },
    drop: (id) => t.dropped.push(id), close() { t.soundClosed = true; } }; };
  t.talk = converse({ mind, openSound, clock, log: (e) => t.log.push(e), ended: (why, timeline) => { t.ended = why; t.timeline = timeline; },
    send: (m) => { t.sent.push(m); if (m.drop) setTimeout(() => t.talk.played(m.drop, t.heard ?? 500)); } });
  t.say = (text) => t.on({ ear: { type: "words", text, took: { pause: 320, words: 200 } } });
  t.sounded = () => t.sent.filter(Buffer.isBuffer).length;
  t.over = () => { const end = t.sent.findLast((m) => m.end); if (end) t.talk.played(end.end, 60_000); };
  return t;
}

test("their words are answered aloud, and the story keeps what was heard", async () => {
  const t = talk(async function* () { yield "The 26th president, "; yield "from 1901 to 1909. Want him on the screen?"; });
  t.say("Who was Theodore Roosevelt?");
  await until("the end of the reply", () => t.sent.some((m) => m.end));
  assert.deepEqual(t.spoken, ["The 26th president, from 1901 to 1909.", "Want him on the screen?"], "each sentence goes out whole, as soon as it is written");
  assert.match(t.told[0], /Who was Theodore Roosevelt\?$/);
  t.over();
  assert.deepEqual(t.log.filter((e) => e.type === "spoken").map((e) => [e.who, e.text]), [["them", "Who was Theodore Roosevelt?"], ["monad", "The 26th president, from 1901 to 1909. Want him on the screen?"]]);
  assert.ok(t.log.some((e) => e.type === "spoke" && e.total >= 520), "every reply's timing is logged");
  const spoke = t.log.find((e) => e.type === "spoke");
  assert.ok(spoke.begun <= spoke.first && spoke.first <= spoke.clause, "in stages: the model's first word, then say's, then a whole sentence");
  t.talk.close();
});

test("talking over it stops it, and the next words say how much was heard", async () => {
  const t = talk(async function* (words) { yield /stop/.test(words) ? "Of course." : "First, the price. Then the plan for spring. "; });
  t.heard = 1000;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "sound" } });
  assert.deepEqual(t.dropped, [1], "any sound under it pauses it at once");
  t.on({ ear: { type: "floor" } });
  assert.deepEqual(t.dropped, [1], "already paused");
  t.say("Wait, stop");
  await until("the second turn", () => t.told[1]);
  assert.match(t.told[1], /^\(A sound stopped you\. They heard: "First, the price\."\. Not said yet: "Then the plan for spring\."[\s\S]*Wait, stop$/);
  assert.equal(t.log.find((e) => e.who === "monad").cut, true);
  await until("the answer", () => t.spoken.includes("Of course."));
  t.over(); await pause(700);
  assert.deepEqual(t.spoken, ["First, the price.", "Then the plan for spring.", "Of course."], "they asked for something else: the rest is let go");
  const paused = t.log.find((e) => e.type === "paused");
  assert.ok(paused && paused.reply === 1 && paused.after >= 0 && paused.after < 1000, "the stop is logged, timed from their sound");
  assert.ok(t.log.some((e) => e.type === "replaced" && e.reply === 1), "and that a new answer took its place");
  t.talk.close();
});

/** The sound the page got for a reply: which sentence each sample is from. */
const heardSound = (t, id) => t.sent.filter((m) => Buffer.isBuffer(m) && m.readUInt32LE(0) === id).map((m) => [m.readInt16LE(4), (m.length - 4) / 48]);

test("stopped by a sound that wasn't words, it goes on from where it stopped", async () => {
  const t = talk(async function* () { yield "First, the price. Then the plan for spring. "; });
  t.heard = 1400;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "floor" } }); t.on({ ear: { type: "nod" } });
  const [part, ms] = (await until("the rest", () => heardSound(t, 2)[0]));
  assert.equal(part, 2, "the sentence that was playing, not the one they had heard");
  assert.ok(ms >= 600 && ms < 1000, `from just before the cut, not all over again: ${ms} ms`);
  assert.equal(t.spoken.length, 2, "the sound it had is used again");
  assert.equal(t.told.length, 1, "and nothing is asked of the mind");
  assert.equal(t.log.find((e) => e.type === "resumed")?.by, "silence", "the log says it went on by itself");
  t.over();
  assert.equal(t.log.filter((e) => e.who === "monad").map((e) => e.text).join(" "), "First, the price. Then the plan for spring.", "the story has it once");
  t.talk.close();
});

test('"yeah, continue" goes on with the rest; asked again with nothing left, it answers in words', async () => {
  const t = talk(async function* (words) { yield /continue$/.test(words) ? "[go on]" : /Nothing is left/.test(words) ? "That was all. " : "First, the price. Then the plan for spring. "; });
  t.heard = 1000;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "floor" } });
  t.say("Yeah, continue");
  await until("the rest", () => heardSound(t, 2).length);
  assert.deepEqual(heardSound(t, 2).map(([part]) => part), [2]);
  assert.ok(!t.spoken.some((s) => s.includes("[")));
  assert.equal(t.log.find((e) => e.type === "resumed")?.by, "voice", "the log says the voice chose to go on");
  t.over();
  t.say("continue");
  await until("words", () => t.spoken.includes("That was all."), 3000);
  t.talk.close();
});

test('"wait, I\'m thinking" after a cut-off keeps it quiet, even through a cough', async () => {
  const t = talk(async function* (words) { if (!/thinking$/.test(words)) yield "First, the price. Then the plan for spring. "; });
  t.heard = 1000;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "floor" } });
  t.say("Wait, I'm thinking");
  await until("the second turn", () => t.told[1]); await pause(50);
  t.on({ ear: { type: "nod" } });
  await pause(600);
  assert.equal(t.sounded(), 2);
  t.talk.close();
});

test("what was cut off is told once, with the first words after it", async () => {
  const t = talk(async function* (words) { if (words === "Tell me") yield "First, the price. Then the plan for spring. "; });
  t.heard = 1000;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "floor" } });
  t.say("Hmm");
  await until("the second turn", () => t.told[1]);
  t.say("Let me think");
  await until("the third turn", () => t.told[2]);
  assert.match(t.told[1], /A sound stopped you/);
  assert.doesNotMatch(t.told[2], /A sound stopped you/, "told again, it answered the same cut-off twice");
  assert.match(t.told[2], /Your thread is still open\. Not said yet: "Then the plan for spring\."/, "but what it hadn't said yet stays with it");
  t.talk.close();
  assert.deepEqual(t.timeline.thread, { heard: "First, the price.", unsaid: "Then the plan for spring." }, "and goes to the main session when they stop");
  assert.deepEqual(t.timeline.story.map((e) => e.who), ["them", "monad", "them", "them"], "with what was heard, in order");
});

/** Talks about Roosevelt; a sound cuts it after the first sentence and `cutIn` is asked. */
async function cutRoosevelt(answer, cutIn) {
  const t = talk(answer);
  t.heard = 1000;
  t.say("Tell me about Roosevelt");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "floor" } });
  t.say(cutIn);
  return t;
}

test("thread: after a side question it is answered, then the voice goes back on its own, once", async () => {
  const t = await cutRoosevelt(async function* (words) {
    if (/what year/.test(words)) yield "2026. ";
    else if (/thread is waiting/.test(words)) { yield "[settle]"; yield "Anyway, he broke up the trusts. "; }
    else yield "He was the 26th president. He broke up the trusts. ";
  }, "wait, what year is it?");
  await until("the side answer", () => t.spoken.includes("2026."));
  t.over();
  await until("going back", () => t.spoken.includes("Anyway, he broke up the trusts."), 4000);
  assert.match(t.told.at(-1), /Your thread is still open\. Not said yet: "He broke up the trusts\."[\s\S]*thread is waiting/);
  t.over(); await pause(1500);
  assert.equal(t.told.filter((w) => /thread is waiting/.test(w)).length, 1, "settled: never asked again");
  t.talk.close();
  assert.equal(t.timeline.thread, null);
});

test('thread: "never mind" lets it go, and it never comes back', async () => {
  const t = await cutRoosevelt(async function* (words) {
    if (/never mind/.test(words)) { yield "[settle]"; yield "Sure, a budget. "; }
    else yield "He was the 26th president. He broke up the trusts. ";
  }, "never mind, build me a budget");
  await until("the answer", () => t.spoken.includes("Sure, a budget."));
  t.over(); await pause(1500);
  assert.ok(!t.told.some((w) => /thread is waiting/.test(w)), "no cue for a thread let go");
  t.talk.close();
});

test("thread: news never plays over a reply; it comes in the next quiet, before the thread", async () => {
  const t = await cutRoosevelt(async function* (words) {
    if (/what year/.test(words)) yield "2026. ";
    else if (/Back from/.test(words)) yield "The timeline is on your screen. ";
    else yield "He was the 26th president. He broke up the trusts. ";
  }, "wait, what year is it?");
  await until("the side answer", () => t.spoken.includes("2026."));
  t.talk.news('(Back from "timeline": done)');
  await pause(400);
  assert.equal(t.told.length, 2, "not while the answer plays");
  t.over();
  await until("the news", () => t.spoken.includes("The timeline is on your screen."), 4000);
  assert.match(t.told[2], /^\(Back from "timeline": done\)\n\(Your thread is still open/, "the news first, then the thread");
  t.talk.close();
});

test("a second hearing is logged as text beside the first, and is not a sound: a paused reply stays paused", async () => {
  const t = talk(async function* () { yield "It is a long story. And it goes on. "; });
  t.heard = 1400;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "sound" } });
  t.on({ ear: { type: "compare", text: "Yeah.", other: "Mm.", ms: 1200 } });
  assert.deepEqual(t.log.filter((e) => e.type === "heard").map(({ parakeet, whisper, ms }) => [parakeet, whisper, ms]), [["Yeah.", "Mm.", 1200]]);
  assert.ok(t.log.some((e) => e.type === "paused") && !t.log.some((e) => e.type === "resumed"), "it changes nothing in the turn");
  t.talk.close();
});

test("their words come before news that waited: answered first, then the news", async () => {
  const t = talk(async function* () { yield "Sure. "; });
  t.say("Build me a graph");
  await until("sound", () => t.sounded() >= 1);
  t.talk.news('(Back from "graph": done)');
  t.say("Who is the president?");
  await until("told", () => t.told.length === 2);
  assert.match(t.told[1], /Who is the president\?\n\(Answer them first\. Then, in a sentence, this news:\)\n\(Back from "graph": done\)/);
  t.talk.close();
});

test("paused, and their words get nothing back (a nod written as \"Yeah.\"): asked again in the quiet, it plays on", async () => {
  const t = talk(async function* (words) {
    if (/Yeah/.test(words)) return;                                  // it took the nod for "wait"
    if (/still paused/.test(words)) { yield "[go on]"; return; }       // asked again in the quiet, it goes on
    yield "It is a long story. And it goes on. ";
  });
  t.heard = 1400;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "sound" } });
  t.say("Yeah.");
  await until("the rest", () => heardSound(t, 2)[0], 6000);
  t.talk.close();
});

test("a page that reports late doesn't end the answer that came after", async () => {
  const t = talk(async function* (words) { yield /price/.test(words) ? "Ten euros. " : "First, the plan. Then spring. "; });
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  const send = t.talk.played; t.talk.played = () => {};
  t.on({ ear: { type: "floor" } });
  t.say("the price?");
  await until("the answer", () => t.spoken.includes("Ten euros."));
  send(1, 900);
  t.on({ ear: { type: "floor" } });
  assert.equal(t.dropped.at(-1), 2, "the answer is still the one being spoken");
  t.talk.close();
});

test("a nod under it pauses it, and it plays on from the same spot without asking anyone", async () => {
  const t = talk(async function* () { yield "It is a long story. And it goes on. "; });
  t.heard = 1400;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "sound" } });
  assert.deepEqual(t.dropped, [1]);
  t.on({ ear: { type: "nod" } });
  const [part] = await until("the rest", () => heardSound(t, 2)[0]);
  assert.equal(part, 2, "the sentence that was playing, not a new one");
  assert.equal(t.told.length, 1);
  t.talk.close();
});

test("paused under their sound, the ears still hear it as over the voice, so a nod is judged as a nod", async () => {
  const t = talk(async function* () { yield "It is a long story. And it goes on. "; });
  t.heard = 1400;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "sound" } });
  t.talk.mic(Buffer.alloc(1280));
  assert.equal(t.speaking, true, "the nod model is told the voice is speaking");
  t.on({ ear: { type: "nod" } });
  await until("the rest", () => heardSound(t, 2)[0]);
  t.talk.close();
});

test("real words while it is paused always reach Monad, even with no sign they took the floor", async () => {
  const t = talk(async function* (words) { yield /budget/.test(words) ? "Sure, a budget. " : "It is a long story. And it goes on. "; });
  t.heard = 1400;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "sound" } });
  t.say("Build me a budget instead");
  await until("the answer", () => t.spoken.includes("Sure, a budget."));
  assert.match(t.told[1], /A sound stopped you[\s\S]*Build me a budget instead$/);
  t.talk.close();
});

test("paused while still being written, a reply keeps what comes after: never a new sentence", async () => {
  let go;
  const t = talk(async function* () { yield "First, the price. "; await new Promise((r) => { go = r; }); yield "Then the plan for spring. "; });
  t.heard = 500;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 1);
  t.on({ ear: { type: "sound" } });
  t.on({ ear: { type: "nod" } });
  await pause(50); go();
  await until("the rest", () => t.spoken.includes("Then the plan for spring."));
  assert.deepEqual(t.spoken, ["First, the price.", "Then the plan for spring."], "the same reply, picked up where it was");
  t.talk.close();
});

test("while work goes on, word of how it is going comes every so often, whatever noise there is, and never secrets", async () => {
  let now = Date.now();
  const work = { name: "Tirana weather", steps: [{ tool: "bash", args: { command: 'curl -s -H "Authorization: Bearer sk-secret" https://api.open-meteo.com/v1/forecast' } }] };
  const t = talk(async function* () { yield "Fetching it now. "; }, { work, clock: () => now });
  await pause(50);
  now += 6_000; t.on({ ear: { type: "sound" } }); t.on({ ear: { type: "nod" } });   // a cough halfway: no words
  now += 7_000;
  await until("an update", () => t.told[0]);
  assert.match(t.told[0], /Still at work: "Tirana weather": Fetching data from api\.open-meteo\.com/);
  assert.doesNotMatch(t.told[0], /sk-secret/);
  t.over();
  now += 13_000;
  await until("another, with nothing new done", () => t.told[1]);
  assert.match(t.told[1], /"Tirana weather": still going, nothing new to tell/);
  t.talk.close();
});

test("a conversation's numbers come from its log alone", () => {
  const at = (s) => `2026-12-13T18:00:${String(s).padStart(2, "0")}.000Z`;
  const log = [
    { at: at(0), type: "spoke", total: 900 },
    { at: at(1), type: "open" },
    { at: at(2), type: "spoke", total: 1200, begun: 300, first: 500, clause: 700 }, { at: at(3), type: "spoke", total: 2000, begun: 900, first: 1100, clause: 1500 },
    { at: at(4), type: "paused", reply: 1, after: 250 }, { at: at(5), type: "resumed", reply: 1, after: 800, by: "silence" },
    { at: at(6), type: "paused", reply: 2, after: 400 }, { at: at(7), type: "resumed", reply: 2, after: 1500, by: "voice" },
    { at: at(8), type: "paused", reply: 3, after: 300 }, { at: at(9), type: "replaced", reply: 3 },
    { at: at(10), type: "close", reason: "Voice off." },
  ];
  const all = conversations(log);
  assert.equal(all.length, 2, "split at each opening; what came before is its own");
  const s = score(all[1]);
  assert.deepEqual(s.first, { n: 2, p50: 2000, p95: 2000 });
  assert.deepEqual([s.stop.n, s.stop.p50], [3, 300]);
  assert.deepEqual([s.pauses, s.silence.n, s.voice.n, s.replaced], [3, 1, 1, 1]);
  assert.match(report(s), /first word +p50 2\.0 s/);
  assert.deepEqual([s.begun.p50, s.say.p50, s.sentence.p50], [900, 1100, 1500]);
  assert.match(report(s), /model +p50 900 ms/);
});

test("progress: first after 6 s, then every 12 s, three at most per piece of work", async () => {
  let now = 1_000_000;
  const work = { name: "timeline", steps: [] };
  const t = talk(async function* () { yield "Getting there. "; }, { work, clock: () => now });
  await until("live", () => t.sent.some((m) => m.state === "live"));
  const updates = () => t.told.filter((w) => /Still at work/.test(w)).length;
  for (const [wait, want] of [[5_000, 0], [2_000, 1], [11_000, 1], [2_000, 2], [13_000, 3], [13_000, 3]]) {
    now += wait; await pause(260); t.over();
    assert.equal(updates(), want, `after ${wait} ms more`);
  }
  t.talk.close();
});

test("Monad's steps become a few true words; housekeeping and secrets stay out", () => {
  assert.equal(stepNote("bash", { command: 'web search "rainfall Tirana 2026" -n 5' }), 'Searching the web for "rainfall Tirana 2026"');
  assert.equal(stepNote("bash", { command: "bin/web read https://www.meteoblue.com/x https://en.wikipedia.org/wiki/Tirana --max 4000" }), "Reading meteoblue.com, en.wikipedia.org");
  assert.equal(stepNote("bash", { command: "ls -la screen/" }), "");
  assert.equal(stepNote("present", { html: "<main/>" }), "Putting it on the screen");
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

test("the voice: a small quick session answers aloud, hands slow work to copies with all of the memory, and the main session hears it all after", async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-one-keys-"));
  const f = await fauxRuntime({ tokensPerSecond: 5000 }), copies = [];
  let voiceTools = [];
  f.faux.setResponses(Array.from({ length: 12 }, () => (ctx) => {
    const last = ctx.messages.at(-1).role === "toolResult" ? "" : lastInput(ctx);
    if (/forked to do/.test(last)) { copies.push(JSON.stringify(ctx.messages)); return fauxAssistantMessage([fauxText("A nut-free vegetarian menu: dal, then pears.")]); }
    if (/Back from/.test(last)) return fauxAssistantMessage([fauxToolCall("say", { text: "Your menu is ready." })]);
    if (/plan my dinners/.test(last)) return fauxAssistantMessage([fauxToolCall("say", { text: "On its way." }), fauxToolCall("do", { name: "dinner menu", task: "Plan a week of dinners for them." })]);
    if (/vegetarian/.test(last)) { voiceTools = ctx.messages.filter((m) => m.role === "system").flatMap((m) => m.toolsAdded ?? []).map((t) => t.name ?? t).sort(); return fauxAssistantMessage([fauxToolCall("say", { text: "Noted." })]); }
    return fauxAssistantMessage([fauxText("")]);
  }));
  const world = openWorld(mkdtempSync(join(tmpdir(), "monad-one-")), join(import.meta.dirname, "..", "src", "seed"));
  const speech = [], states = [];
  const typed = "I typed this before the mic: my city is Tirana";
  const agent = await createAgent({
    world, screen: createScreen(world), src: join(import.meta.dirname, "..", "src"), model: f.model, modelRuntime: f.runtime, extensions: [],
    onState: (s) => states.push(s), onNotice: () => {}, onThought: () => {}, onNeedsAuth: () => {},
    listening: () => true, onSpeech: (e) => speech.push(e),
  });
  try {
    await agent.say(typed);
    await agent.listen();                                  // the mic opens: a silent warm-up turn
    assert.equal(await agent.hear("I'm vegetarian, and my sister Ana can't eat nuts"), true, "answered aloud");
    assert.deepEqual(speech.filter((e) => e.done).map((e) => e.text), ["Noted."]);
    assert.deepEqual(voiceTools, ["do", "present", "read", "say", "stop"], "the voice talks and hands off: no shell, no edits");
    await agent.hear("plan my dinners");
    await until("the copy's result, told aloud", () => speech.some((e) => e.done && e.text === "Your menu is ready."), 8000);
    assert.match(copies[0], /I'm vegetarian, and my sister Ana can't eat nuts/, "the copy remembers what was said before it");
    assert.match(copies[0], /my city is Tirana/, "and what was typed before the voice began");
    assert.deepEqual(agent.jobs, [], "and is gone when done");
    await agent.quiet({ story: [{ who: "them", text: "I'm vegetarian, and my sister Ana can't eat nuts" }, { who: "monad", text: "Noted." }, { who: "them", text: "plan my dinners" }, { who: "monad", text: "Your menu is ready." }], thread: { heard: "", unsaid: "Pears go well with it." } });
    const main = JSON.stringify(agent.session.messages);
    assert.doesNotMatch(main, /Said aloud just now/, "the main session hears it on its next turn, not as a turn of its own");
    await agent.say("what did I tell you?");
    const after = JSON.stringify(agent.session.messages);
    assert.match(after, /Said aloud just now:.*They: I'm vegetarian.*You: Noted\..*You: Your menu is ready\..*Left unsaid when they stopped: \\"Pears go well with it\.\\"/);
  } finally { await agent.dispose(); delete process.env.PI_CODING_AGENT_DIR; }
});

test("work asked for before anything was typed never writes the conversation's own file", async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-first-keys-"));
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  f.faux.setResponses(Array.from({ length: 8 }, () => (ctx) => {
    const last = ctx.messages.at(-1).role === "toolResult" ? "" : lastInput(ctx);
    if (/forked to do/.test(last)) return fauxAssistantMessage([fauxText("Done.")]);
    if (/a clock/.test(last)) return fauxAssistantMessage([fauxToolCall("say", { text: "On it." }), fauxToolCall("do", { name: "clock", task: "Show a clock." })]);
    return fauxAssistantMessage([fauxText("")]);
  }));
  const world = openWorld(mkdtempSync(join(tmpdir(), "monad-first-")), join(import.meta.dirname, "..", "src", "seed"));
  const notices = [];
  const agent = await createAgent({
    world, screen: createScreen(world), src: join(import.meta.dirname, "..", "src"), model: f.model, modelRuntime: f.runtime, extensions: [],
    onState: () => {}, onNotice: (n) => notices.push(n.text), onThought: () => {}, onNeedsAuth: () => {}, listening: () => true, onSpeech: () => {},
  });
  try {
    await agent.hear("show me a clock");
    await until("the copy is done", () => !agent.jobs.length, 8000);
    await agent.say("hello");
    assert.deepEqual(notices.filter((n) => /EEXIST/.test(n)), []);
  } finally { await agent.dispose(); delete process.env.PI_CODING_AGENT_DIR; }
});

test("another site's page never reaches the host", async () => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "monad-ws-keys-"));
  const f = await fauxRuntime();
  const app = await startMonad({ dir: mkdtempSync(join(tmpdir(), "monad-ws-")), port: 0, model: f.model, modelRuntime: f.runtime });
  try {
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
