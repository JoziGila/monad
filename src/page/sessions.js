// The sessions drawer: every conversation Monad has had in this world, and a new one. It floats
// over the stage and never beside it, so the screen keeps its size. ⌘\ (Ctrl \) or the left edge
// opens it, Alt N starts a new session, Esc closes it.

const mac = /Mac|iPhone|iPad/.test(navigator.platform);

export function createSessions({ send, done }) {
  const root = document.querySelector("#sessions"), nav = root.querySelector("nav"), list = root.querySelector("ol");
  const edge = document.querySelector("#edge");
  for (const k of root.querySelectorAll("[data-keys]")) k.textContent = mac ? k.dataset.keys : k.dataset.keys.replace("⌘", "Ctrl").replace("⌥", "Alt");
  let closing;

  const isOpen = () => root.hasAttribute("data-open");
  function open() {
    clearTimeout(closing);
    send({ type: "sessions" });
    root.hidden = false;
    nav.focus();
    requestAnimationFrame(() => root.toggleAttribute("data-open", true));
  }
  function close() {
    if (!isOpen()) return;
    root.removeAttribute("data-open");
    closing = setTimeout(() => { root.hidden = true; }, 260);
    done();
  }
  const pick = (id) => { send({ type: "session", id }); close(); };

  function show(sessions) {
    const rows = [];
    let group = "";
    for (const s of sessions) {
      const g = day(s.modified);
      if (g !== group) rows.push(el("li", { className: "group", textContent: (group = g) }));
      const shot = el("span", { className: "shot" });
      if (s.picture) shot.style.backgroundImage = `url("${s.picture}")`;
      else shot.textContent = s.title.trim()[0] || "·";
      const meta = el("span", { className: "meta", textContent: `${hm(s.modified)} · ${count(s.screens)}` });
      const button = el("button", { type: "button", className: "row", onclick: () => (s.current ? close() : pick(s.id)) },
        shot, el("span", { className: "name", textContent: s.title }), meta);
      if (s.current) button.setAttribute("aria-current", "true");
      rows.push(el("li", {}, button));
    }
    list.replaceChildren(...rows);
  }

  root.querySelector(".new").onclick = () => pick(null);
  root.addEventListener("click", (e) => { if (e.target === root) close(); });
  let hover;
  edge.addEventListener("pointerenter", () => { hover = setTimeout(open, 180); });
  edge.addEventListener("pointerleave", () => clearTimeout(hover));
  edge.addEventListener("click", open);

  addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.code === "Backslash") { e.preventDefault(); return isOpen() ? close() : open(); }
    if (e.altKey && e.code === "KeyN" && !(e.target.matches?.("input, textarea") && e.target.value)) { e.preventDefault(); return pick(null); }   // ⌥N types ñ into words being written
    if (!isOpen()) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); return close(); }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      // from the drawer itself, the arrows start at the session they are in
      const all = [...root.querySelectorAll("button")];
      const at = all.includes(document.activeElement) ? all.indexOf(document.activeElement) : all.indexOf(list.querySelector("[aria-current]"));
      const next = at < 0 ? (e.key === "ArrowDown" ? 0 : all.length - 1) : (at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length;
      all[next]?.focus();
      return;
    }
    if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1 && e.key !== " ") close();   // typing goes back to the conversation
  }, true);

  return { show };
}

function el(tag, props, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const count = (n) => (n ? `${n} screen${n === 1 ? "" : "s"}` : "no screens yet");
/** A time as 14:05. */
export const hm = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function day(iso) {
  const d = new Date(iso), today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(d.toDateString())) / 864e5);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
