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
/** Where each filter is not zero: a mel band reads only its own few bins. */
const SPAN = FILTERS.map((f) => { const lo = Math.max(0, f.findIndex((v) => v > 0)); let hi = f.length; while (hi > lo && !f[hi - 1]) hi--; return [lo, hi]; });

// a mixed-radix FFT of one frame (400 = 4·4·5·5), into RE/IM: ~3x faster than summing each bin
const TC = Float64Array.from({ length: N_FFT }, (_, j) => Math.cos((2 * Math.PI * j) / N_FFT)), TS = Float64Array.from({ length: N_FFT }, (_, j) => -Math.sin((2 * Math.PI * j) / N_FFT));
const RADIX = [4, 4, 5, 5], RE = new Float64Array(N_FFT), IM = new Float64Array(N_FFT), tr = new Float64Array(5), ti = new Float64Array(5);
function fft(x, n = N_FFT, s = 1, off = 0, o = 0, d = 0) {
  if (n === 1) { RE[o] = x[off]; IM[o] = 0; return; }
  const p = RADIX[d], m = n / p;
  for (let q = 0; q < p; q++) fft(x, m, s * p, off + q * s, o + q * m, d + 1);
  for (let k = 0; k < m; k++) {
    for (let q = 0; q < p; q++) { const a = RE[o + q * m + k], b = IM[o + q * m + k], j = (q * k * s) % N_FFT; tr[q] = a * TC[j] - b * TS[j]; ti[q] = a * TS[j] + b * TC[j]; }
    for (let r = 0; r < p; r++) {
      let sr = 0, si = 0;
      for (let q = 0; q < p; q++) { const j = (q * r * m * s) % N_FFT; sr += tr[q] * TC[j] - ti[q] * TS[j]; si += tr[q] * TS[j] + ti[q] * TC[j]; }
      RE[o + k + r * m] = sr; IM[o + k + r * m] = si;
    }
  }
}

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
    fft(frame);
    for (let k = 0; k < BINS; k++) power[k] = RE[k] * RE[k] + IM[k] * IM[k];
    for (let m = 0; m < MELS; m++) {
      let e = 0; const f = FILTERS[m], [lo, hi] = SPAN[m];
      for (let k = lo; k < hi; k++) e += f[k] * power[k];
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
