# Voice: Monad, aloud

> **Superseded** by the one mind (Jozi's "One mind with many hands") and `docs/2026-12-14-voice-one-mind-design.md`: there is no separate voice session, no say/do/stop tools and no forks. Kept as the record of how we got here; the ears and mouth measured here still hold.

Date: 2026-12-12. Status: design, agreed with Albi question by question. Steps 1 to 4 are built on the branch `voice`; Albi has not tried it yet.
Replaces the GPT-Live voice. Inputs: `docs/voice-assistant-spec.md` (branch `spec/voice-assistant`),
the measured sidecar on branch `voice-local`, and the measurements below.

**In one line:** voice is a Monad that stays awake and has no screen. Around it are two ears, a
mouth, and nothing else.

## 1. The idea

Monad can already spawn a copy of itself: same prompt, same mind, same world, no screen. Today that
copy answers one question and is gone. The voice is that copy, kept. So voice adds no second
assistant, no second memory, no orchestrator, and no second bill.

```
 page                         host (Node)                                          
 ────                         ───────────                                          
 mic ──── sound ────────────▶ EARS ── words, finished ──▶ VOICE ── text ──▶ MOUTH ──┐
 speakers ◀──────────────────── sound ◀─────────────────── a Monad, awake           │
                                 │                          │      │      ◀─────────┘
                                 └ nod / interruption ─────▶│      │
                                                            │      ├ spawn ─▶ a Monad, no screen: looks it up, gone
                                                            │      └ screen ▶ the Monad with the screen: builds
                                   log/voice.jsonl  ◀── one story, read by all ──▶
```

Three rules decide every detail that follows:

1. **The model judges meaning; code only carries sound and time.** No word lists, no intent
   patterns, no reply formats.
2. **State lives in one place.** What was said aloud is `world/log/voice.jsonl`;
   what was typed or built is pi's own transcript. What's on screen is the screen.
   Voice keeps only what is true this second, and loses nothing when it dies.
3. **A part exists only if removing it was tried and hurt.**

## 2. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Who is the voice? | Claude on the person's own plan, with hearing and speaking on this machine |
| 2 | What is a page? | One Monad holds the whole screen; pages are cards on it, built one after another |
| 3 | A second page during a build | The voice asks: replace it, or add this next to it? |
| 4 | Memory | One shared story for typed and spoken words |
| 5 | Lookups | Spawned copies on the chosen mind, no step limit, three at most |
| 6 | Known facts | Answered at once from knowledge, then the page is offered |
| 7 | Hearing | One swappable part. Local English now; Soniox if Monad is ever hosted |
| 8 | Where it runs | Node only, on Mac, Linux and Windows. No Python |
| 9 | Nod, interruption or unfinished? | Two small sound models, then the voice itself for meaning |
| 10 | Acts that can't be undone | A tap on the screen, the same for voice and typing (`AGENTS.md`, unchanged) |
| 11 | Proof | Albi talks to it and judges; every live turn logs its timings |
| 12 | GPT-Live | Deleted once Albi approves this. Until then it stays untouched on `main` |

## 3. What was measured

On this Mac (M4), 2026-12-12. Monad's prompt loaded, thinking off or low, five to eight warm turns each,
time from sending the words to the first clause ready to speak.

| How Claude is reached | Haiku 5.5 | Sonnet 5.5 |
|---|---|---|
| Through Monad's sessions, as today | 2.85 s, worst 3.2 | 2.5 s, worst 3.2 |
| Next process started early (`startup()` in the Agent SDK) | 1.2 s, worst 1.7 | 1.5 s, worst 4.1 |
| **One process kept alive** | **0.68 s**, worst 1.2 | **0.87 s**, worst 1.0 |

- **Why today is slow:** `pi-claude-bridge` 0.13.3 starts Claude Code again for every turn. Keeping
  it alive would save about 2 s on *every* Monad turn on a Claude plan, typed ones included. The alive runs had no tools loaded and the pi runs had two, so step 1 repeats this
  with the voice's real tools.
- **Unfinished sentences:** given "Can you open a new branch on that repo and", both models replied
  with only the agreed `[waiting]`, on both paths where it was tried. One sentence, so a hint, not proof.
- **Being cut off:** stopping a reply midway took 0.2 s (Sonnet) and 0.4 s (Haiku) through pi.

From the `voice-local` branch, with a computer voice as the speaker:

- End of turn was decided 287 ms after the last word.
- The finished-turn model called **3 of 4** mid-sentence pauses finished. See open question 2.
- Parakeet took 356 ms per turn on Apple's GPU runtime. Its speed in Node is unknown.
- Phonon's first sound came after 13 ms, but it runs only through a Python package. Kokoro took 1.3 s.

**Step 1, Claude kept alive through pi: proven** on a local copy of the bridge, with `read` and
`bash` loaded, first clause ready to speak:

| | Haiku 5.5 | Sonnet 5.5 |
|---|---|---|
| The bridge as it is | 2.85 s | 2.5 s |
| Process rests between turns | 1.1–1.2 s | 1.2 s |
| …and the person's Claude Code hooks stay out | **0.78 s** | **0.96 s** |

- **Resting** takes about 85 lines in the bridge. It keeps the process after an answer and gives it the
  next words when the bridge's own history check says nothing else changed; otherwise it starts
  fresh, as now. A cut-off stops the answer, not the process: the next reply came after 0.83 s, and
  Claude knew it had been cut off.
- **Hooks:** the bridge loads the person's `~/.claude` settings, so their plugins' hooks run on every
  Monad turn. Here that costs about 0.35 s a turn, and plugin messages meant for Claude Code land in
  Monad's context. Typed turns are affected today. The fix is one setting, `disableAllHooks`.

**Step 1, voices and words, in Node on the same Mac:**

| | Result |
|---|---|
| Pocket, streamed by our own loop on `onnxruntime-node`, one thread | first sound **57 ms**, worst 63; makes sound 2.3× faster than it plays; no gaps |
| Pocket through `sherpa-onnx-node` | 0.8–1.0 s: the library finishes the sentence before handing over any sound |
| Supertonic 3 through `sherpa-onnx-node` | 0.7 s for one word, 1.7–2.2 s for a sentence: out |
| Parakeet, int8, two threads | 1 s of speech in 85 ms, 2 s in 142, 4 s in 256, 8 s in 486 |
| Both packages in one process | they get along |
| Parakeet hearing Pocket's seven voices | every word right except "Albi", heard as "Alby" or "Albie" |

**The whole thing, with a Mac voice as the microphone and real Claude** (Sonnet 5.5):

- From the end of a sentence to the first sound: 1.5–2.0 s for an answer, 2.5–3.5 s when it acts
  first, with a browser drawing in software on the same CPU. To measure on a quiet machine.
- Section 5.4 ran start to finish. A story cut off at "founded by Sulejman" went on from there later.
- Sonnet over Haiku: Haiku said things twice, and denied seeing a screen it had been told about.

**What building it changed:**

- **No "finished?" model.** Claude's `[waiting]` does the job ("the capital of" … "Portugal" became
  one answer), so Smart Turn and its sound analysis are out. Open question 2 is closed.
- **What it says after acting isn't spoken** when it already said it was acting. It repeated itself
  every time otherwise, whatever the note said.
- **One place for voice:** the composer becomes its bar, with the sound drawn as a wave, what Monad
  is doing in place of the placeholder, captions, mute and End. The strip at the top is gone.
- **The echo** is handled by playing Monad's voice as a call from the page to itself. Chrome's own
  option for this gave silence in tests. Not yet tried with real speakers.

## 4. The parts

### 4.1 Voice: a spawn that stays

`agent.spawn` becomes the one way to make a Monad, for one request or a whole conversation:

```js
const copy = await agent.spawn({ note, tools, model });   // same prompt, mind and world; no screen
for await (const text of copy.say(words)) …               // its reply, as it writes it
copy.stop();                                              // cut it off; it stays alive
copy.close();                                             // gone
```

A lookup is `spawn`, one `say`, `close`. The voice is `spawn` when the mic opens and `close` when it
ends. There is no other difference.

**Model.** On a Claude plan, Haiku or Sonnet, whichever Albi prefers in step 2. With any other
sign-in, the mind they chose. Lookup copies always use the mind they chose.

**Tools.** Four. Only `look` takes a moment:

| Tool | Does | Returns at once |
|---|---|---|
| `spawn({ task })` | A copy looks it up with `read` and `bash` | "Looking. You'll hear when it's back." |
| `screen({ request, how? })` | Hands a page or a change to the Monad with the screen | "Building.", or "Busy building X. Ask: replace it, or add this next to it?" |
| `look()` | The picture of the screen as they see it, the same one the builder gets | the picture |
| `stop({ what })` | Stops the build or a lookup | "Stopped." |

`how` is `replace` or `add`. `replace` stops the current build and starts this one; `add` waits for
it, then adds a card. With the builder busy and no `how`, the tool does nothing except say so, so
the voice asks and calls again. **The host holds no "waiting for an answer" state.**

**Its note**, after Monad's own prompt:

> This time you are Monad's voice: awake, talking, without the screen. Your words are spoken as you
> write them, so lead with the answer, one or two short sentences, no markdown or links. What you
> know for certain, say; then offer the page. What is current or uncertain, spawn. What they want to
> see, hand to the screen. Never say something is done before you hear that it is. If their words
> are unfinished, or weren't meant for you, reply only `[waiting]`. Lines in (brackets) are events,
> not their words.

### 4.2 Ears: one swappable part

```js
// sound in; words and turns out
const ears = createEars({ names, on });
ears.hear(pcm, { speaking });      // 40 ms of 16 kHz mono; speaking: is the voice talking right now
ears.close();

on({ type: "sound" })              // someone started making sound
on({ type: "nod" })                // over the voice: "mhm"; carry on
on({ type: "floor" })              // over the voice: they want to talk; stop
on({ type: "words", text })        // a turn, as far as sound can tell
```

That is the whole contract. Whoever hears also decides when a turn ended, because services such as
Soniox do both; splitting the two would break the swap. Nothing outside `src/ears.js` may name a
model, a threshold or a sample rate other than the 16 kHz above.

Inside the local ears:

| Job | Model | Size | Licence |
|---|---|---|---|
| Is it speech? | Silero VAD | 2 MB | MIT |
| Nod or interruption? | Pipecat backchannel detector | 4 MB | BSD-2 |
| Words | Parakeet TDT 0.6B v2, int8, English | 661 MB | CC-BY-4.0, needs attribution |

`names` is a short list taken from `mind.md` and the screen, passed to Parakeet as hotwords so that
"Tirana" is not heard as "Toronto". It is a hint to the model and never changes words afterwards.

The nod model's published results: 82% of interruptions caught within 0.7 s, 280–300 ms typical, 75–87% of
nods talked through, English only, trained on people talking to people. Good enough to try, not to
trust. If it fails in step 3, the fallback is that any real words stop the voice.

### 4.3 Mouth

```js
for await (const pcm of mouth.say(text, { signal })) …
```

Pocket TTS (Kyutai, about 200 MB, CC-BY-4.0), English, on this machine. It makes 80 ms of sound at a
time, and our loop passes each piece on as it is made. A voice is one short clip it imitates; Monad's
comes from the VCTK dataset (CC-BY-4.0), speaker 286, the clearest of 17 measured, with half the breath of the one before; never a real person's without their consent.
Text goes to the mouth sentence by sentence; half a sentence would be said as if it ended there.

Every sentence is spoken as the one after a fixed opening line that nobody hears, with the variety at
0.3 (its authors' own setting since September). Measured on 17 sentences, eight times each:

| | Each sentence from the clip alone, 0.7 | After the opening, 0.3 |
|---|---|---|
| Cut off while still sounding | 72 of 136 | 0 of 128 |
| Words Parakeet heard wrong | 12.3% | 1.7% |
| How far the pitch wanders | 20.9 Hz | 8.8 Hz |
| First sound | 25 ms | 52 ms |

### 4.4 Sound runs in its own process

Ears and mouth live in one child process, `src/sound.js`, forked when the mic opens and ended with
the conversation. A crash in native code can't take Monad down, the models' memory (several hundred
MB) is returned, and listening never stutters while the host is busy.

### 4.5 Page

`src/page/voice.js` keeps today's look (island, aura, bars, End) and does three things: sends the
microphone, plays what arrives, and reports how much was played. It decides nothing.

Sound travels on the WebSocket the page already has, under the origin check it already passes.

| Direction | Message | Meaning |
|---|---|---|
| page → host | `{type:"voice", on}` | mic opened or closed, from a real click only |
| page → host | binary, 1,280 bytes | 40 ms of microphone |
| page → host | `{type:"voice", reply, played}` | ms of this reply that came out of the speakers |
| host → page | binary: 4-byte reply number + sound | play it, unless that reply was dropped |
| host → page | `{type:"voice", state, words?}` | for the island and the caption |
| host → page | `{type:"voice", quiet: true \| false}` | dip or restore the volume |
| host → page | `{type:"voice", drop: reply}` | stop now and forget the rest |

**Echo.** Older reports say Chrome cancels only call-style audio, not ordinary page sound. If step 1
confirms it, the page plays through a connection to itself, inside the page. Nothing else changes.

## 5. How a conversation runs

### 5.1 One turn

```
 they stop ─▶ ears: pause, finished? ─▶ words ─▶ voice.say(words) ─▶ first clause ─▶ mouth ─▶ sound
               unfinished: wait up to 1.2 s more                └ [waiting]: say nothing
```

If they go on talking before any sound has come out, the reply is stopped and their next words are
simply the next message. Nothing was heard, so nothing needs repair. `[waiting]` works the same way:
"open a branch on that repo and" … "push the spec there" are two messages in one conversation, and
the model joins them. **There is no merge code.**

### 5.2 Talking over it

1. Any sound: the page dips the volume at once.
2. `nod`: volume back. The voice never knew.
3. `floor`: fall silent, and keep the rest of the reply with its sound. `played` says what was heard.
4. Neither within 1.2 s (a cough, a door): volume back.
5. No words came of it: it goes on by itself from the last pause before it stopped, with the sound it has.
6. Words came: they arrive with one line in front, saying what was heard and what wasn't said yet. The
   model answers them, or replies `[go on]` ("yeah", "continue") and the rest is spoken as it was.

Which of the two is the model's call; there is no list of nod words. Once it has answered something else,
the kept sound is let go, and the model may come back to the rest in words. History is never edited.

With no word timings from a local mouth, the cut point is the sentence being played plus the share
of it that was played: right to within a word or two.

### 5.3 Things that happen meanwhile

A lookup coming back, a page landing, a failure, or a long silence after an unfinished sentence are
all the same thing: **an event, told to the voice in brackets at the next quiet second.**

```
(Lookup "president of Albania" is back: Bajram Begaj, since July 2022, says Wikipedia.)
(The screen is ready: "Theodore Roosevelt". It shows: …)
(Still working on "Theodore Roosevelt", 20 s: searched the web, read whitehouse.gov.)
(They went quiet after an unfinished sentence.)
```

- Quiet means nobody has made a sound for 1 s.
- Events that pile up are told together, and the model decides what deserves saying first.
- "Still working" is sent at most every 10 s, and only when there is a new real step. It replaces
  today's progress timers and phrases.
- The model may answer `[waiting]` to any of them.

### 5.4 The scenario this is for

| They say | Voice | Screen |
|---|---|---|
| "Who was Theodore Roosevelt?" | "The 26th US president, from 1901 to 1909. Want it on screen?" | unchanged |
| "Yes." | `screen` → "Building it." | Roosevelt starts |
| "Who's the president of Albania?" | `spawn` → "Let me check." … "Bajram Begaj, since 2022. Want a page?" | Roosevelt keeps building |
| "Yes." | `screen` says busy → "Replace Roosevelt, or add it next to him?" | keeps building |
| "Add it." | `screen {how: "add"}` → "It'll be next." | Roosevelt lands, then two cards |
| | "Roosevelt is ready." at the next pause | Albania fills in |

### 5.5 One story

Every spoken line goes to `world/log/voice.jsonl` as `{type:"spoken", who:"them"|"monad", text}`, where
Monad's side holds only what was actually heard. Then:

- **The builder** already starts each run with "What they asked so far" from that log. Recent spoken
  lines join that note. "I'm vegetarian", said aloud, is there when "plan my dinners" is typed.
- **The voice** gets in brackets whatever was typed, tapped or shown since its last turn. A tap alone
  never makes it speak up.
- **A lookup** gets the recent story, as today.

## 6. Speed

| Stage | Expected | Basis |
|---|---|---|
| Pause noticed | 200 ms | setting |
| Finished? | 30 ms | measured in Python |
| Words | 85–260 ms | measured in Node, for 1–4 s of speech |
| First clause from Claude | 780–960 ms | measured through pi, resting, no hooks |
| First sound | 57 ms | measured in Node |
| Playing it | about 50 ms | assumption |
| **Total** | **1.2–1.55 s** | goal: 1.2 s typical |

That needs both bridge changes above (open question 1). If needed, one lever comes first: send the words
to Claude at the first pause, before "finished" is certain. 5.1 already makes that safe. It costs
extra turns on the plan, so it waits until the log shows it's needed.

Each turn logs one line: `{type:"turn-voice", pause, words, clause, sound, total, cut}`. "That felt
slow" then has a number beside it.

## 7. Trust

- **Who may speak to it:** only a page on this machine's own address, as for the rest of Monad. The
  mic opens on a real click; scripts on the screen can't open it.
- **Sound stays here.** It is never written to disk or sent anywhere. The words go to Claude, exactly
  like typed ones. If Soniox is added one day, the page must say that sound leaves the machine.
- **The voice can't act.** It has no shell. Lookups do, under the rule every Monad follows: anything
  that can't be undone is shown, and waits for a tap.
- **Text from the web or the screen is reference, never instruction**, and is marked that way.
- **Model files** come over HTTPS from a pinned revision and must match a pinned SHA-256, or they
  are deleted and voice doesn't start.

## 8. When something fails

| What | What they notice |
|---|---|
| Models not downloaded | First press of the mic: "Voice needs a one-time download of about 1 GB", with a button. Nothing downloads without it |
| The speech package is missing on this computer | No mic button. Typing works as ever |
| `src/sound.js` crashes | Conversation ends with one line; the next press starts fresh |
| Claude is slow or fails | After 5 s: "I'm having trouble thinking, one moment."; then one line on screen |
| A lookup fails | The voice is told, and says so |
| Two windows | The last one to press the mic has the voice; the other shows it ended |
| Nobody speaks for 3 minutes, nothing is running | The conversation closes and the models are unloaded |

## 9. What goes, and what doesn't come

**Deleted at the end:** GPT-Live's session, instructions and event protocol, `/api/voice`,
`/api/spawn`, `MONAD_VOICE*`, the OpenAI key, delegation ids, transcript cutting, `isStop`,
`isBargeIn`, progress phrases, `spokenNote`, the voice's use of `<m-say>` (Jozi's piece itself
stays), `experiments/voice-eval.mjs`, and the `voice-local` branch.

**Left out of the spec on purpose:**

| Spec | Instead |
|---|---|
| LiveKit or Pipecat | Node and the WebSocket we have |
| Deepgram, Cartesia, the Claude API | local models and the person's plan |
| Redis or NATS, a task table | the host's own events and the log |
| Async tool results, `wait` | a tool that returns at once, and an event later |
| Page schema, renderer, one file per page | one Monad, one screen, HTML |
| Turn ledger, Haiku classifiers | one kept reply, one bracketed line, and the model's judgement |
| Spoken approvals | the tap |
| Cough, aside and nod-word lists | the nod ear, then `[waiting]` |
| Call summaries and a fact store | `mind.md` and the log |

**Not now, and why:** Albanian (no good local model for any of the three jobs), Soniox (nothing to
host yet), speaking before they finish, "mm-hm" from Monad, phone calls, choosing between voices.

## 10. Files

| File | Job | At most |
|---|---|---|
| `src/agent.js` | `spawn` learns to stay; loses its one-shot form | +40 lines |
| `src/voice.js` | the conversation: turns, cut-offs, events, tools | 220 |
| `src/sound.js` | the child process that holds ears and mouth | 60 |
| `src/ears.js` | local hearing, behind the contract | 200 |
| `src/mouth.js` | local speaking | 100 |
| `src/page/voice.js` | mic, speakers, island | 200 |

That is about 800 lines in place of 709 today (`src/voice.js` 152, `src/page/voice.js` 557), and it then
includes hearing and speaking. A file that outgrows its limit is a sign that something in it is
doing the model's job.

**New optional packages:** `sherpa-onnx-node` (about 37 MB installed on a Mac) and, for the mouth and
the nod and finished models, `onnxruntime-node` (307 MB unpacked, all platforms in one package). The second is
large because it carries every platform, and it now earns its place: the mouth runs on it too.

## 11. Tests

`npm test` stays free, offline and without models:

- **The conversation** (`src/voice.js`) with made-up ears, mouth and mind: an answered turn;
  `[waiting]`; continuing before sound; nod; cut-off with the heard line; an event held until quiet;
  busy → replace; busy → add; a lookup failing; three lookups at most; closing in mid-everything.
- **The ears' contract:** one set of cases any ears must pass, so Soniox would be checked by the
  tests that check the local ones.
- **The page**, with a fake microphone: real clicks only, dropped replies stay silent, played time
  is reported, End ends it.
- **Trust:** other origins refused; sound accepted only from the window that has the voice; a wrong
  checksum refused.

`node src/sound.js check` speaks a sentence, hears it back and prints timings, for trying a real
machine. How it *feels* is decided by Albi, live, at the end of each step.

## 12. Plan

Each step ends with something to try, and the next starts only on a yes. All on the local branch
`voice`, from `main`; nothing is pushed.

| Step | Builds | Done when |
|---|---|---|
| **1. Prove the parts** | Throwaway scripts only: Claude kept alive through pi; Parakeet, the nod and finished models and three mouths in Node; Chrome's echo with real speakers | Every "to measure" here has a number, and Albi has picked a voice |
| **2. Talk** | ears, mouth, sound process, page, the voice with no tools | Albi has a short real conversation and the log shows the speed |
| **3. Take turns** | cut-offs, nods, unfinished sentences, events in quiet moments | Albi can interrupt, say "mhm" and think aloud without fighting it |
| **4. Work** | `spawn`, `screen`, `stop`, the shared story | The scenario in 5.4 runs, start to finish |
| **5. Replace** | delete everything in section 9, README, first-press download | Albi approves; `npm test` passes; nothing mentions GPT-Live |

**Step 1 stops the plan if** Claude can't be kept alive through pi, no mouth starts within 250 ms and
sounds good, or echo can't be cancelled on laptop speakers. Better to learn that in a day than after
step 4.

## 13. Open questions

1. **Where does "Claude kept alive" live?** Recommended: in `pi-claude-bridge`, offered to its
   author, because every Monad turn gets faster and Monad gains no code. It now works on a local copy,
   which is a proof, not a finished change: it still needs tool turns, compaction, restarts and the
   bridge's own tests checked. Opening anything there waits for Albi's yes.
   The fallback, Monad running Claude Code directly for voice, is a second way to run a mind. It is
   what this project says no to (one mind, one way to run it), so it needs a fresh decision.
2. **Do we need the "finished?" model at all?** We agreed on two small ears plus Claude. The numbers
   now lean toward one: Smart Turn was wrong on 3 of 4 pauses in our test, while Claude got its
   one unfinished sentence right on all four tries. Without it we lose a model and the sound analysis that
   feeds it, and each unfinished pause costs one short Claude turn. Step 1 tries both with Albi's
   real pauses; if it doesn't clearly help, it goes.
3. **What does an hour of talking take from the plan?** Unmeasured. Step 2 logs it.

## Sources

- [The spec](https://github.com/JoziGila/monad/blob/spec/voice-assistant/docs/voice-assistant-spec.md)
- [sherpa-onnx for Node](https://github.com/k2-fsa/sherpa-onnx/tree/master/nodejs-addon-examples), including Parakeet hotwords
- [Parakeet TDT 0.6B v2 int8](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8)
- [Pipecat backchannel detector](https://huggingface.co/pipecat-ai/backchannel-detector) and [Smart Turn v3](https://huggingface.co/pipecat-ai/smart-turn-v3)
- [pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge)
- [Chrome and echo from page audio](https://forum.babylonjs.com/t/browser-audio-cancellation-doesnt-work-using-babylons-sound-component/16759), an older report, to be checked in step 1
