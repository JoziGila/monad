# Architecture

Monad is three small parts around a stock pi agent. The agent has one verb of its own,
`present`. Text is thought; present is speech.

## Parts

1. **Host** (`host/`). One Node process.
   - `monad.js` is the CLI and wires everything together.
   - `agent.js` embeds the pi SDK with the world folder as `cwd`, plus one small extension:
     - **present.** `screen/view.html` is the agent's private draft. `present` shows it to the person whole, waits for their browser to report how it rendered, and returns what they now see: a picture of their screen, drawn by their own page from what it shows at that moment, plus anything cut off or broken, and a note when it shows figures with no web or mcp lookup that turn. Each present is a git commit, a log line and a pi custom entry, so the history, scrubbing and pi's tree all line up. It can also ask to be woken later (a countdown, a recheck, a promised nudge), and that survives restarts.
     - **Thought.** Plain text is the agent's inner voice. It stays in its context and goes to the log, and never reaches the screen. Nothing is forced or blocked. If a turn ends without a present, the agent is nudged once ("Nothing reached them this turn; your words are private…").
     - **Run setup.** Every run starts with the stage size and theme, the time, `mind.md` (with its age), the recent story, and the pieces listed as pi skills from `ui/` and `screen/local/`.
     - **Context.** Old drafts of the screen and all but the latest picture shrink to stubs, and only the last few exchanges stay verbatim. Compaction keeps `mind.md` and the recent story instead of a model-written summary.
   - `connect.js` is the in-page sign-in. It drives pi's own `ModelRuntime.login`, so OAuth device codes, paste-back URLs and API keys all render as screens.
   - `claude-code.js` signs in to a Claude plan through Claude Code's own `auth login`, for pi-claude-bridge.
   - `screen.js` holds what the person sees (the last presented version plus live data) and fans it out to pages.
   - `world.js` copies the template, keeps the log and runs git. Monad's own pieces (`ui/` except the theme: base styles, components, skills) are never copied; the server serves them from the app, so a fix reaches every world on restart. A world overrides one by keeping its own copy at the same path, or a component in `screen/local/`. The few files a world does own a copy of (prompt, theme, `bin/`) are brought up to date on start, but only while nobody has changed them.
   - The person's page is the one they touched last; its render reports count, and it draws the picture `present` returns ([modern-screenshot](https://github.com/qq15725/modern-screenshot), MIT), so a random or timed script can't show the agent anything else.
   - `server.js` serves the page, the world's `ui/` and `screen/`, the fonts and the vendor files over HTTP and a single WebSocket.
2. **Page** (`page/`). A fixed stage with `overflow: hidden`, plus a dock (orb, caption, composer).
   - `monad.js` morphs each presented view with Idiomorph, so focus, values and scroll survive.
   - Each present lands as one view transition scoped to the stage: elements with an id move and
     resize into place, new ones fade in, removed ones fade out. The dock stays live.
   - It marks what changed and tweens `data-bind` numbers.
   - It runs the agent's scripts.
   - It reports overflow and errors back to the host.
   - It follows the system's light or dark mode.
   - `Alt T` shows the agent's inner voice faintly at the edge. It is off by default.
3. **World** (`world/`). The agent's folder and its git repo. See the README for its layout.

## The loop

1. You type. The host logs it and prompts the agent (or steers it, if it is mid-turn).
2. The agent thinks, reads, runs things and drafts `screen/view.html`. You see the orb working; nothing on the stage moves yet.
3. It calls `present`. Your page morphs to the new version, reports how it rendered, and the agent gets back a picture of what you see plus any problems.
4. If it isn't right, the agent edits and presents again. When it stops calling tools, the turn is over.
5. You tap something with `data-action`, submit a form, or a script calls `monad.send()`. The host logs a `ui_event` and wakes the agent. With `data-deliver="later"`, the event waits for your next message instead.

`screen/data.json` is live, not drafted. Values change on screen as soon as the file does, so a background script can keep numbers moving between turns.

## Depth without a round trip

Any element with `data-zoom`, or with a `.detail` child, opens in place as a
larger card when tapped. The agent is not called. The page tells it quietly
(`zoom`, delivered later), and the composer offers "Ask about this", so a
question you type there is about that card.

## Time

Every presented screen is a commit. `Alt ←` and `Alt →` scrub through them, and
the page dims while it shows a past screen. `Esc` returns to the live one.
`bin/screen history` lists the versions for the agent.

## Context

pi's session file holds the full history; `log/session.jsonl` links to it. The
model only sees the last few exchanges, plus `mind.md`, which the agent keeps up
to date itself. So long sessions stay cheap, and the agent's picture of you is a
file you can read and edit.

## Why not force tool calls

Providers can require a tool call on every step (`tool_choice: required`), and
an earlier version did, with a `done` tool to end the turn. It was dropped:
Anthropic refuses forced tool use while extended thinking is on, and a `done`
call costs an extra round trip every turn. With `present` as the only path to
the person, stray text is harmless. It becomes thought.

## Changing windows

A screen fits any size by itself, so resizing costs no turn. The stage is a CSS
size container: Tailwind's `@container` variants and `cq` units follow it, type
is fluid (`clamp` on `cqmin`), and on a phone-sized stage plain grids fall into
one column and rows wrap. The prompt says once, as a fact, that the screen can
be any size and can change mid-conversation.

The page reports its size and theme, and `present` tells the agent what kind of
screen it landed on (phone, tablet or desktop, with the stage size). The idle
agent is woken only when the kind changes, after the window settles, and is
told the screen has already reflowed, so it recomposes only if that kind of
screen deserves a different layout.

## Stack

| Part | Choice |
| --- | --- |
| Agent | pi coding agent SDK 1.9: tools `read`, `bash`, `edit`, `write`, `present` |
| Models | anything pi supports; sign-in on the page via pi's providers, Claude plans via pi-claude-bridge |
| Look | shadcn/ui as plain HTML ([Basecoat](https://basecoatui.com), MIT), `@tailwindcss/browser`, Geist, [Lucide](https://lucide.dev) icons (ISC) as `<m-icon>` |
| Morph | Idiomorph inside a stage-scoped view transition |
| Components | optional vanilla custom elements as pi skills, autoloaded from `ui/components/` or `screen/local/` |
| Versions | git in the world folder, one commit per present |
| Seeing | the person's own page pictures itself (modern-screenshot) |
| Tests | pi's scripted faux model plus Playwright, `npm test` |
