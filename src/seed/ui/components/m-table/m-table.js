// <m-table><table>...</table></m-table>
// A plain table that holds the data once and lets them explore it in the page, never waking you:
// a tap on a header sorts it, numeric columns align themselves, rows with data-action are tappable.
// From a script (a slider, chips, a search box), the table is the data:
//   table.rows                      every row as {Header: value}, numbers parsed: [{Bike: "Vado", Range: 120, ...}]
//   table.filter(row => row.Range >= 100)   shows only the rows that pass; filter() shows all again
//   A number column may have gaps ("not stated", "–"): there the value is null, and a test that
//   compares it fails, so keep the unknowns unless they asked otherwise: r.Range == null || r.Range >= 100
//   table.sort("Range", "descending")       sorts by a header, as a header tap does
// Their sort and filter go with every tap and message they send you, so you see what they see.
const css = `
m-table { display: block; min-width: 0; }
m-table th[data-sort] { cursor: pointer; user-select: none; }
m-table th[data-sort]:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
m-table th[data-sort]:hover { color: var(--foreground); }
m-table th[aria-sort]::after { content: " ↓"; color: var(--highlight, var(--primary)); }
m-table th[aria-sort="ascending"]::after { content: " ↑"; }
`;
if (!document.getElementById("m-table-css")) document.head.append(Object.assign(document.createElement("style"), { id: "m-table-css", textContent: css }));

// a number only when the cell starts with one (after a sign or currency): "€2,999", "65 km", "−3"; never "Trek FX+ 2"
const num = (s) => {
  const m = /^\s*(?:[~≈<>]\s*)?([-−+]?)\s*(?:[€$£¥]|EUR|USD|CHF)?\s*(\d[\d,]*(?:\.\d+)?)/i.exec(s);
  if (!m) return null;
  const n = +m[2].replace(/,(?=\d{3}\b)/g, "").replace(/,/g, ".");
  return isNaN(n) ? null : m[1] === "-" || m[1] === "−" ? -n : n;
};
const text = (cell) => (cell?.textContent || "").trim().replace(/\s+/g, " ");
const heading = (th) => text(th).replace(/[↑↓]/g, "").trim();   // a column's name, without its sort arrow

customElements.define("m-table", class extends HTMLElement {
  connectedCallback() {
    this.enhance();
    this.mo = new MutationObserver(() => this.quietly(() => {
      this.enhance();
      this.apply();
      // a redraw puts rows back in source order while the header keeps its arrow: sort again
      const th = this.heads.find((h) => h.hasAttribute("aria-sort"));
      if (th) this.sort(this.heads.indexOf(th), th.getAttribute("aria-sort"));
    }));
    this.mo.observe(this, { childList: true, subtree: true, characterData: true });
  }
  disconnectedCallback() { this.mo?.disconnect(); }
  quietly(fn) { this.mo?.disconnect(); fn(); this.mo?.observe(this, { childList: true, subtree: true, characterData: true }); }
  get table() { return this.querySelector("table"); }
  get heads() { return [...(this.table?.tHead?.rows[0]?.cells ?? [])]; }
  get body() { return [...(this.table?.tBodies[0]?.rows ?? [])]; }

  /** Every row as an object keyed by header text; numeric cells as numbers. */
  get rows() { return this.body.map((r) => this.record(r)); }
  record(r) {
    const names = this.heads.map((h, i) => heading(h) || `col${i + 1}`);
    return Object.fromEntries(names.map((n, i) => {
      const t = text(r.cells[i]);
      return [n, this.heads[i]?.dataset.sort === "num" ? num(t) : t];
    }));
  }

  /** Show only rows that pass; with no test, show every row. */
  filter(test) {
    this.test = typeof test === "function" ? test : null;
    this.quietly(() => this.apply());
    return this.body.filter((r) => !r.hidden).length;
  }
  apply() {
    if (!this.test) { for (const r of this.body) r.hidden = false; return; }
    for (const r of this.body) { let keep = true; try { keep = !!this.test(this.record(r)); } catch {} r.hidden = !keep; }
  }

  /** How they left it, in words: what goes to Monad with their next tap or message. */
  get state() {
    const th = this.heads.find((h) => h.hasAttribute("aria-sort")), all = this.body.length, shown = this.body.filter((r) => !r.hidden).length;
    const parts = [];
    if (th) parts.push(`sorted by ${heading(th)} ${th.getAttribute("aria-sort")}`);
    if (shown < all) parts.push(`${shown} of ${all} rows shown`);
    return parts.join(", ") || undefined;
  }

  enhance() {
    const rows = this.body;
    this.heads.forEach((th, c) => {
      // numbers when most filled cells are: a gap ("not stated") doesn't turn the column into text
      const filled = rows.map((r) => r.cells[c]?.textContent.trim()).filter(Boolean);
      const numeric = filled.length > 0 && filled.filter((t) => num(t) !== null).length * 2 > filled.length;
      if (numeric) { th.classList.add("num"); rows.forEach((r) => r.cells[c]?.classList.add("num")); }
      // a header tap sorts and goes no further, so a card around the table neither opens nor fires
      th.dataset.sort ||= numeric ? "num" : "text";
      th.onclick ??= (e) => { e.stopPropagation(); this.sort(c); };   // a copy (an opened card, a redraw) keeps the attribute but not the handler
      th.tabIndex = 0;
      th.onkeydown ??= (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); th.click(); } };
    });
  }

  /** Sort by a column (its index or header text); direction toggles unless given. */
  sort(col, dir) {
    const heads = this.heads;
    const c = typeof col === "number" ? col : heads.findIndex((h) => heading(h).toLowerCase() === String(col).toLowerCase());
    const th = heads[c];
    if (!th) return;
    dir ??= th.getAttribute("aria-sort") === "descending" ? "ascending" : "descending";
    heads.forEach((h) => h.removeAttribute("aria-sort"));
    th.setAttribute("aria-sort", dir);
    const k = dir === "ascending" ? 1 : -1;
    const key = (r) => (th.dataset.sort === "num" ? num(r.cells[c]?.textContent || "") ?? -Infinity : text(r.cells[c]).toLowerCase());
    this.quietly(() => {
      const body = this.table.tBodies[0];
      this.body.sort((a, b) => (key(a) > key(b) ? k : key(a) < key(b) ? -k : 0)).forEach((r) => body.append(r));
      this.enhance();
    });
  }
});
