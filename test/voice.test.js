// Voice without sound: the conversation (src/voice.js) with made-up ears, mouth, mind and screen,
// and the helpers on both sides. Free, offline, no models.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import WebSocket from "ws";
import { QUIET, converse, heardOf, plain, speakable, stepNote } from "../src/voice.js";
import { RESUME } from "../src/turns.js";
import { betterMic, lineOf, playedOf, speakerGate } from "../src/page/voice.js";
import { conversations, report, score } from "../src/score.js";
import { startMonad } from "../src/monad.js";
import { createAgent } from "../src/agent.js";
import { openWorld } from "../src/world.js";
import { createScreen } from "../src/screen.js";
import { fauxRuntime, fauxAssistantMessage, fauxText, fauxToolCall, lastInput, pause, tempDir, until } from "./faux.js";

const NOT_WITHIN = RESUME + 300;   // a quiet resume lands by RESUME plus one 200 ms tick: a window past that catches one

/** A conversation with a made-up Monad: `answer(words)` yields what it says, a piece at a time; yielding nothing is silence. */
function talk(answer, { clock = Date.now } = {}) {
  const t = { told: [], spoken: [], sent: [], log: [], dropped: [], helpers: [] };
  let n = 0;
  const mind = { helpers: () => t.helpers, async hear(words) {
    t.told.push(words);
    const id = `say${++n}`;
    let text = "";
    t.talk.speech({ id, text });                        // the model's first token, as the agent reports it
    for await (const piece of answer(words)) t.talk.speech({ id, text: text += piece });
    if (text) t.talk.speech({ id, text, done: true });
    return !!text;
  } };
  const openSound = ({ on }) => { t.on = on; setTimeout(() => on({ ready: true })); return {
    hear: (pcm, speaking) => { t.speaking = speaking; },
    say: (reply, part, text) => {   // as the mouth: no letters or digits, no sound
      const voiced = /[\p{L}\p{N}]/u.test(text);
      t.spoken.push(text);
      if (voiced) on({ reply, part, pcm: new Int16Array(24_000).fill(part + 1) });
      on({ reply, part, ms: voiced ? 1000 : 0 });
    },
    think: (reply) => { t.spoken.push("Hmm."); on({ reply, part: 0, pcm: new Int16Array(9600) }); on({ reply, part: 0, ms: 400 }); },
    drop: (id) => t.dropped.push(id), close() { t.soundClosed = true; } }; };
  t.talk = converse({ mind, openSound, clock, log: (e) => t.log.push(e), ended: (why) => { t.ended = why; },
    send: (m) => { t.sent.push(m); if (m.drop) setTimeout(() => t.talk.played(m.drop, t.heard ?? 500)); } });
  t.say = (text) => t.on({ ear: { type: "words", text, took: { pause: 320, words: 200 } } });
  t.sounded = () => t.sent.filter(Buffer.isBuffer).length;
  t.over = () => { const end = t.sent.findLast((m) => m.end); if (end) t.talk.played(end.end, 60_000); };
  return t;
}

test("words that overtook an unanswered turn never leave a false \"they went quiet\" behind", async () => {
  let now = Date.now();
  const t = talk(async function* (words) { if (/^One/.test(words)) { await pause(300); return; } yield "Sure."; }, { clock: () => now });
  t.say("One");
  await pause(50);
  t.say("Two");
  await until("the answer", () => t.spoken.includes("Sure."));
  t.over();
  await pause(400);   // the first turn's silence comes in
  now += 5000;        // past UNFINISHED: a false "went quiet" would be told by the next tick
  await pause(450);
  assert.ok(!t.told.some((w) => /went quiet/.test(w)), "the first turn's silence was overtaken, not unfinished");
  t.talk.close();
});

test("their words are answered aloud, and the log keeps what was heard", async () => {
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

test('a slow answer is filled with "Hmm." and goes on from it as one reply; a quick one never is', async () => {
  const t = talk(async function* (words) { if (/slow/.test(words)) await pause(1500); yield "Tirana."; });
  t.say("A slow one");
  await until("the answer", () => t.spoken.includes("Tirana."), 3000);
  assert.deepEqual(t.spoken, ["Hmm.", "Tirana."]);
  assert.equal(t.sent.filter((m) => m.end).length, 1, "one reply, the Hmm and the words");
  assert.ok(t.log.find((e) => e.type === "spoke").clause >= 1500, "timed at its words, not the Hmm");
  t.over();
  t.say("A quick one");
  await until("the second answer", () => t.spoken.length === 3);
  await pause(1300);
  assert.deepEqual(t.spoken.slice(2), ["Tirana."]);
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
  t.over(); await pause(NOT_WITHIN);
  assert.deepEqual(t.spoken, ["First, the price.", "Then the plan for spring.", "Of course."], "they asked for something else: the rest is let go");
  const paused = t.log.find((e) => e.type === "paused");
  assert.ok(paused && paused.reply === 1 && paused.after >= 0 && paused.after < 1000, "the stop is logged, timed from their sound");
  assert.ok(t.log.some((e) => e.type === "replaced" && e.reply === 1), "and that a new answer took its place");
  t.talk.close();
});

test("words said while it is still answering are told as said before its new words: a \"continue\" is never a yes to a question they never heard", async () => {
  const t = talk(async function* (words) {
    if (/Continue\.$/.test(words)) { yield "Going on."; return; }
    if (/All right\.$/.test(words)) { await pause(300); yield "Want me to look into it? "; return; }
    yield "The tool is crashing. ";
  });
  t.say("Can you work on two things?");
  await until("the answer", () => t.spoken.includes("The tool is crashing."));
  t.over(); await pause(50);
  t.say("All right.");
  await pause(50);
  t.say("Continue.");   // said before "Want me to look into it?" was written
  await until("the third turn", () => t.told[2]);
  assert.match(t.told[2], /^\(Said while you were still answering\. The last they had heard from you: "…The tool is crashing\."\. Nothing you wrote after it\.\)\nContinue\.$/);
  assert.doesNotMatch(t.told[1], /Said while you were still answering/, "words after a quiet, finished answer are plain");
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
  assert.equal(t.log.filter((e) => e.who === "monad").map((e) => e.text).join(" "), "First, the price. Then the plan for spring.", "the log has it once");
  t.talk.close();
});

test('"yeah, continue" goes on with the rest; asked again with nothing left, it answers in words', async () => {
  const t = talk(async function* (words) { if (/continue$/.test(words) && /A sound stopped you/.test(words)) return; yield /continue$/.test(words) ? "That was all. " : "First, the price. Then the plan for spring. "; });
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

test('"wait, I\'m thinking" after a cut-off is answered in words, and a cough after it never brings the old reply back', async () => {
  const t = talk(async function* (words) { yield /thinking$/.test(words) ? "Take your time. " : "First, the price. Then the plan for spring. "; });
  t.heard = 1000;
  t.say("Tell me");
  await until("sound", () => t.sounded() === 2);
  t.on({ ear: { type: "floor" } });
  t.say("Wait, I'm thinking");
  await until("the answer", () => t.spoken.includes("Take your time."));
  t.over(); await pause(50);
  t.on({ ear: { type: "nod" } });
  await pause(NOT_WITHIN);
  assert.equal(t.sounded(), 3, "only the answer was added");
  t.talk.close();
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

test("thread: a side question is answered, then it goes back with a short Anyway, in the same breath", async () => {
  const t = await cutRoosevelt(async function* (words) {
    if (/what year/.test(words)) yield "2026. Anyway, he broke up the trusts. ";
    else yield "He was the 26th president. He broke up the trusts. ";
  }, "wait, what year is it?");
  await until("going back", () => t.spoken.includes("Anyway, he broke up the trusts."));
  assert.match(t.told[1], /A sound stopped you\. They heard: "He was the 26th president\."\. Not said yet: "He broke up the trusts\."/);
  t.over(); await pause(NOT_WITHIN);
  assert.equal(t.told.length, 2, "nothing more is asked of it");
  t.talk.close();
});

test('thread: "never mind" is answered, and the old reply never comes back', async () => {
  const t = await cutRoosevelt(async function* (words) {
    if (/never mind/.test(words)) yield "Sure, a budget. ";
    else yield "He was the 26th president. He broke up the trusts. ";
  }, "never mind, build me a budget");
  await until("the answer", () => t.spoken.includes("Sure, a budget."));
  t.over(); await pause(NOT_WITHIN);
  assert.equal(t.told.length, 2);
  assert.ok(!t.log.some((e) => e.type === "resumed"), "never played on");
  assert.ok(t.log.some((e) => e.type === "replaced"), "the new answer took its place");
  t.talk.close();
});

test("news from the inbox never plays over a reply; it comes in the next quiet", async () => {
  const t = await cutRoosevelt(async function* (words) {
    if (/what year/.test(words)) yield "2026. ";
    else if (/inbox\/timeline/.test(words)) yield "The timeline is ready. ";
    else yield "He was the 26th president. He broke up the trusts. ";
  }, "wait, what year is it?");
  await until("the side answer", () => t.spoken.includes("2026."));
  assert.equal(t.talk.news("(inbox/timeline: ready: ui/timeline.html)"), true);
  await pause(QUIET + 300);   // past the quiet news waits for, so news told over the reply would show
  assert.equal(t.told.length, 2, "not while the answer plays");
  t.over();
  await until("the news", () => t.spoken.includes("The timeline is ready."), 4000);
  assert.match(t.told[2], /^\(inbox\/timeline: ready: ui\/timeline\.html\)/);
  t.talk.close();
});

test("their words come before news that waited: answered first, then the news", async () => {
  let go;
  const t = talk(async function* (words) { if (/^Build me a graph/.test(words)) await new Promise((r) => { go = r; }); yield "Sure. "; });
  t.say("Build me a graph");
  await until("asked", () => go);
  t.talk.news("(inbox/graph: graph is ready. Its last words: done)");
  t.say("Who is the president?");
  go();
  await until("told", () => t.told.length === 2);
  assert.match(t.told[1], /Who is the president\?\n\(Answer them first\. Then, in a sentence, this news:\)\n\(inbox\/graph: graph is ready/);
  t.talk.close();
});

test("a helper's new steps are told in a quiet stretch, never twice and never more than three times", async () => {
  let now = Date.now();
  const t = talk(async function* (words) { if (/Still at work/.test(words)) yield "Still on it. "; }, { clock: () => now });
  const quietFor = async (ms) => { now += ms; await pause(450); };
  t.helpers = [{ name: "prices", steps: ['Searching the web for "gpu prices"'] }];
  await pause(50);
  await quietFor(9_000);
  assert.equal(t.told.length, 0, "not before ten quiet seconds");
  await quietFor(2_000);
  await until("told", () => t.told.length === 1);
  assert.equal(t.told[0], '(Still at work: "prices": Searching the web for "gpu prices". Tell them in a few words how it is going, or write nothing if they\'ve moved on.)');
  t.over();
  await quietFor(40_000);
  assert.equal(t.told.length, 1, "nothing new: nothing said");
  t.helpers[0].steps.push("Reading lambdalabs.com");
  await until("told again", () => t.told.length === 2);
  assert.match(t.told[1], /"prices": Reading lambdalabs\.com\./, "only what is new");
  t.over();
  t.helpers[0].steps.push("Reading a.com");
  await quietFor(20_000);
  assert.equal(t.told.length, 2, "after a line, thirty quiet seconds");
  await quietFor(11_000);
  await until("a third time", () => t.told.length === 3);
  t.over();
  t.helpers[0].steps.push("Reading c.com");
  await quietFor(31_000);
  assert.equal(t.told.length, 3, "three times at most");
  t.talk.close();
});

test("the voice stays open while a helper works, and closes in a quiet three minutes after", async () => {
  let now = Date.now();
  const t = talk(async function* () {}, { clock: () => now });
  t.helpers = [{ name: "report", steps: [] }];
  await pause(50);
  now += 4 * 60_000; await pause(450);
  assert.equal(t.ended, undefined, "work going on keeps it open");
  t.helpers = [];
  assert.match(await until("it closes", () => t.ended), /three quiet minutes/);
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
  t.talk.mic(Buffer.alloc(1280));
  assert.equal(t.speaking, true, "paused, the nod model is still told the voice is speaking, so a nod is judged as one");
  t.on({ ear: { type: "nod" } });
  const [part] = await until("the rest", () => heardSound(t, 2)[0]);
  assert.equal(part, 2, "the sentence that was playing, not a new one");
  assert.equal(t.told.length, 1);
  t.talk.close();
});

test("a nod after a reply was all heard lets go of it, so news still comes in the quiet", async () => {
  const t = talk(async function* (words) { yield /inbox/.test(words) ? "The map is ready. " : "One. Two. "; });
  t.heard = 2000;                                     // the sound came in its last moment: the page heard all of it
  t.say("Count");
  await until("both parts", () => t.sounded() === 2 && t.sent.some((m) => m.end));
  t.on({ ear: { type: "sound" } });
  t.on({ ear: { type: "nod" } });
  await pause(500);
  assert.equal(t.talk.news("(inbox/map: ready)"), true);
  await until("the news", () => t.spoken.includes("The map is ready."), 4000);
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
  assert.equal(lineOf({ phase: "live", thinking: true }), "Thinking");
  assert.equal(lineOf({ phase: "live", muted: true, thinking: true }), "Muted", "what matters most first");
  const gate = speakerGate();
  gate({ you: 0, monad: 0.5 }, 0);
  assert.equal(gate({ you: 0, monad: 0.5 }, 200).who, "monad");
  assert.equal(gate({ you: 0, monad: 0 }, 300).who, "monad", "a breath is not a stop");
});

test("one mind: typed and spoken words reach the same session, its text is its voice, and inbox news waits for the voice", async () => {
  const f = await fauxRuntime({ tokensPerSecond: 5000 });
  f.faux.setResponses(Array.from({ length: 12 }, () => (ctx) => {
    const last = ctx.messages.at(-1).role === "toolResult" ? "" : lastInput(ctx);
    if (/vegetarian/.test(last)) return fauxAssistantMessage([fauxText("Noted.")]);
    if (/a map/.test(last)) return fauxAssistantMessage([fauxToolCall("present", { file: "map.html", html: "<main><h1>Map</h1></main>" })]);
    if (/heard nothing this turn/.test(last)) return fauxAssistantMessage([fauxText("There's the map.")]);
    return fauxAssistantMessage([fauxText("")]);
  }));
  const world = openWorld(tempDir("monad-one-"), join(import.meta.dirname, "..", "src", "seed"));
  const speech = [], news = [];
  let talking = false;
  const agent = await createAgent({
    world, screen: createScreen(world), src: join(import.meta.dirname, "..", "src"), model: f.model, modelRuntime: f.runtime, extensions: [],
    onState: () => {}, onNotice: () => {}, onNeedsAuth: () => {},
    listening: () => talking, onSpeech: (e) => speech.push(e), onNews: (text) => talking && !!news.push(text),
  });
  try {
    await agent.say("I typed this before the mic: my city is Tirana");
    talking = true;
    assert.equal(await agent.hear("I'm vegetarian"), true, "answered aloud");
    assert.deepEqual(speech.filter((e) => e.done).map((e) => e.text), ["Noted."]);
    const theirs = JSON.stringify(agent.session.messages.filter((m) => m.role === "user"));
    assert.match(theirs, /my city is Tirana.*I'm vegetarian\\n\\n\(Said aloud: /s, "one session heard both");
    await agent.session.waitForIdle();
    assert.equal(await agent.hear("Show me a map"), true);
    assert.ok(speech.some((e) => e.done && e.text === "There's the map."), "a screen alone, while they talk, is sent back to be said");
    writeFileSync(world.path("inbox", "menu"), "menu ready: ui/menu.html");
    await until("the news, through the voice", () => news.length, 2000);
    assert.equal(news[0], "(inbox/menu: menu ready: ui/menu.html)");
  } finally { await agent.dispose(); }
});

test("another site's page never reaches the host", async () => {
  const f = await fauxRuntime();
  const app = await startMonad({ dir: tempDir("monad-ws-"), port: 0, model: f.model, modelRuntime: f.runtime });
  try {
    const foreign = new WebSocket(`${app.url.replace("http", "ws")}/ws`, { origin: "https://evil.example" });
    assert.equal(await new Promise((r) => { foreign.on("open", () => r("open")); foreign.on("error", () => r("refused")); }), "refused");
  } finally { await app.close(); }
});

test("headphones keep their sound: the computer's own microphone listens instead of theirs", () => {
  const mics = [{ kind: "audiooutput", label: "MacBook Air Speakers" }, { kind: "audioinput", label: "Albi's AirPods Pro" }, { kind: "audioinput", label: "MacBook Air Microphone (Built-in)", deviceId: "mac" }];
  assert.equal(betterMic(mics, "Default - Albi's AirPods Pro (Bluetooth)").deviceId, "mac");
  assert.equal(betterMic(mics, "MacBook Air Microphone (Built-in)"), null);
  assert.equal(betterMic(mics, "Yeti Stereo Microphone"), null, "a microphone they plugged in is theirs to choose");
  assert.equal(betterMic(mics.slice(0, 2), "Albi's AirPods Pro"), null, "nothing better, nothing changes");
});

test("a reply with nothing to say aloud still ends, so news that waits for quiet is told", async () => {
  const t = talk(async function* (words) { if (/^Thanks/.test(words)) yield "👍 "; else if (/inbox/.test(words)) yield "The menu is ready. "; });
  t.say("Thanks!");
  await until("the reply", () => t.spoken.includes("👍"));
  t.talk.news("(inbox/menu: menu ready: ui/menu.html)");
  await until("the news", () => t.spoken.includes("The menu is ready."), 4000);
  t.talk.close();
});

test("cut again after it played on, the second cut is told too", async () => {
  const t = await cutRoosevelt(async function* (words) {
    if (/what year/.test(words)) yield "2026. ";
    else if (!/mm-hmm/.test(words)) yield "He was the 26th president. He broke up the trusts. ";
  }, "mm-hmm");
  const before = t.sounded();
  await until("it plays on", () => t.log.some((e) => e.type === "resumed"));
  await until("sound again", () => t.sounded() > before);
  t.heard = 100;   // cut early in what it played on with
  t.on({ ear: { type: "floor" } });
  t.say("what year?");
  await until("the second turn", () => t.told.length === 3);
  assert.match(t.told[2], /^\(A sound stopped you\./, "it knows it was cut again");
  t.talk.close();
});
