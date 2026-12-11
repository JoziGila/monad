---
name: m-steps
description: <m-steps> A stepper for multi-step tasks. Optional; read before using it.
---

# m-steps

Where the person is in a multi-step task. Show one step's content at a time beneath it.

```html
<m-steps current="2"><span>Search</span><span>Pick a flight</span><span>Pay</span></m-steps>
```

- `current`: the 1-based step in progress. Earlier steps show as done.
- Any element works as a step; give them data-action to let the person jump back.
