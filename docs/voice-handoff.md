# Voice: handoff

For the agent picking up the branch `voice`. State on 2026-12-12. The why of everything is in
[2026-12-12-voice-design.md](2026-12-12-voice-design.md).

## Run it

```sh
git clone https://github.com/JoziGila/monad && cd monad && git checkout voice
npm install && experiments/voice-setup.sh
node src/monad.js --extension .monad/pi-claude-bridge
```

Needs Node 22+, `curl`, `tar` with bzip2, and `patch`. The setup gets about 850 MB of models. Then
open http://localhost:4747, connect a Claude plan if asked, and press the mic. It takes a few seconds
to wake up. Voice uses no OpenAI key.

**Run it in a normal foreground terminal.** At low priority (a background `&` in zsh, some service
managers) speech can be made slower than it plays.

## What it is

Voice is a copy of Monad that stays awake beside the screen.

| File | Job |
|---|---|
| `src/agent.js` | `spawn()`: makes a copy; the voice is one that stays, a lookup is a short one |
| `src/voice.js` | the conversation: its note, four tools (`spawn`, `screen`, `look`, `stop`), cut-offs, news |
| `src/sound.js` | a child process holding ears and mouth |
| `src/ears.js` | sound to words and turns; the part made to be swapped whole |
| `src/mouth.js` | words to sound, on two threads |
| `src/page/voice.js` | microphone, speakers, the voice bar; it decides nothing |
| `patches/pi-claude-bridge.patch` | keeps Claude alive between turns and leaves the person's Claude Code hooks out; saves about 2 s a reply |

## Rules Albi set

- Keep it pure: no side APIs, no keyword lists; the model judges meaning. Delete what is replaced.
- One Monad holds the screen; a second page asks "replace or add?".
- What can't be undone waits for a tap, for voice and typing alike.
- English now. Hearing stays swappable, for Soniox if Monad is hosted.
- Don't push to `main` or write to the bridge's author without Albi's yes.

## Where it stands

- **Next:** [one Monad](2026-12-12-one-monad-design.md), one memory for what is typed and said.
- Works in tests with real Claude and a computer voice as the microphone: answers, lookups during a
  build, pages, cut-offs and resuming, mute, captions, and answering from the picture of the screen.
- **The stutter is gone**: none in a conversation of 76 replies on a Mac Studio.
- **Not confirmed by ear: the voice itself.** Speaker 286, chosen by measurement: steady, and half as
  breathy as the one Albi turned down.
- **Known:** "mhm" or "all right" while it speaks can still pause it for a second or two before it goes
  on from there. About 2 s pass before an answer,
  1.5 of them Claude's.

## If it sounds wrong

Look in `world/log/voice.jsonl`:

- `{"type":"voice","stuttered":…,"of":…}`: ms of gaps in ms of speech. Any of these means the sound
  arrived late. None, and it still sounds bad, means the browser or the device.
- `{"type":"spoke",…}`: where the time to the first sound went. Good is a `total` near 1300.

Bluetooth headphones turn thin and quiet while their own microphone is open, so the page listens
through the computer's microphone instead when there is one.

## Next

1. Albi's verdict on the sound, on this machine and the other.
2. Offer the bridge change to its author, or keep the patch. It still needs testing with compaction
   and restarts.
3. A download button on the first press of the mic, in place of the setup script.
4. Real "mhm"s, and echo on loudspeakers: untested with a person.
