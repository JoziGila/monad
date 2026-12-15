// Voice: Monad's ears and mouth. The one Monad (agent.js) hears their words like typing and
// answers in plain text, spoken as it writes; this carries sound and time: when to listen, when to
// fall silent, and how to go on from where it was cut off. It decides nothing about what to say.
//
// Trust: words are the person's, and go to Monad as theirs. Nothing here runs a model or a tool.

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { decide, RESUME } from "./turns.js";

export const QUIET = 1000;              // ms without a sound from anyone before it may go on
const UNFINISHED = 4000;         // ms of silence after an unfinished sentence before Monad hears of it
const STILL = [10_000, 30_000];  // ms of quiet before a helper's new steps are told: the first time, then each after
const UPDATES = 3;               // times one helper's steps are told, at most
const ALONE = 3 * 60_000;        // ms nobody speaks, with no helper at work, before it ends
export const THINK = "Hmm.";        // said while Monad finds its words (the mouth makes it once)
const THINKING = 1200;           // ms after their words with nothing said before a "Hmm." fills the gap (a gap past ~1 s reads as trouble)
const ANSWER = 60_000;           // ms an answer may take before it stops waiting for one

/** What was said aloud, with its timings, one JSON line each. What was typed or built is in pi's own transcript. */
export function journal(file) {
  mkdirSync(dirname(file), { recursive: true });   // a new world has no log/ yet: the first word spoken would end Monad
  return { log: (entry) => appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`) };
}

/** A screen as words: what a person would read, without markup. */
export const plain = (html = "", most = 1200) => {
  const t = html.replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  return t.length > most ? `${t.slice(0, most)}…` : t;
};

/**
 * One of Monad's steps, as a few words for the work line when it wrote none of its own: a web search names its
 * query, a page read its site, a present what it fills. Housekeeping (reading its own skills, small
 * commands) says nothing. Only the query and host names leave a command, never the rest of it.
 */
export function stepNote(tool, args = {}) {
  const name = String(tool || "").replace(/^[a-z]+__/, "");
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const clip = (t) => String(t).replace(/\s+/g, " ").trim().slice(0, 80);
  if (name === "bash") {
    const cmd = String(args.command || "");
    const search = cmd.match(/(?:^|[\s;&|(])(?:bin\/)?web\s+search\s+(?:"([^"]+)"|'([^']+)'|([^|;&\n-][^|;&\n]*?))(?:\s+-n\s+\d+)?\s*(?:$|[|;&\n)])/);
    if (search) return `Searching the web for "${clip(search[1] || search[2] || search[3])}"`;
    const urls = [...cmd.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => host(m[0])).filter(Boolean);
    const sites = [...new Set(urls)].slice(0, 3);
    if (/(?:^|[\s;&|(])(?:bin\/)?web\s+(?:read|open)\b/.test(cmd) && sites.length) return `Reading ${sites.join(", ")}`;
    if (/\bcurl\b/.test(cmd) && sites.length) return `Fetching data from ${sites.join(", ")}`;
    return "";
  }
  if (name === "present") return args.at ? `Filling in the ${clip(String(args.at).replace(/^#/, "").replace(/[-_]/g, " "))} on the screen` : "Putting it on the screen";
  if (name === "write" || name === "edit") {
    const path = String(args.path || "");
    if (/(^|\/)ui\/.+\.html$/.test(path)) return "Drafting the screen";
    if (/(^|\/)ui\/.+\.json$/.test(path)) return "Updating the numbers on the screen";
    return "";
  }
  if (/^(read|ls|grep|find)$/.test(name)) return "";
  return name ? `Using ${clip(name.replace(/[-_]/g, " "))}` : "";
}

/** What can be spoken of the text so far, and the rest. Whole sentences: the mouth says half of one as if it ended there. */
export function speakable(text) {
  const end = /^[\s\S]*?[.!?…]["')]?(?=\s)/, out = [];
  for (let m; (m = end.exec(text)); ) { out.push(m[0].trim()); text = text.slice(m[0].length); }
  return [out, text];
}

/** The words that came out of the speakers in `ms`, from parts of known length: right to a word or two. */
export function heardOf(parts, ms) {
  const out = [];
  for (const p of parts) {
    if (ms <= 0) break;
    if (p.ms === undefined || ms < p.ms - 60) {
      const long = p.ms ?? p.text.length * 65;
      out.push(p.text.slice(0, Math.round(p.text.length * Math.min(1, ms / long))).replace(/\s*\S*$/, ""));
      return { text: out.join(" ").trim(), all: false };
    }
    out.push(p.text); ms -= p.ms;
  }
  return { text: out.join(" ").trim(), all: out.length === parts.length };
}

/** Where the last pause before sample `at` is: the quietest 20 ms of the second and a half before it. */
function quietBefore(pcm, at) {
  let best = 0, least = Infinity;
  for (let i = Math.max(0, Math.floor(at) - 36_000); i + 480 <= Math.min(at, pcm.length); i += 240) {
    let sum = 0;
    for (let j = i; j < i + 480; j++) sum += pcm[j] * pcm[j];
    if (sum <= least) { least = sum; best = i; }
  }
  return best;
}

/**
 * One conversation, from the mic opening to its end.
 *   mind      the one Monad: { hear(words) -> Promise<said anything>,
 *             helpers() -> [{ name, steps }]: helpers at work in the background, their steps so far }
 *   openSound ears and mouth (sound.js); send(message | Buffer)  to the page that has the mic
 *   log(entry), names(), ended(reason)
 * Monad's speech arrives through speech({ id, text, done }), its text so far each time.
 */
export function converse({ mind, openSound, send, log, names = () => [], ended, clock = Date.now }) {
  let reply = null, count = 0, over = false, live = false, asking = null;
  let making = false, lastSound = clock(), lastWords = clock(), lastSaid = clock(), held = null, unfinished = 0, soundAt = 0;
  let lastHeard = "";                      // its words they last heard: what words said while it still answers are an answer to
  const news = [], muted = new Set();      // news: told to Monad at the next quiet moment; muted: speech nobody will hear
  const told = new Map();                  // helper's name → { steps told, times told }
  let lastStill = 0;                       // when steps were last told

  /** What the page shows of it: waiting on an answer. */
  let shown = "";
  function status() {
    const m = { type: "voice", thinking: !!asking };
    if (JSON.stringify(m) !== shown) { shown = JSON.stringify(m); send(m); }
  }

  const sound = openSound({ names: names(), on: fromSound });

  /** They spoke over it: fall silent at once, and keep what wasn't heard, so it can go on from there. */
  function hold() {
    const r = reply;
    if (!r) return;
    reply = null;
    sound.drop(r.id);
    if (r.say === null) { if (r.sounded) send({ type: "voice", drop: r.id }); return; }   // a "Hmm." alone: nothing to go back to
    if (!r.sounded) { if (!r.done) muted.add(r.say); return; }
    send({ type: "voice", drop: r.id });
    held = r; r.at = clock();
    log({ type: "paused", reply: r.id, after: r.at - soundAt });       // their sound → the voice stops: the stop delay
    r.heard = new Promise((done) => { r.report = done; setTimeout(() => done(0), 250); }).then((ms) => { r.report = null; r.from += ms; close(r); return r.from; });
  }

  /** Nobody took the floor after all: go on from the last pause before it stopped. */
  async function resume(by = "silence") {
    const r = held;
    const ms = await r?.heard;
    if (!r || held !== r || reply || over) return;
    held = null;
    let before = 0, k = 0;
    while (k < r.parts.length && r.parts[k].ms !== undefined && before + r.parts[k].ms <= ms) before += r.parts[k++].ms;
    if (r.done && k === r.parts.length) return;   // all of it was heard: nothing to go on with
    log({ type: "resumed", reply: r.id, after: clock() - r.at, by });
    reply = r;
    r.id = ++count; r.saying = undefined; r.told = false;   // cut again, it is told again
    r.from = before;
    r.made = k;
    for (let i = k; i < r.parts.length; i++) {
      const p = r.parts[i];
      if (p.ms === undefined) { p.pcm = []; sound.say(r.id, i, p.text); continue; }     // it was stopped while being made
      const all = Int16Array.from(p.pcm.flatMap((x) => [...x])), at = i === k ? quietBefore(all, (ms - before) * 24) : 0;
      if (i === k) r.from += at / 24;
      play(r, i, all.subarray(at)); r.made++;
    }
    settle(r);
  }

  /** A cut-off reply is given up for a new one. */
  function letGo() {
    if (held) log({ type: "replaced", reply: held.id });
    held = null;
  }

  /** The log keeps what was heard of a reply. */
  function close(r) {
    const { text, all } = heardOf(r.parts, r.from), said = text.slice(r.logged).trim();
    if (said) { log({ type: "spoken", who: "monad", text: said, cut: all ? undefined : true }); lastHeard = text; }
    r.logged = Math.max(r.logged, text.length);
  }

  /** Their words, or news, go to Monad, with how much of a cut-off answer they heard. */
  async function turn(words = "", took) {
    hold();
    let lead = "";
    // said while it is still answering: they haven't heard what it writes now, so these words answer
    // the last they did hear, never a question it is only now asking
    const early = took && asking && lastHeard ? `(Said while you were still answering. The last they had heard from you: "…${lastHeard.slice(-160)}". Nothing you wrote after it.)` : "";
    const ask = asking = { took, asked: clock() };
    await held?.heard;
    if (asking !== ask) return;
    if (held && !held.told) {
      held.told = true;                  // the cut itself is told once, with the first words after it
      const all = held.parts.map((p) => p.text).join(" "), heard = all.slice(0, held.logged), rest = all.slice(held.logged).trim();
      if (held.done && !rest) held = null;
      else {
        lead = `(A sound stopped you. They heard: "${heard || "nothing"}". Not said yet: "${rest}${held.done ? "" : "…"}". If what came was a nod (mm-hmm, yeah, okay, right), a stray word, noise, someone else, or a wish that you go on, write nothing: it plays on from where it stopped, mid-sentence. Only a question or a request of their own is answered, in words; after it you may go back with a short "Anyway, …".)`;
      }
    }
    const cut = !!lead, waited = news.splice(0);
    // the cut first, then their words, then news that waited: answered in that order
    if (took && waited.length) waited.unshift("(Answer them first. Then, in a sentence, this news:)");
    const message = took ? [lead, early, words, ...waited] : [lead, ...waited, words];
    status();
    let timer;
    const filling = took && setTimeout(() => think(ask), THINKING);
    const answered = await Promise.race([mind.hear(message.filter(Boolean).join("\n")), new Promise((r) => { timer = setTimeout(r, ANSWER, null); })]);   // null: no answer in time, not a chosen silence
    clearTimeout(timer); clearTimeout(filling);
    if (reply?.say === null) { reply.done = true; settle(reply); }   // a "Hmm." that no words came after
    const current = asking === ask;     // newer words took over: what this turn's silence means is theirs to say
    if (current) asking = null;
    if (answered === false && !over && current) {
      if (cut && held) resume("voice");                        // silence after a cut: it plays on
      else if (took) unfinished = clock();                      // silence after their words: they aren't done
    }
    status();
  }

  /** A new reply, the one playing: `say` is the text it speaks (null for a "Hmm." alone). */
  const fresh = (say, parts, more) => (reply = { id: ++count, say, parts, made: 0, from: 0, logged: 0, text: "", seen: 0, ...more });

  /** Monad is still finding its words, and nothing is playing: a "Hmm.", which its words go on from. */
  function think(ask) {
    if (over || asking !== ask || reply || held) return;
    fresh(null, [{ text: THINK, pcm: [] }], { thought: true, asked: ask.asked, took: ask.took });
    log({ type: "thinking", after: clock() - ask.asked });
    sound.think(reply.id);
  }

  /** Monad is speaking: its words so far, spoken a whole sentence at a time. */
  function speech({ id, text = "", done = false }) {
    if (over || muted.has(id)) return;
    if (asking) asking.begun ??= clock();
    if (!text.trim() && !done) return;
    let r = reply ?? (held?.say === id ? held : null);   // paused while still being written: the rest joins it
    if (r?.say !== id) {
      if (r?.done || r?.say === null) { r.say = id; r.done = false; r.seen = 0; r.begun ??= asking?.begun; }   // more, straight after, or after its "Hmm.": the same reply goes on
      else {
        hold();
        r = fresh(id, [], { asked: asking?.asked ?? clock(), begun: asking?.begun, took: asking?.took });
      }
      asking = null;
      status();
    }
    const speak = (part) => { if (!part) return; r.parts.push({ text: part, pcm: [] }); r.clause ??= clock(); if (reply === r) sound.say(r.id, r.parts.length - 1, part); };
    if (text.trim()) r.first ??= clock();
    r.text += text.slice(r.seen); r.seen = Math.max(r.seen, text.length);
    const [ready, rest] = speakable(r.text);
    ready.forEach(speak); r.text = rest;
    if (!done) return;
    speak(r.text.trim()); r.text = "";
    r.done = true;
    if (r.parts.length && held && held !== r) letGo();
    settle(r);
  }

  /** All of a reply is made: the page says when it has been heard. */
  function settle(r) {
    if (reply !== r || !r.done || r.made < r.parts.length) return;
    if (r.sounded) send({ type: "voice", end: r.id }); else reply = null;   // nothing came out ("👍"): no page will say it was heard
  }

  function play(r, part, pcm) {
    if (r.saying !== part) { r.saying = part; send({ type: "voice", says: r.parts[part].text, reply: r.id }); }
    const head = Buffer.alloc(4); head.writeUInt32LE(r.id);
    send(Buffer.concat([head, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]));
  }

  function fromSound(m) {
    if (over) return;
    if (m.ready) { live = true; log({ type: "open" }); send({ type: "voice", state: "live" }); }
    else if (m.failed || m.gone) finish(`Voice stopped: ${m.failed || "its sound process ended"}`);
    else if (m.pcm) {
      if (m.reply !== reply?.id) return;
      const r = reply;
      if (!r.sounded) {
        letGo();                                           // this is the answer now
        r.sounded = true;
        lastSaid = clock();
      }
      if (r.took && !r.timed && m.part >= (r.thought ? 1 : 0)) {   // timed at its own words, not the "Hmm." before them
        r.timed = true;
        log({ type: "spoke", ...r.took, begun: r.begun && r.begun - r.asked, first: r.first && r.first - r.asked, clause: r.clause - r.asked, sound: clock() - r.clause, total: r.took.pause + r.took.words + clock() - r.asked });
      }
      r.parts[m.part].pcm.push(m.pcm);
      play(r, m.part, m.pcm);
    } else if (m.ms !== undefined) {
      if (m.reply !== reply?.id) return;
      reply.parts[m.part].ms = m.ms; reply.made++;
      settle(reply);
    } else if (m.ear) hear(m.ear);
  }

  /** Who has the floor: Monad speaking, Monad paused under their sound, or Monad listening. */
  const state = () => (reply?.sounded ? "speaking" : held ? "paused" : "listening");

  function hear(ear) {
    lastSound = clock();
    if (ear.type === "sound") { making = true; soundAt = clock(); }
    if (decide(ear.type, state()) === "pause") return hold();
    if (ear.type === "sound" || ear.type === "floor") return;
    making = false;
    if (ear.type !== "words") { if (!unfinished && !asking && decide("nod", state()) === "resume") resume(); return; }   // not while Monad weighs their words
    lastWords = clock(); unfinished = 0;
    log({ type: "spoken", who: "them", text: ear.text });
    send({ type: "voice", words: ear.text });
    turn(ear.text, ear.took);
  }

  // going on, and news, wait for a quiet moment
  const tick = setInterval(() => {
    if (over || !live) return;
    const t = clock();
    if (making && t - lastSound > 35_000) making = false;                       // ears that never finished
    if (making || reply || asking || t - lastSound < (held ? RESUME : QUIET)) return;
    if (held && !unfinished && decide("quiet", state()) === "resume") return void resume();
    if (unfinished && t - unfinished > UNFINISHED) { unfinished = 0; news.push("(They went quiet after an unfinished sentence.)"); }
    if (news.length) return void turn();
    const at = mind.helpers?.() ?? [], quiet = t - Math.max(lastWords, lastSaid, lastStill);
    for (const name of told.keys()) if (!at.some((h) => h.name === name)) told.delete(name);   // it ended: its name is free again
    // a helper's new steps, only in a quiet stretch and only when there is something new: never "still going"
    if (!held && quiet > STILL[lastStill ? 1 : 0]) {
      const updates = at.flatMap(({ name, steps }) => {
        const was = told.get(name) ?? { steps: 0, times: 0 };
        if (was.times >= UPDATES || steps.length <= was.steps) return [];
        told.set(name, { steps: steps.length, times: was.times + 1 });
        return [`"${name}": ${[...new Set(steps.slice(was.steps))].slice(-2).join("; ")}`];
      });
      if (updates.length) { lastStill = t; return void turn(`(Still at work: ${updates.join(" · ")}. Tell them in a few words how it is going, or write nothing if they've moved on.)`); }
    }
    if (!at.length && t - Math.max(lastWords, lastSaid) > ALONE) finish("Voice closed after three quiet minutes.");
  }, 200);
  tick.unref?.();

  function finish(reason) {
    if (over) return;
    over = true;
    clearInterval(tick);
    log({ type: "close", reason });
    sound.close();
    send({ type: "voice", state: "off", reason });
    ended(reason);
  }

  return {
    /** 40 ms of their microphone, 16-bit 16 kHz. */
    mic(pcm) {
      if (!live || pcm.length !== 1280) return;
      const x = new Float32Array(640);
      for (let i = 0; i < 640; i++) x[i] = pcm.readInt16LE(i * 2) / 32768;
      sound.hear(x, !!reply?.sounded || !!held);     // paused under their sound still counts as speaking: the nod model keeps judging it
    },
    /** The page played this much of a reply, and has stopped. */
    played(id, ms, gaps = 0) {
      if (gaps > 40) log({ type: "voice", stuttered: gaps, of: ms });
      const r = [held, reply].find((x) => x?.id === id);
      if (!r) return;
      lastSound = clock();
      if (r.report) return r.report(ms);
      if (r !== reply) return;                             // too late: it was given up waiting for
      reply = null; r.from += ms;
      close(r);
    },
    speech,
    /** News for Monad (from the inbox): told at the next quiet moment, never over a reply. */
    news(text) { if (over) return false; news.push(text); return true; },
    close: () => finish("Voice off."),
  };
}
