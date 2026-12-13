// <m-table><table>...</table></m-table>
// A plain table, made sortable: a tap on a header sorts it locally and never wakes the agent.
// Numeric columns align themselves. Rows with data-action are tappable.
const css = `
m-table { display: block; min-width: 0; }
m-table th[data-sort] { cursor: pointer; user-select: none; }
m-table th[data-sort]:hover { color: var(--foreground); }
m-table th[aria-sort]::after { content: " ↓"; color: var(--primary); }
m-table th[aria-sort="ascending"]::after { content: " ↑"; }
`;
if (!document.getElementById("m-table-css")) document.head.append(Object.assign(document.createElement("style"), { id: "m-table-css", textContent: css }));

const num = (s) => { const t = s.replace(/[^\d.,\-−]/g, "").replace("−", "-").replace(/,(?=\d{3}\b)/g, ""); return t && !isNaN(+t) ? +t : null; };

customElements.define("m-table", class extends HTMLElement {
  connectedCallback() {
    this.enhance();
    this.mo = new MutationObserver(() => { this.mo.disconnect(); this.enhance(); this.mo.observe(this, { childList: true, subtree: true, characterData: true }); });
    this.mo.observe(this, { childList: true, subtree: true, characterData: true });
  }
  disconnectedCallback() { this.mo?.disconnect(); }
  enhance() {
    const table = this.querySelector("table");
    if (!table) return;
    const rows = [...table.tBodies[0]?.rows ?? []];
    const heads = [...(table.tHead?.rows[0]?.cells ?? [])];
    heads.forEach((th, c) => {
      const numeric = rows.length && rows.every((r) => !r.cells[c] || num(r.cells[c].textContent) !== null || !r.cells[c].textContent.trim());
      if (numeric) { th.classList.add("num"); rows.forEach((r) => r.cells[c]?.classList.add("num")); }
      // a header tap sorts and goes no further, so a card around the table neither opens nor fires
      if (!th.dataset.sort) { th.dataset.sort = numeric ? "num" : "text"; th.onclick = (e) => { e.stopPropagation(); this.sort(c); }; }
    });
  }
  sort(c) {
    const table = this.querySelector("table"), th = table.tHead.rows[0].cells[c];
    const dir = th.getAttribute("aria-sort") === "descending" ? "ascending" : "descending";
    [...table.tHead.rows[0].cells].forEach((h) => h.removeAttribute("aria-sort"));
    th.setAttribute("aria-sort", dir);
    const body = table.tBodies[0], k = dir === "ascending" ? 1 : -1;
    const key = (r) => (th.dataset.sort === "num" ? num(r.cells[c]?.textContent || "") ?? -Infinity : (r.cells[c]?.textContent || "").trim().toLowerCase());
    this.mo?.disconnect();
    [...body.rows].sort((a, b) => (key(a) > key(b) ? k : key(a) < key(b) ? -k : 0)).forEach((r) => body.append(r));
    this.enhance();
    this.mo?.observe(this, { childList: true, subtree: true, characterData: true });
  }
});
