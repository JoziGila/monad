# Voice redesign — implementation plan

> **Superseded** by the one mind (Jozi's "One mind with many hands") and `docs/2026-12-14-voice-one-mind-design.md`: there is no separate voice session, no say/do/stop tools and no forks. Kept as the record of how we got here; its turn rules (`src/turns.js`) and log scoring (`src/score.js`) survive.

Design and decisions: `docs/2026-12-13-voice-redesign-design.md`. Shipped as one PR with one commit
per piece (Albi's call, replacing one PR per piece); he tries it live once, at the end.

As built: the page player is unchanged (a pause drops its sound and the host replays from the kept
audio); `say` answers at once rather than after playback, and what was heard rides with the next
turn; Nemotron streaming words were not taken (about 50 ms sooner, and no name spellings). Every PR: tests first where a
behaviour changes, `npm test` green, one live session scored with `node src/score.js`, numbers in the
PR body.

## PR 1 · Measure — branch `voice-measure`

Nothing changes for the person; every later PR is judged by it.

| Step | File | Change |
| --- | --- | --- |
| 1 | `src/voice.js` | log the floor's moments to `voice.jsonl`: `open` / `close` (a conversation), `paused` (reply, ms from their floor to the drop), `resumed` (reply, ms paused, `by: silence \| voice`), `replaced` (a held reply let go for a new one). `spoke` (time to first sound) already exists. No audio, no words beyond what is logged today. |
| 2 | `src/score.js` | `score(entries)`: pure; per conversation: first word p50/p95, stop p50/p95, pauses, resumed by silence / by voice (+ delay), replaced. CLI: `node src/score.js [file] [--all]`, the last conversation by default. |
| 3 | `test/voice.test.js` | the floor's moments are logged on cut, resume and replace; `score()` on canned entries. |
| 4 | docs | design doc + this plan. |

Done when: tests green; one live session scored; today's numbers in the PR.

## PR 2 · Timeline — branch `voice-timeline`

| Step | File | Change |
| --- | --- | --- |
| 1 | `src/voice.js` | keep a **thread** record when a reply is cut: `{ reply, heard, unsaid, at }`; it stays until the voice settles it or the conversation ends (no turn counter). |
| 2 | `src/agent.js` | `say` returns after the reply is played or cut, with what was heard ("Heard: … Not heard: …"), not "Said." |
| 3 | `src/voice.js`, `src/agent.js` | the open thread goes with every turn to the voice (fresh, last in the prompt), not once. On close, the Mind hears it with what was said aloud. |
| 4 | tests | a cut reply's unsaid rest is still offered two turns later; `say`'s result names what wasn't heard. |

## PR 3 · Turns — branch `voice-turns`

| Step | File | Change |
| --- | --- | --- |
| 1 | `src/turns.js` (new) | the transition table as data (state × event → action, next state) and a small runner; pure, injected clock. States: listening, speaking, paused, thinking. |
| 2 | `src/voice.js` | uses Turns for every timing choice; keeps only sound plumbing (parts, pcm, played ms, quietBefore). Deletes `held`/`told`/`muted`/`news`/`unfinished` scattering. |
| 3 | ears → turns | **any sound over the voice pauses it** (not only `floor`); 0.6 s of silence with no words resumes from the last quiet point; words give the voice the turn while the audio stays paused. |
| 4 | `src/agent.js` | `say(earlier: "back")` with no text plays on from the pause (replaces `go_on`). |
| 5 | `src/page/voice.js` | the player pauses and resumes (today it only drops). |
| 6 | tests | the table on a fake clock: cough → pause → resume; "hmm" words → voice back → same spot; "wait" → cut; replies never restart as a new sentence. |

Done when: live session shows stop < 300 ms p95, resumes on the same spot, no missed cuts.

## PR 4 · Thread — branch `voice-thread`

| Step | File | Change |
| --- | --- | --- |
| 1 | `src/turns.js` | reply ends, quiet, thread open → one cue to the voice ("the thread is waiting"). |
| 2 | `src/agent.js`, `src/prompt.md` | `earlier: back \| let_go`; prompt: answer them, then go back on your own with a short "Anyway, …" unless they clearly moved on. Delete "only if it still matters" and the one-shot cut-off note. |
| 3 | `src/agent.js` | job results queue on the Board (no `deliverAs: "steer"` into a reply); Turns hands them over in a gap: their question → result → thread. |
| 4 | `src/voice.js` | progress: first at 6 s, then every 12 s, at most 3 per job, only while quiet, a real step each time. |
| 5 | tests | 10 thread scenarios on the scripted model: side question, build request, "never mind", nod, "repeat that", result mid-answer, two side questions, result while thread waits, mic closes with thread open, job needing a tap. |

Done when: 9 of 10 scenarios; 0 results over speech in a live session.

## PR 5 · Speed — branch `voice-speed`

| Step | File | Change |
| --- | --- | --- |
| 1 | `src/agent.js` | one warm voice session per conversation; prompt in cache order (rules, digest, timeline tail, then thread/board/words). |
| 2 | `src/ears.js` | Nemotron streaming words every 160 ms (sherpa-onnx); Smart Turn v3.2 for turn end. Downloads asked first, with sizes. |
| 3 | `src/ears.js` | the nod model's timing input from the real pause history (check its `model.json` first); use its noise score as a gate. |
| 4 | `src/prompt.md` | open with a short real sentence, so the first sound comes after a few words. |
| 5 | measure | first word p50 ≤ 1.2 s warm, no metric regresses; else bring back the Console-key question. |

## After

- GitHub issue: how long the voice keeps context (draft to Albi before filing).
