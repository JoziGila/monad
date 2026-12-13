// Is their turn over, or are they only pausing? Pipecat's Smart Turn v3.2 (BSD-2-Clause) hears the
// last 8 seconds and says. Its input is Whisper's log-mel picture of the sound; this is a port of
// pipecat/audio/turn/smart_turn/_whisper_features.py (BSD-2-Clause, with portions from Hugging Face
// Transformers, Apache-2.0). Sound in, one number out; nothing leaves the machine.
import ort from "onnxruntime-node";

const RATE = 16_000, N_FFT = 400, HOP = 160, MELS = 80, SECONDS = 8, BINS = N_FFT / 2 + 1;
const FRAMES = (RATE * SECONDS) / HOP;      // 800

const toMel = (f) => (f < 1000 ? (3 * f) / 200 : 15 + Math.log(f / 1000) * (27 / Math.log(6.4)));
const fromMel = (m) => (m < 15 ? (200 * m) / 3 : 1000 * Math.exp((Math.log(6.4) / 27) * (m - 15)));

/** Slaney mel filters, [mel][bin], area-normalized: the transformers defaults Smart Turn was trained on. */
const FILTERS = (() => {
  const top = toMel(RATE / 2), edges = Array.from({ length: MELS + 2 }, (_, i) => fromMel((top * i) / (MELS + 1)));
  const fft = Array.from({ length: BINS }, (_, k) => (k * (RATE / 2)) / (BINS - 1));
  return Array.from({ length: MELS }, (_, m) => {
    const norm = 2 / (edges[m + 2] - edges[m]);
    return Float64Array.from(fft, (f) => norm * Math.max(0, Math.min((f - edges[m]) / (edges[m + 1] - edges[m]), (edges[m + 2] - f) / (edges[m + 2] - edges[m + 1]))));
  });
})();
const HANN = Float64Array.from({ length: N_FFT }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT));
const COS = new Float64Array(BINS * N_FFT), SIN = new Float64Array(BINS * N_FFT);
for (let k = 0; k < BINS; k++) for (let n = 0; n < N_FFT; n++) { COS[k * N_FFT + n] = Math.cos((2 * Math.PI * k * n) / N_FFT); SIN[k * N_FFT + n] = Math.sin((2 * Math.PI * k * n) / N_FFT); }

/** 8 s of 16 kHz sound (zeros in front when shorter) → [80 × 800] log-mel, as WhisperFeatureExtractor(do_normalize) makes it. */
export function features(sound) {
  const n = RATE * SECONDS, x = new Float64Array(n);
  x.set(sound.subarray(Math.max(0, sound.length - n)), Math.max(0, n - sound.length));
  let mean = 0; for (const v of x) mean += v; mean /= n;
  let vari = 0; for (const v of x) vari += (v - mean) ** 2; vari /= n;
  const sd = Math.sqrt(vari + 1e-7);
  const pad = N_FFT / 2, padded = new Float64Array(n + 2 * pad);
  for (let i = 0; i < padded.length; i++) { let j = i - pad; if (j < 0) j = -j; else if (j >= n) j = 2 * (n - 1) - j; padded[i] = (x[j] - mean) / sd; }   // reflect
  const out = new Float32Array(MELS * FRAMES), frame = new Float64Array(N_FFT), power = new Float64Array(BINS);
  let top = -Infinity;
  for (let t = 0; t < FRAMES; t++) {                     // the trailing frame is dropped, as in the reference
    for (let i = 0; i < N_FFT; i++) frame[i] = padded[t * HOP + i] * HANN[i];
    for (let k = 0; k < BINS; k++) {
      let re = 0, im = 0;
      for (let i = 0, o = k * N_FFT; i < N_FFT; i++) { re += frame[i] * COS[o + i]; im -= frame[i] * SIN[o + i]; }
      power[k] = re * re + im * im;
    }
    for (let m = 0; m < MELS; m++) {
      let e = 0; const f = FILTERS[m];
      for (let k = 0; k < BINS; k++) e += f[k] * power[k];
      const v = Math.log10(Math.max(1e-10, e));
      out[m * FRAMES + t] = v; if (v > top) top = v;
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], top - 8) + 4) / 4;
  return out;
}

/** A judge of turn ends: (last 8 s of their sound) → probability that they are done. */
export async function turnEnd(file) {
  const model = await ort.InferenceSession.create(file, { intraOpNumThreads: 1 });
  return async (sound) => (await model.run({ input_features: new ort.Tensor("float32", features(sound), [1, MELS, FRAMES]) })).logits.data[0];
}
