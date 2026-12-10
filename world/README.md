# world

The template folder an agent lives in. The host copies it to start a new world.

- `screen/view.html` is what the person sees. Edit it to speak.
- `screen/data.json` holds live values for `data-bind="/path"`.
- `log/thread.jsonl` is append-only and written only by the host.
- `ui/components/` holds optional prebuilt pieces, each a pi skill: `m-name/m-name.js` plus `SKILL.md`.
- `ui/shadcn/SKILL.md` is the shadcn-in-HTML markup reference.
- `AGENTS.md` is the agent's system prompt.
- `mind.md` is the agent's working memory, shown to it at the start of every run.
- `bin/screen` is the screen helper.
