---
name: m-stat
description: <m-stat> A big number with label, unit, delta; tweens when it changes. Optional; read before using it.
---

# m-stat

A number that matters, with its label sitting on it.

```html
<m-stat label="Revenue" value="48200" format="currency:EUR" delta="+12%" hint="vs November"></m-stat>
<m-stat label="Latency" value="182" unit="ms" delta="+9%" good="down" size="sm"></m-stat>
<m-stat label="Left to spend" data-bind="/budget/left" format="currency:EUR" size="xl" class="focus"></m-stat>
```

- `label`, `value`, `unit`, `hint`: text. `value` can also come from data.json with `data-bind`.
- `format`: int, fixed:1, percent, currency:EUR, compact. Numbers tween when they change.
- `delta`: like `+12%` or `-3`. Green when it moves the good way. `good="down"` flips that.
- `size`: sm, lg, xl. `class="focus"` paints the number in the accent: once per screen.
