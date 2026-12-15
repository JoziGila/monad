// Voice in the page: a microphone, speakers, and the light that shows they are on. It decides nothing.
//
// The microphone goes to the host as 40 ms of 16 kHz sound at a time; Monad's speech comes back the
// same way and is played in order. The page says how much of each reply came out of the speakers,
// so the host knows what was heard when they talk over it.
//
// Trust: only a real click opens the microphone (scripts on the screen can't), and sound goes only
// to this machine's own host. Nothing runs until then: no permission prompt, no models.

const RATE = 24_000;           // Monad's speech
const AHEAD = [0.12, 1.5];     // seconds in hand before speech starts: the least, and the most once it has run dry
const MIC = `registerProcessor("mic", class extends AudioWorkletProcessor {
  constructor() { super(); this.held = new Int16Array(640); this.n = 0; this.at = 0; this.last = 0; }
  process([[x]]) {                          // from the computer's own rate down to 16 kHz
    if (!x) return true;
    for (; this.at < x.length; this.at += sampleRate / 16000) {
      const i = Math.floor(this.at), a = i ? x[i - 1] : this.last, v = a + (x[i] - a) * (this.at - i);
      this.held[this.n++] = Math.max(-1, Math.min(1, v)) * 32767;
      if (this.n === 640) { this.port.postMessage(this.held.buffer.slice(0)); this.n = 0; }
    }
    this.at -= x.length; this.last = x[x.length - 1];
    return true;
  }
})`;

/**
 * Who is speaking, steadily: a voice counts as speaking after it has been loud for a moment and
 * stops only after a real pause, so the island doesn't flicker between words or breaths.
 */
export function speakerGate({ on = 0.06, off = 0.03, rise = 120, fall = 650 } = {}) {
  const lit = { you: false, monad: false }, since = { you: 0, monad: 0 };
  return (levels, now) => {
    for (const who of ["you", "monad"]) {
      const v = levels[who], want = lit[who] ? v > off : v > on;
      if (want === lit[who]) { since[who] = now; continue; }
      if (now - since[who] >= (want ? rise : fall)) { lit[who] = want; since[who] = now; }
    }
    return { who: lit.monad ? "monad" : lit.you ? "you" : "" };
  };
}

/** The line in the box while a conversation is open: muted, waiting on an answer, or listening. */
export function lineOf({ phase, muted, thinking }) {
  if (phase === "off") return "";
  if (phase === "connecting") return "Waking up";
  if (muted) return "Muted";
  return thinking ? "Thinking" : "Listening";
}

/** How many ms of what was lined up has played by `now`: pieces are [start, seconds]. */
export function playedOf(pieces, now) {
  return 1000 * pieces.reduce((sum, [start, long]) => sum + Math.min(long, Math.max(0, now - start)), 0);
}

/**
 * The voice controller. `deps` come from the page runtime:
 *   button           the mic in the composer; its siblings #wave, #mute and #captions are ours too
 *   send(message)    to the host: an object, or sound as an ArrayBuffer; false when offline
 *   caption(text, kind), hint()   show a line above the box; the line in the box changed
 */
export function createVoice({ button, send, caption, hint }) {
  const composer = button.closest("form"), mute = composer.querySelector("#mute"), cc = composer.querySelector("#captions");
  const surfaces = [composer, document.getElementById("aura")];
  let phase = "off", run = 0, muted = false, captions = localStorage.getItem("monad.captions") === "1";
  let mic = null, audio = null;        // one audio context for both ways: macOS turns down any sound that isn't the mic's own
  let out = null, call = null, look = null, reply = 0, pieces = [], drain = 0, gaps = 0, lead = AHEAD[0], thinking = false;

  const show = (p) => {
    phase = p;
    button.dataset.state = p;
    button.setAttribute("aria-label", p === "off" ? "Talk to Monad" : "End voice conversation");
    button.title = p === "off" ? "Talk to Monad" : "End";
    for (const el of [composer, document.body]) { if (p === "off") delete el.dataset.voice; else el.dataset.voice = p; }
    hint();
  };
  const setMuted = (on) => {
    muted = on;
    for (const t of mic?.getAudioTracks() ?? []) t.enabled = !on;        // the microphone gives silence from here on
    mute.setAttribute("aria-pressed", String(on));
    mute.setAttribute("aria-label", on ? "Unmute microphone" : "Mute microphone");
    mute.title = on ? "Unmute (Alt M)" : "Mute (Alt M)";
    for (const el of [composer, document.body]) el.toggleAttribute("data-muted", on);
    hint();
  };
  const setCaptions = (on) => {
    captions = on;
    localStorage.setItem("monad.captions", on ? "1" : "0");
    cc.setAttribute("aria-pressed", String(on));
    document.body.toggleAttribute("data-captions", on && phase === "live");
    if (phase === "live") caption(on ? "Captions on" : "Captions off", "info");
  };
  cc.setAttribute("aria-pressed", String(captions));

  async function start() {
    const my = ++run;
    thinking = false;
    show("connecting");
    look = wave(composer.querySelector("#wave"), surfaces, () => ({ waiting: phase === "connecting" || thinking, muted }));
    try {
      const stream = await openMic((name) => caption(`Listening through ${name}, so your headphones keep their full sound.`, "info"));
      if (my !== run) return stream.getTracks().forEach((t) => t.stop());
      mic = stream;
      audio = new AudioContext();
      out = audio.createDynamicsCompressor();             // evens the voice out and brings it up to talking level
      out.threshold.value = -32; out.knee.value = 12; out.ratio.value = 10; out.attack.value = 0.003; out.release.value = 0.25;
      const lift = audio.createGain();
      lift.gain.value = 2.2; out.connect(lift);              // -16 LUFS, the level of a podcast; its peaks stay under full
      // Chrome takes only a call's sound out of the microphone; the others take out all the page plays
      if (window.chrome) {
        const line = await loopback(audio, lift);
        if (my !== run) return line.hangUp();               // ended while the call was set up: end() had none to hang up
        call = line;
      } else lift.connect(audio.destination);
      const module = URL.createObjectURL(new Blob([MIC], { type: "text/javascript" }));
      await audio.audioWorklet.addModule(module).finally(() => URL.revokeObjectURL(module));
      if (my !== run) return;
      const source = audio.createMediaStreamSource(stream), low = audio.createBiquadFilter(), tap = new AudioWorkletNode(audio, "mic", { numberOfOutputs: 0 });
      low.type = "lowpass"; low.frequency.value = 7000;
      tap.port.onmessage = (e) => phase === "live" && send(e.data);
      source.connect(low).connect(tap);
      look.hear(source, out);
      if (!send({ on: true })) throw new Error("Monad is offline.");
    } catch (e) {
      if (my === run) end(e.name === "NotAllowedError" ? "Microphone access was denied." : e.message, "error");
    }
  }

  function end(message, kind = "info") {
    if (phase === "off") return;
    run++;
    silence();
    setMuted(false);
    show("off"); document.body.removeAttribute("data-captions");
    look?.stop(); call?.hangUp();
    mic?.getTracks().forEach((t) => t.stop());
    audio?.close().catch(() => {});
    mic = audio = out = call = look = null; reply = 0;
    if (message) caption(message, kind);
  }
  function close(message = "Voice off.") { send({ on: false }); end(message); }

  const endOf = (p) => (p ? p[0] + p[1] : 0);   // a piece is [start, seconds]
  const ahead = () => { const until = endOf(pieces.at(-1)); return until > audio.currentTime ? until : audio.currentTime + lead; };
  const left = () => 1000 * (ahead() - audio.currentTime);   // ms of what is lined up still to play
  // Monad's speech: piece after piece, without gaps
  function play(data) {
    if (phase !== "live" || data.byteLength <= 4) return;
    const id = new DataView(data).getUint32(0, true), pcm = new Int16Array(data, 4);
    if (id < reply) return;
    if (id > reply) { silence(); reply = id; gaps = 0; }
    else clearTimeout(drain);   // more of the same reply: its next end says when all of it is heard
    const piece = audio.createBuffer(1, pcm.length, RATE), x = piece.getChannelData(0);
    for (let i = 0; i < x.length; i++) x[i] = pcm[i] / 32768;
    const node = audio.createBufferSource(), at = ahead(), last = pieces.at(-1);
    // it ran dry: one longer pause now, and more in hand from here on, rather than a stutter at every piece
    if (last && at > endOf(last) + 0.001) { gaps += at - endOf(last); lead = Math.min(AHEAD[1], lead * 2.5); }
    node.buffer = piece; node.connect(out); node.start(at);
    pieces.push([at, piece.duration, node]);
  }
  /** Stop speaking; how many ms came out. */
  function silence() {
    clearTimeout(drain);
    const ms = audio ? playedOf(pieces, audio.currentTime) : 0;
    for (const [, , node] of pieces) try { node.stop(); } catch {}
    pieces = [];
    return Math.round(ms);
  }

  function receive(m) {
    if (m.state === "live" && phase === "connecting") { show("live"); document.body.toggleAttribute("data-captions", captions); }
    if (m.state === "off") end(m.reason, /^Voice (off|closed)/.test(m.reason ?? "") ? "info" : "error");
    if (phase !== "live") return;
    if ("thinking" in m) { thinking = m.thinking; hint(); }
    if (m.words && captions) caption(m.words, "heard");
    if (m.says && captions) setTimeout(() => phase === "live" && m.reply >= reply && caption(m.says, "said"), m.reply > reply ? 0 : left());
    if (m.drop) send({ reply: m.drop, played: m.drop === reply ? silence() : 0 });
    if (m.end === reply && pieces.length) {
      const id = reply;
      drain = setTimeout(() => { if (id === reply) send({ reply: id, played: silence(), gaps: Math.round(gaps * 1000) }); if (!gaps) lead = Math.max(AHEAD[0], lead * 0.8); }, left() + 30);
    }
  }

  // a real click or key only: a script on the screen must not be able to open the microphone
  button.addEventListener("click", (e) => { if (e.isTrusted) phase === "off" ? start() : close(); });
  mute.addEventListener("click", (e) => { if (e.isTrusted) setMuted(!muted); });
  cc.addEventListener("click", () => setCaptions(!captions));
  addEventListener("keydown", (e) => {
    if (!e.altKey || !e.isTrusted || phase !== "live") return;
    if (e.code === "KeyM") { e.preventDefault(); setMuted(!muted); }
    if (e.code === "KeyC") { e.preventDefault(); setCaptions(!captions); }
  });
  addEventListener("pagehide", () => phase !== "off" && close(null));
  return { play, receive, left: () => end("Voice disconnected.", "error"), get line() { return lineOf({ phase, muted, thinking }); } };
}

/** Of these microphones, the one to use instead of a Bluetooth one, if the computer has its own. */
export function betterMic(devices, current) {
  const wireless = /airpods|buds|beats|bluetooth|hands-?free|headset|headphones/i, own = /built-?in|internal|macbook|imac|array/i;
  if (!wireless.test(current ?? "")) return null;
  return devices.find((d) => d.kind === "audioinput" && own.test(d.label) && !wireless.test(d.label)) ?? null;
}

/**
 * Bluetooth headphones play in call quality, thin and quiet, for as long as their own microphone
 * is open. So when theirs is the default and the computer has one, that one listens.
 */
async function openMic(told) {
  const get = (more) => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1, ...more } });
  const stream = await get(), track = stream.getAudioTracks()[0];
  const better = betterMic(await navigator.mediaDevices.enumerateDevices(), track.label);
  if (!better) return stream;
  track.stop();
  told(better.label.replace(/\s*\(.*\)$/, ""));
  return get({ deviceId: { exact: better.deviceId } }).catch(() => get());
}

/**
 * Play `node` as a call from the page to itself. Chrome takes only a call's sound out of the
 * microphone, so this is what keeps Monad from hearing its own voice through the speakers.
 */
async function loopback(ctx, node) {
  const from = new RTCPeerConnection(), to = new RTCPeerConnection(), line = ctx.createMediaStreamDestination(), audio = new Audio();
  node.connect(line);
  from.onicecandidate = (e) => to.addIceCandidate(e.candidate).catch(() => {});
  to.onicecandidate = (e) => from.addIceCandidate(e.candidate).catch(() => {});
  to.ontrack = (e) => { audio.srcObject = new MediaStream([e.track]); audio.play().catch(() => {}); };
  from.addTrack(line.stream.getAudioTracks()[0], line.stream);
  await from.setLocalDescription(await from.createOffer());
  await to.setRemoteDescription(from.localDescription);
  await to.setLocalDescription(await to.createAnswer());
  await from.setRemoteDescription(to.localDescription);
  return { hangUp() { from.close(); to.close(); audio.srcObject = null; } };
}

/**
 * The sound itself, drawn: the spectrum of whoever is speaking, mirrored from the middle, so the
 * shape is a voice and not an animation. A light passes through it while Monad wakes up or thinks;
 * muted, it lies flat. Also sets --level (0..1) on `surfaces`, for the light around the window.
 */
function wave(canvas, surfaces, mode) {
  const BARS = 23, HALF = (BARS - 1) / 2, heights = new Float32Array(HALF + 1), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const gate = speakerGate(), g = canvas.getContext("2d");
  let you = null, monad = null, smooth = 0, lit = -1, frame = 0, drawn = 0;
  const listen = (node) => {
    const a = node.context.createAnalyser(), bins = new Uint8Array(1024), hz = node.context.sampleRate / 2048, buf = new Uint8Array(512);
    a.fftSize = 2048; a.smoothingTimeConstant = 0.5; node.connect(a);
    const at = (x) => Math.round((140 * (4200 / 140) ** (x / (HALF + 1))) / hz);   // the bin where bar x starts
    return {
      level() { a.getByteTimeDomainData(buf); return Math.min(1, 4 * Math.sqrt(buf.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / buf.length)); },
      // low notes in the middle, 4 kHz at the ends, spaced as the ear hears them
      bars() { a.getByteFrequencyData(bins); return heights.map((_, i) => {
        let sum = 0, n = 0;
        for (let k = at(i); k <= Math.max(at(i), at(i + 1) - 1) && k < 1024; k++, n++) sum += bins[k];
        return n ? sum / n / 255 : 0;
      }); },
    };
  };
  function draw(now) {
    frame = requestAnimationFrame(draw);
    if (now - drawn < 32) return;
    drawn = now;
    const { waiting, muted } = mode(), t = monad?.level() ?? 0, heard = muted ? 0 : you?.level() ?? 0, y = t > 0.06 && heard < 0.15 ? 0 : heard;
    const { who } = gate({ you: y, monad: t }, now), target = who === "monad" ? monad.bars() : who === "you" && !muted ? you.bars() : null;
    for (let i = 0; i <= HALF; i++) { const to = target ? Math.min(1, (target[i] * 1.12) ** 2.4) : 0; heights[i] += (to - heights[i]) * (to > heights[i] ? 0.55 : 0.2); }

    const peak = Math.max(y, t);
    smooth += (peak - smooth) * (peak > smooth ? 0.7 : 0.14);
    if (Math.abs(smooth - lit) > 0.03) { lit = smooth; for (const el of surfaces) el.style.setProperty("--level", smooth.toFixed(2)); }   // each change repaints a window-wide blur

    const ratio = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    g.setTransform(ratio, 0, 0, ratio, 0, 0); g.clearRect(0, 0, w, h);
    g.fillStyle = getComputedStyle(canvas).color;
    const step = w / BARS, thick = Math.min(2.5, step * 0.62), pass = (now / 900) % 1.5 - 0.25;
    for (let b = 0; b < BARS; b++) {
      const i = Math.abs(b - HALF), glow = waiting && !still ? Math.exp(-(((b / (BARS - 1) - pass) / 0.13) ** 2)) : 0;
      const tall = Math.max(thick, heights[i] * h * 0.96, glow * h * 0.34);
      g.globalAlpha = muted ? 0.25 : Math.min(1, 0.35 + heights[i] * 1.6 + glow * 0.65 + (waiting && still ? 0.2 : 0));
      g.beginPath(); g.roundRect(b * step + (step - thick) / 2, (h - tall) / 2, thick, tall, thick / 2); g.fill();
    }
  }
  frame = requestAnimationFrame(draw);
  return {
    hear(theirs, ours) { you = listen(theirs); monad = listen(ours); },
    stop() { cancelAnimationFrame(frame); for (const el of surfaces) el.style.removeProperty("--level"); },
  };
}
