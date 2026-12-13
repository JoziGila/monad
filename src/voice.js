// Voice: Monad's ears and mouth. The one Monad (agent.js) hears their words like typing and
// answers with its say tool; this carries sound and time: when to listen, when to fall silent, and
// how to go on from where it was cut off. It decides nothing about what to say.
//
// Trust: words are the person's, and go to Monad as theirs. Nothing here runs a model or a tool.

import { appendFileSync } from "node:fs";
import { decide, RESUME } from "./turns.js";

const QUIET = 1000;              // ms without a sound from anyone before it may go on
const STILL = [6_000, 12_000];   // ms since anyone last spoke words, while work goes on, before Monad says how it is going: first, then each after
const UPDATES = 3;               // updates on one piece of work, at most
const UNFINISHED = 4000, PAUSED = 1500;         // ms of silence after an unfinished sentence before Monad hears of it
const ALONE = 3 * 60_000;        // ms nobody speaks, with nothing at work, before it ends
const ANSWER = 60_000;           // ms an answer may take before it stops waiting for one

/** What was said aloud, with its timings, one JSON line each. What was typed or built is in pi's own transcript. */
export function journal(file) {
  return { log: (entry) => appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`) };
}

/** A screen as words: what a person would read, without markup. */
export const plain = (html = "", most = 1200) => {
  const t = html.replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
  return t.length > most ? `${t.slice(0, most)}…` : t;
};

/**
 * One of Monad's steps, as a few words the voice can say while it waits: a web search names its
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
  if (name === "read" || name === "ls" || name === "grep" || name === "find") return "";
  return name ? `Using ${clip(name.replace(/[-_]/g, " "))}` : "";
}

/** What can be spoken of the text so far, and the rest. Whole sentences: the mouth says half of one as if it ended there. */
export function speakable(text) {
  const end = /^[\s\S]*?[.!?…]["')]?(?=\s)/, out = [];
  for (let m; (m = end.exec(text)); ) { out.push(m[0].trim()); text = text.slice(m[0].length); }
  return [out.filter(Boolean), text];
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
export function quietBefore(pcm, at) {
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
 *   mind      the one Monad: { hear(words) -> Promise<said anything>, jobs: names at work,
 *             progress(): [{ name, steps: [{ tool, args }] }] taken since it was last asked }
 *   openSound ears and mouth (sound.js); send(message | Buffer)  to the page that has the mic
 *   log(entry), names(), ended(reason, { story: [{ who, text }] as heard, thread: { heard, unsaid } | null })
 * Monad's speech arrives through speech({ id, text, done, back }), its text so far each time.
 */
export function converse({ mind, openSound, send, log, names = () => [], ended, clock = Date.now }) {
  let reply = null, count = 0, over = false, live = false, asking = null;
  let making = false, lastSound = clock(), lastWords = clock(), lastSaid = clock(), held = null, unfinished = 0, soundAt = 0;
  const news = [], muted = new Set();      // news: told to Monad at the next quiet moment; muted: speech nobody will hear
  const story = [];                        // what was said and heard, in order: the timeline of this conversation
  let thread = null;                       // { heard, unsaid }: what a cut-off reply still had to say, until Monad goes back to it or lets it go
  const updates = new Map();               // work's name → updates given on it

  /** What the page shows of it: waiting on an answer, and the work going on. */
  let shown = "";
  function status() {
    const m = { type: "voice", doing: mind.jobs, thinking: !!asking };
    if (JSON.stringify(m) !== shown) { shown = JSON.stringify(m); send(m); }
  }

  const sound = openSound({ names: names(), on: fromSound });

  /** They spoke over it: fall silent at once, and keep what wasn't heard, so it can go on from there. */
  function hold() {
    const r = reply;
    if (!r) return;
    reply = null;
    sound.drop(r.id);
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
    log({ type: "resumed", reply: r.id, after: clock() - r.at, by });
    held = null; reply = r; thread = null;
    r.id = ++count; r.made = 0; r.saying = undefined;
    let before = 0, k = 0;
    while (k < r.parts.length && r.parts[k].ms !== undefined && before + r.parts[k].ms <= ms) before += r.parts[k++].ms;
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

  /** The story keeps what was heard of a reply. True when that was all of it. */
  function close(r) {
    const { text, all } = heardOf(r.parts, r.from), fresh = text.slice(r.logged).trim();
    if (fresh) { log({ type: "spoken", who: "monad", text: fresh, cut: all ? undefined : true }); story.push({ who: "monad", text: fresh }); }
    r.logged = Math.max(r.logged, text.length);
    return all && r.done;
  }

  /** Their words, or news, go to Monad, with how much of a cut-off answer they heard. */
  async function turn(words = "", took) {
    hold();
    const lead = [];
    const ask = asking = { took, asked: clock() };
    await held?.heard;
    if (took) { story.push({ who: "them", text: words }); if (thread) thread.cued = false; }   // after what they heard of the reply they cut
    if (asking !== ask) return;
    if (held && !held.told) {
      held.told = true;                  // the cut itself is told once, with the first words after it
      const all = held.parts.map((p) => p.text).join(" "), heard = all.slice(0, held.logged), rest = all.slice(held.logged).trim();
      if (held.done && !rest) held = null;
      else {
        thread = { heard, unsaid: rest };
        lead.push(`(A sound stopped you. They heard: "${heard || "nothing"}". Not said yet: "${rest}${held.done ? "" : "…"}". If what came was a nod (mm-hmm, yeah, okay, right), a stray word, noise, someone else, or a wish that you go on, say with earlier "back" and no text: it plays on from where it stopped, mid-sentence. Only a question or a request of their own is answered.)`);
      }
    }
    const cut = lead.length, after = news.splice(0);              // their words first, then the news, then the thread
    if (words && after.length) after.unshift("(Answer them first. Then, in a sentence, this news:)");
    if (thread && !cut) after.push(`(Your thread is still open. Not said yet: "${thread.unsaid}".)`);
    status();
    const told = took ? [...lead, words, ...after] : [...lead, ...after, words];   // a cue of Monad's own comes last
    const answered = await Promise.race([mind.hear(told.filter(Boolean).join("\n")), new Promise((r) => setTimeout(r, ANSWER, false))]);
    if (asking === ask) asking = null;
    if (!answered && took && !over) unfinished = clock();
    status();
  }

  /** Monad is speaking: its words so far, spoken a whole sentence at a time. */
  function speech({ id, text = "", done = false, back = false, settled = false, begun = false }) {
    if (over || muted.has(id)) return;
    if (begun) { if (asking) asking.begun ??= clock(); return; }
    if (settled) { thread = null; return; }
    if (back) {
      asking = null;
      if (decide("back", state()) === "resume") return void resume("voice");
      return void news.push("(Nothing is left over to go on with. Answer them in words.)");
    }
    let r = reply ?? (held?.say === id ? held : null);   // paused while still being written: the rest joins it
    if (r?.say !== id) {
      if (r?.done) { r.say = id; r.done = false; r.seen = 0; }            // more, straight after: the same reply goes on
      else {
        hold();
        r = reply = { id: ++count, say: id, parts: [], made: 0, done: false, sounded: false, asked: asking?.asked ?? clock(), begun: asking?.begun, took: asking?.took, from: 0, logged: 0, text: "", seen: 0 };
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
    if (r.parts.length) send({ type: "voice", end: r.id }); else reply = null;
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
        if (r.took) log({ type: "spoke", ...r.took, begun: r.begun && r.begun - r.asked, first: r.first && r.first - r.asked, clause: r.clause - r.asked, sound: clock() - r.clause, total: r.took.pause + r.took.words + clock() - r.asked });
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
    if (ear.type === "compare") return void log({ type: "heard", parakeet: ear.text, whisper: ear.other, ms: ear.ms });   // text only, never sound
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
    status();
    const t = clock();
    if (making && t - lastSound > 35_000) making = false;                       // ears that never finished
    if (making || reply || asking || t - lastSound < (held ? RESUME : QUIET)) return;
    if (held && !unfinished && decide("quiet", state()) === "resume") return void resume();
    // paused and nothing said back: asked soon whether to go on, since a nod written as a word ("Yeah.") is the usual cause
    if (unfinished && t - unfinished > (held ? PAUSED : UNFINISHED)) {
      unfinished = 0;
      news.push(held ? "(Quiet now, and your reply is still paused. Unless they asked you to wait, go on: say with earlier \"back\" and no text.)" : "(They went quiet after an unfinished sentence.)");
    }
    if (news.length) return void turn();
    if (thread && !thread.cued && !held) { thread.cued = true; return void turn("(Quiet now, and your thread is waiting: go back to it, or let it go if they moved on.)"); }
    // counted from words, theirs or Monad's: a cough or a fan never puts it off; none while a thread waits
    const due = mind.jobs.filter((name) => (updates.get(name) ?? 0) < UPDATES);
    const gap = STILL[Math.min(1, Math.min(...due.map((name) => updates.get(name) ?? 0)))];
    if (due.length && !thread && t - Math.max(lastWords, lastSaid) > gap) {
      lastSaid = t;
      const going = mind.progress().filter(({ name }) => due.includes(name)).map(({ name, steps }) => {
        updates.set(name, (updates.get(name) ?? 0) + 1);
        const notes = [...new Set(steps.map((s) => stepNote(s.tool, s.args)).filter(Boolean))].slice(-3);
        return `"${name}": ${notes.length ? notes.join("; ") : "still going, nothing new to tell"}`;
      });
      return void turn(`(Still at work: ${going.join(" · ")}. Tell them in a few words how it is going.)`);
    }
    if (!mind.jobs.length && t - lastWords > ALONE) finish("Voice closed after three quiet minutes.");
  }, 200);
  tick.unref?.();

  function finish(reason) {
    if (over) return;
    over = true;
    clearInterval(tick);
    if (reply?.sounded) close(reply);
    log({ type: "close", reason });
    sound.close();
    send({ type: "voice", state: "off", reason });
    ended(reason, { story, thread: thread && { heard: thread.heard, unsaid: thread.unsaid } });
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
    /** News for Monad (work back from a copy): told at the next quiet moment, never over a reply. */
    news(text) { if (over) return false; news.push(text); return true; },
    close: () => finish("Voice off."),
  };
}
