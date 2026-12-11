// The agent: a stock pi session with the world as its working directory, plus one small
// extension that gives it one verb of its own, `present`. Text is thought; present is speech.
//   present   screen/view.html is a private draft until the agent presents it. Presenting shows
//             it to the person, hands back what they now see (a picture at their window and
//             theme, plus anything cut off or broken), and commits it as a version. A present
//             can carry its own HTML for the whole screen or one part (`at`): that HTML streams
//             onto the screen as the model writes it, so the agent speaks in sentences, a frame
//             first and each part as it's ready. Its turn ends when it stops calling tools.
//   thought   plain text is the agent's inner voice: it stays in its context and in the log,
//             and never reaches the person. A turn that ends without presenting is nudged once.
//   meter     every step ends with one line of what the turn has cost so far: seconds, steps,
//             context size, money. Nothing is decided for the agent; it just sees the bill.
//   context   past copies of the screen and past pictures shrink to stubs, only recent
//             exchanges stay, and compaction keeps the agent's own mind.md instead of a summary

import { existsSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, getAgentDir,
  formatSkillsForPrompt, loadSkillsFromDir, createMcpExtension, createCodemodeExtension,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fillById, sizeClass } from "./screen.js";

const VIEW = /(^|\/)screen\/view\.html$/;
const DATA = /(^|\/)screen\/data\.json$/;
const WINDOW = 8;          // recent exchanges kept verbatim; mind.md and the log carry the rest
const AUTH = /no api key|no model selected|authentication failed|unauthori[sz]ed|invalid x-api-key|401/i;
const NUDGE = "Nothing reached them this turn: your words are private, and no present ran. $present is available; if the screen should change, call it now. If not, you can stop.";
// Through the Claude bridge, Claude Code sees every tool under an MCP prefix, so "present" in the
// prompt isn't the name it can call. Saying the real name once keeps the first call from missing.
const BRIDGED = "claude-bridge", PREFIX = "mcp__custom-tools__";
const CUT = "v$v is still cut off on their screen, and they can't scroll to the rest. Make it fit and present again.";
const LOOKUP = /\b(web|mcp)\b/;   // a shell command that reaches the world: bin/web, bin/mcp
const UNLOOKED = "No web or mcp lookup ran this turn, so the figures on screen come from an earlier lookup, from what they gave you, or from memory.";
const MAX_WAKE = 24 * 60;  // minutes
const STARTS = new Set(["ui_event", "monad_wake", "monad_window"]);   // what can begin an exchange

export async function createAgent({ world, screen, here, model: modelSpec, thinking, modelRuntime, extensions = [], onState, onNotice, onThought = () => {}, onNeedsAuth = () => {} }) {
  // the prompt is a file in the world (AGENTS.md): readable, forkable, and the agent's to refine
  const prompt = () => read(world.path("AGENTS.md")) || read(join(here, "..", "world", "AGENTS.md"));

  // pieces are pi skills, rescanned every run: Monad's own (served from the app), one per MCP
  // server, any the world copied to change, and the agent's own in screen/local/; by name, the nearer one wins
  const skills = () => {
    const byName = new Map();
    for (const dir of [join(here, "..", "world", "ui"), world.path("ui"), world.path("screen", "local")])
      if (existsSync(dir)) for (const skill of loadSkillsFromDir({ dir, source: "world" }).skills) byName.set(skill.name, skill);
    return formatSkillsForPrompt([...byName.values()], "read").trim();
  };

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
  const meter = () => meterLine(cycle, session?.model?.contextWindow);
  const bridged = () => session?.model?.provider === BRIDGED;
  const toolName = (name) => (bridged() ? PREFIX + name : name);
  function freshCycle() { return { presented: false, nudged: false, cut: null, looked: false, trigger: "", started: 0, steps: [], presents: 0, presentS: 0, tools: 0, cost: 0, context: 0, wrote: 0, waiting: 0 }; }

  // the world's bin/ is the agent's own toolbox, on PATH; its scripts can require Monad's packages (Playwright)
  const bin = world.path("bin");
  if (!(process.env.PATH || "").split(delimiter).includes(bin)) process.env.PATH = [bin, process.env.PATH].filter(Boolean).join(delimiter);
  const modules = join(here, "..", "node_modules");
  if (!(process.env.NODE_PATH || "").split(delimiter).includes(modules)) process.env.NODE_PATH = [modules, process.env.NODE_PATH].filter(Boolean).join(delimiter);

  // a wake-up the agent asked for when presenting; survives restarts in .monad/wake.json
  const wakeFile = world.path(".monad", "wake.json");
  let wake = null, wakeTimer = null;
  const setWake = (next) => {
    clearTimeout(wakeTimer); wakeTimer = null; wake = next;
    if (next) { writeFileSync(wakeFile, JSON.stringify(next)); wakeTimer = setTimeout(fireWake, Math.max(0, next.at - Date.now())); }
    else rmSync(wakeFile, { force: true });
  };
  let fireWake = () => {};
  let session;

  const extension = (pi) => {
    // every run starts from the same things: the world's facts, my mind, the recent story, my pieces
    pi.on("before_agent_start", (e) => {
      // every run thinks at Monad's level, whatever level a model switch brought with it
      if (thinking && pi.getThinkingLevel() !== thinking) pi.setThinkingLevel(thinking);
      const { width, height, scheme = "dark" } = screen.viewport;
      const sections = e.systemPromptOptions.sections;
      sections.world =
        `Stage: ${width}×${height} px, a ${sizeClass(screen.viewport)}, in ${scheme} mode. ` +
        `Now: ${new Date().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" })} (${Intl.DateTimeFormat().resolvedOptions().timeZone}). ` +
        `They see screen v${screen.version}.` +
        (bridged() ? `\nYour tools reach you through Claude Code, under its prefix: wherever this says present, call ${PREFIX}present (and ${PREFIX}read, ${PREFIX}bash, ${PREFIX}edit, ${PREFIX}write).` : "");
      sections.mind = mind();
      sections.recent = world.lastLines(8).map(line).join("\n") || "(nothing yet)";
      sections.skills = skills();
    });

    // speech: the one way anything reaches the person
    pi.registerTool({
      name: "present",
      label: "Present",
      description:
        "Show the person your screen. With html, it becomes the screen (or, with at, the inside of the element with that id) and " +
        "streams onto their screen as you write it, each element appearing once it's whole. Without html, it shows " +
        "screen/view.html as it is now, your private draft. Either way view.html then holds what they see. " +
        "A screen that doesn't fit their window isn't shown; you hear what to fix. " +
        "Returns what they now see: a picture of their screen, and anything broken. " +
        "Present again to refine or to fill in more. Optionally ask to be woken later, without them asking.",
      promptSnippet: "Speak: show the person a screen, or fill one part of it, and see what they see",
      executionMode: "sequential",   // a write in the same batch lands first
      parameters: Type.Object({
        at: Type.Optional(Type.String({ description: "The id of an element on the screen to fill with html, leaving the rest as it is. Leave out for the whole screen." })),
        html: Type.Optional(Type.String({ description: "The HTML to show. It streams to them while you write it." })),
        wake_in_minutes: Type.Optional(Type.Number({ minimum: 1, maximum: MAX_WAKE, description: "Come back to this after so many minutes: a countdown ending, a price to recheck, a nudge you promised." })),
        why: Type.Optional(Type.String({ description: "What to do when woken, for future you." })),
      }),
      async execute(id, params) {
        const t0 = Date.now();
        if (typeof params.html === "string") {
          const file = world.path("screen", "view.html");
          const at = params.at?.replace(/^#/, "");
          const next = at ? fillById(readFileSync(file, "utf8"), at, params.html) : params.html;
          if (next === null) {
            screen.settleStream(id);
            throw new Error(`There is no element with id="${at}" on the screen to fill; nothing changed. Present the whole screen, or pick an id from screen/view.html.`);
          }
          writeFileSync(file, next);
        }
        // it has to fit before they see it: laid out unseen at their size first
        const html = readFileSync(world.path("screen", "view.html"), "utf8");
        const unfit = (await screen.proof(html)).filter((p) => p.startsWith("cut off"));
        if (unfit.length) {
          screen.settleStream(id);           // anything already streamed is taken back
          const { width, height } = screen.viewport;
          cycle.presentS += (Date.now() - t0) / 1000;
          return { content: [{ type: "text", text: [
            `Not shown: it doesn't fit their ${sizeClass(screen.viewport)} (${width}×${height} stage), and the stage never scrolls. They still see v${screen.version}.`,
            ...unfit,
            "Make it fit (condense, rearrange, or put depth behind a tap: data-zoom, details, a popover) and present again.",
          ].join("\n") }], details: { shown: false, problems: unfit } };
        }
        cycle.presented = true; cycle.presents += 1;
        const whole = !params.at || typeof params.html !== "string";
        const v = screen.present(id);
        const report = await screen.reportFor(v);
        const commit = world.commit(cycle.trigger || `v${v}`) ?? world.head();
        world.log({ type: "screen", v, commit });
        pi.appendEntry("monad_screen", { v, commit });      // pi's tree can replay the screen too

        const minutes = Number(params.wake_in_minutes);
        if (minutes > 0) setWake({ at: Date.now() + Math.min(minutes, MAX_WAKE) * 60_000, why: String(params.why || "").slice(0, 300) });

        const { width, height, scheme = "dark" } = screen.viewport;
        const cut = report.problems.filter((p) => p.startsWith("cut off"));
        cycle.cut = cut.length ? v : null;
        const seen = `v${v} on a ${sizeClass(screen.viewport)} (${width}×${height} stage, ${scheme})`;
        const lines = [report.unseen
          ? `v${v} is up, but Monad isn't open right now; they'll see it when they come back.`
          : cut.length
            ? `NOT FITTING. They now see ${seen}, but part of it is cut off, and the stage never scrolls, so they can't reach it.`
            : `They now see ${seen}.`];
        lines.push(...report.problems);
        if (cut.length) lines.push("Make it fit before you stop: condense, rearrange, or put depth behind a tap (data-zoom, details, a popover). Then present again.");
        else if (!report.unseen && !report.problems.length) lines.push("Nothing is cut off or broken.");
        // figures on screen with nothing looked up this turn: a fact for the agent to weigh
        if (!cycle.looked && /\d/.test(html.replace(/<(script|style)\b[\s\S]*?<\/\1>|<[^>]*>|&#?\w+;/gi, " "))) lines.push(UNLOOKED);
        if (minutes > 0) lines.push(`You'll be woken at ${clock(wake.at)}.`);
        // a filled-in part comes back as words alone, unless something broke: the rhythm stays quick
        const look = !report.unseen && (whole || report.problems.length) && session?.model?.input?.includes("image");
        const shot = look ? await screen.look() : null;
        const picture = shot ? { type: "image", data: shot.slice(shot.indexOf(",") + 1), mimeType: "image/jpeg" } : null;
        cycle.presentS += (Date.now() - t0) / 1000;
        return { content: [{ type: "text", text: lines.join("\n") }, ...(picture ? [picture] : [])], details: { v, commit, problems: report.problems } };
      },
    });

    // speech streams: a present's html reaches the screen while the model is still writing it
    pi.on("message_update", (e) => {
      const ev = e.assistantMessageEvent;
      if (ev?.type !== "toolcall_delta" && ev?.type !== "toolcall_start") return;
      const call = ev.partial?.content?.[ev.contentIndex];
      if (call?.type === "toolCall" && call.name === "present") screen.stream(call.id, call.arguments?.at?.replace?.(/^#/, ""), call.arguments?.html);
    });
    // and a present that never lands is taken back
    pi.on("tool_execution_end", (e) => { if (e.toolName === "present" && e.isError) screen.settleStream(e.toolCallId); });

    pi.on("tool_result", (e) => {
      const add = [];
      if (e.toolName === "bash" && LOOKUP.test(e.input?.command || "")) cycle.looked = true;
      // data.json is live; a broken edit is worth knowing about at once
      if (["write", "edit"].includes(e.toolName) && DATA.test(e.input?.path || "")) {
        screen.syncData();
        if (screen.dataError) add.push(screen.dataError);
      }
      // the meter rides on the step's last result, so it is written once and stays cache-stable
      if (--cycle.waiting === 0) add.push(meter());
      if (!add.length) return;
      const words = e.content.filter((c) => c.type !== "image"), pictures = e.content.filter((c) => c.type === "image");
      return { content: [...words, { type: "text", text: `\n${add.join("\n")}` }, ...pictures] };   // a picture stays last
    });

    // thought: kept, logged, never shown (unless the person opens the inner-voice view)
    pi.on("message_end", (e) => {
      const m = e.message;
      if (m.role !== "assistant") return;
      cycle.steps.push(Math.round((m.durationMs ?? 0) / 100) / 10);          // seconds per model call, for the turn record
      cycle.waiting = (m.content || []).filter((c) => c.type === "toolCall").length;
      cycle.tools += cycle.waiting;
      const u = m.usage;
      if (u) { cycle.cost += u.cost?.total || 0; cycle.wrote += u.output || 0; cycle.context = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0); }
      const text = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      if (text) { world.log({ type: "thought", text: text.slice(0, 4000) }); onThought(text); }
      if (m.stopReason === "error" || m.stopReason === "aborted" || m.stopReason === "length")
        for (const c of m.content || []) if (c.type === "toolCall" && c.name === "present") screen.settleStream(c.id);
      if (m.stopReason === "error" && m.errorMessage) {
        if (AUTH.test(m.errorMessage)) onNeedsAuth(m.errorMessage);
        else onNotice({ level: "error", text: friendly(m.errorMessage) });
      }
    });

    // A turn that never presented gets one reminder, naming the tool exactly as the model sees it.
    pi.on("agent_before_settle", (e) => {
      if (!cycle.trigger || cycle.nudged) return;
      const content = !cycle.presented ? NUDGE.replace("$present", toolName("present")) : cycle.cut ? CUT.replace("$v", cycle.cut) : null;
      if (!content) return;
      cycle.nudged = true;
      return {
        entries: [...e.entries, { type: "custom_message", customType: "monad_nudge", content, display: false }],
        continue: true,
      };
    });

    pi.on("agent_settled", () => {
      world.commit(`notes: ${cycle.trigger || "turn"}`);    // mind.md and anything else it touched
      // how the turn went, so slowness has a shape: total seconds, each model call, tools, presents
      if (cycle.started) world.log({ type: "turn", s: Math.round((Date.now() - cycle.started) / 100) / 10, calls: cycle.steps, tools: cycle.tools, presents: cycle.presents, presentS: Math.round(cycle.presentS * 10) / 10, context: cycle.context, wrote: cycle.wrote, cost: Math.round(cycle.cost * 1000) / 1000, model: session?.model?.id, thinking: session?.thinkingLevel });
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

    // context: only the current draft and the latest picture cost tokens. Earlier ones shrink to
    // stubs, but only before the current run: the prompt cache breaks at a run's start anyway,
    // so within a run the history stays byte-stable and every step reads it from cache.
    pi.on("context", (e) => {
      const starts = e.messages.map((m, i) => (m.role === "user" || (m.role === "custom" && STARTS.has(m.customType))) ? i : -1).filter((i) => i >= 0);
      const run = starts.at(-1) ?? 0;
      const cut = starts.length > WINDOW ? starts[starts.length - WINDOW] : 0;   // keep the last few exchanges, cut where one begins
      const calls = [];
      let lastLook = null;
      e.messages.forEach((m, i) => {
        if (m.role === "assistant") for (const c of m.content || []) {
          if (c.type !== "toolCall") continue;
          if ((VIEW.test(c.arguments?.path || "") && ["write", "read"].includes(c.name)) || (c.name === "present" && typeof c.arguments?.html === "string")) calls.push([c, i]);
        }
        if (m.role === "toolResult" && m.toolName === "present" && m.content?.some((c) => c.type === "image")) lastLook = m;
      });
      const stale = new Set(calls.slice(0, -1).filter(([, i]) => i < run).map(([c]) => c));
      const staleIds = new Set([...stale].map((c) => c.id));
      let n = 0;
      const shrink = (c) => c.name === "present"
        ? { ...c, arguments: { ...c.arguments, html: `[earlier screen html, ${c.arguments.html.length} chars; superseded, see screen/view.html]` } }
        : { ...c, arguments: { ...c.arguments, content: `[an earlier draft, ${c.arguments.content?.length ?? 0} chars; superseded, see screen/view.html]` } };
      const messages = e.messages.map((m, i) => {
        if (i >= run) return m;
        if (m.role === "assistant" && m.content?.some((c) => stale.has(c) && (c.name === "write" || c.name === "present"))) {
          n++;
          return { ...m, content: m.content.map((c) => stale.has(c) && (c.name === "write" || c.name === "present") ? shrink(c) : c) };
        }
        if (m.role === "toolResult" && staleIds.has(m.toolCallId) && m.toolName === "read") {
          n++;
          return { ...m, content: [{ type: "text", text: "[an earlier read of the draft; superseded, see screen/view.html]" }] };
        }
        if (m.role === "toolResult" && m.toolName === "present" && m !== lastLook && m.content?.some((c) => c.type === "image")) {
          n++;
          return { ...m, content: [...m.content.filter((c) => c.type !== "image"), { type: "text", text: "[picture of an earlier version]" }] };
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
    extensionFactories: [extension, createMcpExtension(), createCodemodeExtension()],
  });
  await loader.reload();

  const runtime = modelRuntime ?? await ModelRuntime.create();
  ({ session } = await createAgentSession({
    cwd: world.dir, agentDir,
    modelRuntime: runtime,
    resourceLoader: loader,
    tools: ["+present"],
    sessionManager: SessionManager.continueRecent(world.dir, world.path(".monad", "sessions")),
  }));
  await session.bindExtensions?.({});

  // Resolve the model only now: extension providers (such as claude-bridge) register on bind.
  if (modelSpec) {
    const [provider, ...rest] = modelSpec.split("/");
    const model = runtime.getModel(provider, rest.join("/"));
    if (!model) throw new Error(`Unknown model "${modelSpec}". Use provider/id, for example anthropic/claude-opus-5-5.`);
    await session.setModel(model);
  }

  // pi's own session file is the full transcript; link it into the world so the agent can grep it
  const file = session.sessionManager?.getSessionFile?.();
  if (file) {
    const link = world.path("log", "session.jsonl");
    try { rmSync(link, { force: true }); symlinkSync(file, link); } catch {}
  }

  session.subscribe((e) => { if (e.type === "agent_start") { cycle.started ||= Date.now(); if (wake && wake.at > Date.now() + 1000) setWake(null); onState("working"); } });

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
    // session_shutdown lets extensions let go (pi's MCP closes its servers)
    async dispose() { clearTimeout(wakeTimer); await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); },
  };
}

/** One line of what this turn has cost so far. */
// Tokens written are where a turn's seconds go; money shows only where the provider prices it
// (a Claude plan through the bridge has no per-turn price).
function meterLine({ started, steps, context, wrote, cost }, window) {
  const s = started ? Math.round((Date.now() - started) / 1000) : 0;
  const k = (n) => n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n);
  return `[meter] ${s}s into this turn, step ${steps.length}, context ${k(context)}${window ? ` of ${k(window)}` : ""} tokens, wrote ${k(wrote)}${cost > 0 ? `, $${cost.toFixed(2)} so far` : ""}`;
}

const read = (path) => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };
const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** One log entry as a short line for the prompt. */
function line(e) {
  const t = new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (e.type === "say") return `${t} they said: ${e.text.slice(0, 200)}${e.about ? ` (looking at ${e.about.label})` : ""}`;
  if (e.type === "event") return `${t} they ${e.action === "zoom" ? "opened" : "tapped"} ${e.label || e.action}${e.target ? ` [${e.target}]` : ""}`;
  if (e.type === "screen") return `${t} screen v${e.v} (${e.commit})`;
  if (e.type === "window") return `${t} their screen changed from ${e.from} to ${e.to} (${e.size})`;
  if (e.type === "wake") return `${t} you woke${e.why ? `: ${e.why}` : ""}`;
  if (e.type === "turn") return `${t} that turn took ${e.s}s`;
  if (e.type === "thought") return `${t} you thought: ${e.text.replace(/\s+/g, " ").slice(0, 160)}`;
  return `${t} ${e.type}`;
}

function friendly(message = "") {
  return message.split("\n")[0].slice(0, 240);
}
