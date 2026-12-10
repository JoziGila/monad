# Architecture

Monad is three small parts around a stock pi agent. No new agent tools: the
agent speaks by editing files, and the host turns those edits into a living page.

## Parts

1. **Host** (`host/`). One Node process.
   - `monad.js` is the CLI and wires everything together.
   - `agent.js` embeds the pi SDK with the world folder as `cwd`. One small pi extension does the rest:
     - It adds the stage size, `mind.md` and the recent story to the system prompt.
     - It reports render problems after every screen write.
     - It streams a half-written `view.html` to the page.
     - It gives the agent one tool of its own, `done`, which ends a turn and can ask to be woken later (a countdown, a recheck, a promised nudge). The wake-up survives restarts.
     - It asks the provider to always call a tool, so the agent can't answer in prose. Where a provider can't do that (Anthropic while thinking), a text-only reply is sent back once instead.
     - It stubs stale copies of the screen out of context and keeps a short window of exchanges.
     - It commits the world when the agent settles.
     - It lists the pieces in `ui/` and `screen/local/` as pi skills, rescanned every run.
     - On compaction, it keeps `mind.md` and the recent story instead of asking a model for a summary.
   - `connect.js` is the in-page sign-in. It drives pi's own `ModelRuntime.login`, so OAuth device codes, paste-back URLs and API keys all render as screens.
   - `claude-code.js` signs in to a Claude plan through Claude Code's own `auth login`, for pi-claude-bridge.
   - `screen.js` holds the live view and data, and fans them out to pages.
   - `world.js` copies the template, keeps the log and runs git. On start it brings the world's copy of Monad's files up to date, but only files nobody has changed.
   - `camera.js` takes headless screenshots for `bin/screen shot`, at the person's window size and light or dark mode.
   - `server.js` serves the page, the world's `ui/` and `screen/`, the fonts and the vendor files over HTTP and a single WebSocket.
2. **Page** (`page/`). A fixed stage with `overflow: hidden`, plus a dock (orb, caption, composer).
   - `monad.js` morphs each new view with Idiomorph, so focus, values and scroll survive.
   - It glides moved elements (FLIP), fades new ones in and ghosts removed ones out.
   - It marks what changed and tweens `data-bind` numbers.
   - It runs the agent's scripts.
   - It reports overflow and errors back to the host.
3. **World** (`world/`). The agent's folder and its git repo. See the README for its layout.

## The loop

1. You type. The host logs it and prompts the agent (or steers it, if it is mid-turn).
2. The agent writes or edits `screen/view.html` and `screen/data.json`. A watcher (chokidar) pushes every change to the page, whoever made it, including bash.
3. The page morphs and reports problems such as overflow, missing components and script errors. The host appends them to the tool result, so the agent fixes them in the same turn.
4. When the agent settles, the host commits the world, logs `{v, commit}`, and stores the sha in a pi custom entry.
5. You tap something with `data-action`, submit a form, or call `monad.send()` from a script. The host logs a `ui_event` and wakes the agent. With `data-deliver="later"`, the event waits for your next message instead.

## Depth without a round trip

Any element with `data-zoom`, or with a `.detail` child, opens in place as a
larger card when tapped. The agent is not called. The page tells it quietly
(`zoom`, delivered later), and the composer offers "Ask about this", so a
question you type there is about that card.

## Time

Every screen is a commit. `Alt ←` and `Alt →` scrub through them, and the page
dims while it shows a past screen. `Esc` returns to the live one.
`bin/screen history` lists the versions for the agent.

## Context

pi's session file holds the full history; `log/session.jsonl` links to it. The
model only sees the last few exchanges, plus `mind.md`, which the agent keeps up
to date itself. So long sessions stay cheap, and the agent's picture of you is a
file you can read and edit.

## Text output

Monad never shows text to the person. `before_provider_request` sets each API's
"must call a tool" option (`tool_choice: any` or `required`, Gemini's `ANY`
mode), and `done` is how a turn ends. `done` stops the run even when it is
batched with other calls, unless the screen just reported a problem. Anthropic
refuses forced tool use while extended thinking is on, and Claude Code through
the bridge doesn't expose it, so there a turn that ends in prose without
touching the screen is sent back once instead.

## Changing windows

The page reports its size and light or dark mode. If the window changes and the
finished screen no longer fits, the idle agent is told once for that size and
re-lays it out.

## Stack

| Part | Choice |
| --- | --- |
| Agent | pi coding agent SDK 1.9, tools `read`, `bash`, `edit`, `write` |
| Models | anything pi supports; sign-in on the page via pi's providers |
| Look | shadcn/ui as plain HTML ([Basecoat](https://basecoatui.com), MIT), `@tailwindcss/browser`, Geist |
| Morph | Idiomorph, FLIP glides, ghost exits |
| Components | optional vanilla custom elements, autoloaded from `ui/components/` or `screen/local/` |
| Versions | git in the world folder, one commit per turn |
| Self-check | headless Playwright behind `bin/screen shot` (optional dependency) |
| Tests | pi's scripted faux model plus Playwright, `npm test` |
