# Voice on one mind — design

Status: built on branch `voice-one-mind`, on top of Jozi's "One mind with many hands" PR (#25,
branch `claude/project-thread-851fwj`). Decisions 1–3, 6 and 7 are in; 4 and 5 are open.

## Why

PR #25 deletes the separate voice session (Sonnet + `say`/`do`/`stop` + forks): the main mind's
plain text is its voice, and slow work goes to background `pi` subagents that report through
`inbox/`. That is thinner than what we built, and it is where the app is going. Three things are
missing for it to feel good aloud:

1. Our ear/mouth/turn work from `voice-feel` and main isn't all in it, and one fix is reverted.
2. While subagents work there is silence until they finish (the progress line was removed).
3. Voice doesn't run on the web: the image strips the voice libraries, and no models are there.

## The shape

```
browser mic ──ws 40 ms PCM──▶ ears (VAD · nod · Smart Turn · Parakeet) ──words──▶ voice.js timeline
                                                                                    │
browser speaker ◀──ws PCM── mouth (one interface) ◀── sentences ── mind's plain text ◀┘
                                                                     │
                     pi --bg <name> subagents ──steps──▶ .state/helpers/<name>.steps
                                               └─done──▶ inbox/<name> ──▶ told in a quiet gap
```

One mind hears and speaks. Ears and mouth stay in their own child process (`src/sound.js`).
`voice.js` owns time only (when to listen, pause, go on, tell news); it never runs a model.

## Decisions (each with the recommendation; grill in this order)

### 1. Base on PR #25's one mind — **yes**

- Gains: one context (no handoff loss between voice and mind), ~300 lines deleted, no Sonnet
  session to keep warm.
- Cost: the first word now comes from the main model with the whole conversation in context.
  The Sonnet voice began in 1.0–1.7 s (measured, 2026-12-13).
- Guard: measure `begun` (model's first token) in the voice journal over one real session.
  Measured (12 turns, Opus through the bridge): 1.1–4.3 s to the first word, and thinking `off`
  was no faster. The slow turns drew a screen before saying anything. So instead: each spoken line
  asks for the answer before any tool, a turn that only drew is sent back to say it (0.6–0.9 s when
  it speaks first), and a kept "Hmm." fills any silence past 1.2 s.

### 2. What carries over from `voice-feel` and main — **all of the ear/mouth work; one voice.js fix**

PR #25 doesn't touch `ears.js`, `turnEnd.js`, `mouth.js` or `sound.js`, so these carry as-is:
Smart Turn v3.2 with the FFT features, the Parakeet decode, the silence trim,
sentence-to-sentence continuity, stage timing in the journal.

In `voice.js`:
- **Keep:** "their words come before news that waited" (`voice-feel` f9bc47f). PR #25 puts news
  first (`lead.push(...news.splice(0))` before `words`) — that is the order that answered "the graph
  is finished" before "who is president".
- **Drop (superseded by PR #25):**
  - the "paused, asked again after 1.5 s" fix: PR #25 resumes on silence after a cut;
  - the voice tool list (a5da086): there is no voice session left;
  - the `say … back` path: plain text replaces `say`.
- **Whisper compare:** removed. It was a diagnostic, and it wouldn't fit next to Chromium in 4 GB.

How: rebase the surviving commits onto PR #25 once it merges, as one PR "voice on one mind".
Conflicts are expected only in `voice.js`, `agent.js`, and `test/voice.test.js`.

### 3. Progress while subagents work — **a steps file, pulled by the mind, spoken only when new**

Full evidence: `reports/Subagent progress for voice.md`.

- **What gets written:** each background helper writes `.state/helpers/<name>.steps`, one line per
  step in a few words. These come from `stepNote()`, which already exists: only a search query or a
  hostname leaves a step, never a command, output or page.
- **The mind pulls:** when they ask "how's it going?" it reads the steps file. It never reads a
  helper's transcript, because that would put raw web text and tool output into its context.
- **The voice pushes:** it speaks one line only when all of these hold:
  - nobody is talking, nothing is held, and no news is waiting;
  - ≥ 10 s since the last words for the first line, ≥ 30 s between lines;
  - a helper has a step that hasn't been told yet;
  - that helper has had fewer than 3 lines.

  It never says "still going, nothing new": the waiting research shows real progress halves
  hang-ups, while reassurance does no better than music.
- **Completion:** unchanged, `inbox/<name>`.
- **Dispatch:** the mind says what the helper does and roughly how long it takes (prompt line).

Changes, ~40 lines:
1. `src/steps.js` (new, ~10 lines): a pi extension that appends
   `stepNote(e.toolName, e.args)` on `tool_execution_start`. It is active only when `MONAD_HELPER`
   is set. `bin/pi` loads it next to `hush.js` and empties the file when a helper starts.
2. `mind.helpers()` in `agent.js` returns `[{ name, steps }]` for each `.state/helpers/*.pid`.
3. A tick branch in `voice.js` for the quiet line, using the `told` map (each helper's steps and how often they were told).
4. Two prompt lines: say what you sent off and how long it takes; read `.steps` when asked, never a
   transcript.

### 4. Voice on the web — **same path, models on the volume**

Audio already goes browser → WebSocket → host (`page/voice.js`, `onSound`). Nothing new is needed
on the wire.

- **Image:** keep `onnxruntime-node` and `sherpa-onnx-linux-*` (the Dockerfile `rm -rf`s them
  today).
- **Models:** they live on the volume at `/data/voice`, which `models()` already resolves from
  `MONAD_KEYS/..`. `experiments/voice-setup.sh` installs them, with pinned URLs and sha256 sums. It
  writes to `$HOME/.monad/voice` today, so it needs to take the target folder.
  They stay out of the image so it stays thin.
- **When models are missing:** the page says "Voice isn't installed here", not a raw
  module-not-found error.
- **Memory:** budget 6 GB with voice, against 4 GB without it. That covers Parakeet + Pocket +
  Smart Turn beside Chromium and Claude Code.
- **To measure on the box:** Pocket's speed on server CPU. It runs ~7× realtime on the Mac's
  CPU; below ~3× it stutters.

### 5. The mouth — **one interface, Pocket now; a cloud engine later behind a key**

`mouth.say(text, { signal, after, made }) → async iterable of 24 kHz Float32 pieces` is already the
seam. A second engine (ElevenLabs Flash v2.5, word-by-word streaming input, ~0.2 s to first sound,
best voices) would be a sibling file chosen by `ELEVENLABS_API_KEY` in the keys env, with Pocket as
the fallback. That would send every reply's text to a third party. **Not in this PR.** Measured
end to end (`experiments/voice-e2e.mjs`, 4 spoken questions): first sound 1.4–1.6 s after they
stop, a "Hmm." first on the slowest; that is the bar a cloud engine has to beat.

### 6. Bugs in PR #25 — **fixed on `voice-one-mind`, each with a regression test**

- **Voice closes mid-work:** voice closes after 3 quiet minutes even while helpers still run.
  Main guarded this with `!mind.jobs.length`; restore it with `mind.helpers().length`.
- **Name reuse:** reusing a live helper name overwrites its `.pid`, `.out` and `inbox/<name>`, so
  `stopHelpers` loses the first one. Refuse `--bg <name>` while `<name>.pid` exists.
- **Leftover files:** `.out`, `.err` and `.steps` pile up forever. The watcher removes them once
  `inbox/<name>` is written, which carries the last words.

### 7. Hosting security (not voice, but blocks publishing the port) — **fixed on `voice-one-mind`**

Both fixed with regression tests: Monad refuses to listen beyond this machine without
`MONAD_ORIGIN`, and the probe signs in with a cookie, which Chromium sends only to Monad. What
follows is the finding as it stood.

Both confirmed in code on main:
- **Lock falls back to a header the client sets:** without `MONAD_ORIGIN` the image listens on
  0.0.0.0 and the lock checks only the Host header, which the client sends
  (`src/lock.js:25`). Fix: refuse to start on a non-loopback host without `MONAD_ORIGIN`.
- **Probe secret goes to third parties:** the probe browser's secret header is sent to every image
  host a screen loads (`extraHTTPHeaders`, `src/browser.js:36`), and it bypasses the lock
  (`src/server.js:28`). Fix: a cookie scoped to the probe's own origin, plus a loopback socket
  check.

## What engaging means here (the checks)

- **First sound:** the first word lands < 1.5 s after their turn ends (p50, journal `begun`/`sound`).
- **Short opener:** a short opener is heard while the rest is written ("Sure.", "Two things.").
- **Nods:** "mm-hmm" plays on, a question takes the floor, silence after a cut plays on.
- **Long work:** the job and a duration are named at dispatch; at most 3 concrete progress lines;
  done is told at the next quiet gap.
- **Hand-offs:** it never mentions subagents, tools or a voice (PR #25 prompt).

## Out of scope

Voice fingerprinting (whose voice it is), a cloud speech-to-text engine, full-duplex models,
text streamed into the mouth word by word (Pocket takes a sentence at a time).

## Open questions for the grill

1. 10 s / 30 s / 3 for progress lines, or tune from the first session's journal before choosing?
2. Should the person be able to stop a helper by voice ("never mind that")? PR #25 removed `stop`;
   the mind could `kill` the helper's pid from its shell.
3. Voice on the web in the same PR as "voice on one mind", or after it?
4. When to tell Jozi about the two lock fixes (they touch `main`'s code)?
