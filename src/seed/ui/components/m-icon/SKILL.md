---
name: m-icon
description: "<m-icon name=\"calendar\"> Lucide icons (shadcn's set), drawn in the colour and size of the text around them."
---

# m-icon

Every Lucide icon (lucide.dev), by its Lucide name. It takes the text's colour and size, so it
sits right in a button, a badge, a heading or a list without any styling.

- `name`: the Lucide name, kebab-case (`calendar-days`, `map-pin`, `circle-check`, `arrow-up-right`).
  A name that doesn't exist is reported by present, with the nearest real ones.
- Size with the font or `size-*`; colour with `text-*`. `--icon-stroke` changes the line weight
  (default 1.75 on a 24 grid).
- Decorative by default (hidden from screen readers); give `label` when the icon carries meaning
  alone: `<m-icon name="sun" class="size-10 text-warning" label="Sunny"></m-icon>`.
