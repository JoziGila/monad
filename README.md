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
    <td colspan="2"><img alt="A research screen: CLDN18.2 drug catalysts laid out by quarter, company-guided dates set apart from estimates, with linked sources." src="docs/screenshots/data.png"></td>
  </tr>
  <tr>
    <td colspan="2"><sub>A catalyst timeline researched live, guided dates set apart from estimates, sources linked.</sub></td>
  </tr>
  <tr>
    <td width="72%"><img alt="A dinner shopping list for eight guests, split by shop, with dietary flags and a button for the next step." src="docs/screenshots/interactive-plan.png"></td>
    <td width="28%"><img alt="On a phone: a three-day workout plan with a tab for each day." src="docs/screenshots/phone.png"></td>
  </tr>
  <tr>
    <td><sub>A plan you can tick off and step through.</sub></td>
    <td><sub>The same agent on a phone.</sub></td>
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
and say something. There is no terminal setup. The clone you just made is the
agent's world, its own code included.

> [!WARNING]
> The agent runs a real shell on your machine, as you. There is no sandbox yet.
> Treat it like any coding agent.

## How it works

Monad is a stock [pi](https://github.com/earendil-works/pi) agent living in one
folder, with one tool of its own.

**Text is thought. `present` is speech.** The agent drafts
`screen/view.html` with ordinary file edits and calls `present` to show it.
The screen streams onto your page as the model writes, morphing in place
without a flash. The tool hands back a picture of exactly what you now see, so
the agent can look and refine. Plain text never reaches you (`Alt T` reveals
it, faintly).

**Everything is a file, and the world is the repo.** Your clone holds Monad's
code and the agent's life side by side. The agent can change any of it.

```
monad/
  AGENTS.md      the prompt
  host/ page/ ui/  Monad's own code: the agent's to improve
  bin/           the agent's commands: web, screen, promote, and what it adds
  checks/        the floor every new version must pass
  boot.js        runs the version tagged live
  mind.md        working memory           ┐
  screen/        the screen and its data  │ this machine only, never
  log/           the append-only story    │ committed; every screen is
  .monad/        sessions, history        ┘ a commit in .monad/history
~/.monad/keys/   logins and secrets, outside the clone
```

**It changes itself, safely.** `npm start` runs `boot.js`, which runs the
commit tagged `live`, never the working tree. The agent edits its own code like
any file and runs `promote "why"`. The running version checks that commit with
its own `checks/` (never the candidate's), on a scripted model in a throwaway
world. If it passes, the new version takes over when the turn ends; if it
crashes in its first five minutes, the last live one comes back and the log
says why. After five quiet minutes it becomes `live`.

**A shell and a meter.** After Microsoft's FreeHand: a few tools, a prompt that
describes a world instead of listing rules, and one line after every step.

```
[meter] 41s into this turn, step 4, context 18.2k of 200k tokens, $0.12 so far
```

No rule comes with it. The agent sees its own clock and bill and works
accordingly. Scripts it writes in `bin/` stay, so it gets faster over time.

## What it can do

- **Fit before it shows.** Every screen is laid out unseen at your window size
  first. If anything would be cut off, you never see it; the agent hears what
  to fix.
- **See what you see.** The picture `present` returns is drawn by your own
  page, in your theme and at your size.
- **Be tapped.** `data-action` on any element turns a tap, a change or a form
  into an event for the agent. `data-bind` shows values from `data.json` that
  update with no model turn. Cards open in place for detail.
- **Remember.** Only the last few exchanges stay in context. What matters lives
  in `mind.md`, which the agent rewrites as it learns about you.
- **Rewind.** Each screen is a git commit. `Alt ←` and `Alt →` scrub through
  every one.
- **Reach the world.** `bin/web` searches, reads many pages at once and browses
  in Chromium. MCP servers connect through pi's own MCP support; the agent
  reaches their tools from short scripts (pi's codemode), so they cost almost no context.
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

**Secrets and logins** live in `~/.monad/keys`, outside the world, so nothing
can commit them. Web
search needs one of `TAVILY_API_KEY` (1,000 free searches a month),
`BRAVE_API_KEY` or `EXA_API_KEY`:

```sh
echo "TAVILY_API_KEY=tvly-..." >> ~/.monad/keys/env
```

For `bin/web browse`, install Chromium once: `npx playwright install chromium`.

**MCP servers** go in `~/.monad/keys/pi/mcp.json`, in the usual shape, and pi
connects them. `${VAR}` is filled from the environment, so tokens stay in
`~/.monad/keys/env`. Servers that use OAuth sign in once with
`npx pi mcp login <server>` (run with `PI_CODING_AGENT_DIR=~/.monad/keys/pi`). Add `"exposure": "direct"` to a server to give the agent its tools
as plain tools instead of through scripts.

```json
{ "mcpServers": {
  "notes": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${NOTES_TOKEN}" } },
  "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] }
} }
```

<details>
<summary><strong>Flags and keys</strong></summary>

<br>

| Flag | Default | |
| --- | --- | --- |
| `--dir <path>` | `~/.monad/world` | the world folder (`MONAD_WORLD`) |
| `--port <n>` | `4747` | (`MONAD_PORT`) |
| `--model provider/id` | your sign-in | (`MONAD_MODEL`) |
| `--thinking <level>` | `low` | off, minimal, low, medium, high (`MONAD_THINKING`) |
| `--extension <path>` | | load a pi extension, repeatable |
| `--no-open` | | don't open a browser |

`monad login <provider>` signs in from the terminal instead.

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
| [`host/`](host/) | the Node process: embeds pi, keeps the log, serves the page |
| [`page/`](page/) | the browser runtime: stream, morph, bind, fit, emit |
| [`ui/`](ui/) | styles, components and the shadcn reference the agent builds with |
| [`checks/`](checks/) | the floor a new version must pass to take over |
| [`seed/`](seed/) | the first screen and an empty mind for a new world |
| [`docs/`](docs/architecture.md) | architecture |

`npm test` runs the suite against pi's scripted model. It needs Playwright and Chromium.

Built on [pi](https://github.com/earendil-works/pi) by Mario Zechner. Shaped by
Microsoft's [FreeHand](https://github.com/microsoft/FreeHand). Drawn with
[Basecoat](https://basecoatui.com), [Geist](https://vercel.com/font),
[Lucide](https://lucide.dev), [Idiomorph](https://github.com/bigskysoftware/idiomorph)
and [modern-screenshot](https://github.com/qq15725/modern-screenshot).

Early, and moving fast. Issues and ideas are welcome; see
[CONTRIBUTING.md](CONTRIBUTING.md). [MIT](LICENSE).
