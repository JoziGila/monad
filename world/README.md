# world

The template folder an agent lives in. The host copies it to start a new world.

- `screen/view.html` is what the person sees. Edit it to speak.
- `screen/data.json` holds live values for `data-bind="/path"`.
- `log/thread.jsonl` is append-only and written only by the host.
- `ui/components/` holds prebuilt pieces, one file and one README each.
- `notes/` is the agent's own memory.
- `bin/screen` is the screen helper.
