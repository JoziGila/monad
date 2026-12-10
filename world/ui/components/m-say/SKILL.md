---
name: m-say
description: <m-say> One caption line above the input that fades by itself. Optional; read before using it.
---

# m-say

One short line for the person to hear, shown as a caption just above where they type.
It fades by itself, so the screen stays calm.

```html
<m-say>Booked. Seat 14A, window.</m-say>
```

- Change the text to say something new; the same text is not repeated.
- `hold="6"`: seconds to stay. Default depends on length.
- Keep it to one sentence. Show, then say: never repeat on the screen what the caption says.
- One per view.
