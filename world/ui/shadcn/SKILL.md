---
name: shadcn-html
description: "shadcn/ui as plain HTML classes (Basecoat) with live Tailwind. Buttons, cards, badges, items, alerts, tables, tabs, inputs, selects, tooltips and dialogs. Read it for exact markup."
---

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
