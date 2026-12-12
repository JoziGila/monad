---
name: m-table
description: <m-table> Wraps a <table> so a tap on a header sorts it.
---

# m-table

Wrap a plain `<table>` to make it sortable (tap a header). Sorting happens locally and never
wakes you. Numeric columns align right by themselves. Rows with `data-action` are tappable.

```html
<m-table>
  <table>
    <thead><tr><th>Flight</th><th>Departs</th><th>Price</th></tr></thead>
    <tbody>
      <tr data-action="pick_flight" data-target="tp1351"><td>TP 1351</td><td>07:40</td><td>€142</td></tr>
      <tr data-action="pick_flight" data-target="fr8342"><td>FR 8342</td><td>09:15</td><td>€61</td></tr>
    </tbody>
  </table>
</m-table>
```
