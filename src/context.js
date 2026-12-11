// Context: rebuilt from state every turn. The model sees the byte-stable prompt, then one state
// note (now, mind.md, the page they see, their asks so far), then this turn, appended step by
// step and never edited. Earlier turns stay in pi's session file; the screen, mind.md and their
// own words carry everything the next turn needs, so only the prompt is cached across turns.

const STARTS = new Set(["ui_event", "monad_wake", "monad_window"]);
const starts = (m) => m.role === "user" || (m.role === "custom" && STARTS.has(m.customType));

/** What goes to the model: system updates so far, this run's state note, then this run from its first message on. */
export function thisTurn(messages) {
  const at = messages.findLastIndex((m) => m.customType === "monad_now");
  if (at < 0) return messages;
  const start = messages.findLastIndex((m, i) => i < at && (m.role === "assistant" || m.role === "toolResult")) + 1;
  return [
    ...messages.slice(0, start).filter((m) => m.role === "system"),
    messages[at],
    ...messages.slice(start).filter((_, i) => start + i !== at),
  ];
}

/** Their asks and taps so far, oldest first, one line each with the screen it led to. */
export function thread(messages, limit = 30) {
  const at = messages.flatMap((m, i) => (starts(m) ? [i] : []));
  const lines = [];
  at.forEach((start, j) => {
    const m = messages[start];
    if (m.role !== "user" && m.customType !== "ui_event") return;
    const shown = messages.slice(start, at[j + 1] ?? messages.length)
      .findLast((r) => r.role === "toolResult" && r.toolName === "present" && r.details?.v);
    const led = shown ? `v${shown.details.v} ${shown.details.file ?? ""}`.trim() : "nothing shown";
    lines.push(`${clock(m.timestamp)} ${m.role === "user" ? `they said "${oneLine(textOf(m), 500)}"` : tapped(m.details)} → ${led}`);
  });
  return lines.slice(-limit);
}

/** One line of what this turn has cost so far (including cache hit rate when reported). */
export function meterLine({ started, steps, context, wrote, cost, fresh, read, cached }, window) {
  const s = started ? Math.round((Date.now() - started) / 1000) : 0;
  const k = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
  const totalIn = (fresh || 0) + (read || 0) + (cached || 0);
  const cachePart = read + cached > 0 && totalIn > 0 ? ` (${Math.round((read / totalIn) * 100)}% cached)` : "";
  return `[meter] ${s}s into this turn, step ${steps.length}, context ${k(context)}${window ? ` of ${k(window)}` : ""} tokens${cachePart}, wrote ${k(wrote)}${cost > 0 ? `, $${cost.toFixed(2)} so far` : ""}`;
}

const tapped = ({ action, label, values } = {}) => {
  const set = values && Object.keys(values).length ? ` ${oneLine(JSON.stringify(values), 200)}` : "";
  return `tapped "${oneLine(label || action || "?", 80)}"${label && action ? ` (${action})` : ""}${set}`;
};

const oneLine = (text, max) => {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
};

export const textOf = (m) =>
  typeof m?.content === "string" ? m.content : (m?.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ");

export const clock = (t) =>
  new Date(t || Date.now()).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
