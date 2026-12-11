# host

The Node process that runs Monad. It embeds pi, owns the log and the world's
git repo, watches `screen/`, and talks to the page over one WebSocket. See
[docs/architecture.md](../docs/architecture.md).

`voice.js` trades the page's WebRTC offer for a GPT-Live session at `/api/voice`, with the
OpenAI key from `~/.monad/keys/env`; the key and the session settings never reach the page.
