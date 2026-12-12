// Ears and mouth with their real models, where they are installed (experiments/voice-setup.sh).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { models, openSound } from "../host/sound.js";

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
