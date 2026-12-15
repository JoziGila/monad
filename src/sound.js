// Ears and mouth in a process of their own, alive while a conversation is: a crash in native code
// can't take Monad down, their memory goes with them, and listening never waits for the host.
//
// Parent → child: { hear, speaking } microphone · { reply, part, say } speak · { reply, think } the
//                 kept "Hmm." as that reply's first part · { drop } that reply
// Child → parent: { ready } · { ear } see ears.js · { reply, part, pcm } · { reply, part, ms } a part is made
//                 · { failed }
// Only the host that forked it can speak to it; nothing here touches the network or the disk
// beyond reading the models.

import { fork } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const self = fileURLToPath(import.meta.url);
export const models = () => join(process.env.MONAD_KEYS ? join(process.env.MONAD_KEYS, "..") : join(homedir(), ".monad"), "voice");

/** Start ears and mouth; `on` hears everything the child says, and { gone } when it dies. */
export function openSound({ names = [], on }) {
  if (!existsSync(join(models(), "mouth"))) throw new Error(`Voice needs its models in ${models()}.`);
  const child = fork(self, ["--sound", JSON.stringify({ dir: models(), names })], { serialization: "advanced", stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const tell = (m) => child.connected && child.send(m, () => {});
  let closed = false;
  child.on("message", on);
  child.on("exit", () => closed || on({ gone: true }));
  child.on("error", () => {});
  return {
    hear: (pcm, speaking) => tell({ hear: pcm, speaking }),
    say: (reply, part, text) => tell({ reply, part, say: text }),
    think: (reply) => tell({ reply, part: 0, think: true }),
    drop: (reply) => tell({ drop: reply }),
    close() { closed = true; child.kill(); },
  };
}

if (process.argv[2] === "--sound") {
  const { dir, names } = JSON.parse(process.argv[3]);
  const tell = (m) => process.connected && process.send(m, () => {});
  process.on("disconnect", () => process.exit(0));
  try {
    const { createEars } = await import("./ears.js"), { createMouth } = await import("./mouth.js");
    const [ears, mouth] = await Promise.all([createEars({ dir, names, on: (ear) => tell({ ear }) }), createMouth(join(dir, "mouth"))]);
    let line = Promise.resolve(), dropped = 0, speaking = null, before = null;   // before: the sentence just said, which the next goes on from
    const fail = (e) => { tell({ failed: e.message }); process.exit(1); };
    const wire = (pcm) => Int16Array.from(pcm, (v) => Math.max(-1, Math.min(1, v)) * 32767);
    process.on("message", (m) => {
      if (m.hear) ears.hear(new Float32Array(m.hear.buffer, m.hear.byteOffset, m.hear.length), m.speaking).catch(fail);
      else if (m.drop) { dropped = Math.max(dropped, m.drop); if (speaking?.reply <= dropped) speaking.stop.abort(); }
      else if (m.think) line = line.then(() => {
        if (m.reply <= dropped) return;
        before = null;
        for (const pcm of mouth.think) tell({ reply: m.reply, part: 0, pcm: wire(pcm) });
        tell({ reply: m.reply, part: 0, ms: mouth.think.length * 80 });
      }).catch(fail);
      else if (m.say) line = line.then(async () => {
        if (m.reply <= dropped) return;
        speaking = { reply: m.reply, stop: new AbortController() };
        let samples = 0;
        const made = [], after = before?.reply === m.reply && before.part === m.part - 1 ? before : null;
        before = null;
        for await (const pcm of mouth.say(m.say, { signal: speaking.stop.signal, after, made })) {
          if (m.reply <= dropped) return;
          samples += pcm.length;
          tell({ reply: m.reply, part: m.part, pcm: wire(pcm) });
        }
        if (!speaking.stop.signal.aborted) before = { reply: m.reply, part: m.part, text: m.say, made };
        tell({ reply: m.reply, part: m.part, ms: samples / 24 });
      }).catch(fail);
    });
    tell({ ready: true });
  } catch (e) { tell({ failed: e.message }); process.exit(1); }
}
