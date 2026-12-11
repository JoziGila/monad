#!/usr/bin/env node
// Voice eval: real GPT-Live, a scripted Monad, a spoken sentence as the microphone.
//
//   node experiments/voice-eval.mjs [scenario ...]
//
// Each scenario speaks one sentence (macOS `say`, padded with silence) into a headless Chromium
// whose fake microphone plays it, against Monad running a scripted model on a throwaway world.
// It reports what the voice did (answered itself or handed off, what it said, what reached Monad)
// and how long it took from the end of speech to the first words of the reply. Costs a few cents
// of GPT-Live per run; needs OPENAI_API_KEY in ~/.monad/keys/env. Nothing here touches your world.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { startMonad } from "../host/monad.js";
import { fauxRuntime, fauxAssistantMessage, fauxToolCall, fauxText } from "../test/faux.js";

const CHART = `<main><p class="text-muted-foreground">Life expectancy at birth · 1950–2023</p>
<h1>Albania went from 44.5 to 79.6 years</h1><p>+35 years since 1950, now level with the US (79.3). Nigeria gained least: 35.5 → 54.5.</p>
<ul><li>Japan 84.7</li><li>Albania 79.6</li><li>United States 79.3</li><li>China 78</li><li>India 72</li><li>Nigeria 54.5</li></ul></main>`;

// expect: "self" (the voice answers, nothing reaches Monad) or "monad" (a hand-off reaches Monad)
const SCENARIOS = {
  date: { say: "What's the date today?", expect: "self" },
  explain: { say: "Explain what's on the screen in one sentence.", expect: "self", screen: CHART },
  chart: { say: "Build me a chart of the rainfall in Tirana this year.", expect: "monad" },
  fact: { say: "Who was the first president of the United States?", expect: "self", hear: /Washington/ },
  // "yes" to "Want it on screen?" hands it to Monad
  offer: { say: ["Who was the first president of the United States?", "Yes please."], gap: 6, expect: "monad", wait: 26_000 },
  roosevelt: { say: "Who was Theodore Roosevelt?", expect: "self", hear: /president/i },
  // Monad searches and reads for ~16 s: the voice should say what it's doing, not "still working"
  narrate: { say: "Build me a chart of the rainfall in Tirana this year.", expect: "monad", working: true, hear: /search|look|meteoblue|read|found|data|pull|check|source/i, wait: 30_000 },
  // history the voice knows: said at once, nothing reaches Monad
  roosevelt: { say: "Who was Theodore Roosevelt?", expect: "self", hear: /president/i },
  // a current fact: the researcher looks it up beside the builder, the screen is never touched
  albania: { say: "Who is the current president of Albania?", expect: "self", hear: /Begaj/i, wait: 28_000 },
  // a side question while Monad builds: answered before the chart lands, Monad asked once, then "your page is ready"
  sidequest: { say: ["Build me a chart of the rainfall in Tirana this year.", "Meanwhile, who is the current president of Albania?"], gap: 4, expect: "monad", asks: 1, working: true, hear: /Begaj/i, ready: true, wait: 40_000 },
  // a second page while the first builds: the voice asks "replace or add?", the builder hears the answer
  secondpage: { say: ["Build me a chart of the rainfall in Tirana this year.", "Meanwhile, who is the current president of Albania?", "Yes please, put that on the screen.", "Add it next to the chart, as its own card."], gap: [4, 15, 9], expect: "monad", asks: 2, working: true, choice: /add it next to the chart/i, hear: /Begaj/i, wait: 58_000 },
  current: { say: "What's the weather in Tirana right now?", expect: "self", hear: /degree|°|cloud|rain|sun|clear|wind/i, wait: 28_000 },
  hello: { say: "Hey, how are you doing?", expect: "self" },
  // a slow Monad builds a chart; the date, asked mid-build, must come at once, not after the chart
  meanwhile: { say: ["Build me a chart of the rainfall in Tirana this year.", "Meanwhile, what's the date today?"], gap: 6, expect: "monad", slow: true, hear: /December|11th|eleventh/i, wait: 34_000 },
  name: { say: "Do you remember my name?", expect: "self", mind: "Their name is Albi. They live in Tirana and like charts.", hear: /Albi/ },
};

try { process.loadEnvFile(join(homedir(), ".monad", "keys", "env")); } catch {}
if (!process.env.OPENAI_API_KEY) { console.error("OPENAI_API_KEY missing in ~/.monad/keys/env"); process.exit(1); }
const { chromium } = await import("playwright");

/** A 48 kHz mono WAV: 7 s of silence (the session connects first), the sentences `gap` s apart, then 40 s of silence. */
function speech(say, dir, gap = 5) {
  const parts = [say].flat().map((text, i) => {
    const aiff = join(dir, `s${i}.aiff`), wav = join(dir, `s${i}.wav`);
    execFileSync("say", ["-v", "Samantha", "-o", aiff, text]);
    execFileSync("sox", [aiff, "-r", "48000", "-c", "1", "-b", "16", wav, "pad", "0", String([gap].flat()[i] ?? [gap].flat().at(-1))]);
    return wav;
  });
  const out = join(dir, "speech.wav");
  execFileSync("sox", [...parts, out, "pad", "7", "40"]);
  return out;
}

// Taps the voice's data channel: every event in and out, with page time.
const TAP = () => {
  window.__voice = [];
  const make = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (...a) {
    const dc = make.apply(this, a);
    dc.addEventListener("message", (e) => { try { window.__voice.push({ t: performance.now(), dir: "in", ...JSON.parse(e.data) }); } catch {} });
    const send = dc.send.bind(dc);
    dc.send = (s) => { try { window.__voice.push({ t: performance.now(), dir: "out", ...JSON.parse(s) }); } catch {} send(s); };
    return dc;
  };
};

const RESULT = `<main><h1 id="a">Rainfall in Tirana, 2026</h1><p>Wettest month: November, 210 mm.</p><m-say>Tirana's wettest month was November, at 210 millimetres.</m-say></main>`;

async function run(name, { say, gap, expect, screen, mind, hear, slow, working, asks, ready, choice, wait = 16_000 }) {
  const dir = mkdtempSync(join(tmpdir(), "voice-eval-"));
  const wav = speech(say, dir, gap);
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "voice-eval-keys-"));
  const f = await fauxRuntime({ tokensPerSecond: slow ? 5 : 3000 });   // slow: a ~25 s turn, like a real chart
  const asked = [];
  f.faux.setResponses(Array.from({ length: 60 }, () => (ctx) => {
    const last = ctx.messages.at(-1);
    // the researcher (same mind, no screen): reads a page for a few seconds, then answers or hands back
    if (/Monad's researcher/.test(JSON.stringify(ctx.messages[0]))) {
      const q = JSON.stringify(ctx.messages.find((m) => m.role === "user")?.content);
      if (last.role !== "toolResult") return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 5; echo web read https://en.wikipedia.org/wiki/President_of_Albania" })]);
      if (/chart|build|screen|page|show|yes/i.test(q)) return fauxAssistantMessage([fauxText(`SCREEN: ${q}`)]);
      if (/weather/i.test(q)) return fauxAssistantMessage([fauxText("SAY: It's 8 degrees in Tirana with light rain. | wttr.in\nNOTES: 8°C, light rain, https://wttr.in/Tirana")]);
      return fauxAssistantMessage([fauxText("SAY: Albania's president is Bajram Begaj, in office since July 2022. | en.wikipedia.org\nNOTES: Begaj since 24 July 2022, https://en.wikipedia.org/wiki/President_of_Albania")]);
    }
    // working: a real-looking build, a search and a page read (each a few seconds), then the screen
    const PLAN = [
      fauxToolCall("bash", { command: 'sleep 7; echo web search "Tirana monthly rainfall 2026"' }),
      fauxToolCall("bash", { command: "sleep 9; echo web read https://www.meteoblue.com/en/weather/historyclimate/tirana" }),
    ];
    if (last.role === "toolResult") {
      const done = ctx.messages.filter((m) => m.role === "toolResult" && m.toolName === "bash").length;
      if (working && last.toolName === "bash" && done < PLAN.length) return fauxAssistantMessage([PLAN[done]]);
      if (working && last.toolName === "bash") return fauxAssistantMessage([fauxToolCall("present", { html: RESULT })]);
      return fauxAssistantMessage([]);
    }
    const text = JSON.stringify(last.content);
    asked.push(text);
    if (/seed the screen/.test(text)) return fauxAssistantMessage([fauxToolCall("present", { html: screen })]);
    if (working) return fauxAssistantMessage([PLAN[0]]);
    return fauxAssistantMessage([fauxToolCall("present", { html: RESULT })]);
  }));
  const app = await startMonad({ dir: join(dir, "world"), port: 0, model: f.model, modelRuntime: f.runtime });
  const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`, "--autoplay-policy=no-user-gesture-required"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(TAP);
    await page.goto(app.url);
    await page.waitForFunction(() => document.querySelector("#orb")?.dataset.state === "idle");
    if (screen) {
      await page.fill("#input", "seed the screen");
      await page.press("#input", "Enter");
      await page.waitForSelector("#stage h1", { timeout: 20_000 });
      await app.agent.session.waitForIdle();
    }
    if (mind) writeFileSync(app.world.path("mind.md"), mind);
    const said0 = asked.length;
    await page.click("#mic");
    const problems = [];
    page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
    page.on("response", async (r) => { if (r.url().includes("/api/") && !r.ok()) problems.push(`${r.url()} ${r.status()} ${await r.text().catch(() => "")}`); });
    await page.waitForFunction(() => window.__voice.some((e) => e.type === "session.started"), null, { timeout: 30_000 })
      .catch((e) => { throw new Error(`no session: ${problems.join(" | ") || e.message}`); });
    await page.waitForTimeout(wait);                      // the sentences, the replies, a hand-off if any
    if (asked.length > said0) { await app.agent.session.waitForIdle(); await page.waitForTimeout(6_000); }
    const ev = await page.evaluate(() => window.__voice);
    await page.click("#voicebar .end").catch(() => {});
    await page.waitForTimeout(1500);

    const t0 = ev.find((e) => e.type === "session.started")?.t ?? 0;
    const heard = ev.filter((e) => e.type === "session.input_transcript.delta").map((e) => e.delta).join("");
    const spoke = ev.filter((e) => e.type === "session.output_transcript.delta").map((e) => e.delta).join("");
    const lastIn = ev.filter((e) => e.type === "session.input_transcript.delta").at(-1)?.t;
    const firstOutAfter = ev.find((e) => e.type === "session.output_transcript.delta" && e.t > (lastIn ?? Infinity) - 50)?.t;
    const delegations = ev.filter((e) => e.type === "session.delegation.created").length;
    const reached = asked.slice(said0).some((a) => /aloud/.test(a));
    const firstHear = hear ? ev.find((e) => e.type === "session.output_transcript.delta" && hear.test(e.delta))?.t : null;
    const screenAt = ev.find((e) => e.dir === "out" && e.type === "session.commentary.append" && /wrote this line|line it wrote|ready on the screen|Monad answered/.test(e.content || ""))?.t;
    const before = screenAt ? ev.filter((e) => e.type === "session.output_transcript.delta" && e.t < screenAt).map((e) => e.delta).join("") : spoke;
    const guessed = working && /210|november/i.test(before);
    const voiceAsks = asked.slice(said0).filter((a) => /aloud/.test(a)).length;
    const after = screenAt ? ev.filter((e) => e.type === "session.output_transcript.delta" && e.t >= screenAt).map((e) => e.delta).join("") : "";
    const chose = !choice || asked.slice(said0).some((a) => /replace that page or add this one/.test(a) && choice.test(a));
    const verdict = chose && (!asks || voiceAsks === asks) && (!ready || /ready|done|finished|up on|on (?:the|your) screen/i.test(after)) && (!working || !hear || (firstHear && screenAt && firstHear < screenAt)) && !guessed && (expect === "monad" ? reached : !reached) && !!spoke.trim() && (!hear || hear.test(spoke));
    return {
      name, verdict: verdict ? "PASS" : "FAIL", expect, delegations, reachedMonad: reached,
      heard: heard.trim(), spoke: spoke.trim().slice(0, 240),
      handoffToAnswerMs: (() => { const d = ev.find((e) => e.type === "session.delegation.created"); const c = d && ev.find((e) => e.dir === "out" && e.type === "session.commentary.append" && e.t > d.t); return c ? Math.round(c.t - d.t) : null; })(),
      replyAfterSpeechMs: lastIn && firstOutAfter ? Math.round(firstOutAfter - lastIn) : null,
      heardBeforeScreen: firstHear && screenAt ? firstHear < screenAt : null,
      beforeResult: working ? before.trim() : undefined, guessed: working ? guessed : undefined, voiceAsks, chose, afterResult: after.trim() || undefined,
      startMs: Math.round(t0), errors: ev.filter((e) => e.type === "error").map((e) => e.error?.message),
      sent: ev.filter((e) => e.dir === "out").map((e) => `${e.type}${e.delegation_id ? `@${e.delegation_id.slice(-4)}` : ""}`),
    };
  } finally {
    await browser.close();
    await app.close();
  }
}

// node experiments/voice-eval.mjs hello hello date   (repeat a name to check it's steady)
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS);
const results = [];
for (const n of names) {
  const r = await run(n, SCENARIOS[n]);
  results.push(r);
  console.log(JSON.stringify(r, null, 1));
}
console.log(`\n${results.filter((r) => r.verdict === "PASS").length}/${results.length} passed`);
process.exit(0);
