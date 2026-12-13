// How a spoken conversation went, from world/log/voice.jsonl: the numbers every voice change is
// judged by. Reads only the log (timings and what was said aloud); no sound is ever kept.
//
//   node src/score.js [file] [--all]     the last conversation, or every one
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : undefined; };
const spread = (xs) => ({ n: xs.length, p50: pct(xs, 0.5), p95: pct(xs, 0.95) });

/** The conversations in a log: each from its `open` to the next. Lines before the first open are one of their own. */
export function conversations(entries) {
  const out = [];
  for (const e of entries) if (e.type === "open" || !out.length) out.push([e]); else out.at(-1).push(e);
  return out;
}

/** The numbers of some entries: first word, stop delay, and what came of each pause. */
export function score(entries) {
  const of = (type) => entries.filter((e) => e.type === type);
  const resumed = of("resumed"), paused = of("paused");
  return {
    from: entries[0]?.at, to: entries.at(-1)?.at,
    first: spread(of("spoke").map((e) => e.total)),              // their pause → its first sound
    // the wait, in stages from when Monad was asked: the model's first word, the first word of say, a whole sentence
    begun: spread(of("spoke").filter((e) => e.begun !== undefined).map((e) => e.begun)),
    say: spread(of("spoke").filter((e) => e.first !== undefined).map((e) => e.first)),
    sentence: spread(of("spoke").map((e) => e.clause)),
    stop: spread(paused.map((e) => e.after)),                    // their sound → its voice stops
    pauses: paused.length,
    silence: spread(resumed.filter((e) => e.by === "silence").map((e) => e.after)),
    voice: spread(resumed.filter((e) => e.by === "voice").map((e) => e.after)),
    replaced: of("replaced").length,
  };
}

const ms = (x) => (x === undefined ? "–" : x >= 1000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`);
const line = (name, s) => `${name.padEnd(12)} p50 ${ms(s.p50).padEnd(7)} p95 ${ms(s.p95).padEnd(7)} n ${s.n}`;

/** The numbers as a few lines a person reads. */
export function report(s) {
  return [
    `${s.from ?? "?"} → ${s.to ?? "?"}`,
    line("first word", s.first),
    line("  model", s.begun),
    line("  say", s.say),
    line("  sentence", s.sentence),
    line("stop", s.stop),
    `pauses ${s.pauses}: resumed by silence ${s.silence.n} (p50 ${ms(s.silence.p50)}), by the voice ${s.voice.n} (p50 ${ms(s.voice.p50)}), replaced ${s.replaced}`,
  ].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? join(import.meta.dirname, "..", "world", "log", "voice.jsonl");
  const entries = readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const all = conversations(entries);
  console.log(report(score(process.argv.includes("--all") ? entries : all.at(-1) ?? [])));
}
