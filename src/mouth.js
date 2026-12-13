// The mouth: text to speech on this machine. Kokoro 82M v1.0 (hexgrad, Apache-2.0) through
// sherpa-onnx, speaker am_michael: one fixed voice, so it never drifts within or between sentences.
// Files: ~/.monad/voice/mouth. Text is spoken, never run.
//
// Kokoro reads words from its lexicon and skips anything else ("753", "BC"), so numbers, symbols
// and short capitals become words first. It makes a whole clause at a time, off the main thread,
// so a long sentence is split at its commas: the first sound comes sooner and listening never waits.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import sherpa from "sherpa-onnx-node";

export const RATE = 24_000;
const MICHAEL = 16;                      // am_michael in voices.bin
const CLAUSE = 6;                        // words: a shorter clause stays with the next one

const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const BIG = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];

/** 1234 → "one thousand two hundred thirty-four". */
export function words(n) {
  if (n < 0) return `minus ${words(-n)}`;
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  if (n < 1000) return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${words(n % 100)}` : ""}`;
  for (const [size, name] of BIG) if (n >= size) return `${words(Math.floor(n / size))} ${name}${n % size ? ` ${words(n % size)}` : ""}`;
  return String(n);
}

/** 1999 → "nineteen ninety-nine", 2026 → "twenty twenty-six", 2005 → "two thousand five". */
const year = (n) => (n >= 2000 && n < 2010) || n % 1000 === 0 ? words(n)
  : `${words(Math.floor(n / 100))} ${n % 100 === 0 ? "hundred" : n % 100 < 10 ? `oh ${ONES[n % 100]}` : words(n % 100)}`;

const ordinal = (n) => {
  const w = words(n), last = w.match(/[a-z]+$/)[0];
  const odd = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
  return w.slice(0, -last.length) + (odd[last] ?? (last.endsWith("y") ? `${last.slice(0, -1)}ieth` : `${last}th`));
};

const MONEY = { $: "dollars", "€": "euros", "£": "pounds" };

/** Text as Kokoro can say it: numbers, money, percents and short capitals it doesn't know as words. */
export function spoken(text, known = () => false) {
  const number = (s) => {
    const [whole, part] = s.replace(/,/g, "").split(".");
    return `${words(Number(whole))}${part ? ` point ${[...part].map((d) => ONES[d]).join(" ")}` : ""}`;
  };
  return text
    .replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim()
    .replace(/([$€£])\s?(\d[\d,]*)(?:\.(\d\d))?/g, (_, sign, n, cents) => `${number(n)} ${MONEY[sign]}${+cents ? ` ${words(+cents)}` : ""}`)
    .replace(/(\d)\s?%/g, "$1 percent")
    .replace(/°\s?C\b/g, " degrees Celsius").replace(/°\s?F\b/g, " degrees Fahrenheit").replace(/°/g, " degrees")
    .replace(/\b(\d+)(st|nd|rd|th)\b/g, (_, n) => ordinal(Number(n)))
    .replace(/(?<![\d.,])\b(1[1-9]\d\d|20\d\d)\b(?![\d,]|\.\d)/g, (n) => year(Number(n)))
    .replace(/\d[\d,]*(?:\.\d+)?/g, number)
    .replace(/&/g, " and ")
    .replace(/\b[A-Z]{2,5}\b/g, (w) => (known(w.toLowerCase()) ? w : [...w].join(" ")))
    .replace(/\s+/g, " ").trim();
}

/** Where a sentence can be split and still sound whole: at a comma, a semicolon or a colon, once a clause is long enough. */
export function clauses(text) {
  const out = [];
  for (const piece of text.split(/(?<=[,;:])\s+/)) {
    const last = out.at(-1);
    if (last && last.split(" ").length < CLAUSE) out[out.length - 1] = `${last} ${piece}`;
    else out.push(piece);
  }
  if (out.length > 1 && out.at(-1).split(" ").length < CLAUSE) out[out.length - 2] += ` ${out.pop()}`;
  return out;
}

export async function createMouth(dir) {
  const tts = new sherpa.OfflineTts({
    model: { kokoro: { model: join(dir, "model.int8.onnx"), voices: join(dir, "voices.bin"), tokens: join(dir, "tokens.txt"), lexicon: join(dir, "lexicon-us-en.txt"), lang: "en-us" }, numThreads: 4 },
  });
  const lexicon = new Set(readFileSync(join(dir, "lexicon-us-en.txt"), "utf8").split("\n").map((l) => l.slice(0, l.indexOf(" "))));
  await tts.generateAsync({ text: "Ready.", sid: MICHAEL, speed: 1 });          // the first words are the slow ones
  return {
    /** Speech for `text`, a clause at a time, as soon as each is made. */
    async *say(text, { signal } = {}) {
      const said = spoken(text, (w) => lexicon.has(w));
      if (!/\p{L}/u.test(said)) return;
      for (const clause of clauses(said)) {
        if (signal?.aborted) return;
        const { samples } = await tts.generateAsync({ text: clause, sid: MICHAEL, speed: 1 });
        if (!signal?.aborted) yield samples;
      }
    },
  };
}
