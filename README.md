<div align="center">

# Monad

**An agent without a chat. You talk; it keeps a living screen.**

[Quick start](#quick-start) · [How it works](#how-it-works) · [Principles](#principles) · [Configuration](#configuration) · [Architecture](docs/architecture.md)

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/interactive-plan.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/interactive-plan-light.png">
  <img alt="A Monad screen: a dinner shopping list for eight guests, split by shop, with dietary flags and a button for the next step." src="docs/screenshots/interactive-plan-light.png">
</picture>

<br>

## Why

Chat makes an agent narrate. Every answer is a new wall of text, and the thing you
actually wanted (the plan, the numbers, the next step) scrolls away.

Monad gives the agent one screen instead. It decides what belongs there, keeps it
current, and changes it in place as the work moves. Its words are private thought;
the screen is how it speaks. Think of a chief of staff keeping a briefing wall:
always current, never cluttered.

<table>
  <tr>
    <td width="72%"><img alt="A researched answer: ramen spots in Tirana, each with what reviewers said, a pick, and the sources." src="docs/screenshots/research-answer.png"></td>
    <td width="28%"><img alt="The same agent on a phone: a three-day workout plan with tabs for each day." src="docs/screenshots/phone.png"></td>
  </tr>
  <tr>
    <td>A researched answer, with its sources, after a web search.</td>
    <td>On a phone. Layouts are fluid, so resizing never costs a turn.</td>
  </tr>
</table>

## Quick start

Monad needs Node 22 or later and git.

```sh
git clone https://github.com/JoziGila/monad && cd monad
npm install
npm start
```

A browser opens at `http://127.0.0.1:4747`. Choose a mind and sign in on the
page: there is no terminal setup. Then say something.

The agent sees each screen it presents as a picture your own page draws of itself, so what it
sees is what you see. For its web browsing (`bin/web browse`), install Chromium once:
`npx playwright install chromium`.

> [!WARNING]
> The agent runs a real shell on your machine, as you, starting in its world
> folder. There is no sandbox yet. Run it where you would run a coding agent.

## How it works

Monad runs a stock [pi](https://github.com/earendil-works/pi) agent inside one
folder. Everything the agent knows and does is a file in it.

```
~/.monad/world/
  AGENTS.md        the prompt, a plain file you can read and edit
  mind.md          working memory, kept by the agent itself
  screen/
    view.html      the draft of what you see
    data.json      live values, bound into the page
    local/         components the agent wrote for this world
  bin/             the agent's own commands, on its PATH: screen, web, and whatever it adds
  log/             the append-only story: your words, taps, thoughts, every version
```

**Text is thought, `present` is speech.** The agent has pi's read, write, edit
and bash, and one tool of its own. It drafts `screen/view.html` with ordinary
file edits, then calls `present`. Your page morphs to the new version without
blanking, streaming in as the model writes it, and the tool returns a picture of
what you now see, at your window size and theme, with anything clipped or broken.
If it looks wrong, the agent fixes it and presents again. Plain text never
reaches you; `Alt T` shows it faintly if you're curious.

**Every screen is a commit.** The world is a git repo and each present is a
commit, so `Alt ←` and `Alt →` scrub through every screen the agent has made.

**The screen talks back.** A few HTML attributes turn the page into an interface:

```html
<button class="btn" data-action="hold" data-hotel="memmo">Hold it</button>
<span data-bind="/trip/total" data-format="currency:EUR"></span>
```

A tap, a change or a submitted form reaches the agent as a typed event.
`data-bind` values update the moment `data.json` changes, with no model turn, so
a background script can keep numbers moving. Scripts on the screen get
`monad.send()` for anything else. Cards open in place to show detail, and the
agent only hears about it quietly.

**It knows its own clock and bill.** After every step, one line is appended to
the last tool result:

```
[meter] 41s into this turn, step 4, context 18.2k of 200k tokens, $0.12 so far
```

No rule comes with it. The model sees the cost of working serially and stops
doing it.

**Memory is a file.** Only the last few exchanges stay in the model's context.
What matters long term lives in `mind.md`, which the agent rewrites as it learns
about you. The full log stays on disk for `grep`.

## Principles

- **Files, not APIs.** Models are best at files, grep and git, so the screen,
  the memory and the history are all files.
- **Few tools, freedom first.** A shell and one verb. Following Microsoft's
  FreeHand, the prompt describes the world rather than listing rules, and the
  tools the agent writes in `bin/` persist, so it gets faster over time.
- **One voice, one way back.** Only the screen reaches you; only your words and
  the screen's events reach the agent.
- **The medium does the work.** Fluid grids, container queries and clamped type
  make every screen responsive. Resizing never costs a turn.
- **Never flash.** Changes morph in place, so focus, scroll and state survive.
  Stillness is the premium: what didn't change doesn't move.
- **Premium by default.** The screen speaks shadcn/ui in plain HTML through
  [Basecoat](https://basecoatui.com), with Tailwind, Geist type and
  [Lucide](https://lucide.dev) icons. Charts, stats, tables and timelines ship
  as optional components the agent can use, fork or ignore.

## Configuration

**Models.** The first screen offers Google AI Ultra (Gemini), Claude Pro or Max,
ChatGPT, or an API key for any provider pi supports. Claude plans run through
Claude Code via [pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge),
an optional dependency installed by default, so they use your plan. Skip it with
`npm install --omit=optional`. Type `/connect` to switch at any time, or
`/model provider/id` to pick a model. `monad login <provider>` signs in from the
terminal if you prefer.

**The web.** The agent reaches the internet from its shell with `bin/web`
(`search`, `read`, `browse`). Reading pages needs nothing. Search needs one key:
`TAVILY_API_KEY` (1,000 free searches a month), `BRAVE_API_KEY` or `EXA_API_KEY`,
in your environment or as a line in the world's `.monad/env`, which is never
committed:

```sh
echo "TAVILY_API_KEY=tvly-..." >> ~/.monad/world/.monad/env
```

**MCP servers.** The agent calls MCP servers from its shell with `bin/mcp`, and
each server appears to it as a skill with its notes and tools. List them in the
world's `.monad/mcp.json` in the usual shape; `${VAR}` is filled from the
environment, so tokens stay in `.monad/env`:

```json
{ "mcpServers": {
  "bioloupe": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ${BIOLOUPE_TOKEN}" } },
  "files": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] }
} }
```

**Flags.**

| Flag | Default | |
| --- | --- | --- |
| `--dir <path>` | `~/.monad/world` | the world folder (`MONAD_WORLD`) |
| `--port <n>` | `4747` | (`MONAD_PORT`) |
| `--model provider/id` | your sign-in | (`MONAD_MODEL`) |
| `--thinking <level>` | `low` | off, minimal, low, medium, high (`MONAD_THINKING`) |
| `--extension <path>` | | load a pi extension, repeatable |
| `--no-open` | | don't open a browser |

**Keys.** Type anywhere to talk. `Enter` sends. `Esc` stops the agent, closes a
card or returns from the past. `Alt ←` `Alt →` scrub history. `Alt T` shows the
inner voice. Monad follows your system's light or dark mode.

## Repository

| Path | |
| --- | --- |
| [`host/`](host/) | the Node process: embeds pi, keeps the log, watches the screen, serves the page |
| [`page/`](page/) | the browser runtime: morph, stream, bind, animate, emit events |
| [`world/`](world/) | the template every world starts from: prompt, theme, components, `bin/` |
| [`docs/`](docs/architecture.md) | architecture notes |

`npm test` runs the suite against a scripted model (Playwright and Chromium required).

## Credits

Monad stands on [pi](https://github.com/earendil-works/pi) by Mario Zechner, the
agent and sign-in underneath everything. Its shape owes a lot to Microsoft's
[FreeHand](https://github.com/microsoft/FreeHand): a shell, its own memory and a
meter. The screen is built with [Basecoat](https://basecoatui.com),
[Geist](https://vercel.com/font), [Lucide](https://lucide.dev) and
[Idiomorph](https://github.com/bigskysoftware/idiomorph).

## Contributing

It's early and the shape still moves, so issues and discussion are the best way
in. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
