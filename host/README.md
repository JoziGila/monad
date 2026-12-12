# host

The Node process that runs Monad. It embeds pi, owns the log and the world's
git repo, watches `screen/`, and talks to the page over one WebSocket. See
[docs/architecture.md](../docs/architecture.md).

`voice.js` is the conversation: a copy of Monad that stays awake, its tools, and what is told when.
`sound.js` runs `ears.js` and `mouth.js` in a process of their own. The ears can be swapped whole.
