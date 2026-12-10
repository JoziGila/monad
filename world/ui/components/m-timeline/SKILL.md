---
name: m-timeline
description: <m-timeline> A day or plan, top to bottom, with "now" marked. Optional; read before using it.
---

# m-timeline

A day, an itinerary or a plan, top to bottom, with the present marked.

```html
<m-timeline>
  <div data-time="07:40" data-state="past">Leave home</div>
  <div data-time="09:15" data-state="now">Board TP 1351, gate 14</div>
  <div data-time="11:50">Land in Lisbon</div>
</m-timeline>
```

- `data-time`: the label in the left column (any short text).
- `data-state`: past (quiet) or now (the accent). One `now` at most.
- Items can hold any HTML, such as a `<small>` line beneath.
