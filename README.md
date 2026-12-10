# Monad

**A chatless agent.** You talk. It keeps a living screen.

Monad replaces the chat transcript with two things: a chatbox for you, and a
fixed-viewport canvas the agent owns. Its words are private thought; its screen
is how it talks. It drafts the screen as a file and presents it when it's ready,
and each present hands back a picture of what you now see, so it can look and
refine. When you tap something
on that screen, the tap flows back to the agent as an event.

Think of a great chief of staff keeping a briefing wall: always current, always
a step ahead, never cluttered.

> Status: early, but it runs. See [docs/architecture.md](docs/architecture.md)
> for how it fits together.

## Try it

```sh
git clone https://github.com/JoziGila/monad && cd monad
npm install
npx playwright install chromium   # optional: lets the agent screenshot its own screen
npm start                         # opens http://127.0.0.1:4747
```

The first screen asks you to choose a mind: sign in with Google AI Ultra
(Gemini), Claude Pro or Max, ChatGPT, or paste an API key. Sign-in happens on
the page; there is no terminal setup. Claude plans run through Claude Code via
[pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge) (an optional
dependency, installed by default), so they use your plan rather than extra usage.
Skip it with `npm install --omit=optional`. Type
`/connect` at any time to switch, or `/model provider/id` to pick a model.

| Flag | |
| --- | --- |
| `--dir <path>` | the world folder (default `~/.monad/world`) |
| `--port <n>` | default 4747 |
| `--model provider/id` | or `MONAD_MODEL` |
| `--thinking level` | how hard the model thinks per step: off, minimal, low (default), medium, high |
| `--extension <path>` | load a pi extension, repeatable (e.g. pi-claude-bridge) |
| `--no-open` | don't open a browser |

**The web.** The agent reaches the internet from its shell through `bin/web`.
Reading and browsing pages need nothing; search needs one key:
`TAVILY_API_KEY` (1,000 free searches a month), `BRAVE_API_KEY` or
`EXA_API_KEY`, in the environment or as a `KEY=value` line in the world's
`.monad/env` (never committed; the agent can save one you give it).

`monad login <provider>` runs pi's sign-in in the terminal, if you prefer.

Monad follows your system's light or dark mode.

**Keys.** Type anywhere to talk. `Alt T` shows the agent's inner voice, faintly. `Enter` sends, `Esc` stops the agent or closes
a zoomed card. `Alt ←` / `Alt →` scrub through every screen the agent has made.

## The idea in one paragraph

Monad runs a stock [pi](https://github.com/badlogic/pi-mono) agent inside a
single folder. The agent drafts `screen/view.html` with ordinary file tools, and
one tool of its own, `present`, shows it. The page morphs to the new version
without ever blanking, and the agent gets back a picture of what you see.
Prebuilt UI pieces are plain web components the agent can use, fork or ignore.
Interactions come back as typed events through a few HTML attributes.

**Every screen is a commit.** The world folder is a git repo, and each present
is a commit, so any past screen can be scrubbed back to, diffed or branched.

## The agent's world

Everything the agent knows and does lives in one folder:

```
world/
  AGENTS.md          the agent's system prompt (edit it, it's yours)
  mind.md            the agent's working memory, kept by the agent
  screen/
    view.html        what you see (the agent edits this)
    data.json        live values, bound with data-bind="/path"
    local/           components the agent wrote for this world
  log/
    thread.jsonl     append-only story: your words, taps, screen versions
    session.jsonl    link to pi's full session file
    web/             every page the agent read, whole, for grep
  ui/
    theme.css        shadcn tokens tuned for Geist
    shadcn/          SKILL.md: shadcn-in-plain-HTML markup reference
    components/      optional pieces as pi skills: m-chart/, m-stat/, m-table/, m-timeline/ ...
  bin/               on the agent's PATH, and its own to grow
    screen           patch <id> | size | history
    web              search | read (many pages at once, as text) | browse (Chromium)
```

The screen speaks shadcn/ui in plain HTML ([Basecoat](https://basecoatui.com)
classes, live Tailwind, Geist type, Lucide icons), so it looks like a Vercel product by
default. Prebuilt pieces are optional pi skills: the agent sees a one-line list
and reads one only when it wants it, and it can write any HTML, CSS or script it
likes. Only the last few exchanges stay in the model's context; what matters
long-term lives in `mind.md`.

When a new Monad version changes the prompt or the pieces, your world picks up
the change on the next start, except for any file you or the agent edited.

## Principles

- **Files, not APIs.** Models are best at editing files, so the screen is a file.
- **One voice, one way back.** Only `screen/` reaches you; only UI events reach the agent.
- **Dumb runtime, smart agent.** The page morphs, animates, binds and emits. It never decides what to show.
- **Never flash.** Every change morphs in place, so focus, scroll and state survive.
- **Calm by default.** At most four focal groups, one accent, nothing that isn't about now.
- **Alive, with meaning.** Every motion says something: listening, working, changed, settled.

## Repository layout

| Path | What it is |
| --- | --- |
| [`host/`](host/) | Node process: embeds pi, owns the log, watches `screen/`, serves the page |
| [`page/`](page/) | The browser runtime: morph, bind, animate, emit events |
| [`world/`](world/) | The template folder each agent lives in |
| [`docs/`](docs/) | Architecture and design notes |

## Contributing

It is early and the shape is still moving, so issues and discussion are the best
way in right now. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
