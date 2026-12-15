// Self-report: what doesn't fit, images that didn't load, and a picture of the screen when asked to look.

import { oneLine } from "/page/html.js";

const SPILL = 6;   // a few px into dock margin isn't a real cut

function viewportOf(stage) {
  const cs = getComputedStyle(stage), r = stage.getBoundingClientRect();
  return {
    width: Math.round(r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)),
    height: Math.round(r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)),
    window: [innerWidth, innerHeight],
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
  };
}

function describe(el) {
  let s = el.localName;
  if (el.id) s += `#${el.id}`;
  else if (el.classList.length) s += "." + [...el.classList].filter((c) => !c.startsWith("data-")).slice(0, 2).join(".");
  const text = oneLine(el.textContent, 32);
  return text ? `${s} "${text}${text.length === 32 ? "…" : ""}"` : s;
}

export function overflow(stage) {
  const cs = getComputedStyle(stage), r = stage.getBoundingClientRect();
  const bottom = r.bottom - parseFloat(cs.paddingBottom) + 1;
  const right = r.right - parseFloat(cs.paddingRight) + 1;
  const over = (el) => { const b = el.getBoundingClientRect(); return (b.width || b.height) && (b.bottom > bottom || b.right > right) ? b : null; };
  const clipped = (el) => {
    for (let p = el.parentElement; p && p !== stage; p = p.parentElement) {
      const o = getComputedStyle(p);
      if ((o.overflowY !== "visible" && o.overflowY !== "hidden" && p.scrollHeight > p.clientHeight + 1) || o.position === "fixed") return true;
    }
    return false;
  };
  // one walk of the stage: what spills past its edge, what a box hides, and text too small to read
  const cut = [], hidden = [], tiny = [];
  let worstY = 0, worstX = 0;
  for (const el of stage.querySelectorAll("*")) {
    const o = getComputedStyle(el), b = over(el);
    if (b && o.position !== "fixed" && !clipped(el)) {
      worstY = Math.max(worstY, b.bottom - bottom);
      worstX = Math.max(worstX, b.right - right);
      if (!cut.some((c) => c.contains(el))) cut.push(el);
    }
    // a part that scrolls itself still lets them reach it, and an ellipsis or a clamp is cut on purpose
    if ((o.overflowX !== "visible" || o.overflowY !== "visible") && !/auto|scroll/.test(o.overflowY + o.overflowX)
      && o.textOverflow !== "ellipsis" && !(o.webkitLineClamp && o.webkitLineClamp !== "none")) {
      const dy = el.scrollHeight - el.clientHeight, dx = el.scrollWidth - el.clientWidth;
      if ((dy >= 3 || dx >= 3) && !hidden.some((h) => h.el.contains(el))) hidden.push({ el, dy, dx });
    }
    // wherever its size came from (an arbitrary text-[10px] too)
    if (!el.closest("svg") && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      && parseFloat(o.fontSize) < 12.5 && o.visibility !== "hidden" && el.getClientRects().length) tiny.push(el);
  }
  const found = [];
  if (cut.length && (worstY > SPILL || worstX > SPILL)) {
    const v = viewportOf(stage), parts = [];
    if (worstY > SPILL) parts.push(`${Math.round(worstY)}px too tall`);
    if (worstX > SPILL) parts.push(`${Math.round(worstX)}px too wide`);
    found.push(`cut off: the screen is ${parts.join(" and ")} for the ${v.width}×${v.height} stage (${cut.slice(0, 4).map(describe).join("; ")}).`);
  }
  stage.toggleAttribute("data-cut", worstY > SPILL);   // what doesn't fit stays in view, faded where it is cut
  for (const { el, dy, dx } of hidden.slice(0, 4)) {
    found.push(`cut off: ${describe(el)} hides ${dy >= 3 ? `${Math.round(dy)}px of what it holds` : `${Math.round(dx)}px of its width`}.`);
  }
  // a table whose rows are all hidden (a filter that passes nothing) reads as an empty answer
  for (const t of stage.querySelectorAll("table")) {
    const rows = [...(t.tBodies[0]?.rows ?? [])];
    if (rows.length && rows.every((r) => r.hidden || !r.getClientRects().length)) {
      found.push(`empty: ${describe(t.closest("m-table") || t)} shows 0 of ${rows.length} rows (its filter or style hides them all).`);
    }
  }
  if (tiny.length) found.push(`too small to read: ${tiny.length} text${tiny.length > 1 ? "s" : ""} under 13px (${tiny.slice(0, 3).map(describe).join("; ")}).`);
  return found;
}

export function createReporter({ stage, problems, send, loaded, getVersion, reduced }) {
  let settleTimer, shooter, settling = 0;

  async function capture() {
    try {
      shooter ??= import("/vendor/screenshot.js");
      const { domToJpeg } = await shooter;
      const moving = stage.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity);
      await Promise.race([Promise.all(moving.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]);
      const data = await domToJpeg(document.body, {
        width: innerWidth, height: innerHeight, scale: 1, quality: 0.8,
        backgroundColor: getComputedStyle(document.body).backgroundColor,
        filter: (n) => !["dock", "ghost", "aura"].includes(n.id),
      });
      return typeof data === "string" && data.startsWith("data:image/jpeg;base64,") ? data : null;
    } catch (e) {
      problems.push(`error: couldn't picture the screen (${e.message})`);
      return null;
    }
  }

  async function report(v = getVersion(), { look = false, reply = false } = {}) {
    const found = [...new Set(problems.splice(0))];
    found.push(...overflow(stage));
    for (const i of stage.querySelectorAll("img[src]")) {
      if (i.complete && !i.naturalWidth) found.push(`image didn't load: ${i.getAttribute("src").slice(0, 120)}`);
    }
    const image = look ? await capture() : null;
    send({ type: "render", v, reply, problems: found, viewport: viewportOf(stage), ...(image ? { image } : {}) });
  }

  // the server waits 3 s for a report: images get 2.5 s of that, and only the newest screen reports
  async function settle(v, opts = {}) {
    clearTimeout(settleTimer);
    const mine = ++settling;
    if (v < 0) return;   // a look back or a sign-in reports nothing, and a pending report of the screen before it is void
    await loaded(stage, stage.querySelector("img") ? 2500 : 800);
    if (mine === settling) settleTimer = setTimeout(() => report(v, { ...opts, reply: true }), reduced ? 0 : 60);
  }

  return { report, settle, viewport: () => viewportOf(stage) };
}
