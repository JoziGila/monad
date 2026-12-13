// The ears: sound in, words and turns out. The one part of voice that can be swapped whole.
//
//   const ears = await createEars({ dir, names, on });
//   ears.hear(pcm, speaking)      40 ms of 16 kHz mono (Float32Array, 640 samples); speaking: is
//                                 Monad's own voice playing right now
//   on({ type: "sound" })         someone started to make sound
//   on({ type: "nod" })           it came to nothing, or to "mhm" over the voice: carry on
//   on({ type: "floor" })         over the voice, and they want to talk
//   on({ type: "words", text, took })   what they said, at the end of their turn; took: ms to notice and to write down
//   on({ type: "compare", text, other, ms })   the same words heard by Whisper too, when ~/.monad/voice/whisper is installed
//
// These ones are local and English: Silero (speech or not), Pipecat's backchannel detector (nod or
// interruption), Smart Turn (done, or only pausing) and Parakeet (words). A pause Smart Turn hears
// as thinking waits for more, up to WAIT; the listener still judges what the words meant. Sound
// never leaves the machine and is never written down.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ort from "onnxruntime-node";
import sherpa from "sherpa-onnx-node";
import { blank } from "./mouth.js";
import { turnEnd } from "./turnEnd.js";

export const CHUNK = 640, RATE = 16_000;
const MS = CHUNK / (RATE / 1000);            // 40
const SPEECH = 0.5, SILENCE = 0.35;          // how sure that it is speech, and that it stopped
const PAUSE = 320, SHORTEST = 160;           // ms of quiet that end a stretch; ms of speech that make one
const BEFORE = 320;                          // ms kept from before it was noticed, so first sounds survive
const LONGEST = 30_000;                      // a stretch is written down at least this often
const SURE = 0.7, HEARD = 280;               // of a nod or an interruption, and ms of it needed to tell
const DONE = 0.5, WAIT = 1600;               // how sure Smart Turn must be that they finished; ms of quiet after which a pause counts anyway
const HISTORY = 8000 / MS;                   // chunks of their sound Smart Turn hears: the last 8 s

/** Is it speech? One answer per 40 ms. */
async function speechDetector(file) {
  const model = await ort.InferenceSession.create(file, { intraOpNumThreads: 1 });
  const sr = new ort.Tensor("int64", BigInt64Array.of(BigInt(RATE)), []);
  let state = new ort.Tensor("float32", new Float32Array(256), [2, 1, 128]), past = new Float32Array(64), rest = new Float32Array(0), last = 0;
  return async (pcm) => {
    const all = new Float32Array(rest.length + pcm.length);
    all.set(rest); all.set(pcm, rest.length);
    let at = 0;
    for (; at + 512 <= all.length; at += 512) {
      const input = new Float32Array(576);
      input.set(past); input.set(all.subarray(at, at + 512), 64);
      past = input.slice(512);
      const out = await model.run({ input: new ort.Tensor("float32", input, [1, 576]), state, sr });
      state = out.stateN; last = out.output.data[0];
    }
    rest = all.slice(at);
    return last;
  };
}

/** Over the voice: are they nodding along, or taking the floor? */
async function nodDetector(file) {
  const model = await ort.InferenceSession.create(file, { intraOpNumThreads: 1 });
  const memory = () => blank(model.inputMetadata, (name) => name !== "chunk" && name !== "bot_state");
  let state = memory(), on = -Infinity, off = -Infinity, paused = -Infinity, was = false, at = 0;
  return async (pcm, speaking) => {
    at += MS / 1000;
    if (speaking !== was) {
      if (speaking) { if (at - off >= 0.2) paused = at; if (at - off >= 5) on = at; }   // a gap of 200 ms is a pause; of 5 s, a new start
      else off = at;
      was = speaking;
    }
    const since = (t) => Math.min(5, Math.max(0, at - t)) / 5;
    // the model card's bot_state: speaking; seconds since onset, since its last ≥200 ms pause, since it stopped (each to 5 s, ÷5); filler playing; 3 zeros
    const frame = [speaking ? 1 : 0, speaking ? since(on) : 1, speaking ? since(paused) : 1, speaking ? 1 : since(off), 0, 0, 0, 0];
    const out = await model.run({ chunk: new ort.Tensor("float32", pcm, [1, CHUNK]), bot_state: new ort.Tensor("float32", Float32Array.from([...frame, ...frame]), [1, 2, 8]), ...state });
    state = Object.fromEntries(Object.keys(state).map((k) => [k, out[`${k}_out`]]));
    const [continuer, assessment, negative, floor, noise] = out.intent.data.slice(5);
    return { nod: continuer + assessment, floor: negative + floor, noise };
  };
}

/** Speech to words. `names` are spellings to expect, never replacements. */
async function writer(dir, names) {
  const f = (x) => join(dir, x), bpe = f("bpe.vocab");
  if (!existsSync(bpe)) writeFileSync(bpe, readFileSync(f("tokens.txt"), "utf8").split("\n").filter(Boolean).map((l) => `${l.split(" ")[0]}\t-1.0`).join("\n") + "\n");
  const model = await sherpa.OfflineRecognizer.createAsync({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: { transducer: { encoder: f("encoder.int8.onnx"), decoder: f("decoder.int8.onnx"), joiner: f("joiner.int8.onnx") }, tokens: f("tokens.txt"), modelType: "nemo_transducer", numThreads: 2, provider: "cpu", debug: 0, ...(names.length ? { modelingUnit: "bpe", bpeVocab: bpe } : {}) },
    ...(names.length ? { decodingMethod: "modified_beam_search", maxActivePaths: 4, hotwordsScore: 2 } : {}),
  });
  const hot = names.join("/");
  return async (samples) => {
    const stream = hot ? model.createStream(hot) : model.createStream();
    stream.acceptWaveform({ samples, sampleRate: RATE });
    return ((await model.decodeAsync(stream)) ?? model.getResult(stream)).text.trim();
  };
}

/** Whisper turbo, heard beside Parakeet to compare the two on their real voice; too slow (~1.2 s a turn) to answer from. */
async function whisper(dir) {
  const f = (x) => join(dir, x);
  const model = await sherpa.OfflineRecognizer.createAsync({ featConfig: { sampleRate: RATE, featureDim: 80 }, modelConfig: { whisper: { encoder: f("encoder.int8.onnx"), decoder: f("decoder.int8.onnx"), language: "en", task: "transcribe" }, tokens: f("tokens.txt"), numThreads: 2, provider: "cpu", debug: 0 } });
  return async (samples) => {
    const stream = model.createStream();
    stream.acceptWaveform({ samples, sampleRate: RATE });
    return ((await model.decodeAsync(stream)) ?? model.getResult(stream)).text.trim();
  };
}

/** Chunks as one stretch of sound. */
const flat = (chunks) => { const all = new Float32Array(chunks.length * CHUNK); chunks.forEach((c, i) => all.set(c, i * CHUNK)); return all; };

export async function createEars({ dir, names = [], on }) {
  const [speech, nods, write, done] = await Promise.all([speechDetector(join(dir, "speech.onnx")), nodDetector(join(dir, "nod.onnx")), writer(join(dir, "words"), names), turnEnd(join(dir, "turn.onnx"))]);
  const second = existsSync(join(dir, "whisper")) ? await whisper(join(dir, "whisper")) : null;   // installed only to compare
  let before = [], stretch = null, queue = Promise.resolve(), history = [];   // stretch: the speech going on now

  async function chunk(pcm, speaking) {
    const p = await speech(pcm), over = await nods(pcm, speaking);
    history.push(pcm); if (history.length > HISTORY) history.shift();
    if (!stretch) {
      before.push(pcm);
      if (before.length > BEFORE / MS) before.shift();
      if (p < SPEECH) return;
      stretch = { sound: before, spoken: 0, quiet: 0, over: false, said: false, floor: false, nod: 0, noise: 0 };
      before = [];
    } else stretch.sound.push(pcm);
    const s = stretch;
    if (p >= SILENCE) { s.spoken += MS; s.quiet = 0; s.judged = false; } else s.quiet += MS;
    if (s.spoken >= 80 && !s.said) { s.said = true; on({ type: "sound" }); }
    if (speaking) {
      s.over = true; s.nod = Math.max(s.nod, over.nod); s.noise = Math.max(s.noise, over.noise);
      if (!s.floor && over.floor > SURE && s.spoken >= HEARD) { s.floor = true; on({ type: "floor" }); }
    }
    if (s.quiet < PAUSE && s.sound.length * MS < LONGEST) return;
    // a pause in their own turn: Smart Turn hears whether they are done, or only thinking
    if (!s.over && s.spoken >= SHORTEST && s.sound.length * MS < LONGEST) {
      if (!s.judged) { s.judged = true; s.done = (await done(flat(history))) > DONE; }
      if (!s.done && s.quiet < WAIT) return;
    }

    stretch = null; before = s.sound.slice(-BEFORE / MS);
    const nothing = () => s.said && on({ type: "nod" });
    if (s.spoken < SHORTEST || (s.over && !s.floor && (s.nod > SURE || s.noise > SURE))) return nothing();   // a nod, a cough, a clatter: it plays on
    const sound = flat(s.sound), t = performance.now(), text = await write(sound);
    if (!/[\p{L}\p{N}]/u.test(text)) return nothing();
    on({ type: "words", text, took: { pause: s.quiet, words: Math.round(performance.now() - t) } });
    // a second hearing, off the queue so listening never waits for it: only the two texts leave here
    if (second) { const at = performance.now(); second(sound).then((other) => on({ type: "compare", text, other, ms: Math.round(performance.now() - at) }), () => {}); }
  }

  return { hear(pcm, speaking = false) { return (queue = queue.then(() => chunk(pcm, speaking))); } };
}
