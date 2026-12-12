// The agent: a stock pi session living in world/, plus one verb of its own: `present`.
// Text is private thought; `present` is speech. Context uses Warm Episode + Screen Rebase:
// strictly append-only while the KV cache is warm, rebasing to the live screen + mind.md on
// cold boundaries (TTL expiry or context watermark).

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, getAgentDir,
  formatSkillsForPrompt, loadSkillsFromDir, createMcpExtension, createCodemodeExtension,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fillById, resolveScreenFile, sizeClass } from "./screen.js";
import {
  clock, exchangesSince, meterLine, projectContext,
  recentAsks, shouldRebase, storyLines,
} from "./context.js";

const AUTH = /no api key|no model selected|authentication failed|unauthori[sz]ed|invalid x-api-key|401/i;
const BRIDGED = "claude-bridge", PREFIX = "mcp__custom-tools__";
const QUICK = "claude-sonnet-5-5";            // for a copy that must answer at once, on a Claude plan
const MAX_WAKE = 24 * 60;  // minutes
const MAKE_FIT = "Make it fit: condense, rearrange, or put depth behind a tap (data-zoom, details, a popover), then present again.";

export async function createAgent({
  world, screen, src, model: modelSpec, thinking, modelRuntime, extensions = [],
  onState, onNotice, onThought = () => {}, onStep = () => {}, aloud = () => [], onNeedsAuth = () => {},
}) {
  const prompt = () => read(join(src, "prompt.md"));

  // skills live inside world/ui/ (components + shadcn guide); cached while warm so prompt prefix stays stable
  let cachedSkills = null;
  const loadSkills = () => {
    const dir = world.path("ui");
    if (!existsSync(dir)) return "";
    const found = loadSkillsFromDir({ dir, source: "world" }).skills;
    return formatSkillsForPrompt(found, "read").trim();
  };

  let lastMind;
  let lastCallAt = 0;
  let lastContext = 0;
  let rebaseAt = 0;
  let rebaseSnapshot = "";
  let mcpTrouble = "";

  const hearMcp = (ctx) => {
    ctx.ui.notify = (text, level) => {
      if (!/^MCP servers need attention/.test(text)) return;
      mcpTrouble = text.replace(/\nRun \/mcp to fix\.$/, "");
      onNotice({ level: level === "error" ? "error" : "info", text: mcpTrouble });
    };
  };

  const buildSnapshot = () => {
    const pages = world.pages();
    const mind = read(world.path("mind.md")) || "(empty: write mind.md)";
    const active = screen.html || read(world.path("ui", screen.file));
    return [
      `Rebased to current world state. Pages in ui/: ${pages.join(", ") || "(none)"}.`,
      `Active screen v${screen.version} (ui/${screen.file}):\n${active}`,
      `Your mind.md:\n${mind}`,
    ].join("\n\n");
  };

  const now = (rebased) => {
    const { width, height, scheme = "dark" } = screen.viewport;
    const when = new Date().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const pages = world.pages();
    const lines = [
      `Now: ${when} (${tz}). They see ui/${screen.file} (v${screen.version}) on a ${width}×${height} px stage, a ${sizeClass(screen.viewport)}, in ${scheme} mode.` +
      (pages.length > 1 ? ` Other pages in ui/: ${pages.filter((p) => p !== screen.file).join(", ")}.` : ""),
    ];
    const crash = world.takeCrash();
    if (crash) {
      lines.push(`Note: promoted version ${crash.sha} crashed (code ${crash.code ?? crash.signal}) and rolled back to ${crash.back}.`);
    }
    if (mcpTrouble) {
      lines.push(`${mcpTrouble}\nThese servers' tools are not available to you; say so on the screen and leave their figures off.`);
    }
    const messages = session?.messages ?? [];
    const asks = recentAsks(messages);
    if (asks.length > 1) {
      lines.push(`What they asked so far, oldest first (still in force unless changed or dropped):\n${asks.join("\n")}`);
    }
    const spoken = aloud();
    if (spoken.length) lines.push(`Said aloud lately, with your voice (another Monad, awake while you build):\n${spoken.join("\n")}`);
    const text = read(world.path("mind.md"));
    if (rebased) {
      lastMind = text;
    } else if (text !== lastMind) {
      lastMind = text;
      lines.push(`Your mind.md:\n${text || "(empty: write mind.md)"}`);
    } else {
      let since = 0, t = 0;
      try {
        t = statSync(world.path("mind.md")).mtimeMs;
        since = exchangesSince(messages, t);
      } catch {}
      lines.push(`mind.md is as above, last changed ${clock(t)}, ${since} exchange${since === 1 ? "" : "s"} ago.`);
    }
    return lines.join("\n\n");
  };

  let cycle = freshCycle();
  const meter = () => meterLine(cycle, session?.model?.contextWindow);
  const bridged = () => session?.model?.provider === BRIDGED;
  const toolName = (name) => (bridged() ? PREFIX + name : name);

  // world/bin/ and src/bin/ on PATH; Monad's node_modules on NODE_PATH for Playwright scripts
  for (const bin of [join(src, "bin"), world.path("bin")]) {
    if (!(process.env.PATH || "").split(delimiter).includes(bin)) {
      process.env.PATH = [bin, process.env.PATH].filter(Boolean).join(delimiter);
    }
  }
  const modules = join(src, "..", "node_modules");
  if (!(process.env.NODE_PATH || "").split(delimiter).includes(modules)) {
    process.env.NODE_PATH = [modules, process.env.NODE_PATH].filter(Boolean).join(delimiter);
  }

  let session;
  let wake = null, wakeTimer = null;

  const extension = (pi) => {
    pi.on("session_start", (_e, ctx) => hearMcp(ctx));

    pi.on("before_agent_start", (e) => {
      if (thinking && pi.getThinkingLevel() !== thinking) pi.setThinkingLevel(thinking);
      const messages = session?.messages ?? [];
      const cold = shouldRebase({
        lastCallAt,
        contextTokens: lastContext,
        contextWindow: session?.model?.contextWindow,
      });
      if (cold && messages.length > rebaseAt) {
        rebaseAt = messages.length;
        rebaseSnapshot = buildSnapshot();
        cachedSkills = null;          // safe to refresh skills when cache is cold
      }
      const sections = e.systemPromptOptions.sections;
      if (bridged()) {
        sections.world = `Your tools reach you through Claude Code, under its prefix: wherever this says present, call ${PREFIX}present (and ${PREFIX}read, ${PREFIX}bash, ${PREFIX}edit, ${PREFIX}write).`;
      }
      sections.skills = (cachedSkills ??= loadSkills());
      return { message: { customType: "monad_now", content: now(cold), display: false } };
    });

    // speech: the one way anything reaches the person
    pi.registerTool({
      name: "present",
      label: "Present",
      description:
        "Show the person a page from ui/. With html, it writes ui/<file> (defaulting to the active page, or filling element #at) " +
        "and streams onto their screen as you write it. With file alone, it switches to an existing page in ui/. " +
        "With neither, it shows the active page as it is on disk. " +
        "A screen that doesn't fit their window isn't shown; you hear what to fix. " +
        "Returns a picture of what they now see plus any errors. Optionally schedule a wake-up.",
      promptSnippet: "Speak: show or stream a page in ui/, or fill one part of it, and see what they see",
      executionMode: "sequential",
      parameters: Type.Object({
        file: Type.Optional(Type.String({ description: "Page filename inside ui/ (e.g. 'home.html', 'flights.html'). Defaults to the currently active page." })),
        at: Type.Optional(Type.String({ description: "Element id on the active page to fill with html, leaving the rest unchanged." })),
        html: Type.Optional(Type.String({ description: "HTML fragment to show. Streams to them while you write it." })),
        wake_in_minutes: Type.Optional(Type.Number({ minimum: 1, maximum: MAX_WAKE, description: "Wake yourself after so many minutes." })),
        why: Type.Optional(Type.String({ description: "What to do when woken, for future you." })),
      }),
      async execute(id, params) {
        const t0 = Date.now();
        const target = params.file ? resolveScreenFile(params.file) : screen.file;
        if (!target) {
          screen.settleStream(id);
          throw new Error(`Invalid screen file "${params.file}". Use a relative filename inside ui/ (e.g. "home.html").`);
        }
        const fullPath = world.path("ui", target);
        if (typeof params.html === "string") {
          const at = params.at?.replace(/^#/, "");
          if (at) {
            if (!existsSync(fullPath)) {
              screen.settleStream(id);
              throw new Error(`ui/${target} does not exist yet; present the whole page first.`);
            }
            const next = fillById(readFileSync(fullPath, "utf8"), at, params.html);
            if (next === null) {
              screen.settleStream(id);
              throw new Error(`There is no element with id="${at}" in ui/${target}; nothing changed. Present the whole page, or pick an id from ui/${target}.`);
            }
            writeFileSync(fullPath, next);
          } else {
            mkdirSync(dirname(fullPath), { recursive: true });
            writeFileSync(fullPath, params.html);
          }
        } else if (!existsSync(fullPath)) {
          screen.settleStream(id);
          throw new Error(`ui/${target} does not exist. Pass html or create ui/${target} first.`);
        }

        // it has to fit before they see it: laid out unseen at their size first
        const unfit = (await screen.proof(readFileSync(fullPath, "utf8"))).filter((p) => p.startsWith("cut off"));
        if (unfit.length) {
          screen.settleStream(id);           // anything already streamed is taken back
          const { width, height } = screen.viewport;
          cycle.presentS += (Date.now() - t0) / 1000;
          return { content: [{ type: "text", text: [
            `Not shown: ui/${target} doesn't fit their ${sizeClass(screen.viewport)} (${width}×${height} stage), and the stage never scrolls. They still see ui/${screen.file} (v${screen.version}).`,
            ...unfit,
            MAKE_FIT,
          ].join("\n") }], details: { shown: false, file: target, problems: unfit } };
        }

        const whole = !params.at || typeof params.html !== "string";
        const wantLook = whole && Boolean(session?.model?.input?.includes("image"));
        cycle.presented = true;
        cycle.presents += 1;
        const report = await screen.present({ stream: id, file: target, look: wantLook, checkControls: !params.at });
        const v = report.v;
        const cut = report.problems.filter((p) => p.startsWith("cut off"));
        cycle.cut = cut.length ? v : null;
        // only commit clean, fitting screens so Alt-arrow history stays crisp
        const commit = !cut.length ? (world.commit(`v${v} ${target}: ${cycle.trigger || "update"}`) ?? world.head()) : null;
        if (commit) pi.appendEntry("monad_screen", { v, file: target, commit });

        const minutes = Number(params.wake_in_minutes);
        if (minutes > 0) {
          setWake({ at: Date.now() + Math.min(minutes, MAX_WAKE) * 60_000, why: String(params.why || "").slice(0, 300) });
        }

        const { width, height, scheme = "dark" } = screen.viewport;
        const seen = `ui/${target} (v${v}) on a ${sizeClass(screen.viewport)} (${width}×${height} stage, ${scheme})`;
        const lines = [report.unseen
          ? `${seen} is up, but Monad isn't open right now; they'll see it when they come back.`
          : cut.length
            ? `NOT FITTING. They now see ${seen}, but part of it is cut off, and the stage never scrolls, so they can't reach it.`
            : `They now see ${seen}.`];
        lines.push(...report.problems);
        if (cut.length) lines.push(MAKE_FIT);
        else if (!report.unseen && !report.problems.length) lines.push("Nothing is cut off or broken.");
        if (minutes > 0) lines.push(`You'll be woken at ${clock(wake.at)}.`);

        const shot = report.image;
        cycle.presentS += (Date.now() - t0) / 1000;
        return {
          content: [
            { type: "text", text: lines.join("\n") },
            ...(shot ? [{ type: "image", data: shot.slice(shot.indexOf(",") + 1), mimeType: "image/jpeg" }] : []),
          ],
          details: { v, file: target, commit, problems: report.problems },
        };
      },
    });

    pi.on("message_update", (e) => {
      const ev = e.assistantMessageEvent;
      if (ev?.type !== "toolcall_delta" && ev?.type !== "toolcall_start") return;
      const call = ev.partial?.content?.[ev.contentIndex];
      if (call?.type === "toolCall" && call.name === "present") {
        screen.stream(call.id, call.arguments?.at?.replace?.(/^#/, ""), call.arguments?.html);
      }
    });

    // each step as it starts, for the voice to say while it waits
    pi.on("tool_execution_start", (e) => { if (!e.parentToolCallId) onStep(e.toolName, e.args); });

    pi.on("tool_execution_end", (e) => {
      if (e.toolName === "present" && e.isError) screen.settleStream(e.toolCallId);
    });

    pi.on("tool_result", (e) => {
      if (e.parentToolCallId || --cycle.waiting !== 0) return;
      const words = e.content.filter((c) => c.type !== "image");
      const pictures = e.content.filter((c) => c.type === "image");
      return { content: [...words, { type: "text", text: `\n${meter()}` }, ...pictures] };
    });

    pi.on("message_end", (e) => {
      const m = e.message;
      if (m.role !== "assistant") return;
      lastCallAt = Date.now();
      cycle.steps.push(Math.round((m.durationMs ?? 0) / 100) / 10);
      cycle.waiting = (m.content || []).filter((c) => c.type === "toolCall").length;
      cycle.tools += cycle.waiting;
      const u = m.usage;
      if (u) {
        cycle.cost += u.cost?.total || 0;
        cycle.wrote += u.output || 0;
        cycle.fresh += u.input || 0;
        cycle.read += u.cacheRead || 0;
        cycle.cached += u.cacheWrite || 0;
        cycle.context = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0);
        lastContext = cycle.context;
      }
      const text = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      if (text) onThought(text);
      if (m.stopReason === "error" || m.stopReason === "aborted" || m.stopReason === "length") {
        for (const c of m.content || []) {
          if (c.type === "toolCall" && c.name === "present") screen.settleStream(c.id);
        }
      }
      if (m.stopReason === "error" && m.errorMessage) {
        if (AUTH.test(m.errorMessage)) onNeedsAuth(m.errorMessage);
        else onNotice({ level: "error", text: friendly(m.errorMessage) });
      }
    });

    pi.on("agent_before_settle", (e) => {
      if (!cycle.trigger || cycle.nudged) return;
      const content = !cycle.presented
        ? `Nothing reached them this turn: your words are private, and no present ran. ${toolName("present")} is available; if the screen should change, call it now. If not, you can stop.`
        : cycle.cut && `v${cycle.cut} is still cut off on their screen, and they can't scroll to the rest. ${MAKE_FIT}`;
      if (!(cycle.nudged = !!content)) return;
      return {
        entries: [...e.entries, { type: "custom_message", customType: "monad_nudge", content, display: false }],
        continue: true,
      };
    });

    pi.on("agent_settled", () => {
      world.commit(`notes: ${cycle.trigger || "turn"}`);
      cycle = freshCycle();
      onState("idle", wake);
    });

    pi.on("session_before_compact", (e) => ({
      compaction: {
        summary: `Your working memory (mind.md):\n\n${read(world.path("mind.md")) || "(empty)"}\n\nRecent story:\n${storyLines(session?.messages ?? []).join("\n")}`,
        firstKeptEntryId: e.preparation.firstKeptEntryId,
        tokensBefore: e.preparation.tokensBefore,
      },
    }));

    pi.on("context", (e) => ({
      messages: projectContext(e.messages, { rebaseAt, snapshot: rebaseSnapshot }),
    }));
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
    sessionManager: SessionManager.continueRecent(world.dir, world.path(".state", "sessions")),
  }));
  await session.bindExtensions?.({});

  // A flag or MONAD_MODEL wins; otherwise the mind they last chose on the connect screen, kept in
  // pi's own folder, so a restart (or a handover) keeps Claude rather than whatever signed in last.
  const chosen = join(agentDir, "monad-model");
  const spec = modelSpec || read(chosen);
  if (spec) {
    const [provider, ...rest] = spec.split("/");
    const model = runtime.getModel(provider, rest.join("/"));
    if (model) await session.setModel(model);
    else if (modelSpec) throw new Error(`Unknown model "${modelSpec}". Use provider/id, for example anthropic/claude-opus-5-5.`);
  }

  // link pi's full transcript into world/log/session.jsonl
  const sessionFile = session.sessionManager?.getSessionFile?.();
  if (sessionFile) {
    const link = world.path("log", "session.jsonl");
    try { rmSync(link, { force: true }); symlinkSync(sessionFile, link); } catch {}
  }

  session.subscribe((e) => {
    if (e.type !== "agent_start") return;
    cycle.started ||= Date.now();
    if (wake && wake.at > Date.now() + 1000) setWake(null);
    onState("working");
  });

  const wakeFile = world.path(".state", "wake.json");
  function setWake(next) {
    clearTimeout(wakeTimer);
    wakeTimer = null;
    wake = next;
    if (next) {
      writeFileSync(wakeFile, JSON.stringify(next));
      wakeTimer = setTimeout(fireWake, Math.max(0, next.at - Date.now()));
    } else {
      rmSync(wakeFile, { force: true });
    }
  }
  function fireWake() {
    const w = wake;
    setWake(null);
    if (!w || session.isStreaming) return;
    cycle.trigger ||= `wake: ${w.why || "check in"}`;
    onState("working");
    run(session.sendCustomMessage(
      { customType: "monad_wake", content: `wake: you asked to be woken now${w.why ? `: ${w.why}` : ""}.`, display: true, details: w },
      { deliverAs: "steer", triggerTurn: true },
    ));
  }
  try { setWake(JSON.parse(readFileSync(wakeFile, "utf8"))); } catch {}

  const run = (p) => p.catch((err) => {
    if (AUTH.test(err.message)) onNeedsAuth(err.message);
    else onNotice({ level: "error", text: friendly(err.message) });
    onState("idle", wake);
  });

  return {
    session,
    runtime,
    /** Keep the mind they chose for the next start. */
    remember(spec) { try { writeFileSync(chosen, `${spec}\n`); } catch {} },
    /**
     * Another Monad: same prompt, mind and world, without the screen. `note` says what is different
     * this time, `tools` are its own, `use` pi's. It stays until closed, and keeps nothing after.
     *   for await (const e of copy.say(words))   { text } as it writes, { step, args } as it acts
     *   copy.stop()                              cuts the answer short; it stays
     */
    async spawn({ note = "", tools = [], use = [], quick = false } = {}) {
      if (!session.model) throw new Error("no model yet");
      const loader = new DefaultResourceLoader({
        cwd: world.dir, agentDir,
        noExtensions: true, additionalExtensionPaths: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
        systemPromptOverride: () => `${prompt()}\n\n${note}`, appendSystemPromptOverride: () => [],
        extensionFactories: [(pi) => { for (const t of tools) pi.registerTool(t); }],
      });
      await loader.reload();
      const { session: copy } = await createAgentSession({ cwd: world.dir, agentDir, modelRuntime: runtime, resourceLoader: loader, tools: [...use, ...tools.map((t) => t.name)], sessionManager: SessionManager.inMemory(world.dir) });
      await copy.bindExtensions?.({});
      // quick: the same family's fast model, where we know it; otherwise the mind they chose
      const swift = quick && bridged() && runtime.getModel(BRIDGED, QUICK);
      await copy.setModel(swift || session.model);
      copy.setThinkingLevel(quick ? "off" : session.thinkingLevel);
      let last = Promise.resolve();
      return {
        async *say(words) {
          await last;                                    // an answer cut short is still winding down
          const heard = [];
          let wake = () => {}, done = false, failed = null;
          const add = (e) => { heard.push(e); wake(); };
          const off = copy.subscribe((e) => {
            if (e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta") add({ text: e.assistantMessageEvent.delta });
            if (e.type === "tool_execution_start") add({ step: e.toolName, args: e.args });
          });
          last = copy.prompt(words).then(() => {
            const m = copy.messages.filter((x) => x.role === "assistant").at(-1);
            if (m?.stopReason === "error") failed = new Error(m.errorMessage || "no answer");
          }, (e) => { failed = e; }).finally(() => { done = true; wake(); });
          try {
            for (;;) {
              while (heard.length) yield heard.shift();
              if (done) break;
              await new Promise((r) => { wake = r; });
            }
          } finally { off(); }
          if (failed) throw failed;
        },
        stop: () => copy.abort(),
        close: () => copy.dispose(),
      };
    },
    get model() {
      return session.model?.provider && session.model.provider !== "unknown"
        ? `${session.model.provider}/${session.model.id}`
        : "not connected yet (sign in on the page)";
    },

    say(text) {
      cycle.trigger ||= text;
      if (session.isStreaming) return run(session.steer(text));
      onState("working");
      return run(session.prompt(text));
    },

    event(ev) {
      const { action, target, label, values } = ev;
      const body = JSON.stringify(Object.fromEntries(
        Object.entries({ action, target, label, values }).filter(([, v]) => v !== undefined && !(typeof v === "object" && !Object.keys(v).length)),
      ));
      const message = { customType: "ui_event", content: `ui_event ${body}`, display: true, details: ev };
      if (ev.deliver === "later") return run(session.sendCustomMessage(message, { deliverAs: "nextTurn" }));
      cycle.trigger ||= `tap: ${label || action}`;
      onState("working");
      return run(session.sendCustomMessage(message, { deliverAs: "steer", triggerTurn: true }));
    },

    window(note) {
      if (session.isStreaming) return;
      cycle.trigger ||= "window resized";
      onState("working");
      return run(session.sendCustomMessage({ customType: "monad_window", content: note, display: true }, { deliverAs: "steer", triggerTurn: true }));
    },

    get wake() { return wake; },
    wakeNow() { fireWake(); },
    /** Force a cold-boundary rebase on the next turn (useful for tests). */
    forceRebase() { lastCallAt = 1; },
    stop() { return session.abort(); },
    async dispose() {
      clearTimeout(wakeTimer);
      await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
    },
  };
}

function freshCycle() {
  return {
    presented: false, nudged: false, cut: null, trigger: "",
    started: 0, steps: [], presents: 0, presentS: 0, tools: 0,
    cost: 0, context: 0, wrote: 0, fresh: 0, read: 0, cached: 0, waiting: 0,
  };
}

const read = (path) => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };
const friendly = (message = "") => message.split("\n")[0].slice(0, 240);
