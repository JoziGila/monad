// The agent: a stock pi session with the world as its working directory, plus one small
// extension. Its one tool of its own is `done`. Everything else is listening:
//   1. feedback  every tool call that changes screen/ is answered with how it rendered
//   2. streaming a new view.html draws itself on the page while it is being written
//   3. voice     tools only: the provider is asked to always call a tool, `done` ends the
//                turn (and can set a wake-up), and a run that still ends in prose and
//                leaves the screen untouched is sent back once
//   4. context   past copies of the screen shrink to stubs, only recent exchanges stay,
//                and compaction keeps the agent's own mind.md instead of a summary

import { existsSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, getAgentDir,
  formatSkillsForPrompt, loadSkillsFromDir,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const VIEW = /(^|\/)screen\/view\.html$/;
const WINDOW = 8;          // recent exchanges kept verbatim; mind.md and the log carry the rest
const AUTH = /no api key|no model selected|authentication failed|unauthori[sz]ed|invalid x-api-key|401/i;
const GUARD = "That reply was text, and the person cannot see text. Put it on the screen, then call done.";
const MAX_WAKE = 24 * 60;  // minutes
const STARTS = new Set(["ui_event", "monad_wake", "monad_window"]);   // what can begin an exchange

export async function createAgent({ world, screen, here, model: modelSpec, modelRuntime, extensions = [], onState, onNotice, onNeedsAuth = () => {} }) {
  // the prompt is a file in the world (AGENTS.md): readable, forkable, and the agent's to refine
  const prompt = () => read(world.path("AGENTS.md")) || read(join(here, "..", "world", "AGENTS.md"));

  // pieces are pi skills: ui/ (Monad's) and screen/local/ (the agent's own), rescanned every run
  const skills = () => formatSkillsForPrompt(["ui", join("screen", "local")]
    .flatMap((d) => existsSync(world.path(d)) ? loadSkillsFromDir({ dir: world.path(d), source: "world" }).skills : []), "read").trim();

  // working memory, with how fresh it is, so the agent can judge when it's due a rewrite
  const mind = () => {
    const text = read(world.path("mind.md"));
    if (!text) return "(empty: write mind.md)";
    let age = "";
    try {
      const t = statSync(world.path("mind.md")).mtimeMs;
      const since = world.lastLines(400).filter((e) => (e.type === "say" || e.type === "event") && Date.parse(e.at) > t).length;
      age = `\n\n(mind.md last changed ${clock(t)}, ${since} exchange${since === 1 ? "" : "s"} ago)`;
    } catch {}
    return text + age;
  };

  let cycle = freshCycle();
  function freshCycle() { return { spoke: false, drew: false, guarded: false, done: false, problems: false, trigger: "" }; }

  // a wake-up the agent asked for with done; survives restarts in .monad/wake.json
  const wakeFile = world.path(".monad", "wake.json");
  let wake = null, wakeTimer = null;
  const setWake = (next) => {
    clearTimeout(wakeTimer); wakeTimer = null; wake = next;
    if (next) { writeFileSync(wakeFile, JSON.stringify(next)); wakeTimer = setTimeout(fireWake, Math.max(0, next.at - Date.now())); }
    else rmSync(wakeFile, { force: true });
  };
  let fireWake = () => {};

  const extension = (pi) => {
    // every run starts from the same things: the world's facts, my mind, the recent story, my pieces
    pi.on("before_agent_start", (e) => {
      const { width, height } = screen.viewport;
      const now = new Date();
      const sections = e.systemPromptOptions.sections;
      sections.world =
        `Stage: ${width}×${height} px (the person's window; it can change), ${screen.viewport.scheme ?? "dark"} mode (follows their system; use the theme tokens and both work). ` +
        `Now: ${now.toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" })} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`;
      sections.mind = mind();
      sections.recent = world.lastLines(14).map(line).join("\n") || "(nothing yet)";
      sections.skills = skills();
    });

    // 1. feedback: the file system answers, and so does the screen
    const marks = new Map();
    pi.on("tool_execution_start", (e) => { marks.set(e.toolCallId, { v: screen.version, data: screen.dataText }); });
    pi.on("tool_result", async (e) => {
      const before = marks.get(e.toolCallId) ?? { v: screen.version, data: screen.dataText };
      marks.delete(e.toolCallId);
      screen.sync();
      const viewChanged = screen.version !== before.v;
      if (!viewChanged && screen.dataText === before.data) return;
      cycle.drew = true;
      const report = viewChanged ? await screen.reportFor(screen.version) : { v: screen.version, problems: [screen.dataError].filter(Boolean) };
      cycle.problems = report.problems.length > 0;
      if (!cycle.problems) return;
      return { content: [...e.content, { type: "text", text: `\n[screen v${report.v}] ` + report.problems.join("\n") }] };
    });

    // 2. streaming: a full write of view.html draws itself while it streams
    let last = 0;
    pi.on("message_update", (e) => {
      const a = e.assistantMessageEvent;
      if (a.type !== "toolcall_delta") return;
      const call = a.partial.content[a.contentIndex];
      if (call?.name !== "write" || !VIEW.test(call.arguments?.path || "")) return;
      const now = Date.now();
      if (now - last < 50) return;
      last = now;
      const text = call.arguments.content || "";
      const cut = text.lastIndexOf(">");
      if (cut > 0) screen.partial(call.id, text.slice(0, cut + 1));
    });

    pi.on("message_end", (e) => {
      const m = e.message;
      if (m.role !== "assistant") return;
      if (m.content?.some((c) => c.type === "text" && c.text.trim().length > 2)) cycle.spoke = true;
      if (m.stopReason === "error" && m.errorMessage) {
        if (AUTH.test(m.errorMessage)) onNeedsAuth(m.errorMessage);
        else onNotice({ level: "error", text: friendly(m.errorMessage) });
      }
    });

    // 3. voice: tools only. `done` ends a turn; the provider is asked to always call a tool.
    pi.registerTool({
      name: "done",
      label: "Done",
      description: "End your turn once the screen says what you mean. Optionally be woken later, on your own, to keep something current.",
      promptSnippet: "End the turn; optionally wake yourself later",
      parameters: Type.Object({
        wake_in_minutes: Type.Optional(Type.Number({ minimum: 1, maximum: MAX_WAKE, description: "Wake me after this many minutes, without the person asking." })),
        why: Type.Optional(Type.String({ description: "What to do when woken, for future you." })),
      }),
      async execute(_id, params) {
        cycle.done = true;
        const minutes = Number(params.wake_in_minutes);
        if (minutes > 0) setWake({ at: Date.now() + Math.min(minutes, MAX_WAKE) * 60_000, why: String(params.why || "").slice(0, 300) });
        onState("idle", wake);
        return { content: [{ type: "text", text: wake ? `ok, waking at ${clock(wake.at)}` : "ok" }], details: params, terminate: true };
      },
    });
    pi.on("before_provider_request", (e, ctx) => requireTool(e.payload, ctx.model?.api));

    // the backstop, for providers that can't be required to call a tool (Anthropic while thinking)
    pi.on("agent_before_settle", (e) => {
      if (!cycle.spoke || cycle.drew || cycle.guarded || cycle.done) return;
      cycle.guarded = true;
      return {
        entries: [...e.entries, { type: "custom_message", customType: "monad_guard", content: GUARD, display: false }],
        continue: true,
      };
    });

    pi.on("agent_settled", async () => {
      screen.sync();
      const commit = world.commit(cycle.trigger || "screen");
      if (commit) {
        world.log({ type: "screen", v: screen.version, commit });
        pi.appendEntry("monad_screen", { v: screen.version, commit });   // pi's tree can replay the screen too
      }
      cycle = freshCycle();
      onState("idle", wake);
    });

    // compaction keeps what the agent chose to remember, not a third party's summary
    pi.on("session_before_compact", (e) => ({
      compaction: {
        summary: `Your working memory (mind.md) when the transcript was compacted:\n\n${mind()}\n\nThe story just before:\n${world.lastLines(30).map(line).join("\n")}`,
        firstKeptEntryId: e.preparation.firstKeptEntryId,
        tokensBefore: e.preparation.tokensBefore,
      },
    }));

    // 4. context: only the current screen costs tokens
    pi.on("context", (e) => {
      const ids = new Set(), calls = [];
      for (const m of e.messages) {
        if (m.role !== "assistant") continue;
        for (const c of m.content || []) {
          if (c.type === "toolCall" && VIEW.test(c.arguments?.path || "") && ["write", "read"].includes(c.name)) calls.push(c);
        }
      }
      // keep the last few exchanges verbatim; cut only where a person spoke, so tool calls stay paired
      const starts = e.messages.map((m, i) => (m.role === "user" || (m.role === "custom" && STARTS.has(m.customType))) ? i : -1).filter((i) => i >= 0);
      const cut = starts.length > WINDOW ? starts[starts.length - WINDOW] : 0;
      const stale = calls.slice(0, -1);
      if (!stale.length && !cut) return;
      let n = 0;
      const messages = e.messages.map((m) => {
        if (m.role === "assistant") {
          return { ...m, content: m.content.map((c) => {
            if (!stale.includes(c) || c.name !== "write") return c;
            n++; ids.add(c.id);
            return { ...c, arguments: { ...c.arguments, content: `[an earlier screen, ${c.arguments.content?.length ?? 0} chars; superseded, see screen/view.html]` } };
          }) };
        }
        if (m.role === "toolResult" && stale.some((c) => c.id === m.toolCallId && c.name === "read")) {
          n++;
          return { ...m, content: [{ type: "text", text: "[an earlier read of the screen; superseded, see screen/view.html]" }] };
        }
        return m;
      });
      return n || cut ? { messages: messages.slice(cut) } : undefined;
    });
  };

  const agentDir = getAgentDir();
  const loader = new DefaultResourceLoader({
    cwd: world.dir, agentDir,
    noExtensions: true, additionalExtensionPaths: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPromptOverride: () => prompt(),
    appendSystemPromptOverride: () => [],
    extensionFactories: [extension],
  });
  await loader.reload();

  const runtime = modelRuntime ?? await ModelRuntime.create();
  let model;
  if (modelSpec) {
    const [provider, ...rest] = modelSpec.split("/");
    model = runtime.getModel(provider, rest.join("/"));
    if (!model) throw new Error(`Unknown model "${modelSpec}". Use provider/id, for example anthropic/claude-opus-5-5.`);
  }

  const sessionDir = world.path(".monad", "sessions");
  const { session } = await createAgentSession({
    cwd: world.dir, agentDir,
    model,
    modelRuntime: runtime,
    resourceLoader: loader,
    tools: ["read", "bash", "edit", "write", "done"],
    sessionManager: SessionManager.continueRecent(world.dir, sessionDir),
  });
  await session.bindExtensions?.({});

  // pi's own session file is the full transcript; link it into the world so the agent can grep it
  const file = session.sessionManager?.getSessionFile?.();
  if (file) {
    const link = world.path("log", "session.jsonl");
    try { rmSync(link, { force: true }); symlinkSync(file, link); } catch {}
  }

  // `done` ends the turn even beside other tool calls in the same batch (pi stops a batch
  // only when every call in it asks to), unless the screen just reported a problem to fix
  const after = session.agent.afterToolCall;
  session.agent.afterToolCall = async (context, signal) => {
    const result = await after?.(context, signal);
    const done = context.assistantMessage.content.some((c) => c.type === "toolCall" && c.name === "done");
    return done && !cycle.problems ? { ...result, terminate: true } : result;
  };

  session.subscribe((e) => { if (e.type === "agent_start") { if (wake && wake.at > Date.now() + 1000) setWake(null); onState("working"); } });

  fireWake = () => {
    const w = wake; setWake(null);
    if (!w) return;
    world.log({ type: "wake", why: w.why });
    if (session.isStreaming) return;
    cycle.trigger ||= `wake: ${w.why || "check in"}`;
    onState("working");
    run(session.sendCustomMessage({ customType: "monad_wake", content: `wake: you asked to be woken now${w.why ? `: ${w.why}` : ""}.`, display: true, details: w }, { deliverAs: "steer", triggerTurn: true }));
  };
  try { setWake(JSON.parse(readFileSync(wakeFile, "utf8"))); } catch {}

  const run = (p) => p.catch((err) => {
    if (AUTH.test(err.message)) onNeedsAuth(err.message); else onNotice({ level: "error", text: friendly(err.message) });
    onState("idle", wake);
  });

  return {
    session,
    runtime,
    get model() { return session.model?.provider && session.model.provider !== "unknown" ? `${session.model.provider}/${session.model.id}` : "not connected yet (sign in on the page)"; },

    /** The person spoke. */
    say(text) {
      cycle.trigger ||= text;
      if (session.isStreaming) return run(session.steer(text));
      onState("working");
      return run(session.prompt(text));
    },

    /** The person tapped. A tap is the person speaking, in a structured way. */
    event(ev) {
      const { action, target, label, values } = ev;
      const body = JSON.stringify(Object.fromEntries(Object.entries({ action, target, label, values }).filter(([, v]) => v !== undefined && !(typeof v === "object" && !Object.keys(v).length))));
      const message = { customType: "ui_event", content: `ui_event ${body}`, display: true, details: ev };
      if (ev.deliver === "later") return run(session.sendCustomMessage(message, { deliverAs: "nextTurn" }));
      cycle.trigger ||= `tap: ${label || action}`;
      onState("working");
      return run(session.sendCustomMessage(message, { deliverAs: "steer", triggerTurn: true }));
    },

    /** The stage changed under a finished screen. */
    window(note) {
      if (session.isStreaming) return;
      cycle.trigger ||= "window resized";
      onState("working");
      return run(session.sendCustomMessage({ customType: "monad_window", content: note, display: true }, { deliverAs: "steer", triggerTurn: true }));
    },

    get wake() { return wake; },
    wakeNow() { fireWake(); },
    stop() { return session.abort(); },
    dispose() { clearTimeout(wakeTimer); session.dispose(); },
  };
}

const read = (path) => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };
const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * Ask the provider to always call a tool, so the agent's only voice is the screen.
 * Each API spells it differently; Anthropic refuses it while thinking, so there the guard does the job.
 */
export function requireTool(payload, api = "") {
  if (!payload || typeof payload !== "object") return;
  const p = /** @type {any} */ (payload);
  if (api === "anthropic-messages" || api === "bedrock-converse-stream") {
    if (!p.tools?.length && !p.toolConfig) return;
    if (p.thinking && p.thinking.type !== "disabled") return;
    if (p.additionalModelRequestFields?.thinking) return;
    return api === "anthropic-messages" ? { ...p, tool_choice: { type: "any" } } : { ...p, toolConfig: { ...p.toolConfig, toolChoice: { any: {} } } };
  }
  if (/^(openai|azure-openai)/.test(api) || api === "mistral-conversations") {
    if (!p.tools?.length) return;
    return api === "mistral-conversations" ? { ...p, toolChoice: "required" } : { ...p, tool_choice: "required" };
  }
  if (api === "google-interactions") {
    if (!p.tools?.length) return;
    return { ...p, generation_config: { ...p.generation_config, tool_choice: "any" } };
  }
  if (/^google/.test(api) && p.config?.tools?.length) {
    return { ...p, config: { ...p.config, toolConfig: { functionCallingConfig: { mode: "ANY" } } } };
  }
}

/** One log entry as a short line for the prompt. */
function line(e) {
  const t = new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (e.type === "say") return `${t} they said: ${e.text.slice(0, 200)}${e.about ? ` (looking at ${e.about.label})` : ""}`;
  if (e.type === "event") return `${t} they ${e.action === "zoom" ? "opened" : "tapped"} ${e.label || e.action}${e.target ? ` [${e.target}]` : ""}`;
  if (e.type === "screen") return `${t} screen v${e.v} (${e.commit})`;
  if (e.type === "window") return `${t} their window became ${e.size}`;
  if (e.type === "wake") return `${t} you woke${e.why ? `: ${e.why}` : ""}`;
  return `${t} ${e.type}`;
}

function friendly(message = "") {
  return message.split("\n")[0].slice(0, 240);
}
