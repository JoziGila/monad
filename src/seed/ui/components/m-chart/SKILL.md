---
name: m-chart
description: <m-chart> Line, area, bar or spark chart, labels on the data, tweens on change. Optional; read before using it.
---

# m-chart

A quiet chart with labels on the data, not in a legend. Hover shows values without waking you.

```html
<m-chart type="line" format="currency:EUR" style="height: 12rem">
  [{"label":"Jul","value":3200},{"label":"Aug","value":4100},{"label":"Sep","value":3900}]
</m-chart>

<m-chart type="bar" highlight="Sep">[{"label":"Jul","value":3},{"label":"Aug","value":5},{"label":"Sep","value":8}]</m-chart>

<m-chart>{"labels":["Q1","Q2","Q3"],"series":[{"name":"Lisbon","values":[4,6,9]},{"name":"Porto","values":[3,4,4]}]}</m-chart>

<m-chart type="spark">[42, 45, 44, 49, 53]</m-chart>
```

- Data: an array of numbers, an array of `{label, value}`, or `{labels, series:[{name, values}]}`.
- `type`: line (default), area, bar, spark (tiny inline trend, no labels).
- `format`: `percent`, `currency:EUR`, `compact`, `fixed:1`, `int`. `highlight`: bar label or index that gets the accent.
- It fills its box: give it a height (`style="height: 12rem"`) or put it in a `.fill` container.
- Changing the data (in the tag or via `el.value`) tweens lines and bars to their new values.
- The first series is the story and gets the accent; extra series are neutral.
