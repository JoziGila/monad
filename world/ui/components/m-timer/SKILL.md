---
name: m-timer
description: <m-timer> A countdown ring that can tap you when it ends. Optional; read before using it.
---

# m-timer

A countdown with a ring. Runs in the page, so it never needs you to tick it.

```html
<m-timer id="tea" seconds="240" label="Tea"></m-timer>
<m-timer id="boarding" until="2026-12-10T21:05:00Z" label="Boarding" data-action="boarding_due"></m-timer>
```

- `seconds` or `until` (ISO time). Keep the same `id` and value so a redraw doesn't restart it.
- `label`: under the time. Size with `style="--size: 8rem"`.
- With `data-action`, it taps itself at zero: you get a ui_event and can update the screen.
