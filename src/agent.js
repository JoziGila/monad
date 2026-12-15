// The agent: one stock pi session living in world/, the one mind that hears everything (typed,
// tapped, spoken) and the only one that speaks. Its plain text is its voice: spoken aloud while
// they talk, a caption above the box while they type. present is the screen. Scratch work goes in
// its thinking, never in text.
//
// Slow work goes to subagents: plain `pi` runs it starts from its shell, with a brief and a model
// of its choosing. Anything that drops a file in inbox/ (a subagent done in the background, a long
// download, a watcher) wakes it, like a tap. Context is pi's own: the conversation only grows, and
// pi compacts its older part into a summary near the limit. pi's session runtime starts a new
// conversation or returns to an earlier one; the world is shared by all of them.
//
// Trust: what they say aloud arrives as their words, the same as typing. An inbox file arrives
// marked as the inbox's, never as theirs.

import hush from "./hush.js";
import { stepsFile } from "./steps.js";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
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
const GUIDE_CHARS = 16_000; // of one MCP server's own instructions in the prompt
const SCRIPT_TOKENS = 25_000; // a codemode script's output kept whole, unless it says otherwise: a guide page arrives uncut
// beside each spoken line, where it weighs most: speech is heard only once it is written, so a
// screen drawn first is silence they wait through (3-4 s at "what is the capital of Albania?")
const SPOKEN = "Said aloud: say your answer first, a short sentence, before any tool; the screen after.";
const INBOX_CHARS = 4000;  // of one inbox file told to the mind

// Each MCP server's own instructions, whole. pi names a server by their first line only, and the
// rest is how the server asks to be used: which pages to read first, what to ask before building.
// Runs after pi's MCP extension, which waits for the servers, so their tools are registered.
// A server still connecting is named in pi's mcp_servers section; wait a little for its tools.
const GUIDE_WAIT_MS = 5000;
// Only the first prompt waits: a server that needs a sign-in or is down stays in mcp_servers, and
// waiting on it every prompt would add GUIDE_WAIT_MS to every turn. Later prompts pick up a server
// that connected meanwhile, as pi patches a changed section.
const serverGuides = (pi) => {
  let waited = false;
  pi.on("before_agent_start", async (e) => {
    const sections = e.systemPromptOptions.sections;
    const namespaces = () => new Set(pi.getAllTools().map((tool) => tool.namespace?.name).filter(Boolean));
    const pending = waited ? [] : [...(sections.mcp_servers ?? "").matchAll(/^- (\S+) \(/gm)].map((m) => m[1]);
    waited = true;
    for (const until = Date.now() + GUIDE_WAIT_MS; pending.some((name) => !namespaces().has(name)) && Date.now() < until;) {
      await new Promise((r) => setTimeout(r, 100));
    }
    const guides = new Map();
    for (const tool of pi.getAllTools()) {
      const { name, instructions } = tool.namespace ?? {};
      if (instructions?.trim()) guides.set(name, instructions.trim());
    }
    const text = [...guides].sort(([a], [b]) => a.localeCompare(b)).map(([name, guide]) => {
      const cut = guide.length > GUIDE_CHARS
        ? `${guide.slice(0, GUIDE_CHARS)}\n… (cut here; the whole guide: describeNamespace("${name}") in a codemode script)` : guide;
      return `<server name="${name}">\n${cut}\n</server>`;
    }).join("\n");
    if (text) sections.mcp_guides = `How each MCP server asks to be used, in its own words. Follow it as you would a page of mind/.\n${text}`;
    else delete sections.mcp_guides;
  });
};
/** A codemode script keeps up to SCRIPT_TOKENS of output unless its first line sets its own. */
export function scriptLimit(toolName, input) {
  const code = input?.code;
  if (/codemode$/.test(toolName) && typeof code === "string" && !/^\s*\/\/\s*@options:/.test(code)) {
    input.code = `// @options: {"max_output_tokens": ${SCRIPT_TOKENS}}\n${code}`;
  }
  return input;
}
const MAKE_FIT = "Make it fit: shorter text, tighter rows, fewer columns, cq units; then present again. It stays in view, faded where it is cut, until you do.";

export async function createAgent({
  world, screen, src, model: modelSpec, thinking, modelRuntime, extensions,
  onState, onNotice, onNeedsAuth, onSpeech = () => {}, onStep = () => {}, listening = () => false, onNews = null,
}) {
  let mcpTrouble = "";
  let heardAt = 0, away = 0;   // when they last said or did something, and how long they had been away before this
  const markHeard = () => { const t = Date.now(); away = heardAt ? t - heardAt : 0; heardAt = t; };
  const ago = (ms) => (ms >= 48 * 3600_000 ? `${Math.round(ms / 86400_000)} days` : ms >= 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.round(ms / 60_000)} min`);

  // The world's files, told in the note of now rather than the system prompt, so a new file never
  // breaks the prompt cache: all of them once per conversation, then only what came or went.
  let known = null;
  const worldNews = () => {
    const files = world.tree();
    if (!known) { known = new Set(files); return `Your world's files:\n${files.join("\n")}`; }
    const came = files.filter((f) => !known.has(f)), went = [...known].filter((f) => !files.includes(f));
    known = new Set(files);
    return [came.length && `New in your world: ${came.join(", ")}`, went.length && `Gone from your world: ${went.join(", ")}`].filter(Boolean).join("\n");
  };

  const now = () => {
    const when = new Date().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const { width, height } = screen.viewport;
    const lines = [
      `Now: ${when} (${tz}). They see ui/${screen.file} (v${screen.version}) on a ${sizeClass(screen.viewport)} stage of ${width}×${height}.${away >= 30 * 60_000 ? ` Their last word before this was ${ago(away)} ago.` : ""}`,
      listening() ? "They are talking with you aloud: your text is spoken as you write it." : "",
    ];
    away = 0;
    if (wake) lines.push(`You asked to be woken at ${clock(wake.at)}${wake.why ? `: ${wake.why}` : ""}. It holds until then, unless you set another or clear it (wake_in_minutes 0).`);
    if (mcpTrouble) lines.push(`${mcpTrouble}\nThese servers' tools are not available to you; say so on the screen and leave their figures off.`);
    const files = worldNews();
    if (files) lines.push(files);
    return lines.filter(Boolean).join("\n\n");
  };

  const cycle = { current: freshCycle() };
  const bridged = () => session.model?.provider === BRIDGE_PROVIDER;

  // world/bin/ and src/bin/ (web, proof, pi) on PATH; Monad's node_modules on NODE_PATH for Playwright scripts
  const prepend = (key, dir) => {
    const was = process.env[key];
    if (!(was || "").split(delimiter).includes(dir)) process.env[key] = was ? dir + delimiter + was : dir;
  };
  prepend("PATH", join(src, "bin"));
  prepend("PATH", world.path("bin"));
  prepend("NODE_PATH", join(src, "..", "node_modules"));
  process.env.MONAD_ENGINE = join(src, "..");   // where an engine pull request starts from

  let session;
  let wake = null, wakeTimer = null;
  let heard = null;   // resolves when what they last said aloud has an answer: true once words were spoken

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
      return { message: { customType: "monad_now", content: now(), display: false } };
    });

    // a codemode script keeps its whole output unless it asks otherwise: a guide page read in one
    // script arrives uncut, not with its middle (often the part that matters) left out
    pi.on("tool_call", (e) => scriptLimit(e.toolName, e.input));
    hush(pi);   // and no shell of its own ever holds a key

    // the screen
    pi.registerTool({
      name: "present",
      label: "Present",
      description:
        "Show the person a page from ui/. With html, it writes ui/<file> (defaulting to the active page, or filling element #at) " +
        "and streams onto their screen as you write it. With file alone, it switches to an existing page in ui/ (one a subagent built, say). " +
        "With at and part, it fills element #at with a part a subagent built (a file in ui/). " +
        "With neither, it shows the active page as it is on disk. " +
        "Returns a picture of what they now see plus anything cut off or broken. Optionally schedule a wake-up.",
      promptSnippet: "Show or stream a page in ui/, or fill one part of it, and see what they see",
      executionMode: "sequential",
      parameters: Type.Object({
        file: Type.Optional(Type.String({ description: "Page filename inside ui/ (e.g. 'home.html', 'flights.html'). Defaults to the currently active page." })),
        at: Type.Optional(Type.String({ description: "Element id on the active page to fill with html, leaving the rest unchanged." })),
        html: Type.Optional(Type.String({ description: "HTML fragment to show. Streams to them while you write it." })),
        part: Type.Optional(Type.String({ description: "With at: a file in ui/ (e.g. 'parts/flights.html') whose HTML fills #at." })),
        wake_in_minutes: Type.Optional(Type.Number({ minimum: 0, maximum: MAX_WAKE, description: "Wake yourself after so many minutes; 0 clears a wake you set." })),
        why: Type.Optional(Type.String({ description: "What to do when woken, for future you." })),
      }),
      async execute(id, params) {
        const target = params.file ? resolveScreenFile(params.file) : screen.file;
        if (!target) throw new Error(`Invalid screen file "${params.file}". Use a relative filename inside ui/ (e.g. "home.html").`);
        const fullPath = world.path("ui", target);
        // its own whole page comes back as a picture; a ready page (file alone) or part is not judged again
        const written = !params.at && (typeof params.html === "string" || !params.file);
        if (params.part && typeof params.html !== "string") {
          const part = resolveScreenFile(params.part);
          if (!params.at || !part || !existsSync(world.path("ui", part))) throw new Error(`A part goes with at, and must be a file in ui/ ("${params.part}" isn't).`);
          params.html = readFileSync(world.path("ui", part), "utf8");
        }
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

        // what was drawn stays drawn: a page that doesn't fit is shown faded where it is cut, and refined in place
        // a page or part a subagent proofed is ready: no picture to judge again
        const wantLook = written && Boolean(session.model?.input?.includes("image"));
        cycle.current.presented = true;
        const report = await screen.present({ stream: id, file: target, look: wantLook });
        const v = report.v;
        const cut = report.problems.filter((p) => p.startsWith("cut off"));
        cycle.current.cut = cut.length ? v : null;
        // only commit clean, fitting screens so Alt-arrow history stays crisp
        if (!cut.length) {
          await world.commit(`v${v} ${target}: ${cycle.current.trigger || "update"}`);
          keepPicture(report.image);
        }

        if (params.wake_in_minutes !== undefined) {
          setWake(params.wake_in_minutes > 0 ? { at: Date.now() + params.wake_in_minutes * 60_000, why: String(params.why || "").slice(0, 300) } : null);
        }

        const seen = `ui/${target} (v${v})`;
        const lines = [report.unseen
          ? `${seen} is up, but Monad isn't open right now; they'll see it when they come back.`
          : cut.length
            ? `NOT FITTING. They now see ${seen}, but part of it is cut off, and the stage never scrolls, so they can't reach it.`
            : `They now see ${seen}.`];
        lines.push(...report.problems);
        if (cut.length) lines.push(MAKE_FIT);
        else if (!report.problems.length && (!report.unseen || report.image)) lines.push("Nothing is cut off or broken.");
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

    // its words, as they are written: a caption, and spoken while they talk
    pi.on("message_update", (e) => {
      const ev = e.assistantMessageEvent;
      if (ev?.type === "text_delta" || ev?.type === "text_end") {
        const part = ev.partial?.content?.[ev.contentIndex];
        if (part?.type === "text") {
          const done = ev.type === "text_end";
          if (!part.text.trim()) return;   // nothing said yet (or at all): no words to show or speak
          onSpeech({ id: `${ev.partial.timestamp}:${ev.contentIndex}`, text: part.text, done });
          if (done) heard?.(true);
        }
        return;
      }
      if (ev?.type !== "toolcall_delta" && ev?.type !== "toolcall_start") return;
      const call = ev.partial?.content?.[ev.contentIndex];
      if (call?.type === "toolCall" && /present$/.test(call.name)) {
        screen.stream(call.id, call.arguments?.at?.replace?.(/^#/, ""), call.arguments?.html);
      }
    });

    // each step as it starts, for the work line
    pi.on("tool_execution_start", (e) => { if (!e.parentToolCallId) onStep({ tool: e.toolName, args: e.args }); });

    pi.on("tool_execution_end", (e) => {
      if (e.toolName === "present" && e.isError) screen.settleStream(e.toolCallId);
    });

    pi.on("tool_result", (e) => {
      if (e.parentToolCallId || --cycle.current.waiting !== 0) return;
      const words = e.content.filter((c) => c.type !== "image");
      const pictures = e.content.filter((c) => c.type === "image");
      return { content: [...words, { type: "text", text: `\n${meterLine(cycle.current, session.model?.contextWindow)}` }, ...pictures] };
    });

    pi.on("message_end", (e) => {
      const m = e.message;
      if (m.role !== "assistant") return;
      const c = cycle.current;
      c.steps += 1;
      c.waiting = (m.content || []).filter((x) => x.type === "toolCall").length;
      const u = m.usage;
      if (u) {
        c.cost += u.cost?.total || 0;
        c.wrote += u.output || 0;
        c.fresh += u.input || 0;
        c.read += u.cacheRead || 0;
        c.cached += u.cacheWrite || 0;
        c.context = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0);
      }
      if ((m.content || []).some((x) => x.type === "text" && x.text.trim())) c.spoke = true;
      if (m.stopReason === "error" || m.stopReason === "aborted" || m.stopReason === "length") {
        for (const x of m.content || []) {
          if (x.type === "toolCall" && x.name === "present") screen.settleStream(x.id);
        }
      }
      if (m.stopReason === "error" && m.errorMessage) {
        if (AUTH.test(m.errorMessage)) onNeedsAuth(m.errorMessage);
        else onNotice({ level: "error", text: friendly(m.errorMessage) });
      }
    });

    pi.on("agent_before_settle", (e) => {
      const c = cycle.current;
      if (!c.trigger || c.nudged) return;
      // while they talk, silence can be the answer (they aren't done, or it was a nod), but a screen alone never is
      const content = listening()
        ? c.presented && !c.spoke && "They are talking with you aloud and heard nothing this turn: say it now, in a sentence."
        : !c.presented && !c.spoke
          ? "Nothing reached them this turn: no words and no present. If they asked for something, say it or show it now. If silence is right, you can stop."
          : c.cut && `v${c.cut} is still cut off on their screen, and they can't scroll to the rest. ${MAKE_FIT}`;
      if (!content) return;
      c.nudged = true;
      return {
        entries: [...e.entries, { type: "custom_message", customType: "monad_nudge", content, display: false }],
        continue: true,
      };
    });

    pi.on("agent_settled", () => {
      heard?.(false);
      world.commit(`turn: ${cycle.current.trigger || "turn"}`);
      cycle.current = freshCycle();
      onState("idle", wake);
    });
  };

  const sessionsDir = world.path(".state", "sessions");
  const models = modelRuntime ?? await ModelRuntime.create();
  // resolved once the extensions are loaded: a provider such as the Claude bridge registers its models then
  const pick = () => {
    if (!modelSpec) return undefined;
    const [provider, ...rest] = modelSpec.split("/");
    const model = models.getModel(provider, rest.join("/"));
    if (!model) throw new Error(`Unknown model "${modelSpec}". Use provider/id, for example anthropic/${OPUS}.`);
    return model;
  };
  const resourceLoaderOptions = {
    noExtensions: true, additionalExtensionPaths: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPromptOverride: () => readFileSync(join(src, "prompt.md"), "utf8").trim(),
    appendSystemPromptOverride: () => [],
    extensionFactories: [extension, createMcpExtension(), createCodemodeExtension(), serverGuides],
  };
  const runtime = await createAgentSessionRuntime(async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: models, resourceLoaderOptions });
    const made = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model: pick(), tools: ["+present"] });
    return { ...made, services, diagnostics: services.diagnostics };
  }, { cwd: world.dir, agentDir: getAgentDir(), sessionManager: SessionManager.continueRecent(world.dir, sessionsDir) });

  // each new or reopened session is a fresh AgentSession: bind it as the one we drive
  let unsubscribe = () => {};
  async function bind() {
    unsubscribe();
    session = runtime.session;
    known = null;   // a new conversation is told the whole world once
    await session.bindExtensions({});
    // The bridge serves Opus with a 1M window, so pi would compact only near 1M; compact near 200k.
    session.settingsManager.applyOverrides({
      compaction: { modelOverrides: { [`${BRIDGE_PROVIDER}/${OPUS}`]: { reserveTokens: 800_000 } } },
      steeringMode: "all",   // words and taps that pile up while it works arrive together, so it answers where they ended up
    });
    session.syncQueueModesFromSettings?.();
    heardAt ||= session.messages.findLast((m) => m.role === "user")?.timestamp || 0;
    unsubscribe = session.subscribe((e) => {
      if (e.type !== "agent_start") return;
      // a pending wake holds through other runs: only a present replaces or clears it
      cycle.current.started ||= Date.now();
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

  const run = (p) => p.catch((err) => {
    if (AUTH.test(err.message)) onNeedsAuth(err.message);
    else onNotice({ level: "error", text: friendly(err.message) });
    onState("idle", wake);
  });

  /** Something for the mind that isn't their words: a wake, the inbox, a window. Starts a turn, or joins the one going on. */
  function tell(customType, content, trigger) {
    cycle.current.trigger ||= trigger;
    onState("working");
    return run(session.sendCustomMessage({ customType, content, display: true }, { deliverAs: "steer", triggerTurn: true }));
  }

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
    if (!w) return;
    if (session.isStreaming) { wakeTimer = setTimeout(fireWake, 15_000); return; }   // busy: it fires once the turn is over
    setWake(null);
    tell("monad_wake", `wake: you asked to be woken now${w.why ? `: ${w.why}` : ""}.`, `wake: ${w.why || "check in"}`);
  }
  try { setWake(JSON.parse(readFileSync(wakeFile, "utf8"))); } catch {}

  // The inbox: a file dropped in inbox/ is read, removed, and told to the mind. While they talk,
  // the voice tells it at the next quiet moment instead, never over a reply.
  const inbox = world.path("inbox");
  mkdirSync(inbox, { recursive: true });
  let inboxTimer = null;
  function readInbox() {
    clearTimeout(inboxTimer);
    inboxTimer = setTimeout(() => {
      let names = [];
      try { names = readdirSync(inbox).filter((n) => !n.startsWith(".")).sort(); } catch { return; }
      for (const name of names) {
        const path = join(inbox, name);
        let text = "";
        try { if (!statSync(path).isFile()) continue; text = readFileSync(path, "utf8").trim(); rmSync(path, { force: true }); } catch { continue; }
        const news = `(inbox/${name}: ${text.slice(0, INBOX_CHARS) || "(empty)"}${text.length > INBOX_CHARS ? " …" : ""})`;
        if (onNews?.(news)) continue;
        tell("monad_inbox", news, `inbox: ${name}`);
      }
    }, 150);   // a file still being written is read once it settles
  }
  const inboxWatch = watch(inbox, readInbox);
  readInbox();   // what came while Monad was down

  return {
    get session() { return session; },
    models,
    /** Their words, said aloud: answered like typing; resolves true once something was said back. */
    hear(text, how = SPOKEN) {
      markHeard();
      heard?.(false);
      const answered = new Promise((resolve) => { heard = (v) => { heard = null; resolve(v); }; });
      cycle.current.trigger ||= text;
      const words = `${text}\n\n(${how})`;
      if (session.isStreaming) run(session.steer(words));
      else { onState("working"); run(session.prompt(words)); }
      return answered;
    },
    get model() {
      return session.model?.provider && session.model.provider !== "unknown"
        ? `${session.model.provider}/${session.model.id}`
        : "not connected yet (sign in on the page)";
    },

    say(text) {
      if (listening()) return this.hear(text, "Typed while you talk.");
      markHeard();
      cycle.current.trigger ||= text;
      if (session.isStreaming) return run(session.steer(text));
      onState("working");
      return run(session.prompt(text));
    },

    event(ev) {
      const { action, target, label, values, page, back, v } = ev;
      const body = JSON.stringify(Object.fromEntries(
        Object.entries({ action, target, label, values }).filter(([, v]) => v !== undefined && !(typeof v === "object" && !Object.keys(v).length)),
      ));
      const where = back
        ? `Tapped on an earlier screen they were looking back at: ui/${back.file} (v${back.v}, ${clock(back.at)}). It is on their screen now.`
        : v > 0 && v !== screen.version ? `Tapped on v${v}; the screen has moved on to v${screen.version} since.` : "";
      const context = [where, page && `On the page they have set: ${page}.`].filter(Boolean).join(" ");
      const message = { customType: "ui_event", content: `ui_event ${body}${context ? `\n(${context})` : ""}`, display: true, details: ev };
      if (ev.deliver === "later") return run(session.sendCustomMessage(message, { deliverAs: "nextTurn" }));   // context for the next turn, e.g. a card they opened
      markHeard();
      cycle.current.trigger ||= `tap: ${label || action}`;
      onState("working");
      return run(session.sendCustomMessage(message, { deliverAs: "steer", triggerTurn: true }));
    },

    /** A page's quiet word (monad.note): heard with the next thing they say. */
    note(text) {
      return run(session.sendCustomMessage({ customType: "page_note", content: `(A note from the page: ${text.slice(0, 1000)})`, display: true }, { deliverAs: "nextTurn" }));
    },

    /** Their screen no longer fits what it shows: the mind recomposes it. */
    window(note) {
      if (session.isStreaming) return;
      return tell("monad_window", note, "window resized");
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
      cycle.current = freshCycle();
      onState("idle", wake);
    },

    keepPicture,
    /** Helpers at work in the background, with their steps so far. */
    helpers: () => helpersIn(world.path(".state", "helpers")),
    async dispose() {
      clearTimeout(wakeTimer);
      clearTimeout(inboxTimer);
      inboxWatch.close();
      stopHelpers(world.path(".state", "helpers"));
      unsubscribe();
      await runtime.dispose();
    },
  };
}

/** Helpers running in the background (bin/pi --bg), each with its steps so far (src/steps.js). */
export function helpersIn(dir) {
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".pid")).map((n) => n.slice(0, -4)).sort(); } catch { return []; }
  return names.map((name) => {
    let steps = [];
    try { steps = readFileSync(stepsFile(dir, name), "utf8").split("\n").filter(Boolean); } catch {}
    return { name, steps };
  });
}

/** Helpers still running in the background (bin/pi --bg) stop with Monad: none goes on spending alone. */
function stopHelpers(dir) {
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".pid")); } catch { return; }
  for (const n of names) {
    const pid = Number(readFileSync(join(dir, n), "utf8"));
    try { if (pid > 0) process.kill(-pid, "SIGTERM"); } catch {}
    rmSync(join(dir, n), { force: true });
  }
}

function freshCycle() {
  return {
    presented: false, spoke: false, nudged: false, cut: null, trigger: "",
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
