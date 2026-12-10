---
name: m-table
description: <m-table> Wraps a <table> to sort it and cap visible rows. Optional; read before using it.
---

# m-table

Wrap a plain `<table>` to make it sortable (click a header) and keep it inside the screen.
Numeric columns align right by themselves.

```html
<m-table rows="6">
  <table>
    <thead><tr><th>Flight</th><th>Departs</th><th>Price</th></tr></thead>
    <tbody>
      <tr data-action="pick_flight" data-target="tp1351"><td>TP 1351</td><td>07:40</td><td>€142</td></tr>
      <tr data-action="pick_flight" data-target="fr8342"><td>FR 8342</td><td>09:15</td><td>€61</td></tr>
    </tbody>
  </table>
</m-table>
```

- `rows`: show at most this many rows and a quiet "+ n more" line. The screen never scrolls.
- Rows with `data-action` are tappable. Sorting happens locally and never wakes you.
