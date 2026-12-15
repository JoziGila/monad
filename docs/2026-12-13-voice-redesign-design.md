# Voice redesign — design and plan

> **Superseded** by the one mind (Jozi's "One mind with many hands") and `docs/2026-12-14-voice-one-mind-design.md`: there is no separate voice session, no say/do/stop tools and no forks. Kept as the record of how we got here; its turn rules (`src/turns.js`) and log scoring (`src/score.js`) survive.

Status: draft for Albi's review. Page: https://claude.ai/artifact/7pcappT33Q4isC4hF7JLgj
Research: `reports/Building a smooth voice agent.md`, `reports/Monad voice design with thread memory.md`,
`reports/Voice testing tools and data.md`.

## Problem

Three complaints, one cause each:

| What Albi hears | Cause in the code today |
| --- | --- |
| "hmm" stops it, and it comes back with a new sentence | every sound is a cut; a nod costs a model round trip (`go_on`), and a reply still being written is muted and rewritten |
| It forgets what it was saying after I ask something | `voice.js:160` tells the cut-off rest once (`held.told`), `voice.js:128` wipes it; the prompt says "only if it still matters" |
| Slow first word, results talking over it | fresh voice session per mic open; results arrive with `deliverAs: "steer"` into the turn |

Also: `say` answers "Said." before anything plays (`agent.js:211`), so the voice believes everything was heard.

## Principles

1. **Code holds facts**: what played, what was heard, what is unsaid, what is at work. Measured, never guessed.
2. **Models hold meaning**: whether "hmm" means go on, whether to go back, what to say. No keyword lists.
3. **One timeline**: every part writes to it and reads from it. Nothing is told once and lost.
4. **Turns own time**: one transition table decides pause, resume, speak and wait; testable on a fake clock.

## Architecture

```
page: mic ─frames─► sound process: ears (Silero → nod → streaming words → turn end) ─events─┐
page: speakers ◄─audio─ mouth (Pocket TTS) ◄─speak/drop─┐                                  ▼
page: speakers ─ms played─────────────────────────────► TURNS (table, in code) ◄─say(text, earlier)─ VOICE (Sonnet, one warm session)
                                                         │  their turn ─────────────────────────►     │ do · stop
                                                         ▼                                             ▼
                                                     TIMELINE (append-only) ◄─steps · results──── BOARD ─fork─► copies ◄─ MIND (Opus)
                                                         └─ tail · thread · board ─► VOICE      └─ said aloud ─► MIND
```

| Part | Today | Redesign |
| --- | --- | --- |
| **Turns** (new `src/turns.js`) | `held`, `told`, `muted`, `news`, `unfinished`, STILL inside `voice.js` | one transition table, pure, fake clock; `voice.js` keeps only sound plumbing |
| **Timeline** | `journal()` writes `world/log/voice.jsonl`; voice gets `recent()` once | the one record: heard-only speech, cuts, open thread, jobs, screens, timings |
| **Voice** (`agent.js`) | fresh session per mic open; `say` → "Said."; `go_on` | one warm session per conversation; `say(text, earlier: back \| let_go)` returns what was heard |
| **Board** | results steer into the turn | results queue; Turns hands them over in a gap: their question → result → thread |
| **Ears** (`ears.js`) | Parakeet at pauses; nod timing input fixed at 1; noise score unused | Nemotron partials every 160 ms; Smart Turn v3.2; nod timing fixed; noise gate |
| **Page** | reports ms played | same, plus pause and resume of the player |

Deleted: `go_on`, the one-shot cut-off note, `muted`, `news`, "only if it still matters".

Name: the new part is **Turns**, not "Floor": `checks/floor.test.js` is already the update gate, and the ears already emit `{ type: "floor" }`.

## Turns: the table

| When | In state | Turns does | Then |
| --- | --- | --- | --- |
| any sound | speaking | pause playback, keep audio and position | paused |
| silence ≥ RESUME, no words | paused | play on from the last quiet point | speaking |
| words (partial or final) | paused / listening | write heard to the timeline, unsaid rest to the thread, give the voice their turn | thinking |
| `say(earlier: back)`, no text | thinking | play on from the pause point | speaking |
| `say(text)` | thinking | speak it | speaking |
| reply ends, quiet, thread open | listening | one cue to the voice: "the thread is waiting" | thinking |
| job result | not speaking | queue; hand over at the next gap, before the thread | thinking |
| PROGRESS of work, nothing said | listening | ask for one progress line (≤ 3 per job, none while a thread waits) | thinking |

Starting values, tuned on the test set: RESUME 0.6 s after their speech ends; thread expires after 2 of their turns; PROGRESS 6 s, then every 12 s.

## What the voice sees each turn (cache order)

1. voice rules and tools: fixed, cached
2. digest of who they are, from the Mind: per conversation, cached
3. timeline tail: grows, cached up to the last turn
4. open thread · board · their words or the cue: fresh

## Test loop

| Layer | When | What |
| --- | --- | --- |
| 0 | always | timeline events in `voice.jsonl`: turn id, sound, pause, words, first audio, played, cut |
| 1 | every `npm test` | Turns table on a fake clock; 10 thread scenarios on the scripted model; LLM judge only with `VOICE_JUDGE=1` |
| 3 | nightly | Playwright, real models, Claude bridge |

No audio test set (decided): Albi's live sessions, scored from the log. Public sets (AMI, MUSAN) stay an option if live scoring is not enough.

## Pass lines (starting values, ours, not published standards)

| Metric | Pass |
| --- | --- |
| stop latency (their sound → audio stops) p95 | < 300 ms |
| false stop (nod or noise ends the reply) | < 10 % |
| missed cut (real words, it talks on) | < 5 % |
| resume after a nod, same spot | ≥ 90 % |
| thread resumed / offered / let go as expected | ≥ 9 of 10 scenarios |
| omission (unheard items never given) | < 5 % |
| results spoken over a reply | 0 |
| first word, warm, p50 | ≤ 1.2 s |

## Build order: one PR per concern

| PR | Change | Done when |
| --- | --- | --- |
| 1 Measure | timeline events in `voice.jsonl`, `checks/score.js`, scenarios (as `todo`) | today's numbers recorded from one live session |
| 2 Timeline | heard-only speech, `say` returns heard, thread record | omission and "thinks you heard it" tests pass |
| 3 Turns | the table replaces `voice.js` timing; page pause/resume | stop, false-stop, missed-cut, resume lines pass on real clips |
| 4 Thread | `earlier`, the cue, results only in gaps, progress cap; deletions | 9 of 10 scenarios, 0 results over speech |
| 5 Speed | one warm voice, Nemotron partials, Smart Turn, nod fix, noise gate | first word ≤ 1.2 s p50, no line regresses |

## Decided with Albi (2026-12-13)

1. **Thread:** after a side question the voice goes back on its own ("Anyway, …").
2. **The thread is the voice's own:** it stays open until the voice finishes it or lets it go; no turn counter. Lifetime for now: the whole conversation, then the Mind hears it. How long context lasts in general: a GitHub issue (draft first, Albi approves filing).
3. **A nod resumes two ways:** 0.6 s of silence with no words resumes the same spot in code; words go to the voice, which judges by meaning (`earlier: back`). Always the same sentence from the last pause.
4. **No recorded clips.** Albi tests live; sound is never written down.
5. **Scored from the log:** live sessions write timing events (no audio) to `voice.jsonl`; `checks/score.js` prints the metrics. `npm test` covers the turns table on a fake clock.
6. **Results wait for a gap:** their question → the result → the thread. A tap a job needs shows on screen at once.
7. **Progress:** first line at 6 s, then every 12 s, at most 3 per job, only while quiet, always naming a real step.
8. **Model path:** stay on the Claude Code bridge; revisit a Console key only if the first word is still over 1.2 s after PR 5.
9. **Shipping:** one PR, one commit per piece; Albi tries it live once at the end and says yes before merge.

## Noted for PR 5 (streaming gaps)

- **Ears:** Smart Turn v3.2 now judges each pause. Nemotron partials were tried (≤ 38 ms per 160 ms step) but not taken: about 50 ms sooner than Parakeet, and no name spellings.
- **Mouth:** the first sound waits for a whole first sentence. Keep whole sentences (Pocket says half of one as if it ended); have the voice open with a short real sentence ("Sure.", "Two things."). Measure first-sound time before and after.

## Risks

- Pass lines are our starting values; PR 1's numbers may move them.
- Chromium's WAV-as-mic flag is unverified; replay injects audio in Node first.
- Judge agreement on resume/offer/drop is unpublished: Albi checks the first 20 judged cases before the judge gates anything.
- Some clip licences forbid sharing audio: clips never enter the repo.
