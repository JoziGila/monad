---
name: m-icon
description: "<m-icon name=\"calendar\"> Lucide icons (shadcn's set), drawn in the colour and size of the text around them. Read for usage."
---

# m-icon

Every Lucide icon (lucide.dev), by its Lucide name. It takes the text's colour and size, so it
sits right in a button, a badge, a heading or a list without any styling.

```html
<button class="btn"><m-icon name="plus"></m-icon>New trip</button>
<span class="badge" data-variant="secondary"><m-icon name="check"></m-icon>Booked</span>
<h2 class="flex items-center gap-2"><m-icon name="plane-takeoff" class="text-muted-foreground"></m-icon>Lisbon</h2>
<div class="alert"><m-icon name="cloud-rain"></m-icon><h2>Rain at 7</h2><section>Take the indoor route.</section></div>
<m-icon name="sun" class="size-10 text-warning" label="Sunny"></m-icon>
```

- `name`: the Lucide name, kebab-case (`calendar-days`, `map-pin`, `circle-check`, `arrow-up-right`).
  A name that doesn't exist is reported by present, with the nearest real ones.
- Size with the font or `size-*`; colour with `text-*`. `--icon-stroke` changes the line weight
  (default 1.75 on a 24 grid).
- Decorative by default (hidden from screen readers); give `label` when the icon carries meaning alone.
