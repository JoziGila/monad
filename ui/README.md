# ui: what the page gives you

The page shows screen/view.html on a stage the size of their window. It never scrolls.

- **Look.** shadcn/ui in plain HTML: Basecoat classes (btn, card, badge, alert, table, tabs,
  item, empty, progress, kbd, skeleton, input, select, switch, dialog; tooltips via
  data-tooltip), live Tailwind, Geist and Geist Mono, theme tokens (bg-card,
  text-muted-foreground, ...) that work in light and dark. Plain HTML is styled too.
  shadcn/SKILL.md has the exact markup and how good screens are composed. theme.css holds
  the tokens.
- **Size.** The stage is a size container: @container variants (@md:, @3xl:) and cq units
  follow it. Content sits at its natural height; class "fill" (or flex-1) takes the rest.
- **Pieces.** components/m-*/ are custom elements (charts, stats, tables, timers, icons ...),
  each with a SKILL.md. Use, copy or ignore them. Yours go in screen/local/m-name/m-name.js
  and load themselves when the tag is used. `<m-icon name="calendar">` is any Lucide icon.
- **Controls.** data-action="name" makes anything a control: a tap, a change or a submitted
  form comes back as a ui_event with its data-* values and form fields. data-deliver="later"
  holds it until they next speak. A card holding a `<div class="detail">` (or with data-zoom)
  opens large on tap with no round trip; you hear about it quietly.
- **Live values.** screen/data.json is live, not drafted: `<span data-bind="/path"
  data-format="currency:EUR">` shows a value and tweens its changes the moment the file
  changes, so a background script can keep numbers moving. Formats: int, fixed:1, percent,
  currency:XXX, compact.
- **Scripts.** `<script>` runs (again whenever its text changes). window.monad gives your
  scripts monad.send(action, values, "now" | "later"), monad.data, monad.state,
  monad.version and monad.on("data" | "view" | "state", fn).
- **Files.** Anything in screen/ is served at /screen/ (images, data, your own CSS or JS).
