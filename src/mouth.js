// The mouth: text to speech on this machine, passed on 80 ms at a time while it is being made.
//
// Pocket TTS (Kyutai, CC-BY-4.0) on onnxruntime. It imitates one short clip, Monad's voice: VCTK
// speaker 286 (CC-BY-4.0). Text is spoken, never run. Files: <models()>/mouth (sound.js).
//
// Every sentence is spoken as the one after OPENING, which nobody hears. Started from the clip alone,
// each came out at another pitch, and short ones garbled their first word.
//
// After OPENING's full stop the model rests about 1.4 s before the sentence, and it may rest a second
// at a comma: Monad sounded slow and halting. Silence is left out at the start, kept to 240 ms inside
// a sentence and 160 ms after it. Every piece is still made, so the sounder's memory flows on.
//
// THINK is made once at the start, a clean take kept and replayed as is: said while Monad finds its
// words, it must come at once and the same each time (about one take in five rambles on for seconds).
//
// onnxruntime runs one model at a time per thread. So the thinking (what the next 80 ms should be)
// and the sounding (turning that into a wave) each have a thread, and work at once.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import ort from "onnxruntime-node";
import sherpa from "sherpa-onnx-node";
import { THINK } from "./voice.js";

export const RATE = 24_000;
const STEPS = 2, HEAT = 0.3, LONGEST = 500;      // refinement per piece, variety, pieces at most (40 s)
const SOONEST = 6, RING = 3;                     // pieces before an end is believed; pieces after it, so the last word isn't cut
const OPENING = "Good, I have that ready for you now.";
const CONTEXT = 150;                             // pieces of the sentence before (12 s) a sentence may go on from
const HUSH = 0.01, GAP = 3, END = 2;            // below this loudness a piece is silence; pieces of silence kept inside a sentence, and after it
const TAKES = 5, SHORT = 10;                     // takes of THINK at most, and the pieces (0.8 s) a clean one fits in

const floats = (data, shape) => new ort.Tensor("float32", data, shape);
const NO_SOUND = floats(new Float32Array(0), [1, 0, 32]), NO_TEXT = floats(new Float32Array(0), [1, 0, 1024]);

/** A model's memory before it has heard anything. */
export const blank = (metadata, own = (name) => name.startsWith("state_")) => Object.fromEntries(metadata.filter((m) => own(m.name)).map(({ name, type, shape }) => {
  const n = shape.reduce((a, b) => a * b, 1);
  return [name, type === "bool" ? new ort.Tensor("bool", new Uint8Array(n), shape) : type === "int64" ? new ort.Tensor("int64", new BigInt64Array(n), shape) : floats(new Float32Array(n), shape)];
}));
const carry = (out) => Object.fromEntries(Object.entries(out).filter(([k]) => k.startsWith("out_state_")).map(([k, v]) => [k.slice(4), v]));

/** Words to the model's pieces: the likeliest split, as its tokenizer was trained. */
export function pieces(text, vocab, score) {
  const t = `▁${text.trim().replace(/\s+/g, "▁")}`, best = [{ cost: 0 }];
  for (let end = 1; end <= t.length; end++) {
    best[end] = { cost: best[end - 1].cost - 20, from: end - 1, id: 0 };
    for (let from = Math.max(0, end - 20); from < end; from++) {
      const piece = t.slice(from, end);
      if (piece in vocab && best[from].cost + score[piece] > best[end].cost) best[end] = { cost: best[from].cost + score[piece], from, id: vocab[piece] };
    }
  }
  const ids = [];
  for (let end = t.length; end > 0; end = best[end].from) ids.unshift(best[end].id);
  return ids;
}

/** How loud a piece is: its root mean square. */
export const loudness = (pcm) => { let sum = 0; for (const v of pcm) sum += v * v; return Math.sqrt(sum / pcm.length); };

/** The model drops or garbles words without a capital and an end mark. */
export function tidy(text) {
  const t = text.replace(/[*_`#]/g, "").replace(/\s+/g, " ").trim().replace(/[,;:\s]+$/, "");
  return t && `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]["')]?$/.test(t) ? "" : "."}`;
}

/** From one rate to a lower one, leaving out what the lower can't carry: it would come back as hiss, and the model copies hiss. */
export function slower(samples, from, to) {
  const step = Math.max(1, from / to), reach = 16 * step, out = new Float32Array(Math.floor(samples.length * to / from));
  for (let i = 0; i < out.length; i++) {
    const at = i * from / to;
    let sum = 0, all = 0;
    for (let k = Math.max(0, Math.ceil(at - reach)); k <= Math.min(samples.length - 1, at + reach); k++) {
      const x = (k - at) / step, w = (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 16));
      sum += samples[k] * w; all += w;
    }
    out[i] = sum / all;
  }
  return out;
}

function clip(file) {
  const { samples, sampleRate } = sherpa.readWave(file);
  return slower(samples.subarray(0, 12 * sampleRate), sampleRate, RATE);
}

export async function createMouth(dir) {
  const open = (f) => ort.InferenceSession.create(join(dir, f), { intraOpNumThreads: 1, interOpNumThreads: 1 });
  const json = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const [talk, refine, listen, words, sounder] = await Promise.all([...["lm_main.int8.onnx", "lm_flow.int8.onnx", "encoder.onnx", "text_conditioner.onnx"].map(open), createSounder(join(dir, "decoder.int8.onnx"))]);
  const vocab = json("vocab.json"), score = json("token_scores.json");
  const told = async (state, text_embeddings) => carry(await talk.run({ sequence: NO_SOUND, text_embeddings, ...state }));
  const me = clip(join(dir, "voice.wav"));
  const voice = await told(blank(talk.inputMetadata), (await listen.run({ audio: floats(me, [1, 1, me.length]) })).latents);

  /** `text`, going on from `opening` (words already said and their pieces); its own pieces are added to `made`. */
  async function* speak(text, { signal, opening, made = [] }) {
    const short = pieces(text, vocab, score).length < 6, ids = pieces(opening ? `${opening.text} ${text}` : text, vocab, score);
    const { embeddings } = await words.run({ token_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]) });
    let state = await told(voice, embeddings), last = new Float32Array(32).fill(NaN), ending = Infinity;
    if (opening) {
      const said = opening.made, heard = new Float32Array(said.length * 32).fill(NaN);
      said.slice(0, -1).forEach((x, i) => heard.set(x, (i + 1) * 32));
      state = carry(await talk.run({ sequence: floats(heard, [1, said.length, 32]), text_embeddings: NO_TEXT, ...state }));
      last = said.at(-1);
    }
    // the next piece is thought out while the last one is turned into sound: two cores, twice the pace
    let before = null;
    for (let i = 0; i < LONGEST && !signal?.aborted; i++) {
      const next = await talk.run({ sequence: floats(last, [1, 1, 32]), text_embeddings: NO_TEXT, ...state });
      state = carry(next);
      if (i >= SOONEST && next.eos_logit.data[0] > -4) ending = Math.min(ending, i + RING + (short ? 2 : 0));
      if (i >= ending) break;
      const x = Float32Array.from({ length: 32 }, () => (opening ? Math.sqrt(-2 * HEAT * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()) : 0));
      for (let s = 0; s < STEPS; s++) {
        const { flow_dir } = await refine.run({ c: next.conditioning, s: floats(Float32Array.of(s / STEPS), [1, 1]), t: floats(Float32Array.of((s + 1) / STEPS), [1, 1]), x: floats(x.slice(), [1, 32]) });
        for (let k = 0; k < 32; k++) x[k] += flow_dir.data[k] / STEPS;
      }
      last = x; made.push(x);
      const piece = sounder(x, i === 0);
      piece.catch(() => {});
      if (i === 0) yield await piece;                  // the first is wanted at once
      else { if (before) yield await before; before = piece; }
    }
    if (before && !signal?.aborted) yield await before;
  }

  const opening = [];
  for await (const _ of speak(OPENING, { made: opening }));      // it also warms the models: the first words are the slow ones
  /** Speech for `text`, in pieces of 80 ms, as soon as each is made. */
  async function* say(text, { signal, after, made = [] } = {}) {
    text = tidy(text);
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    // the sentence before, when there is one: it goes on in the same breath and pitch, not from the top again
    const from = after?.made.length && after.made.length <= CONTEXT ? { text: tidy(after.text), made: after.made } : { text: OPENING, made: opening };
    let started = false, quiet = [];
    for await (const pcm of speak(text, { signal, opening: from, made })) {
      if (loudness(pcm) < HUSH) { if (started) quiet.push(pcm); continue; }
      yield* quiet.splice(0).slice(0, GAP);
      started = true;
      yield pcm;
    }
    yield* quiet.slice(0, END);
  }

  let think = [];
  for (let i = 0; i < TAKES && !(think.length && think.length <= SHORT); i++) {
    const take = [];
    for await (const pcm of say(THINK)) if (take.push(pcm) > SHORT && think.length) break;   // a ramble: no need to hear it out
    if (!think.length || take.length < think.length) think = take;
  }
  return { say, think };
}

/** The sounding, on a thread of its own: pieces in order, `fresh` on the first of a sentence. */
async function createSounder(file) {
  const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { sounder: file } }), asked = [];
  worker.on("message", (m) => { const { resolve, reject } = asked.shift(); m instanceof Error ? reject(m) : resolve(m); });
  worker.on("error", (e) => { for (const { reject } of asked.splice(0)) reject(e); });
  const ask = (m) => new Promise((resolve, reject) => { asked.push({ resolve, reject }); worker.postMessage(m); });
  await ask({});                          // loaded
  return (x, fresh) => ask({ x, fresh });
}

if (!isMainThread && workerData?.sounder) {
  const model = await ort.InferenceSession.create(workerData.sounder, { intraOpNumThreads: 1, interOpNumThreads: 1 });
  let memory, line = Promise.resolve();
  parentPort.on("message", ({ x, fresh }) => { line = line.then(async () => {
    if (!x) return parentPort.postMessage(null);
    if (fresh) memory = blank(model.inputMetadata);
    const made = await model.run({ latent: floats(x, [1, 1, 32]), ...memory });
    memory = carry(made);
    parentPort.postMessage(made.audio_frame.data);
  }).catch((e) => parentPort.postMessage(e)); });
}
