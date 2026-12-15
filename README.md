<div align="center">

<h1>Monad</h1>

<p><strong>The AI agent that answers with a screen, not a chat.</strong></p>

<p>You talk. Monad builds one living screen, keeps it current,<br>
and changes it in place as the work moves.</p>

<p>
<a href="#quick-start">Quick start</a> ·
<a href="#why-a-screen">Why a screen</a> ·
<a href="#how-it-works">How it works</a> ·
<a href="#configuration">Configuration</a>
</p>

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-light.png">
  <img alt="A Monad screen: riding Lisbon's Tram 28, a credited photo beside three tips, each led by an icon." src="docs/screenshots/hero-light.png">
</picture>

<br>

Chat buries every answer in a wall of text, and the thing you wanted scrolls
away. Monad gives the agent a screen instead: a table when you compare, a plan
when you organise, a live tool when you need one. Its words are a line of
caption, or its voice when you talk. The screen holds the answer.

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

Your browser opens at `127.0.0.1:4747`. Sign in with the plan you already pay
for (Claude Pro or Max, ChatGPT, Google AI Ultra) or any API key, and say
something.

> [!WARNING]
> The agent runs a real shell on your machine, as you, and can edit its own
> code. There is no sandbox yet. Treat it like any coding agent.

## Why a screen

- **One surface it keeps.** Not a new answer per message: your work and
  anything still running stay on screen, each request shifts it, and
  everything you asked before stays in force.
- **It never shows you a broken screen.** Each one is laid out unseen at your
  window size first. If anything would be cut off, you never see it; the agent
  hears what to fix.
- **It sees what you see.** After every screen it gets a picture of it, drawn
  in Monad's own headless page at your size, in your theme.
- **The screen works on its own.** Sorting, sliders, details, countdowns
  and live data happen in the page at once; a tap reaches the agent only
  when it needs new data or judgment.
- **Nothing is lost.** Every screen is a commit. `Alt ←` and `Alt →` scrub
  back through a conversation's screens, and the sessions drawer (`⌘ \`)
  starts a new conversation or returns to an earlier one, its screen and all.
- **It reaches the world.** Web search, page reading and a real browser. MCP
  servers too, called from short scripts, so a large server costs almost no
  context.
- **It looks the part.** shadcn/ui through Basecoat, live Tailwind, Geist and
  Lucide, in light and dark.

## How it works

Monad is a stock [pi](https://github.com/earendil-works/pi) agent with one
tool of its own: `present`, which shows a page. HTML streams onto your screen
as the model writes it and morphs in place, never flashing. Its plain text is
its voice: a caption above the box while you type, spoken while you talk.

**One mind, many hands.** The main agent talks with you and keeps the screen;
longer work goes to helpers it starts from its shell (`pi --bg <name> -p …`),
several at once, on cheaper models where they fit. A helper at work leaves its
steps, a few words each, in `.state/helpers/<name>.steps`. Each builds a page or one
part of it, checks it with `proof` (fit at your screen size, and a picture it
looks at), and drops a note in `inbox/` when it is ready. A file there wakes
the main agent, which puts the ready page or part on screen. `office` makes
Excel, PowerPoint and Word files with the open
[GridCraft](https://github.com/storytold/gridcraft),
[DeckCraft](https://github.com/storytold/deckcraft) and
[WordCraft](https://github.com/storytold/wordcraft) engines (in the Docker image).

**A shell and a meter.** After Microsoft's
[FreeHand](https://github.com/microsoft/FreeHand): few tools, a prompt that
describes a world instead of listing rules, and one line after every step.

```
[meter] 41s into this turn, step 4, context 18.2k of 200k tokens (91% cached), wrote 1.2k, $0.12 so far
```

No rule comes with it. The agent sees its own clock and bill and works
accordingly. Scripts it saves in `bin/` stay, so it gets faster over time.

**It grows its world; its engine changes by pull request.** The agent changes
its world freely: tools, pieces, pages, notes. Its engine (`src/`) runs as it
is. To change it, the agent clones this repo, makes the change, runs the tests
and opens a pull request; it goes live when a person merges it.

```
monad/
  src/             the engine; src/prompt.md is the agent's prompt
  checks/          the floor every engine change must pass (CI runs it)
  world/           the agent's world, its own git repo
    ui/            pages, data and components
    bin/           scripts the agent writes
    inbox/         a file dropped here wakes the agent (a subagent's "ready")
    mind/          what the agent knows and how things are done, as markdown pages
    files/         the person's things: what they hand over, what it makes to keep
~/.monad/keys/     logins and secrets, outside the clone
```

## Configuration

**Models.** Claude plans run through Claude Code via
[pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge), installed
by default and patched on install to stay awake between turns (`patches/`).
Type `/connect` or `/model` to switch.

**Web search** is free and needs no key. Monad runs its own
[SearXNG](https://github.com/searxng/searxng), which asks many engines at once,
so none of them throttles an agent searching at full pace. The image has it; on
your machine, install it in a folder and point `MONAD_SEARXNG` at it (a venv in
`bin/`, the source in `src/`), or set `SEARXNG_URL` to one you run. Without it,
search falls back to DuckDuckGo's results over plain HTTP. An `EXA_API_KEY` (free
monthly credit, no card) is used instead if you add one.
Secrets live in `~/.monad/keys`, outside the clone, so nothing can commit them; Monad adds a key to a call itself, so no shell or helper ever
holds one.

```sh
mkdir -p ~/.monad/keys && echo "EXA_API_KEY=..." >> ~/.monad/keys/env   # optional
```

For the browser, install Chromium once: `npx playwright install --only-shell chromium`.

**MCP servers** go in `~/.monad/keys/pi/mcp.json`, in the usual shape. `${VAR}`
is filled from the environment, so tokens can stay in `~/.monad/keys/env`.

```json
{ "mcpServers": {
  "notes": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${NOTES_TOKEN}" } },
  "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] }
} }
```

A server that signs in with OAuth needs one login:
`PI_CODING_AGENT_DIR=~/.monad/keys/pi npx pi mcp login <server>`. Add
`"exposure": "direct"` to hand a server's tools to the agent as plain tools.

**Voice** is Monad, aloud: press the mic. The same mind that keeps the screen
hears you and speaks its answer as it writes it, with ears and a mouth that run
on this computer. A short answer comes first and the screen after; if it needs
a moment, it says "Hmm." rather than leave a silence. Any sound under it pauses
it at once: a nod or a cough and it plays on, a question of your own takes the
floor. While a helper works it tells you, in a quiet stretch, how it is going.
`Alt M` mutes, `Alt C` shows captions.

It speaks and understands English. `experiments/voice-setup.sh` puts about 1 GB
of models in `~/.monad/voice`: Parakeet TDT 0.6B v2 (NVIDIA, CC-BY-4.0) to hear, Silero VAD
(MIT), Pipecat's backchannel detector (BSD-2) and Smart Turn v3.2 (BSD-2) to take turns, and Pocket TTS
(Kyutai, CC-BY-4.0) to speak, with speaker 286 of the VCTK corpus (CC-BY-4.0).
Sound never leaves the computer; the words go to your model, like typed ones.

<details>
<summary><strong>Flags and keys</strong></summary>

<br>

| Flag | Default | |
| --- | --- | --- |
| `--host <addr>` | `127.0.0.1` | where to listen (`MONAD_HOST`) |
| `--port <n>` | `4747` | (`MONAD_PORT`) |
| `--model provider/id` | your sign-in | |
| `--thinking <level>` | `low` | off, minimal, low, medium, high |
| `--dir <path>` | `world/` | where the agent's world lives |
| `--extension <path>` | | load a pi extension, repeatable |
| `--no-open` | | don't open a browser |

`MONAD_KEYS` moves the keys folder, `MONAD_WORLD` the world.

**On the web**, see [docs/deploy.md](docs/deploy.md): `MONAD_ORIGIN`, `MONAD_OWNER`
and a login in front (Cloudflare Access, or a proxy's identity header) turn the
lock on; without a login Monad won't start.

| Key | |
| --- | --- |
| any letter | start talking |
| `Enter` | send |
| `Esc` | stop the agent, close a card, or return from the past |
| `Alt ←` `Alt →` | scrub through this session's screens |
| `⌘ \` (`Ctrl \`) | show sessions: go back to one, or start one |
| `Alt N` | start a new session |
| `Alt M`, `Alt C` | mute, captions (in a conversation) |

</details>

## Project

`npm test` runs the suite on pi's scripted model; it needs Playwright and
Chromium. Built on [pi](https://github.com/earendil-works/pi) by Mario
Zechner. Drawn with [Basecoat](https://basecoatui.com),
[Geist](https://vercel.com/font), [Lucide](https://lucide.dev),
[Idiomorph](https://github.com/bigskysoftware/idiomorph) and
[modern-screenshot](https://github.com/qq15725/modern-screenshot).

Early, and moving fast. Ideas and issues are welcome; see
[CONTRIBUTING.md](CONTRIBUTING.md). [MIT](LICENSE).
