<div align="center">

<h1>Monad</h1>

<p><strong>An AI agent with no chat.</strong><br>
You talk. It keeps one living screen.</p>

<p>
<a href="https://jozigila.github.io/monad/">Website</a> ·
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

**Text is thought. `present` is speech.** The agent drafts `screen/view.html`
with ordinary file edits and calls `present` to show it. The screen streams
onto your page as the model writes and morphs in place, never flashing. The
tool hands back a picture of what you now see, so the agent can look and
refine. Plain text never reaches you (`Alt T` shows it, faintly).

**The world is the repo.** Monad's code and the agent's life sit side by side,
as files it already knows how to read, edit, grep and commit.

```
monad/
  AGENTS.md        the prompt
  host/ page/ ui/  Monad's own code, the agent's to improve
  bin/             the agent's commands: web, screen, promote, and what it adds
  checks/          the floor every new version must pass
  mind.md          working memory              ┐
  screen/          the screen and its data     │  on this machine only,
  log/             the append-only story       │  never committed
  .monad/          sessions, screen history    ┘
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
  changes and forms reach the agent as events. `data-bind` shows live values
  from `data.json` with no model turn. Cards open in place for detail.
- **Remember, cheaply.** Only the last few exchanges stay in context; what
  matters lives in `mind.md`, which the agent keeps for itself. The system
  prompt is static and the window moves in steps, so the prompt cache holds
  across a conversation.
- **Rewind.** Every screen is a commit. `Alt ←` and `Alt →` scrub through them.
- **Reach the world.** `bin/web` searches, reads many pages at once and browses
  in Chromium. MCP servers connect through pi, and the agent calls their tools
  from short scripts, so a large server costs almost no context.
- **Talk.** Press the mic in the dock and speak. OpenAI's GPT-Live answers you
  at once and hands real work to Monad, then tells you in a sentence what landed
  on the screen. Say "stop" to stop it.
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

**Voice** uses OpenAI's [GPT-Live](https://developers.openai.com/api/docs/guides/live)
(`gpt-live-1.1`) and needs an API key with billing, since no subscription covers
realtime voice. Monad itself keeps your sign-in:

```sh
echo "OPENAI_API_KEY=sk-..." >> ~/.monad/keys/env
```

The key stays in the host; the page only trades its WebRTC offer for an answer
at `/api/voice`. GPT-Live bills by the minute while the mic is on, and the page
closes the conversation after three quiet minutes. `MONAD_VOICE` picks a voice
instead of `vesper` (such as `meridian` or `stone`), `MONAD_VOICE_MODEL` another model.

The voice answers what it knows. For the rest Monad spawns a copy of itself: same
prompt, same mind, no screen (up to three at once). It looks things up beside the
one building, its answer is spoken with the page offered, and it's gone. Ask for a page while another is being built and it asks whether to
replace that one or add yours next to it as a card.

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

`MONAD_KEYS` moves the keys folder. `MONAD_CONTEXT=fold` tries an
experimental context that carries the screen as state instead of a window of
exchanges. `MONAD_SLEEP=1` tries sleep: once you've been away a while
(`MONAD_SLEEP_AFTER` minutes, default 20) after a few exchanges, Monad takes a quiet
turn of its own to look back over the log and distill it into tools (`bin/`), skills
(`skills/`), pieces (`screen/local/`), its own source (through promote) and `mind.md`.
Nothing is shown; if you speak, you come first.

| Key | |
| --- | --- |
| any letter | start talking |
| `Enter` | send |
| `Esc` | stop the agent, close a card, or return from the past |
| `Alt ←` `Alt →` | scrub through every screen |
| `Alt T` | show the inner voice |

</details>

## Project

| | |
| --- | --- |
| [`host/`](host/) | the Node process: embeds pi, keeps the log, serves the page, hands over |
| [`page/`](page/) | the browser runtime: stream, morph, bind, fit, emit |
| [`ui/`](ui/) | the styles, components and shadcn reference the agent builds with |
| [`checks/`](checks/) | the floor a new version must pass to take over |
| [`seed/`](seed/) | the first screen and an empty mind for a new world |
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
