# Architecture

> Draft. The detailed implementation plan is still being written and will land here.

## Parts

1. **Host** (`host/`). One Node process. Embeds the pi agent SDK with the
   `world/` folder as its working directory, appends every user message, tap
   and screen version to `log/thread.jsonl`, watches `screen/` for changes and
   pushes them to the page over a WebSocket.
2. **Page** (`page/`). A fixed-size stage with `overflow: hidden`. Applies each
   new view with Idiomorph inside a View Transition, tweens `data-bind` values,
   marks what changed, and reports overflow and errors back to the host.
3. **World** (`world/`). The agent's folder. See the README for its layout.

## The loop

1. You type. The host logs it and prompts (or steers) the agent.
2. The agent edits files under `screen/`. The watcher pushes the new view to the page.
3. The page morphs in place and reports render problems, which the host feeds back to the agent.
4. When the agent settles, the host commits `screen/` and logs the version.
5. You tap something with `data-action`. The page sends a `ui_event`; the host logs it and wakes the agent.

## Stack

| Part | Choice |
| --- | --- |
| Agent | pi coding agent SDK, embedded in the host, `cwd` = the world folder |
| Watcher | chokidar on `screen/` and `ui/`, so writes from any bash command count |
| Versions | git, one commit of `screen/` per turn; the agent can run `git log -p screen/` |
| Transport | one WebSocket between host and page |
| Morph | Idiomorph, wrapped in same-document View Transitions |
| Components | vanilla custom elements plus a tiny autoloader for `ui/components/` |
| Self-check | headless Playwright behind `bin/screen shot` |
| Shell | a local web page first; Tauri or Electron later |

## Tools

Start with pi's standard file tools plus `bash`. Move to `bash` alone once a
quick eval shows it holds up with the chosen model. Minimal harnesses only beat
vendor harnesses with frontier models, so that eval decides.

## Open questions

- May the agent ship its own `<script>` on the screen, or only use prebuilt pieces?
- One surface, or a stage plus a small persistent status strip?
- Should `<m-say>` speak aloud, or stay a caption?
