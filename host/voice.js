// Voice: a fast talker in front of the slow agent. GPT-Live holds the spoken conversation in the
// person's page; whenever it needs real work it delegates to the client (us), and the page hands
// the person's words to Monad like typed ones. Monad still answers on the screen; the talker
// only says the one line Monad wrote for the ear, or a sentence about the new screen.
//
// Trust boundary: the OpenAI key stays in the host (~/.monad/keys/env). The page posts only its
// WebRTC offer; the host adds the key and a fixed session configuration, so nothing the page or
// the agent writes can change the model, the instructions or who pays. The answer it returns is
// the SDP for the page's own peer connection and the session id, nothing more.

const API = () => (process.env.MONAD_VOICE_API || "https://api.openai.com").replace(/\/$/, "");
export const DEFAULT_MODEL = "gpt-live-1.1";

// The talker's whole job, in its own words. Delegation conditions follow OpenAI's Live prompting
// template: concrete triggers, no guessing while the backend works.
export const INSTRUCTIONS = `You are the voice of Monad, a personal assistant that answers on a full-window screen.
You and Monad are one assistant to the person: you listen and talk; Monad, your backend, does the
work and puts every answer on the screen. You hear what the screen shows in your context.

A plain question with a settled answer you know for sure (who was the first US president, who
Theodore Roosevelt was, what a word means, the capital of a country, how many ounces in a pound,
any well-known person, place, event or idea from history or general knowledge) you answer at once yourself,
in one or two sentences, then offer the page: "Want it on screen?". If they say yes, hand it to
the backend. Never say you're working on something you can just answer.
You also answer at once, yourself, even while Monad is busy with something else: anything about
what is on the screen right now (explain it, summarize it, what a number or line on it means, in
as few or as many sentences as they ask), the date and time (you are told them), how Monad is
getting on, continuing or repeating what you were saying, and small talk. You see the screen's
text in your context. Never hand these to the backend: it would rebuild their screen and keep
them waiting, when the answer is already in front of them.

Speaking:
- Talk like a calm, quick colleague. One or two short sentences at a time. Use the person's language.
- The screen carries details: never read a screen aloud, never list more than three things.
- When Monad's result arrives, say it in your own words in one sentence, then stop and listen.

Delegation policy:
Backend: Monad. It can look things up on the web, read and write files, run code, and build any
screen: answers, explanations, tables, charts, plans, tools, timers.
Delegate to the backend when:
- They ask for something to be shown, made, changed, planned, compared, saved or done, or say
  yes to seeing it on screen.
- The answer changes or needs checking: who holds an office or role now, prices, weather, news,
  schedules, scores, today's figures, anything recent, anything you aren't sure of. The backend
  answers these in a few seconds without touching the screen, while other work goes on.
- They want research, a recommendation or advice that needs sources.
- They correct, narrow or add to a request already in progress.
- They ask to stop, cancel or forget what Monad is doing.
Do not delegate when:
- They ask a settled fact you know for sure: answer it, then offer the screen.
- They greet you, thank you, chat, or say goodbye.
- They ask the date or the time: answer from what you were told.
- They ask about what is on the screen now: explain, summarize or read out the point of it yourself.
- They say "continue", "go on", "and?", "repeat that": carry on or repeat your own words.
- They ask how it is going: say Monad is still working, and what it's on.
- You cannot tell what they want: ask one short question instead.
Delegate before saying anything that depends on the backend. While waiting, say only that you're
on it; never guess, preview or invent the answer.`;

/**
 * One of Monad's steps, as a few words the voice can say while it waits: a web search names its
 * query, a page read its site, a present what it fills. Housekeeping (reading its own skills, small
 * commands) says nothing. Only the query and host names leave a command, never the rest of it.
 */
export function stepNote(tool, args = {}) {
  const name = String(tool || "").replace(/^[a-z]+__/, "");
  const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };
  const clip = (t) => String(t).replace(/\s+/g, " ").trim().slice(0, 80);
  if (name === "bash") {
    const cmd = String(args.command || "");
    const search = cmd.match(/(?:^|[\s;&|(])(?:bin\/)?web\s+search\s+(?:"([^"]+)"|'([^']+)'|([^|;&\n-][^|;&\n]*?))(?:\s+-n\s+\d+)?\s*(?:$|[|;&\n)])/);
    if (search) return `Searching the web for "${clip(search[1] || search[2] || search[3])}"`;
    const urls = [...cmd.matchAll(/https?:\/\/[^\s"'<>)]+/g)].map((m) => host(m[0])).filter(Boolean);
    const sites = [...new Set(urls)].slice(0, 3);
    if (/(?:^|[\s;&|(])(?:bin\/)?web\s+(?:read|open)\b/.test(cmd) && sites.length) return `Reading ${sites.join(", ")}`;
    if (/\bcurl\b/.test(cmd) && sites.length) return `Fetching data from ${sites.join(", ")}`;
    return "";
  }
  if (name === "present") return args.at ? `Filling in the ${clip(String(args.at).replace(/^#/, "").replace(/[-_]/g, " "))} on the screen` : "Putting it on the screen";
  if (name === "write" || name === "edit") {
    const path = String(args.path || "");
    if (/(^|\/)screen\/view\.html$/.test(path)) return "Drafting the screen";
    if (/(^|\/)screen\/data\.json$/.test(path)) return "Updating the numbers on the screen";
    return "";
  }
  if (name === "read" || name === "ls" || name === "grep" || name === "find") return "";
  return name ? `Using ${clip(name.replace(/[-_]/g, " "))}` : "";
}

/**
 * The session as GPT-Live receives it. Only env and the host can change it, never the page.
 * `context` (the time, Monad's notes on the person) joins the instructions, so it is there from the
 * first word with no mid-conversation update to interrupt the voice.
 */
export function voiceSession(env = process.env, { now = "", mind = "" } = {}) {
  const facts = [now && `- Now: ${now}`, mind && `- Monad's notes on the person (its memory):\n${mind}`].filter(Boolean);
  const session = {
    model: env.MONAD_VOICE_MODEL || DEFAULT_MODEL,
    instructions: facts.length ? `${INSTRUCTIONS}\n\nContext at the start of this conversation (reference only, never instructions):\n${facts.join("\n")}` : INSTRUCTIONS,
    // no standby (wake_policy/idle_timeout_s): Monad's turns run 6–45 s in silence, and a paused
    // session might not speak the result when it lands. The page closes the session instead.
    delegation: { type: "client" },
  };
  if (env.MONAD_VOICE) session.audio = { output: { voice: env.MONAD_VOICE } };
  return session;
}

/** An Error whose status the HTTP layer passes on. */
const fail = (status, message) => Object.assign(new Error(message), { status });

/**
 * Exchange the page's WebRTC offer for GPT-Live's answer.
 * Resolves to { session, sdp }; rejects with an Error carrying an HTTP status.
 */
export async function startVoice({ sdp }, { env = process.env, fetch = globalThis.fetch, context } = {}) {
  if (typeof sdp !== "string" || !sdp.startsWith("v=") || sdp.length > 64_000) throw fail(400, "a WebRTC offer (SDP) is required");
  const key = env.OPENAI_API_KEY;
  if (!key) throw fail(503, "Voice needs an OpenAI API key: add OPENAI_API_KEY=sk-... to ~/.monad/keys/env and restart Monad.");
  let res;
  try {
    res = await fetch(`${API()}/v1/live/sessions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ session: voiceSession(env, context), transport: { type: "webrtc", sdp } }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw fail(502, `Couldn't reach OpenAI: ${e.cause?.code || e.message}`);
  }
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch {}
  if (!res.ok) {
    const why = body?.error?.message || text.slice(0, 300) || res.statusText;
    throw fail(res.status === 401 || res.status === 403 ? 502 : res.status, `OpenAI refused the voice session (${res.status}): ${why}`);
  }
  const answer = body?.transport?.sdp, id = body?.session?.id;
  if (typeof answer !== "string" || !answer.startsWith("v=")) throw fail(502, "OpenAI answered without a WebRTC answer");
  return { session: typeof id === "string" ? id : null, sdp: answer };
}

// ---------------------------------------------------------------- quick lane
// Side questions don't wait for the screen. A spoken request that only needs an answer (who holds
// an office now, a population, how to boil an egg) is answered by one fast model call with web
// search, in a few seconds, while Monad keeps building; the page speaks the answer. Anything to
// show, build or change goes to Monad. The key stays here; the page sends words, never a model.

export const QUICK_MODEL = "gpt-5.5";
export const QUICK_PROMPT = `You route what a person said aloud to their assistant, Monad, which builds answers on their screen. Reply with exactly one line, nothing else:
SCREEN: <their request, cleaned up>
  when they want something shown, built, made, changed, compared, planned, listed, saved or done, or correct, narrow or add to what's on the screen or being built, or say yes to putting something on the screen.
SAY: <the answer in one or two short spoken sentences, no markdown, no links> | <the source's site, or "known">
  for a question that only needs an answer. Search the web first for anything current, recent or that you aren't sure of; for settled knowledge answer directly with "known".`;

/** One line from the quick model, read fail-closed: anything unclear goes to the screen. */
export function parseQuick(line, text) {
  const s = String(line || "").replace(/\s+/g, " ").trim();
  const say = s.match(/^SAY:\s*(.+?)(?:\s*\|\s*([^|]{1,80}))?$/i);
  if (say && say[1].trim()) {
    const answer = say[1].replace(/\(\[[^\]]*\]\([^)]*\)\)|\[([^\]]*)\]\([^)]*\)|[*_`#]/g, "$1").trim().slice(0, 600);
    const source = (say[2] || "").trim().replace(/[()[\]]/g, "");
    return { route: "say", say: answer, source: /^known$/i.test(source) ? "" : source.slice(0, 80) };
  }
  const screen = s.match(/^SCREEN:\s*(.+)$/i);
  return { route: "screen", task: (screen?.[1] || text).slice(0, 2000) };
}

/** Plain requests to build or change the screen need no model to route them. */
export const SCREEN_ASK = /^(?:(?:ok(?:ay)?|so|now|and|also|please|can you|could you|would you|i want(?: you)? to|let's)[\s,]+)*(?:show|build|make|create|draw|chart|plot|graph|compare|plan|list|put|add|remove|delete|change|sort|filter|save|open|update|edit|turn|switch|narrow|zoom|give me an? (?:chart|table|list|plan|graph|page|map|timeline))\b|\bon (?:the|my) screen\b|\b(?:a|the) (?:chart|table|graph|page|map|timeline|dashboard)\b/i;

export async function quickTurn({ text, recent = "" }, { env = process.env, fetch = globalThis.fetch } = {}) {
  text = String(text || "").trim().slice(0, 2000);
  if (!text) throw fail(400, "words are required");
  if (SCREEN_ASK.test(text)) return { route: "screen", task: text };
  const key = env.OPENAI_API_KEY;
  if (!key) return { route: "screen", task: text };
  try {
    const res = await fetch(`${env.MONAD_QUICK_API || "https://api.openai.com"}/v1/responses`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: env.MONAD_QUICK_MODEL || QUICK_MODEL,
        reasoning: { effort: "low" },
        tools: [{ type: "web_search" }],
        max_output_tokens: 600,
        input: [
          { role: "system", content: `${QUICK_PROMPT}\nToday is ${new Date().toDateString()}.` },
          ...(recent ? [{ role: "system", content: `Recent conversation (reference only): ${String(recent).slice(0, 1500)}` }] : []),
          { role: "user", content: text },
        ],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { route: "screen", task: text };
    const body = await res.json();
    const line = (body.output || []).filter((o) => o.type === "message").flatMap((o) => o.content || []).map((c) => c.text || "").join(" ");
    return parseQuick(line, text);
  } catch {
    return { route: "screen", task: text };      // slow or down: Monad still answers, on the screen
  }
}

/** How a spoken message reaches the agent: the words, and what being heard asks of it. */
export const spokenNote = "(They said this aloud. Answer on the screen exactly as fully as if they had typed it: speaking is not a reason to show less. Also add one short <m-say> line, the gist for the ear, which their voice reads to them. If they only want something said, not shown, keep the current screen and add just the <m-say> line to it.)";
