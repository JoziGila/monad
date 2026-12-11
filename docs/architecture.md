# Architecture

Monad is two cleanly separated halves around a stock `pi` agent:

- **`src/` + `checks/`** — the engine (repo `.git`, self-updated via `promote`).
- **`world/`** — the living space (gitignored, its own plain `.git` repo): `ui/`, `mind.md`, `bin/`, `log/`.

Text is private thought. `present` is speech.

## Engine (`src/`)

- **`boot.js`** — runs the `live` tag inside `.monad/gen/<sha>`, verifies promoted commits with the running version's `checks/`, hands over on exit code `75`, promotes `live` after 5 quiet minutes (pruning older generations), and rolls back on crash with a one-shot note in `world/.state/last-crash.json`.
- **`monad.js`** — CLI and runtime wiring: opens `world/`, starts `screen`, `agent`, `auth`, HTTP/WS `server`, and a native `fs.watch` on `world/ui/`.
- **`agent.js`** — embeds the `pi` SDK with `cwd = world/`, adds one custom tool `present({ file?, html?, at?, wake_in_minutes?, why? })`, appends `[meter]` (including `% cached` when reported), handles scheduled `wake` timers, and nudges once if a turn ends without presenting or leaves a screen cut off.
- **`context.js`** — rebuilds context from state every turn: the byte-stable prompt, one state note (`mind.md`, the active page's source, every ask and tap with the version it led to), then this turn, appended and never edited. Earlier turns stay in pi's session file. Only the prompt is cached across turns, so `agent.js` sets Claude Code's prompt cache to 5 minutes (`CLAUDE_CODE_PROMPT_CACHE_TTL`).
- **`screen.js`** — tracks the active page in `world/ui/`, streams partial `present` HTML at 30ms ticks, and completes each `present` in **one** WebSocket round-trip (`view` → `render` with DOM checks and screenshot).
- **`server.js`** — localhost-only HTTP/WS server with `Host` + `Origin` checks, serving `/page/*`, `/ui/*`, `/components/*`, `/icons/*.svg`, `/vendor/*`, `/fonts/*`, and one API route (`/api/promote`).
- **`world.js`** — initializes `world/` from `src/seed/` on first boot and versions `ui/`, `mind.md`, and `bin/` with plain git (`world/.git`). Screen history (`Alt ←/→`) and restart restore read directly from `git log`.
- **`auth.js`** — in-page OAuth, API-key, and Claude Code sign-in reusing the same screen overlay + `data-action="monad.*"` protocol.
- **`page/`** — zero-bundler browser runtime: `monad.js` (WS, Idiomorph + `keepLive`, `whole()` streaming, events, `monad` SDK), `zoom.js` (local `#zoom` depth), `report.js` (viewport, overflow, DOM control checks, `modern-screenshot`), and default `theme.css` / `base.css` / `monad.css`.

## Living World (`world/`)

- **`ui/`** — the agent's single UI folder: HTML fragments (`home.html`, `flights.html`, …), JSON data files, optional `theme.css`, and web components in `ui/components/`. Pages read their own data via `fetch('/ui/...')` and listen for live file changes via `monad.on("change", path => ...)`.
- **`mind.md`** — concise agent-maintained working memory.
- **`bin/`** — reusable scripts written by the agent (ahead of `src/bin/` on `PATH`).
- **`log/`** — `session.jsonl` (symlink to `pi`'s transcript) and `web/` (cached page reads from `bin/web`).

## Stack

| Part | Choice |
| --- | --- |
| Agent | `pi` coding agent SDK 1.9 (`read`, `bash`, `edit`, `write`, `codemode`, `present`) |
| Look | Basecoat (shadcn/ui in plain HTML), `@tailwindcss/browser`, Geist, Lucide (`<m-icon>`) |
| Morph | Idiomorph with WAAPI entrances, FLIP glides, and `keepLive` DOM preservation |
| State & Versions | `world/.git` (screens & mind) · repo `.git` + `live` tag (engine) |
| Seeing | Active browser tab screenshots itself (`modern-screenshot`) |
| Tests | `pi` scripted faux model + Playwright (`npm test`) |
