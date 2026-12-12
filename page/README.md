# page

The browser runtime. A fixed-viewport stage morphs each new view in place,
binds live data, animates change, opens cards in place, and turns
`data-action` interactions into events. Scripts on the screen get `window.monad`
(`send`, `on`, `data`, `state`). See [docs/architecture.md](../docs/architecture.md).

`voice.js` is the microphone, the speakers and the composer's voice bar. It decides nothing, and
nothing runs until the mic is pressed.
