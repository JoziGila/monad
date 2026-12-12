<div align="center">

<h1>Monad</h1>

<p><strong>An AI agent with no chat.</strong><br>
You talk. It keeps one living screen.</p>

<p>
<a href="#quick-start">Quick start</a> ·
<a href="#how-it-works">How it works</a> ·
<a href="#what-it-can-do">What it can do</a> ·
<a href="#configuration">Configuration</a> ·
<a href="docs/architecture.md">Architecture</a>
</p>

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-light.png">
  <img alt="A Monad screen: riding Lisbon's Tram 28, a credited photo beside three tips, each led by an icon." src="docs/screenshots/hero-light.png">
</picture>

<br>

Chat turns every answer into another wall of text, and the thing you wanted
scrolls away. Monad gives the agent a screen instead. It decides what belongs
there, keeps it current and changes it in place as the work moves. Its words
are private thought. The screen is how it speaks.

<table>
  <tr>
    <td width="72%"><img alt="A dinner shopping list for eight guests, split by shop, with dietary flags and a button for the next step." src="docs/screenshots/interactive-plan.png"></td>
    <td width="28%"><img alt="On a phone: a three-day workout plan with a tab for each day." src="docs/screenshots/phone.png"></td>
  </tr>
  <tr>
    <td><sub>A plan to tick off, with the next step one tap away.</sub></td>
    <td><sub>The same agent on a phone.</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img alt="A researched answer: ramen spots in Tirana, what reviewers said about each, a pick, and the sources." src="docs/screenshots/research-answer.png"></td>
  </tr>
  <tr>
    <td colspan="2"><sub>An answer looked up live, with its sources on the screen.</sub></td>
  </tr>
</table>

## Quick start

Node 22 or later and git.

```sh
git clone https://github.com/JoziGila/monad && cd monad
npm install
npm start
```

Your browser opens at `127.0.0.1:4747`. Choose a model, sign in on the page,
and say something. The clone you just made is the agent's world, its own code
included.

> [!WARNING]
> The agent runs a real shell on your machine, as you, and can edit its own
> code. There is no sandbox yet. Treat it like any coding agent.

## How it works

Monad is a stock [pi](https://github.com/earendil-works/pi) agent with one
tool of its own, living in the folder you cloned.

**Text is thought. `present` is speech.** The agent composes pages freely in
`world/ui/` and calls `present` to show any of them. Inline HTML streams onto
your page as the model writes and morphs in place, never flashing. The tool
hands back a picture of what you now see, so the agent can look and refine.
Plain text never reaches you (`Alt T` shows it, faintly).

**Three folders: engine, floor, and living world.**

```
monad/
  src/             Monad's engine (boot, host, agent, context, page runtime, seed)
    prompt.md      the agent's prompt
  checks/          the floor every promoted commit must pass
  world/           the agent's living space (gitignored, its own plain git repo)
    ui/            living pages, data files, components, theme overrides
    mind.md        working memory
    bin/           scripts the agent writes
    log/           pi session transcript + web cache
~/.monad/keys/     logins and secrets, outside the clone
```

**It changes itself, safely.** `npm start` runs whatever commit is tagged
`live`, never the working tree. The agent edits its own code and runs
`promote "why"`. The running version tests that commit against its own
`checks/`, on a scripted model in a throwaway world. A pass takes over when
the turn ends. If the new version crashes in its first five minutes, the last
live one comes back and the log says why.

**A shell and a meter.** After Microsoft's FreeHand: few tools, a prompt that
describes a world instead of listing rules, and one line after every step.

```
[meter] 41s into this turn, step 4, context 18.2k of 200k tokens, $0.12 so far
```

No rule comes with it. The agent sees its own clock and bill and works
accordingly. Scripts it saves in `bin/` stay, so it gets faster over time.

## What it can do

- **Fit before it shows.** Every screen is laid out unseen at your window size
  first. If anything would be cut off, you never see it; the agent hears what
  to fix.
- **See what you see.** The picture `present` returns is drawn by your own
  page, at your size and in your theme.
- **Be tapped.** `data-action` turns any element into a control whose taps,
  changes and forms reach the agent as events. Pages read their own JSON from
  `/ui/` and listen for live file changes via `monad.on("change", ...)`. Cards
  open in place for detail.
- **Remember, cheaply.** Context is strictly append-only while the KV cache is
  warm, and rebases to `mind.md` + 1-line records + the active screen on cold
  boundaries (TTL expiry or context watermark).
- **Rewind.** Every presented screen is a commit in `world/.git`. `Alt ←` and
  `Alt →` scrub through them.
- **Reach the world.** `bin/web` searches, reads many pages at once and browses
  in Chromium. MCP servers connect through pi, and the agent calls their tools
  from short scripts, so a large server costs almost no context.
- **Talk.** Press the mic in the dock and speak. Monad answers aloud while it
  builds, sees the screen you see, and tells you what landed on it.
- **Look the part.** shadcn/ui in plain HTML through Basecoat, live Tailwind,
  Geist and Lucide, in light and dark. Charts, tables, stats and timelines ship
  as optional components the agent can use, fork or ignore.

## Configuration

**Models.** The first screen offers Google AI Ultra, Claude Pro or Max,
ChatGPT, or an API key for any provider pi supports. Claude plans run through
Claude Code via [pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge),
installed by default, so they use your plan (skip it with
`npm install --omit=optional`). Type `/connect` to switch, or
`/model provider/id`.

**Secrets** live in `~/.monad/keys`, outside the clone, so nothing can commit
them. Web search needs one of `TAVILY_API_KEY` (1,000 free searches a month),
`BRAVE_API_KEY` or `EXA_API_KEY`:

```sh
mkdir -p ~/.monad/keys && echo "TAVILY_API_KEY=tvly-..." >> ~/.monad/keys/env
```

For `bin/web browse`, install Chromium once: `npx playwright install chromium`.

**MCP servers** go in `~/.monad/keys/pi/mcp.json`, in the usual shape.
`${VAR}` is filled from the environment, so tokens can stay in
`~/.monad/keys/env`.

```json
{ "mcpServers": {
  "notes": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${NOTES_TOKEN}" } },
  "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] }
} }
```

A server that signs in with OAuth needs one login:
`PI_CODING_AGENT_DIR=~/.monad/keys/pi npx pi mcp login <server>`. Add
`"exposure": "direct"` to a server to hand its tools to the agent as plain
tools instead.

**Voice** is Monad, aloud: press the mic. It is a copy of Monad that stays awake
beside the screen, on your own sign-in, with ears and a mouth that run on this
computer. It answers what it knows, sends copies of itself to look up the rest,
and hands pages to the Monad with the screen, all while you go on talking. Talk
over it to stop it; `Alt M` mutes, `Alt C` shows captions.

It speaks and understands English. `experiments/voice-setup.sh` puts about 1 GB
of models in `~/.monad/voice`: Parakeet TDT 0.6B v2 (NVIDIA, CC-BY-4.0) to hear, Silero VAD
(MIT) and Pipecat's backchannel detector (BSD-2) to take turns, and Pocket TTS
(Kyutai, CC-BY-4.0) to speak, with speaker 226 of the VCTK corpus (CC-BY-4.0).
Sound never leaves the computer; the words go to your model, like typed ones.

<details>
<summary><strong>Flags and keys</strong></summary>

<br>

| Flag | Default | |
| --- | --- | --- |
| `--port <n>` | `4747` | (`MONAD_PORT`) |
| `--model provider/id` | your sign-in | (`MONAD_MODEL`) |
| `--thinking <level>` | `low` | off, minimal, low, medium, high (`MONAD_THINKING`) |
| `--extension <path>` | | load a pi extension, repeatable |
| `--no-open` | | don't open a browser |

`MONAD_KEYS` moves the keys folder. `MONAD_WORLD` moves `world/`.
`MONAD_CACHE_TTL_MS` (default 5 min) and `MONAD_WATERMARK` (default 0.5) tune
when the context rebases on cold boundaries.

| Key | |
| --- | --- |
| any letter | start talking |
| `Enter` | send |
| `Esc` | stop the agent, close a card, or return from the past |
| `Alt ←` `Alt →` | scrub through every screen |
| `Alt T` | show the inner voice |
| `Alt M`, `Alt C` | mute, captions (in a conversation) |

</details>

## Project

| | |
| --- | --- |
| [`src/`](src/) | the engine: `boot`, `monad`, `agent`, `context`, `screen`, `server`, `world`, `voice`, `page/`, `bin/`, `seed/` |
| [`checks/`](checks/) | the floor a new version must pass to take over |
| [`docs/`](docs/architecture.md) | architecture |

`npm test` runs the suite on pi's scripted model; it needs Playwright and
Chromium. Monad itself improves in rounds of real runs, judged screens and
small changes that must keep the code lean ([`experiments/`](experiments/)).

Built on [pi](https://github.com/earendil-works/pi) by Mario Zechner. Shaped by
Microsoft's [FreeHand](https://github.com/microsoft/FreeHand). Drawn with
[Basecoat](https://basecoatui.com), [Geist](https://vercel.com/font),
[Lucide](https://lucide.dev), [Idiomorph](https://github.com/bigskysoftware/idiomorph)
and [modern-screenshot](https://github.com/qq15725/modern-screenshot).

Early, and moving fast. Issues and ideas are welcome; see
[CONTRIBUTING.md](CONTRIBUTING.md). [MIT](LICENSE).
