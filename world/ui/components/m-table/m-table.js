// <m-table rows="6"><table>...</table></m-table>
// A plain table, made sortable and kept inside the screen. Numeric columns align themselves.
const css = `
m-table { display: block; min-width: 0; }
m-table th[data-sort] { cursor: pointer; user-select: none; }
m-table th[data-sort]:hover { color: var(--foreground); }
m-table th[aria-sort]::after { content: " ↓"; color: var(--primary); }
m-table th[aria-sort="ascending"]::after { content: " ↑"; }
m-table tr[hidden] { display: none; }
m-table .m-more { font-size: 0.75rem; color: var(--muted-foreground); padding-top: 0.5rem; }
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
      if (!th.dataset.sort) { th.dataset.sort = numeric ? "num" : "text"; th.onclick = () => this.sort(c); }
    });
    const limit = Number(this.getAttribute("rows")) || Infinity;
    rows.forEach((r, i) => (r.hidden = i >= limit));
    this.querySelector(".m-more")?.remove();
    if (rows.length > limit) this.append(Object.assign(document.createElement("div"), { className: "m-more", textContent: `+ ${rows.length - limit} more` }));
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
