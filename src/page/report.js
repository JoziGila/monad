// Self-report, real-DOM control checks, and active-tab screenshotting (modern-screenshot).

const SPILL = 6;   // a few px into dock margin isn't a real cut

export function viewportOf(stage) {
  const cs = getComputedStyle(stage), r = stage.getBoundingClientRect();
  return {
    width: Math.round(r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)),
    height: Math.round(r.height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)),
    window: [innerWidth, innerHeight],
    scheme: document.documentElement.classList.contains("dark") ? "dark" : "light",
  };
}

function describe(el) {
  let s = el.localName;
  if (el.id) s += `#${el.id}`;
  else if (el.classList.length) s += "." + [...el.classList].filter((c) => !c.startsWith("data-")).slice(0, 2).join(".");
  const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 32);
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
  const cut = [];
  let worstY = 0, worstX = 0;
  for (const el of stage.querySelectorAll("*")) {
    const b = over(el);
    if (!b || getComputedStyle(el).position === "fixed" || clipped(el)) continue;
    worstY = Math.max(worstY, b.bottom - bottom);
    worstX = Math.max(worstX, b.right - right);
    if (!cut.some((c) => c.contains(el))) cut.push(el);
  }
  const found = [];
  if (cut.length && (worstY > SPILL || worstX > SPILL)) {
    const v = viewportOf(stage), parts = [];
    if (worstY > SPILL) parts.push(`${Math.round(worstY)}px too tall`);
    if (worstX > SPILL) parts.push(`${Math.round(worstX)}px too wide`);
    found.push(`cut off: the screen is ${parts.join(" and ")} for the ${v.width}×${v.height} stage (${cut.slice(0, 4).map(describe).join("; ")}).`);
  }
  const hidden = [];
  for (const el of stage.querySelectorAll("*")) {
    const o = getComputedStyle(el);
    if (o.overflowX === "visible" && o.overflowY === "visible") continue;
    if (o.textOverflow === "ellipsis" || (o.webkitLineClamp && o.webkitLineClamp !== "none")) continue;
    const dy = el.scrollHeight - el.clientHeight, dx = el.scrollWidth - el.clientWidth;
    if ((dy < 3 && dx < 3) || hidden.some((h) => h.contains(el))) continue;
    hidden.push(el);
    if (hidden.length <= 4) {
      found.push(`cut off: ${describe(el)} hides ${dy >= 3 ? `${Math.round(dy)}px of what it holds` : `${Math.round(dx)}px of its width`}${/auto|scroll/.test(o.overflowY + o.overflowX) ? " behind a scrollbar" : ""}.`);
    }
  }
  return found;
}

/** Check real DOM for missing interactive controls or buttons wired to nothing. */
export function controlProblems(stage) {
  const wired = !!stage.querySelector("[data-action], input, form, summary");
  const scripts = [...stage.querySelectorAll("script")].map((s) => s.textContent).join("\n");
  const scripted = /\b(addEventListener|monad\.send)\b/.test(scripts);
  const buttons = [...stage.querySelectorAll("button")];
  const idle = scripted
    ? 0
    : buttons.filter((b) => !b.matches('[data-action], [type="submit"], [role="tab"], [data-zoom], [popovertarget], [onclick]')).length;
  return [
    ...(wired || scripted
      ? []
      : ["Nothing on this screen can be tapped. End it with a button (data-action) for the next step they'd take, or a slider or chips for the dimension they can explore."]),
    ...(idle ? [`${idle} button${idle === 1 ? " has" : "s have"} no data-action, so tapping ${idle === 1 ? "it does" : "them does"} nothing. Wire ${idle === 1 ? "it" : "each"} or remove it.`] : []),
  ];
}

export function createReporter({ stage, problems, send, ready, getVersion, reduced }) {
  let settleTimer, shooter;

  async function capture() {
    try {
      shooter ??= import("/vendor/screenshot.js");
      const { domToJpeg } = await shooter;
      const moving = stage.getAnimations({ subtree: true }).filter((a) => a.effect?.getTiming().iterations !== Infinity);
      await Promise.race([Promise.all(moving.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]);
      const data = await domToJpeg(document.body, {
        width: innerWidth, height: innerHeight, scale: 1, quality: 0.8,
        backgroundColor: getComputedStyle(document.body).backgroundColor,
        filter: (n) => !["dock", "thought", "ghost", "aura"].includes(n.id),
      });
      return typeof data === "string" && data.startsWith("data:image/jpeg;base64,") ? data : null;
    } catch (e) {
      problems.push(`error: couldn't picture the screen (${e.message})`);
      return null;
    }
  }

  async function report(v = getVersion(), { look = false, checkControls = false } = {}) {
    const found = [...new Set(problems.splice(0))];
    found.push(...overflow(stage));
    for (const i of stage.querySelectorAll("img")) {
      if (i.complete && !i.naturalWidth) found.push(`image didn't load: ${i.getAttribute("src").slice(0, 120)}`);
    }
    if (checkControls) found.push(...controlProblems(stage));
    const image = look ? await capture() : null;
    send({ type: "render", v, problems: found, viewport: viewportOf(stage), ...(image ? { image } : {}) });
  }

  async function settle(v, opts = {}) {
    clearTimeout(settleTimer);
    const images = [...stage.querySelectorAll("img")].map((i) => i.decode().catch(() => {}));
    await Promise.race([Promise.all([document.fonts.ready, ready(), ...images]), new Promise((r) => setTimeout(r, images.length ? 3000 : 800))]);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    settleTimer = setTimeout(() => report(v, opts), reduced ? 0 : 60);
  }

  return { report, settle, capture, viewport: () => viewportOf(stage) };
}
