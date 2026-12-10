---
name: shadcn-html
description: "How a Monad screen is composed (type first, one focal thing, quiet rows, caveats as a footnote), then shadcn/ui as plain HTML classes (Basecoat): buttons, cards, badges, items, alerts, tables, tabs, inputs, dialogs. Read it before you design a screen."
---

# Composing a screen

The screens that feel best are set like a good page of print, not assembled like a dashboard.
Type carries the hierarchy: one focal thing, large; what supports it in quiet rows below;
where it came from and what to watch for in one small line at the end. Whitespace separates
groups, so most screens need no boxes at all. Plain HTML is already styled (h1 to h3, p,
small, dl, table, ul), and Tailwind's divide-y gives rows their hairlines.

```html
<!-- an answer: the focal line, the alternatives as rows, the caveat as a footnote -->
<main class="max-w-2xl mx-auto">
  <p class="text-muted-foreground">Tirana → Rome · Fri 18 Dec · one way</p>
  <h1 class="mt-2">€38 by air</h1>
  <p class="mt-3">Wizz Air from TIA at 06:10, 1 h 35. The cheapest of the three ways.</p>
  <ul class="divide-y mt-8">
    <li class="flex items-baseline justify-between gap-6 py-3"><span>Ferry to Bari, then the train</span><span class="text-muted-foreground tabular-nums">€72 · 16 h</span></li>
    <li class="flex items-baseline justify-between gap-6 py-3"><span>Coach, ferry included</span><span class="text-muted-foreground tabular-nums">€95 · 22 h</span></li>
  </ul>
  <small class="block mt-8">Fares from wizzair.com and ferries.al at 14:05. Cabin bags cost extra.</small>
</main>

<!-- an overview: key facts as one quiet row, then sections set apart by space, not borders -->
<main class="max-w-5xl mx-auto">
  <h1>Lisbon, 11–13 Dec</h1>
  <dl class="grid grid-cols-2 @3xl:grid-cols-4 gap-x-10 gap-y-5 mt-8">
    <div><dt class="text-sm text-muted-foreground">Time</dt><dd class="text-2xl font-semibold mt-1">1 h behind</dd></div>
    <div><dt class="text-sm text-muted-foreground">Weather</dt><dd class="text-2xl font-semibold mt-1">9–15 °C, showers</dd></div>
    …
  </dl>
  <div class="grid @3xl:grid-cols-3 gap-x-10 gap-y-8 mt-12">
    <section><h3>Getting around</h3><ul class="divide-y mt-2 text-sm">…</ul></section>
    …
  </div>
</main>
```

A card earns its border when it is a thing in itself: an option they pick between, something
they tap to open (a card with a .detail), or a live tool. Three facts side by side are not
three cards. One accent at most, on the one thing to act on; every other button is outline or
ghost. Icons mark kinds of things in a row or a heading, never decorate every line.

# shadcn/ui in plain HTML (Basecoat)

The page loads Basecoat (MIT, basecoatui.com), shadcn/ui's design system as CSS classes, and
compiles any Tailwind class live. Tokens are shadcn's: `bg-background`, `bg-card`, `bg-muted`,
`text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary text-primary-foreground`,
`text-destructive`, plus Monad's state colours `text-positive`, `text-warning`, `text-info`.
Variants are attributes: `data-variant`, `data-size`.

```html
<!-- buttons: default (solid), secondary, outline, ghost, link, destructive; sizes xs sm lg icon -->
<button class="btn"><m-icon name="plane"></m-icon>Book</button>
<button class="btn" data-variant="outline" data-size="sm">Later</button>
<button class="btn" data-variant="ghost" data-size="icon" aria-label="More"><m-icon name="ellipsis"></m-icon></button>

<!-- badge: default, secondary, outline, destructive -->
<span class="badge" data-variant="outline">Draft</span>

<!-- card: header (h2 + p + optional .card-action), section, footer -->
<div class="card">
  <header><h2>Lisbon</h2><p>12–14 December</p></header>
  <section>…</section>
  <footer class="gap-2"><button class="btn">Confirm</button></footer>
</div>

<!-- item: a row with media, text and actions; variants outline, muted; sizes sm xs -->
<div class="item-group">
  <a class="item" data-variant="outline" href="#" data-action="open" data-target="ua88">
    <figure><m-icon name="plane-takeoff"></m-icon></figure>
    <section><h3>UA 88</h3><p>Departs 09:15 · gate 14</p></section>
    <aside><span class="badge">€412</span></aside>
  </a>
</div>

<!-- alert: default, destructive -->
<div class="alert" data-variant="destructive"><m-icon name="circle-alert"></m-icon><h2>Payment failed</h2><section>Card ending 4242 was declined.</section></div>

<!-- table -->
<div class="table-container"><table class="table">
  <thead><tr><th>Flight</th><th class="text-right">Price</th></tr></thead>
  <tbody><tr><td>UA 88</td><td class="text-right">€412</td></tr></tbody>
</table></div>

<!-- tabs (switching is local; it never wakes you) -->
<div class="tabs" id="t">
  <nav role="tablist" aria-orientation="horizontal">
    <button type="button" role="tab" id="t-1" aria-controls="t-p1" aria-selected="true" tabindex="0">Plan</button>
    <button type="button" role="tab" id="t-2" aria-controls="t-p2" aria-selected="false" tabindex="-1">Costs</button>
  </nav>
  <div role="tabpanel" id="t-p1" aria-labelledby="t-1">…</div>
  <div role="tabpanel" id="t-p2" aria-labelledby="t-2" hidden>…</div>
</div>

<!-- empty state -->
<div class="empty"><header><figure><m-icon name="sun"></m-icon></figure><h2>Nothing due</h2><p>Your afternoon is free.</p></header></div>

<!-- form controls -->
<div class="grid gap-2"><label class="label" for="e">Email</label><input class="input" id="e" name="email" type="email"></div>
<select class="select" name="seat"><option>Window</option><option>Aisle</option></select>
<label class="label gap-3"><input class="input" type="checkbox" role="switch" name="alerts" checked> Alerts</label>
<textarea class="textarea" name="note"></textarea>

<!-- small things -->
<div class="progress"><span style="width: 62%"></span></div>
<kbd class="kbd">⌘K</kbd>
<div class="skeleton h-4 w-40"></div>
<span data-tooltip="Updated 2 min ago" data-side="top">Live</span>

<!-- dialog: open it from your own script with document.getElementById("d").showModal() -->
<dialog class="dialog" id="d"><div><header><h2>Are you sure?</h2><p>This cancels the booking.</p></header>
  <footer><button class="btn" data-variant="outline" onclick="this.closest('dialog').close()">Keep</button><button class="btn" data-variant="destructive" data-action="cancel_booking">Cancel it</button></footer></div></dialog>
```

Also available: accordion (`<details>` inside `.accordion`), avatar, breadcrumb, button-group,
dropdown-menu, popover, command, toast, sidebar, carousel, calendar, input-otp. Interactive ones
are wired by Basecoat's script, which watches the page, so they work as soon as they appear.
