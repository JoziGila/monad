# Monad

**A chatless agent.** You talk. It keeps a living screen.

Monad replaces the chat transcript with two things: a chatbox for you, and a
fixed-viewport canvas the agent owns. The agent never answers in prose. Its only
voice is the screen, which it edits like any other file. When you tap something
on that screen, the tap flows back to the agent as an event.

Think of a great chief of staff keeping a briefing wall: always current, always
a step ahead, never cluttered.

> Status: early. The design is settled; the code is being written. See
> [docs/architecture.md](docs/architecture.md) for the plan.

## The idea in one paragraph

Monad runs a stock [pi](https://github.com/badlogic/pi-mono) agent inside a
single folder. The agent edits `screen/view.html` with ordinary file tools; the
host morphs each change into a live page without ever blanking it, and records
every version. Prebuilt UI pieces are plain web components in a folder the agent
can search, import or fork. Interactions come back as typed events through a few
HTML attributes. No new agent tools, and one rule:

**The screen is a pure function of the log.** Replay the log to any point and
you get that exact screen back, so undo, scrubbing, branching and debugging come
for free.

## The agent's world

Everything the agent knows and does lives in one folder:

```
world/
  screen/
    view.html        what you see (the agent edits this)
    data.json        live values, bound with data-bind="/path"
    local/           components the agent wrote for this world
  log/
    thread.jsonl     append-only: your words, taps, screen versions (host-written)
  ui/
    components/      prebuilt pieces: <m-card>, <m-stat>, <m-chart>, <m-table> ...
  notes/             the agent's own memory
  bin/
    screen           tiny helper: screen shot, screen patch <id>
```

The agent reads the log with `tail` and `grep`, edits the screen with file
writes, and checks its own work with `screen shot`.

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
