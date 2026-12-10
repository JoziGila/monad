// The agent: a stock pi session with the world as its working directory, plus one small
// extension. No new tools. The extension only listens, and adds four things:
//   1. feedback  every tool call that changes screen/ is answered with how it rendered
//   2. streaming a new view.html draws itself on the page while it is being written
//   3. guard     a run that ends in prose and leaves the screen untouched is sent back once
//   4. context   past copies of the screen in the transcript shrink to one-line stubs

import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, getAgentDir,
} from "@earendil-works/pi-coding-agent";

const VIEW = /(^|\/)screen\/view\.html$/;
const WINDOW = 8;          // recent exchanges kept verbatim; mind.md and the log carry the rest
const AUTH = /no api key|no model selected|authentication failed|unauthori[sz]ed|invalid x-api-key|401/i;
const GUARD = "That reply was text, and the person cannot see text. Put it on the screen.";

export async function createAgent({ world, screen, here, model: modelSpec, modelRuntime, extensions = [], onState, onNotice, onNeedsAuth = () => {} }) {
  // the prompt is a file in the world (AGENTS.md): readable, forkable, and the agent's to refine
  const prompt = () => read(world.path("AGENTS.md")) || read(join(here, "..", "world", "AGENTS.md"));
  const index = () => { try { return readFileSync(world.path("ui", "INDEX.md"), "utf8").trim(); } catch { return ""; } };

  let cycle = freshCycle();
  function freshCycle() { return { spoke: false, drew: false, guarded: false, trigger: "", startVersion: screen.version }; }

  const extension = (pi) => {
    // the stage size and the clock are facts about the world, refreshed every run
    // every run starts from the same three things: the world's facts, my mind, the recent log
    pi.on("before_agent_start", (e) => {
      const { width, height } = screen.viewport;
      const now = new Date();
      const sections = e.systemPromptOptions.sections;
      sections.world =
        `Stage: ${width}×${height} px (the person's window; it can change). ` +
        `Now: ${now.toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" })} (${Intl.DateTimeFormat().resolvedOptions().timeZone}).`;
      sections.mind = read(world.path("mind.md")) || "(empty: write mind.md)";
      sections.recent = world.lastLines(14).map(line).join("\n") || "(nothing yet)";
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
      if (!report.problems.length) return;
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

    // 3. guard
    pi.on("agent_before_settle", (e) => {
      if (!cycle.spoke || cycle.drew || cycle.guarded) return;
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
      onState("idle");
    });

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
      const starts = e.messages.map((m, i) => (m.role === "user" || (m.role === "custom" && m.customType === "ui_event")) ? i : -1).filter((i) => i >= 0);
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
    systemPromptOverride: () => `${prompt()}\n\n${index()}`,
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
    tools: ["read", "bash", "edit", "write"],
    sessionManager: SessionManager.continueRecent(world.dir, sessionDir),
  });
  await session.bindExtensions?.({});

  // pi's own session file is the full transcript; link it into the world so the agent can grep it
  const file = session.sessionManager?.getSessionFile?.();
  if (file) {
    const link = world.path("log", "session.jsonl");
    try { rmSync(link, { force: true }); symlinkSync(file, link); } catch {}
  }

  session.subscribe((e) => { if (e.type === "agent_start") onState("working"); });

  const run = (p) => p.catch((err) => {
    if (AUTH.test(err.message)) onNeedsAuth(err.message); else onNotice({ level: "error", text: friendly(err.message) });
    onState("idle");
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

    stop() { return session.abort(); },
    dispose() { session.dispose(); },
  };
}

const read = (path) => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };

/** One log entry as a short line for the prompt. */
function line(e) {
  const t = new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (e.type === "say") return `${t} they said: ${e.text.slice(0, 200)}${e.about ? ` (looking at ${e.about.label})` : ""}`;
  if (e.type === "event") return `${t} they ${e.action === "zoom" ? "opened" : "tapped"} ${e.label || e.action}${e.target ? ` [${e.target}]` : ""}`;
  if (e.type === "screen") return `${t} screen v${e.v} (${e.commit})`;
  return `${t} ${e.type}`;
}

function friendly(message = "") {
  return message.split("\n")[0].slice(0, 240);
}
