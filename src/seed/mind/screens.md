# How a good screen goes here

The craft behind the prompt's one-pager. Change this page when a screen teaches you something.
See also [[shadcn]] for the class vocabulary.

## The lead
- The headline is a claim, not a topic: "Vado SL wins for a hilly 15 km commute", not "E-bike
  comparison". It is the largest text on the screen and says only what the evidence shows.
- Under it, one line of why, in plain words. Then the evidence.
- A caveat that would change their decision sits next to the claim at reading size, never as a
  grey footnote. Sources and dates go small at the foot of the part they support.

## The evidence, by what it shows
- Change over time: `<m-chart type="line">` around a table of date, value(s). Words on the line
  (`highlight` + `note`) instead of a legend when one point matters.
- A ranking: `<m-chart type="bars">` (sorted, one scale from zero). A goal or limit is
  `target="25" target-label="Bar to beat"`.
- A few options: side by side, on the two or three things that decide between them; the pick
  marked with the highlight colour, the trade-off said in words.
- Many rows to look up or explore: `<m-table>` around a plain table. Every row there, sortable.
- Dates and order: a timeline (a list on a line, earliest first). Places: a map. A thing with a
  face: an image.
- One number that matters: big, with what it is compared to ("€2,890, €400 under budget").

## Moves in the page, moves to you
- In the page: sort, filter, show more, open a detail, switch tabs or views, try a value. Glue it
  with a line of script on the data that is already there:
  ```html
  <input type="range" id="kg" min="15" max="30" value="30">
  <m-table id="bikes"><table>…</table></m-table>
  <script>kg.oninput = () => bikes.filter((r) => r.Weight == null || r.Weight <= kg.value);</script>
  ```
  What they set in controls travels with their next tap or message, so you see it without asking.
  When a script changes something that isn't a control (a "Use 40%" button, a scenario switch), it
  also calls `monad.note("share set to 40%")`, so your next answer starts from what they see.
- Depth without a turn: `<details name="specs">` (one open at a time), `<button commandfor="d"
  command="show-modal">` with `<dialog id="d">`, a card with `<div class="detail">`.
- To you (data-action, a form, or `monad.send` from a script): when it needs new data, your
  judgment, or an action in the world. A button says what it will do: "Check prices for these 3".
- A choice only they can make leads the screen, with your proposal already selected and why, so
  agreeing is one tap.

## While they work with you
- They may tap or type while you build: take it in at the next step, answer where they ended up.
- Grow a screen in parts: a frame with the headline and empty parts marked
  `aria-busy="true" aria-label="Finding prices"`, then fill each with `present({at})` as you learn it.
- Live figures carry their time ("as of 14:20"). When they come back after a while, refresh those
  first, in place.
- A failed lookup shows where its number would be: "Price unavailable: the shop blocked us. Try
  again or use the list price (€2,999)."

## Two worked shapes
**A comparison.** Headline with the pick and why. A bars chart of the deciding measure with the
pick highlighted. Under it, an m-table of all options with the 4 to 6 columns that matter, sortable,
with a slider or chips for the dimension they will explore. Sources at the foot.

**A decision with choices.** Headline asks the question in their words. Two to four options as
cards side by side, yours marked "Suggested" with one line of why, each with what it costs or
risks. One button per option that says what happens. Below, what you will do after they choose.
