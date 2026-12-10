# world

The template folder an agent lives in. The host copies it to start a new world.

- `screen/view.html` is the agent's draft; the `present` tool shows it to the person.
- `screen/data.json` holds live values for `data-bind="/path"` (shown as soon as they change).
- `log/thread.jsonl` is append-only and written only by the host.
- `ui/theme.css` holds the tokens; it is the only part of `ui/` copied into a world.
- The rest of `ui/` is served from Monad itself, so fixes reach every world: `base.css`, optional
  prebuilt pieces in `ui/components/` (each a pi skill: `m-name/m-name.js` plus `SKILL.md`) and
  `ui/shadcn/SKILL.md`, the shadcn-in-HTML markup reference. A world overrides one by putting its
  own copy at the same path, or a component in `screen/local/`.
- `AGENTS.md` is the agent's system prompt.
- `mind.md` is the agent's working memory, shown to it at the start of every run.
- `bin/` is on the agent's PATH and is its own: `bin/screen` (screen helpers) and `bin/web` (search with a key, parallel read, Chromium) and `bin/mcp` (MCP servers listed in `.monad/mcp.json`) are starting points it can change or add to.
