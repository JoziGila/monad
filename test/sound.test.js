// Ears and mouth with their real models, where they are installed (experiments/voice-setup.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { models, openSound } from "../src/sound.js";
import { loudness } from "../src/mouth.js";

/** Speak `lines` as one reply in the real sound process; each piece goes to `heard(part, pcm)`. */
async function spoken(lines, heard) {
  let sound;
  try {
    await new Promise((done, fail) => {
      sound = openSound({ on: (m) => {
        if (m.failed || m.gone) fail(new Error(m.failed || "its process ended"));
        if (m.ready) lines.forEach((text, part) => sound.say(1, part, text));
        if (m.pcm) heard(m.part, m.pcm);
        if (m.ms && m.part === lines.length - 1) done();
      } });
    });
  } finally { sound.close(); }
}

test("every sentence of a reply rings out: none is cut off while still sounding", { skip: !existsSync(models()) && "no voice models" }, async () => {
  const reply = ["He took office in July, and his term runs for five years.", "I checked just now.", "Want him on the screen too?"], made = reply.map(() => []);
  await spoken(reply, (part, pcm) => made[part].push(...pcm));
  for (const [i, pcm] of made.entries()) assert.ok(loudness(pcm.slice(-720)) < 0.2 * loudness(pcm), `"${reply[i]}" was cut off`);
});

test("a voice clip brought down to the model's rate keeps its sound and leaves out what would turn to hiss", { skip: !existsSync(models()) && "no voice models" }, async () => {
  const { slower } = await import("../src/mouth.js");
  const tone = (hz) => Float32Array.from({ length: 32_000 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 32_000));
  const loud = (a) => loudness(a.subarray(500, -500));
  assert.equal(slower(tone(1000), 32_000, 24_000).length, 24_000);
  assert.ok(Math.abs(loud(slower(tone(1000), 32_000, 24_000)) - Math.SQRT1_2) < 0.01);
  assert.ok(loud(slower(tone(14_000), 32_000, 24_000)) < 0.01);
});

test("Smart Turn hears Whisper's picture of the last 8 s: a tone lands in its own mel band, and short sound is padded in front", { skip: !existsSync(models()) && "no voice models" }, async () => {
  const { features } = await import("../src/turnEnd.js");
  const tone = Float32Array.from({ length: 32_000 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 16_000));
  const f = features(tone), at = (m, t) => f[m * 800 + t];
  assert.equal(f.length, 80 * 800);
  const band = [...Array(80).keys()].reduce((a, m) => (at(m, 700) > at(a, 700) ? m : a), 0);
  assert.ok(band >= 24 && band <= 29, `1 kHz is in mel band ${band}`);
  assert.ok(at(band, 100) < at(band, 700), "the first six seconds are silence: the tone is at the end");
  assert.ok(f.every(Number.isFinite));
});

test("a sentence starts at once and never rests long: no silence before it, none longer than a breath inside", { skip: !existsSync(models()) && "no voice models" }, async () => {
  const quiet = [];
  await spoken(["Edi Rama, as far as I know, has led Albania since 2013."], (_, pcm) => {
    for (let i = 0; i < pcm.length; i += 1920) quiet.push(loudness(Float32Array.from(pcm.subarray(i, i + 1920), (v) => v / 32767)) < 0.01);
  });
  assert.equal(quiet[0], false, "the first piece is already speech");
  let run = 0, longest = 0;
  for (const q of quiet) longest = Math.max(longest, (run = q ? run + 1 : 0));
  assert.ok(longest <= 3, `a silence of ${longest * 80} ms`);
});
