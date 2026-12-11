# page

The browser runtime. A fixed-viewport stage morphs each new view in place,
binds live data, animates change, opens cards in place, and turns
`data-action` interactions into events. Scripts on the screen get `window.monad`
(`send`, `on`, `data`, `state`). See [docs/architecture.md](../docs/architecture.md).

`voice.js` is the optional voice: GPT-Live talks with the person over WebRTC and hands
their words to Monad as a `say`, then tells them what landed. Nothing runs until the mic is pressed.
