// Context projection: Warm Episode + Screen Rebase.
// While the KV cache is warm (idle < TTL and context < watermark), history is strictly append-only
// for ~95%+ prompt-cache hits. On a cold boundary (idle >= TTL or context >= watermark), earlier
// exchanges fold into immutable 1-line records and the active screen + mind.md become the fresh base.

const STARTS = new Set(["ui_event", "monad_wake", "monad_window"]);

export const CACHE_TTL_MS = Number(process.env.MONAD_CACHE_TTL_MS ?? 5 * 60_000);
export const WATERMARK = Number(process.env.MONAD_WATERMARK ?? 0.5);

export function exchangeStarts(messages) {
  const out = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === "user" || (m.role === "custom" && STARTS.has(m.customType))) out.push(i);
  }
  return out;
}

/** Decide whether the current turn crosses a cold boundary where rebasing is free or needed. */
export function shouldRebase({ lastCallAt, contextTokens, contextWindow, now = Date.now(), ttlMs = CACHE_TTL_MS, watermark = WATERMARK }) {
  if (!lastCallAt) return false;
  if (now - lastCallAt >= ttlMs) return true;
  if (contextWindow && contextTokens >= contextWindow * watermark) return true;
  return false;
}

/** Fold exchanges before `rebaseAt` into immutable 1-line records, keep everything from `rebaseAt` strictly append-only. */
export function projectContext(messages, { rebaseAt = 0, snapshot = "" } = {}) {
  if (rebaseAt <= 0) return nowFirst(messages);
  const at = exchangeStarts(messages);
  const split = at.findIndex((idx) => idx >= rebaseAt);
  const count = split < 0 ? at.length : split;
  if (count === 0) return nowFirst(messages);

  const records = at.slice(0, count).map((start, j) => {
    const end = at[j + 1] ?? rebaseAt;
    const seg = messages.slice(start, end);
    const first = seg[0];
    const shown = seg
      .filter((m) => m.role === "toolResult" && m.toolName === "present" && m.details?.v)
      .map((m) => `v${m.details.v}${m.details.file ? ` (${m.details.file})` : ""}`);
    const tools = seg.filter((m) => m.role === "toolResult" && m.toolName !== "present").length;
    const mind = seg.some((m) => m.role === "assistant" && m.content?.some((c) => c.type === "toolCall" && /(^|\/)mind\.md$/.test(c.arguments?.path || "")));
    const said = textOf(first).replace(/\s+/g, " ").slice(0, 300);
    const body =
      `Earlier, ${clock(first.timestamp)}: ${first.role === "user" ? `they said "${said}"` : said} → ` +
      `${shown.length ? `you showed ${shown.join(", ")}` : "nothing shown"}` +
      `${tools ? `, ${tools} tool call${tools === 1 ? "" : "s"}` : ""}${mind ? ", mind.md changed" : ""}.`;
    return { role: "custom", customType: "monad_record", content: body, display: false, timestamp: first.timestamp };
  });

  const base = snapshot
    ? [{ role: "custom", customType: "monad_rebase", content: snapshot, display: false, timestamp: messages[rebaseAt]?.timestamp ?? Date.now() }]
    : [];
  const head = messages.slice(0, at[0] ?? 0);
  const tail = messages.slice(at[count] ?? messages.length);
  return nowFirst([...head, ...records, ...base, ...tail]);
}

/** Each run's note of now goes just before what began it, so their words stay last. */
export function nowFirst(messages) {
  const story = [];
  for (const m of messages) {
    if (m.customType === "monad_now") {
      const idx = story.findLastIndex((x) => x.role === "user" || STARTS.has(x.customType));
      story.splice(idx < 0 ? story.length : idx, 0, m);
    } else {
      story.push(m);
    }
  }
  return story;
}

/** One line of what this turn has cost so far (including cache hit rate when reported). */
export function meterLine({ started, steps, context, wrote, cost, fresh, read, cached }, window) {
  const s = started ? Math.round((Date.now() - started) / 1000) : 0;
  const k = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
  const totalIn = (fresh || 0) + (read || 0) + (cached || 0);
  const cachePart = read + cached > 0 && totalIn > 0 ? ` (${Math.round((read / totalIn) * 100)}% cached)` : "";
  return `[meter] ${s}s into this turn, step ${steps.length}, context ${k(context)}${window ? ` of ${k(window)}` : ""} tokens${cachePart}, wrote ${k(wrote)}${cost > 0 ? `, $${cost.toFixed(2)} so far` : ""}`;
}

/** Recent user asks extracted directly from pi's session messages (no shadow log needed). */
export function recentAsks(messages, limit = 12) {
  return messages
    .filter((m) => m.role === "user")
    .map((m) => textOf(m).trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .slice(-limit)
    .map((t) => `- ${t.slice(0, 200)}`);
}

/** Count user exchanges/taps since a given timestamp, straight from pi's session messages. */
export function exchangesSince(messages, sinceMs) {
  return messages.filter((m) => (m.role === "user" || (m.role === "custom" && m.customType === "ui_event")) && (m.timestamp || 0) > sinceMs).length;
}

/** Recent story lines for pi compaction fallback, from session messages. */
export function storyLines(messages, limit = 20) {
  return exchangeStarts(messages).slice(-limit).map((i) => {
    const m = messages[i];
    const t = clock(m.timestamp || Date.now());
    const text = textOf(m).replace(/\s+/g, " ").slice(0, 180);
    return m.role === "user" ? `${t} they said: ${text}` : `${t} ${text}`;
  });
}

export const textOf = (m) =>
  typeof m?.content === "string" ? m.content : (m?.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ");

export const clock = (t) =>
  new Date(t || Date.now()).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
