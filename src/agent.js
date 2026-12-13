// The agent: a stock pi session living in world/, plus one verb of its own: `present`.
// Text is private thought; `present` is speech. Context is pi's own: the conversation only
// grows, and pi compacts its older part into a summary near the limit. pi's session runtime
// starts a new conversation or returns to an earlier one; the world is shared by all of them.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import {
  createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices,
  ModelRuntime, SessionManager, getAgentDir, createMcpExtension, createCodemodeExtension,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fillById, resolveScreenFile, sizeClass } from "./screen.js";
import { BRIDGE_PROVIDER, OPUS } from "./auth.js";

const AUTH = /no api key|no model selected|authentication failed|unauthori[sz]ed|invalid x-api-key|401/i;
const PREFIX = "mcp__custom-tools__";
const MAX_WAKE = 24 * 60;  // minutes
const MAKE_FIT = "Make it fit: shorter text, tighter rows, fewer columns, cq units; then present again.";

export async function createAgent({
  world, screen, src, model: modelSpec, thinking, modelRuntime, extensions, crash,
  onState, onNotice, onThought, onNeedsAuth,
}) {
  let mcpTrouble = "";

  const now = () => {
    const when = new Date().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const lines = [
      `Now: ${when} (${tz}). They see ui/${screen.file} (v${screen.version}).`,
    ];
    if (crash) {
      lines.push(`Note: promoted version ${crash.sha} crashed (code ${crash.code ?? crash.signal}) and rolled back to ${crash.back}.`);
      crash = null;
    }
    if (mcpTrouble) {
      lines.push(`${mcpTrouble}\nThese servers' tools are not available to you; say so on the screen and leave their figures off.`);
    }
    return lines.join("\n\n");
  };

  let cycle = freshCycle();
  const meter = () => meterLine(cycle, session.model?.contextWindow);
  const bridged = () => session.model?.provider === BRIDGE_PROVIDER;
  const toolName = (name) => (bridged() ? PREFIX + name : name);

  // world/bin/ and src/bin/ on PATH; Monad's node_modules on NODE_PATH for Playwright scripts
  const prepend = (key, dir) => {
    const was = process.env[key];
    if (!(was || "").split(delimiter).includes(dir)) process.env[key] = was ? dir + delimiter + was : dir;
  };
  prepend("PATH", join(src, "bin"));
  prepend("PATH", world.path("bin"));
  prepend("NODE_PATH", join(src, "..", "node_modules"));

  let session;
  let wake = null, wakeTimer = null;

  const extension = (pi) => {
    pi.on("session_start", (_e, ctx) => {
      ctx.ui.notify = (text) => {
        if (!/^MCP servers need attention/.test(text)) return;
        mcpTrouble = text.replace(/\nRun \/mcp to fix\.$/, "");
        onNotice({ level: "info", text: mcpTrouble });
      };
    });

    pi.on("before_agent_start", (e) => {
      if (thinking && pi.getThinkingLevel() !== thinking) pi.setThinkingLevel(thinking);
      const sections = e.systemPromptOptions.sections;
      if (bridged()) {
        sections.bridge = `Your tools reach you through Claude Code, under its prefix: wherever this says present, call ${PREFIX}present (and ${PREFIX}read, ${PREFIX}bash, ${PREFIX}edit, ${PREFIX}write).`;
      }
      // pi sends this once and patches it only when a file comes or goes, so the cache holds
      sections.world = world.tree().join("\n");
      return { message: { customType: "monad_now", content: now(), display: false } };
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
        const target = params.file ? resolveScreenFile(params.file) : screen.file;
        if (!target) throw new Error(`Invalid screen file "${params.file}". Use a relative filename inside ui/ (e.g. "home.html").`);
        const fullPath = world.path("ui", target);
        if (typeof params.html === "string") {
          const at = params.at?.replace(/^#/, "");
          if (at) {
            if (!existsSync(fullPath)) throw new Error(`ui/${target} does not exist yet; present the whole page first.`);
            const next = fillById(readFileSync(fullPath, "utf8"), at, params.html);
            if (next === null) {
              throw new Error(`There is no element with id="${at}" in ui/${target}; nothing changed. Present the whole page, or pick an id from ui/${target}.`);
            }
            writeFileSync(fullPath, next);
          } else {
            mkdirSync(dirname(fullPath), { recursive: true });
            writeFileSync(fullPath, params.html);
          }
        } else if (!existsSync(fullPath)) {
          throw new Error(`ui/${target} does not exist. Pass html or create ui/${target} first.`);
        }

        // it has to fit before they see it: laid out unseen at their size first
        const unfit = (await screen.proof(readFileSync(fullPath, "utf8"))).filter((p) => p.startsWith("cut off"));
        if (unfit.length) {
          screen.settleStream(id);           // anything already streamed is taken back
          const { width, height } = screen.viewport;
          return { content: [{ type: "text", text: [
            `Not shown: ui/${target} doesn't fit their ${sizeClass(screen.viewport)} (${width}×${height} stage), and the stage never scrolls. They still see ui/${screen.file} (v${screen.version}).`,
            ...unfit,
            MAKE_FIT,
          ].join("\n") }] };
        }

        const whole = !params.at || typeof params.html !== "string";
        const wantLook = whole && Boolean(session.model?.input?.includes("image"));
        cycle.presented = true;
        const report = await screen.present({ stream: id, file: target, look: wantLook, checkControls: whole });
        const v = report.v;
        const cut = report.problems.filter((p) => p.startsWith("cut off"));
        cycle.cut = cut.length ? v : null;
        // only commit clean, fitting screens so Alt-arrow history stays crisp
        if (!cut.length) {
          world.commit(`v${v} ${target}: ${cycle.trigger || "update"}`);
          keepPicture(report.image);
        }

        if (params.wake_in_minutes) {
          setWake({ at: Date.now() + params.wake_in_minutes * 60_000, why: String(params.why || "").slice(0, 300) });
        }

        const seen = `ui/${target} (v${v})`;
        const lines = [report.unseen
          ? `${seen} is up, but Monad isn't open right now; they'll see it when they come back.`
          : cut.length
            ? `NOT FITTING. They now see ${seen}, but part of it is cut off, and the stage never scrolls, so they can't reach it.`
            : `They now see ${seen}.`];
        lines.push(...report.problems);
        if (cut.length) lines.push(MAKE_FIT);
        else if (!report.unseen && !report.problems.length) lines.push("Nothing is cut off or broken.");
        if (params.wake_in_minutes) lines.push(`You'll be woken at ${clock(wake.at)}.`);

        const shot = report.image;
        return {
          content: [
            { type: "text", text: lines.join("\n") },
            ...(shot ? [{ type: "image", data: shot.slice(shot.indexOf(",") + 1), mimeType: "image/jpeg" }] : []),
          ],
          details: { v, file: target },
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
      cycle.steps += 1;
      cycle.waiting = (m.content || []).filter((c) => c.type === "toolCall").length;
      const u = m.usage;
      if (u) {
        cycle.cost += u.cost?.total || 0;
        cycle.wrote += u.output || 0;
        cycle.fresh += u.input || 0;
        cycle.read += u.cacheRead || 0;
        cycle.cached += u.cacheWrite || 0;
        cycle.context = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0);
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
      if (!content) return;
      cycle.nudged = true;
      return {
        entries: [...e.entries, { type: "custom_message", customType: "monad_nudge", content, display: false }],
        continue: true,
      };
    });

    pi.on("agent_settled", () => {
      world.commit(`turn: ${cycle.trigger || "turn"}`);
      cycle = freshCycle();
      onState("idle", wake);
    });
  };

  const agentDir = getAgentDir();
  const sessionsDir = world.path(".state", "sessions");
  const models = modelRuntime ?? await ModelRuntime.create();
  let model;
  if (modelSpec) {
    const [provider, ...rest] = modelSpec.split("/");
    model = models.getModel(provider, rest.join("/"));
    if (!model) throw new Error(`Unknown model "${modelSpec}". Use provider/id, for example anthropic/${OPUS}.`);
  }
  const resourceLoaderOptions = {
    noExtensions: true, additionalExtensionPaths: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPromptOverride: () => readFileSync(join(src, "prompt.md"), "utf8").trim(),
    appendSystemPromptOverride: () => [],
    extensionFactories: [extension, createMcpExtension(), createCodemodeExtension()],
  };
  const runtime = await createAgentSessionRuntime(async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: models, resourceLoaderOptions });
    const made = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model, tools: ["+present"] });
    return { ...made, services, diagnostics: services.diagnostics };
  }, { cwd: world.dir, agentDir, sessionManager: SessionManager.continueRecent(world.dir, sessionsDir) });

  // each new or reopened session is a fresh AgentSession: bind it as the one we drive
  let unsubscribe = () => {};
  async function bind() {
    unsubscribe();
    session = runtime.session;
    await session.bindExtensions({});
    // The bridge serves Opus with a 1M window, so pi would compact only near 1M; compact near 200k.
    session.settingsManager.applyOverrides({
      compaction: { modelOverrides: { [`${BRIDGE_PROVIDER}/${OPUS}`]: { reserveTokens: 800_000 } } },
    });
    unsubscribe = session.subscribe((e) => {
      if (e.type !== "agent_start") return;
      // a new run supersedes a pending wake; a nudge or queued steer starts the same run again
      if (!cycle.started) {
        cycle.started = Date.now();
        if (wake) setWake(null);
      }
      onState("working");
    });
  }
  await bind();

  // a session's picture: what the person last saw in it, for the sessions drawer
  const picture = (id) => world.path(".state", "shots", `${id}.jpg`);
  function keepPicture(image) {
    if (!image) return;
    mkdirSync(world.path(".state", "shots"), { recursive: true });
    writeFileSync(picture(session.sessionId), Buffer.from(image.slice(image.indexOf(",") + 1), "base64"));
  }
  // a session's screens are the committed versions its presents showed, read from its own record
  const screensOf = (entries, all = world.screens()) => {
    const shown = new Set(entries.flatMap((e) =>
      e.type === "message" && e.message.role === "toolResult" && e.message.toolName === "present" && e.message.details?.v ? [e.message.details.v] : []));
    return all.filter((s) => shown.has(s.v));
  };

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
      { customType: "monad_wake", content: `wake: you asked to be woken now${w.why ? `: ${w.why}` : ""}.`, display: true },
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
    get session() { return session; },
    models,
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
      if (ev.deliver === "later") return run(session.sendCustomMessage(message, { deliverAs: "nextTurn" }));   // context for the next turn, e.g. a card they opened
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
    stop() { return session.abort(); },

    /** The screens this session has shown, oldest first. */
    screens() { return screensOf(session.sessionManager.getEntries()); },

    /** Every session in this world, newest first: its title (the heading of the first screen it
     *  showed, which names what it is about, else its first words), how many screens it showed,
     *  and its picture (where it left off). */
    async sessions() {
      const all = world.screens();
      const list = (await SessionManager.listAll(sessionsDir)).map((info) => {
        const current = info.id === session.sessionId;
        const shown = screensOf((current ? session.sessionManager : SessionManager.open(info.path, sessionsDir)).getEntries(), all);
        const first = shown[0];
        const shot = picture(info.id);
        return {
          id: info.id, current, screens: shown.length, modified: info.modified.toISOString(),
          title: info.name || (first && heading(world.fileAt(first.commit, first.file))) || info.firstMessage.slice(0, 90) || "New session",
          picture: existsSync(shot) ? `/shots/${info.id}.jpg?${+statSync(shot).mtime}` : null,
        };
      });
      // a session is saved once it has said something; until then it is new and current
      if (!list.some((s) => s.current)) list.push({ id: session.sessionId, current: true, screens: 0, modified: new Date().toISOString(), title: "New session", picture: null });
      return list.sort((a, b) => b.modified.localeCompare(a.modified));
    },

    /** Leave this session for an earlier one (by id) or, with none, a new one. */
    async open(id) {
      if (session.isStreaming) await session.abort();
      if (id) {
        const info = (await SessionManager.listAll(sessionsDir)).find((s) => s.id === id);
        if (!info) throw new Error(`There is no session ${id}.`);
        await runtime.switchSession(info.path, { cwdOverride: world.dir });   // the world may have moved since
      } else {
        await runtime.newSession();
      }
      await bind();
      cycle = freshCycle();
      onState("idle", wake);
    },

    keepPicture,
    async dispose() {
      clearTimeout(wakeTimer);
      unsubscribe();
      await runtime.dispose();
    },
  };
}

function freshCycle() {
  return {
    presented: false, nudged: false, cut: null, trigger: "",
    started: 0, steps: 0, waiting: 0,
    cost: 0, context: 0, wrote: 0, fresh: 0, read: 0, cached: 0,
  };
}

const friendly = (message = "") => message.split("\n")[0].slice(0, 240);

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** The first heading of a screen, as plain text. */
function heading(html = "") {
  const m = /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(html);
  return m?.[2].replace(/<[^>]*>/g, "").replace(/&(#\d+|[a-z]+);/gi, (all, e) =>
    e[0] === "#" ? String.fromCodePoint(+e.slice(1)) : ENTITIES[e.toLowerCase()] ?? all).replace(/\s+/g, " ").trim().slice(0, 90) || "";
}

/** One line of what this turn has cost so far (including cache hit rate when reported). */
function meterLine({ started, steps, context, wrote, cost, fresh, read, cached }, window) {
  const s = Math.round((Date.now() - started) / 1000);
  const k = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
  const cachePart = read + cached ? ` (${Math.round((read / (fresh + read + cached)) * 100)}% cached)` : "";
  return `[meter] ${s}s into this turn, step ${steps}, context ${k(context)}${window ? ` of ${k(window)}` : ""} tokens${cachePart}, wrote ${k(wrote)}${cost > 0 ? `, $${cost.toFixed(2)} so far` : ""}`;
}

const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
