// Ears and mouth with their real models, where they are installed (experiments/voice-setup.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { models, openSound } from "../src/sound.js";

test("every sentence of a reply rings out: none is cut off while still sounding", { skip: !existsSync(models()) && "no voice models" }, async () => {
  const reply = ["He took office in July, and his term runs for five years.", "I checked just now.", "Want him on the screen too?"], made = reply.map(() => []);
  let sound;
  try {
    await new Promise((done, fail) => {
      sound = openSound({ on: (m) => {
        if (m.failed || m.gone) fail(new Error(m.failed || "its process ended"));
        if (m.ready) reply.forEach((text, part) => sound.say(1, part, text));
        if (m.pcm) made[m.part].push(...m.pcm);
        if (m.ms && m.part === reply.length - 1) done();
      } });
    });
  } finally { sound.close(); }
  const loud = (x) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / x.length);
  for (const [i, pcm] of made.entries()) assert.ok(loud(pcm.slice(-720)) < 0.2 * loud(pcm), `"${reply[i]}" was cut off`);
});

test("a voice clip brought down to the model's rate keeps its sound and leaves out what would turn to hiss", { skip: !existsSync(models()) && "no voice models" }, async () => {
  const { slower } = await import("../src/mouth.js");
  const tone = (hz) => Float32Array.from({ length: 32_000 }, (_, i) => Math.sin((2 * Math.PI * hz * i) / 32_000));
  const loud = (a) => Math.sqrt(a.subarray(500, -500).reduce((s, v) => s + v * v, 0) / (a.length - 1000));
  assert.equal(slower(tone(1000), 32_000, 24_000).length, 24_000);
  assert.ok(Math.abs(loud(slower(tone(1000), 32_000, 24_000)) - Math.SQRT1_2) < 0.01);
  assert.ok(loud(slower(tone(14_000), 32_000, 24_000)) < 0.01);
});
