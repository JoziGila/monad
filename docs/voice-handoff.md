# Voice: handoff

For the agent picking up the branch `voice`. State on 2026-12-12. The why of everything is in
[2026-12-12-voice-design.md](2026-12-12-voice-design.md).

## Run it

```sh
git clone https://github.com/JoziGila/monad && cd monad && git checkout voice
npm install && experiments/voice-setup.sh
node host/monad.js --extension .monad/pi-claude-bridge
```

Needs Node 22+, `curl`, `tar` with bzip2, and `patch`. The setup gets about 850 MB of models. Then
open http://localhost:4747, connect a Claude plan if asked, and press the mic. It takes a few seconds
to wake up. Voice uses no OpenAI key.

**Run it in a normal foreground terminal.** At low priority (a background `&` in zsh, some service
managers) speech can be made slower than it plays.

## What it is

Voice is a copy of Monad that stays awake without the screen.

| File | Job |
|---|---|
| `host/agent.js` | `spawn()`: makes a copy; the voice is one that stays, a lookup is a short one |
| `host/voice.js` | the conversation: its note, four tools (`spawn`, `screen`, `look`, `stop`), cut-offs, news |
| `host/sound.js` | a child process holding ears and mouth |
| `host/ears.js` | sound to words and turns; the part made to be swapped whole |
| `host/mouth.js` | words to sound, on two threads |
| `page/voice.js` | microphone, speakers, the voice bar; it decides nothing |
| `patches/pi-claude-bridge.patch` | keeps Claude alive between turns and leaves the person's Claude Code hooks out; saves about 2 s a reply |

## Rules Albi set

- Keep it pure: no side APIs, no keyword lists; the model judges meaning. Delete what is replaced.
- One Monad holds the screen; a second page asks "replace or add?".
- What can't be undone waits for a tap, for voice and typing alike.
- English now. Hearing stays swappable, for Soniox if Monad is hosted.
- Don't push to `main` or write to the bridge's author without Albi's yes.

## Where it stands

- Works in tests with real Claude and a computer voice as the microphone: answers, lookups during a
  build, pages, cut-offs and resuming, mute, captions. `npm test`: 45 of 45.
- **Not confirmed by ear: the stutter fix.** Albi heard broken speech in Firefox and Chrome. The log
  showed 5.3 s of gaps in 4 s of speech; it was being made too slowly. It is now 3 to 3.8 times
  faster than it plays (1.4 at low priority), up from 2.4 (0.9). Ask Albi how it sounds first.

## If it sounds wrong

Look in `log/thread.jsonl`:

- `{"type":"voice","stuttered":…,"of":…}`: ms of gaps in ms of speech. Any of these means the sound
  arrived late. None, and it still sounds bad, means the browser or the device.
- `{"type":"spoke",…}`: where the time to the first sound went. Good is a `total` near 1300.

Bluetooth headphones turn thin and quiet while their own microphone is open, so the page listens
through the computer's microphone instead when there is one.

## Next

1. Albi's verdict on the sound, on this machine and the other.
2. **Merge with `main`.** Jozi moved the engine into `src/` beside `world/` (a1d6c7c), after this
   branch began. The first conflict is `server.js`. Move these files with it.
3. Offer the bridge change to its author, or keep the patch. It still needs testing with compaction
   and restarts.
4. A download button on the first press of the mic, in place of the setup script.
5. Real "mhm"s, and echo on loudspeakers: untested with a person.
