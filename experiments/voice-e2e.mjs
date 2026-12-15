// The whole voice, end to end, with no person (node experiments/voice-e2e.mjs, after voice-setup.sh and a
// Claude sign-in): a question spoken by the mouth goes into the real ears,
// the real mind (Opus through the bridge) and the real mouth. Times their end of speech → first sound out.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

const R = join(import.meta.dirname, "..", "src") + "/";
const { openWorld } = await import(R + "world.js");
const { createScreen } = await import(R + "screen.js");
const { createAgent } = await import(R + "agent.js");
const { bridgePath } = await import(R + "auth.js");
const { converse } = await import(R + "voice.js");
const { openSound } = await import(R + "sound.js");
const { createMouth } = await import(R + "mouth.js");
process.env.PI_CODING_AGENT_DIR ||= join(homedir(), ".monad", "keys", "pi");
process.env.CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING ??= "1";

const QUESTIONS = ["Hi, can you hear me?", "Who was the twenty sixth president of the United States?", "What is the capital of Albania?", "How long is a marathon?"];
const mouth = await createMouth(join(homedir(), ".monad", "voice", "mouth"));
const spoken = [];
for (const q of QUESTIONS) {
  const all = []; for await (const x of mouth.say(q)) all.push(...x);
  const pcm = new Int16Array(Math.floor(all.length * 2 / 3));   // 24 kHz → 16 kHz
  for (let i = 0; i < pcm.length; i++) { const t = i * 1.5, k = Math.floor(t), f = t - k; pcm[i] = Math.max(-1, Math.min(1, (all[k] ?? 0) * (1 - f) + (all[k + 1] ?? 0) * f)) * 32767; }
  spoken.push(pcm);
}

const world = openWorld(mkdtempSync(join(tmpdir(), "ve-")), join(R, "seed"));
process.once("exit", () => rmSync(world.dir, { recursive: true, force: true }));
const screen = createScreen(world);
let talk;
const agent = await createAgent({ world, screen, src: R.slice(0, -1), model: "claude-bridge/claude-opus-5-5", thinking: "low", extensions: [bridgePath()],
  onState() {}, onNotice() {}, onNeedsAuth() { console.log("needs auth"); process.exit(1); }, listening: () => true, onSpeech: (e) => talk?.speech(e) });

const log = [], t0 = performance.now(), now = () => Math.round(performance.now() - t0);
let live = false, firstSound = null, ended = null, said = [];
talk = converse({
  mind: { hear: (w) => agent.hear(w), helpers: () => [] }, openSound, names: () => ["Monad"], ended: (why) => { console.error(why); process.exit(1); },   // with no voice, every line would wait 30 s
  log: (e) => log.push({ t: now(), ...e }),
  send: (m) => {
    if (Buffer.isBuffer(m)) { firstSound ??= now(); return; }
    if (m.state === "live") live = true;
    if (m.says) said.push(m.says);
    if (m.end) { ended = now(); setTimeout(() => talk.played(m.end, 60_000), 50); }
  },
});
const silence = Buffer.alloc(1280);
let feeding = silence, at = 0, theirEnd = 0;
const mic = setInterval(() => {   // the microphone: 40 ms at a time, always on
  if (feeding !== silence) { const chunk = feeding.subarray(at, at + 1280); at += 1280; if (chunk.length < 1280) { feeding = silence; theirEnd = now(); } else return talk.mic(Buffer.from(chunk)); }
  talk.mic(silence);
}, 40);
while (!live) await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 1500));
for (const [i, pcm] of spoken.entries()) {
  firstSound = null; ended = null; said = []; at = 0; theirEnd = 0;
  feeding = Buffer.from(pcm.buffer);
  const start = log.length;
  while (!ended && !(theirEnd && now() - theirEnd > 30_000)) await new Promise((r) => setTimeout(r, 50));
  const words = log.slice(start).find((e) => e.type === "spoken" && e.who === "them")?.text;
  const hmm = log.slice(start).some((e) => e.type === "thinking");
  console.log(`Q${i + 1} heard "${words}" → ${firstSound ? `first sound ${firstSound - theirEnd} ms after they stopped` : "no sound in 30 s"}${hmm ? ' (a "Hmm." first)' : ""}: ${said.join(" ")}`);
  if (!ended) continue;
  while (agent.session.isStreaming) await new Promise((r) => setTimeout(r, 100));   // its turn is over, and all of it heard
  await new Promise((r) => setTimeout(r, 2500));
}
clearInterval(mic); talk.close(); await agent.dispose(); process.exit(0);
