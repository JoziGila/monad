// The agent: a stock pi session living in world/, with verbs of its own: `present` speaks on the
// screen, and `do` forks a copy of the session (all of its memory) for slow work, so the
// conversation stays free; `stop` ends one. While they talk aloud, a small fast session (the
// voice: Sonnet, no thinking, only the recent conversation) answers with `say` and hands work to
// `do`, whose copies fork from the main session; when they stop, the main session hears what was
// said. Text is private thought. Context is pi's own: the conversation only grows, and pi
// compacts its older part into a summary near the limit. pi's session runtime starts a new
// conversation or returns to an earlier one; the world is shared by all of them. One copy at a
// time may change the screen; the rest only look things up.
//
// Trust: what they say aloud arrives as their words, the same as typing. A copy's result returns
// as an event, marked as its own.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import {
  createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices,
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, getAgentDir, createMcpExtension, createCodemodeExtension,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fillById, resolveScreenFile, sizeClass } from "./screen.js";
import { BRIDGE_PROVIDER, OPUS } from "./auth.js";

const AUTH = /no api key|no model selected|authentication failed|unauthori[sz]ed|invalid x-api-key|401/i;
const PREFIX = "mcp__custom-tools__";
const read = (path) => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };
const MAX_WAKE = 24 * 60;  // minutes
const UNREAD = 400;        // chars of closing text worth a word to the next turn
const READERS = 3;         // copies that only look things up, at once
const GUIDE_CHARS = 16_000; // of one MCP server's own instructions in the prompt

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
const WARM = 4 * 60_000;   // ms: the prompt cache lasts 5 minutes from its last use
const QUICK = "claude-sonnet-5-5";   // the voice, on a Claude plan: it must answer at once
const MAKE_FIT = "Make it fit: shorter text, tighter rows, fewer columns, cq units; then present again.";

export async function createAgent({
  world, screen, src, model: modelSpec, thinking, modelRuntime, extensions,
  onState, onNotice, onThought, onNeedsAuth, onSpeech = () => {}, listening = () => false, onNews = null,
}) {
  const prompt = () => read(join(src, "prompt.md"));
  let mcpTrouble = "";
  let unread = 0;   // characters of private text the last turn wrote after its screen was shown
  let heardAt = 0, away = 0;   // when they last said or did something, and how long they had been away before this
  const markHeard = () => { const t = Date.now(); away = heardAt ? t - heardAt : 0; heardAt = t; };
  const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const ago = (ms) => (ms >= 48 * 3600_000 ? `${Math.round(ms / 86400_000)} days` : ms >= 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.round(ms / 60_000)} min`);

  const now = () => {
    const when = new Date().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" });
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const lines = [
      `Now: ${when} (${tz}). They see ui/${screen.file} (v${screen.version}).${away >= 30 * 60_000 ? ` Their last word before this was ${ago(away)} ago.` : ""}`,
    ];
    away = 0;
    if (wake) lines.push(`You asked to be woken at ${clock(wake.at)}${wake.why ? `: ${wake.why}` : ""}. It holds until then, unless you set another or clear it (wake_in_minutes 0).`);
    if (unread) {
      lines.push(`Your last turn ended with ${unread} characters of text after its last present. No one read them: they never leave your context. When the surface holds the answer, the turn is over.`);
      unread = 0;
    }
    if (mcpTrouble) {
      lines.push(`${mcpTrouble}\nThese servers' tools are not available to you; say so on the screen and leave their figures off.`);
    }
    return lines.join("\n\n");
  };

  const main = { cycle: freshCycle() };
  const jobs = new Map();               // copies at work: name -> { screen, session, cycle }
  const writer = () => [...jobs].find(([, j]) => j.screen)?.[0];
  let heard = null;                     // resolves when what they last said aloud has an answer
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
  process.env.MONAD_ENGINE = join(src, "..");   // where an engine pull request starts from

  let session;
  let wake = null, wakeTimer = null;

  const extension = (pi, me = main) => {
    const copy = me !== main;
    const talks = me === main || me.voice;   // can say, do and stop
    pi.on("session_start", (_e, ctx) => {
      ctx.ui.notify = (text) => {
        if (!/^MCP servers need attention/.test(text)) return;
        mcpTrouble = text.replace(/\nRun \/mcp to fix\.$/, "");
        onNotice({ level: "info", text: mcpTrouble });
      };
    });

    pi.on("before_agent_start", (e) => {
      const level = me.voice ? "off" : thinking;   // the voice answers at once
      if (level && pi.getThinkingLevel() !== level) pi.setThinkingLevel(level);
      const sections = e.systemPromptOptions.sections;
      if (bridged()) {
        sections.bridge = `Your tools reach you through Claude Code, under its prefix: wherever this says present, call ${PREFIX}present (and ${PREFIX}read, ${PREFIX}bash, ${PREFIX}edit, ${PREFIX}write).`;
      }
      // pi sends this once and patches it only when a file comes or goes, so the cache holds
      sections.world = world.tree().join("\n");
      const note = me.voice ? "\n\nYou are the voice while they talk: the screen is not yours; anything for it goes to do." : "";
      return { message: { customType: "monad_now", content: now() + note, display: false } };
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
        wake_in_minutes: Type.Optional(Type.Number({ minimum: 0, maximum: MAX_WAKE, description: "Wake yourself after so many minutes; 0 clears a wake you set." })),
        why: Type.Optional(Type.String({ description: "What to do when woken, for future you." })),
      }),
      async execute(id, params) {
        const holder = writer();
        if (copy ? !me.screen : holder) throw new Error(copy
          ? "This copy only looks things up; the screen is not yours. End with what you found."
          : `"${holder}" is changing the screen. Wait for it, or stop it first.`);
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
        me.cycle.presented = true;
        const report = await screen.present({ stream: id, file: target, look: wantLook });
        const v = report.v;
        const cut = report.problems.filter((p) => p.startsWith("cut off"));
        me.cycle.cut = cut.length ? v : null;
        // only commit clean, fitting screens so Alt-arrow history stays crisp
        if (!cut.length) {
          await world.commit(`v${v} ${target}: ${me.cycle.trigger || "update"}`);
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

    if (talks) {
      // the voice: words spoken as they are written
      pi.registerTool({
        name: "say",
        label: "Say",
        description: "Speak to them aloud, while they talk with you by voice. Spoken as you write it.",
        promptSnippet: "Speak aloud, while they talk with you by voice",
        parameters: Type.Object({
          text: Type.String({ description: "Plain speech: the answer first, one or two short sentences. Empty when they are mid-sentence or ask you to wait: you wait, silent. If you were stopped by a filler (uh, mm), noise or a nod, don't use empty: use earlier \"back\"." }),
          earlier: Type.Optional(Type.Union([Type.Literal("back"), Type.Literal("let_go")], { description: "What you were saying when a sound stopped you. back with no text: it was only a nod or noise, so it plays on from where it stopped. back with text: you go back to it in your own words (\"Anyway, …\"). let_go: they moved on, so you drop it." })),
        }),
        async execute(id, { text = "", earlier }) {
          if (!listening()) return said("They aren't talking with you aloud, so nothing was spoken. Use present.");
          const back = earlier === "back" && !text.trim();
          if (earlier) onSpeech({ id, settled: true });                     // the thread is back in its own words, or let go
          if (!text.trim() && !back) { if (!me.warming) heard?.(false); return { ...said(earlier ? "Let go." : "Silent."), terminate: true }; }   // they aren't done: wait without a word
          onSpeech({ id, text, done: true, back });
          me.cycle.presented = true;
          heard?.(true);
          return { ...said(back ? "Going on where you were." : "Speaking. What they heard comes with their next words."), terminate: true };   // the turn ends, with no recap
        },
      });

      // forks: a copy with all of this conversation, for work that takes more than a moment
      pi.registerTool({
        name: "do",
        label: "Do",
        description:
          "Hand slow work to a copy of yourself that knows all you know, so you stay free to talk. " +
          "With screen, it may change the screen (one at a time); without, it only looks things up (" + READERS + " at a time). " +
          "Its result comes back to you as an event.",
        promptSnippet: "Fork a copy of yourself for slow work; its result comes back to you",
        parameters: Type.Object({
          name: Type.String({ description: "A few words for it, as you'd say it to them." }),
          task: Type.String({ description: "What to do, in a line or two." }),
          screen: Type.Optional(Type.Boolean({ description: "It builds or changes the screen." })),
        }),
        execute: (id, args) => begin(id, args, me),
      });

      pi.registerTool({
        name: "stop",
        label: "Stop",
        description: "Stop a copy at work, by its name.",
        parameters: Type.Object({ name: Type.String() }),
        async execute(_id, { name }) {
          const job = jobs.get(name);
          if (!job) return said(`Nothing called "${name}" is at work.`);
          job.stopped = true;
          await job.session.abort();
          return said(`Stopped "${name}".`);
        },
      });
    }

    pi.on("message_update", (e) => {
      const ev = e.assistantMessageEvent;
      if (me.voice && listening()) onSpeech({ begun: true });          // the model's first word, timed
      // work starts the moment it is asked for, not after the words written beside it
      if (ev?.type === "toolcall_end" && ev.toolCall.name === "do" && talks) begin(ev.toolCall.id, ev.toolCall.arguments, me);
      if (ev?.type !== "toolcall_delta" && ev?.type !== "toolcall_start") return;
      const call = ev.partial?.content?.[ev.contentIndex];
      if (call?.type === "toolCall" && call.name === "say" && listening()) { me.cycle.spoke = true; onSpeech({ id: call.id, text: String(call.arguments?.text ?? "") }); }
      if (call?.type === "toolCall" && call.name === "present" && (copy ? me.screen : !writer())) {
        screen.stream(call.id, call.arguments?.at?.replace?.(/^#/, ""), call.arguments?.html);
      }
    });

    // each step as it starts, for the voice to say while it waits
    // a copy's steps, for saying how its work is going
    if (copy && !me.voice) pi.on("tool_execution_start", (e) => { if (!e.parentToolCallId) me.steps.push({ tool: e.toolName, args: e.args }); });

    pi.on("tool_execution_end", (e) => {
      if (e.toolName === "present" && e.isError) screen.settleStream(e.toolCallId);
    });

    pi.on("tool_result", (e) => {
      if (e.parentToolCallId || --me.cycle.waiting !== 0) return;
      const words = e.content.filter((c) => c.type !== "image");
      const pictures = e.content.filter((c) => c.type === "image");
      return { content: [...words, { type: "text", text: `\n${meterLine(me.cycle, session.model?.contextWindow)}` }, ...pictures] };
    });

    pi.on("message_end", (e) => {
      const m = e.message;
      if (m.role !== "assistant") return;
      me.cycle.steps += 1;
      me.cycle.waiting = (m.content || []).filter((c) => c.type === "toolCall").length;
      const u = m.usage;
      if (u) {
        me.cycle.cost += u.cost?.total || 0;
        me.cycle.wrote += u.output || 0;
        me.cycle.fresh += u.input || 0;
        me.cycle.read += u.cacheRead || 0;
        me.cycle.cached += u.cacheWrite || 0;
        me.cycle.context = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0);
      }
      const text = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      if (text && !copy) onThought(text);
      // a closing summary after the screen is done: told once, at the start of the next turn
      if (!copy && !me.voice && m.stopReason === "stop" && me.cycle.presented) unread = text.length > UNREAD ? text.length : 0;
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
      if (copy || me.cycle.aloud || !me.cycle.trigger || me.cycle.nudged) return;
      const content = !me.cycle.presented
        ? `Nothing reached them this turn: your words are private, and no present ran. ${toolName("present")} is available; if the screen should change, call it now. If not, you can stop.`
        : me.cycle.cut && `v${me.cycle.cut} is still cut off on their screen, and they can't scroll to the rest. ${MAKE_FIT}`;
      if (!content) return;
      me.cycle.nudged = true;
      return {
        entries: [...e.entries, { type: "custom_message", customType: "monad_nudge", content, display: false }],
        continue: true,
      };
    });

    pi.on("agent_settled", () => {
      if (me.voice) { if (!me.warming) heard?.(false); me.warming = false; me.cycle = freshCycle(); return; }
      if (copy) return;
      heard?.(false);
      world.commit(`turn: ${me.cycle.trigger || "turn"}`);
      main.cycle = freshCycle();
      onState("idle", wake);
    });
  };

  const agentDir = getAgentDir();
  // copies and the voice: their own sessions, with the same prompt and verbs
  const loaderFor = async (me) => {
    const loader = new DefaultResourceLoader({
      cwd: world.dir, agentDir,
      noExtensions: true, additionalExtensionPaths: extensions, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      systemPromptOverride: () => readFileSync(join(src, "prompt.md"), "utf8").trim(),
      appendSystemPromptOverride: () => [],
      extensionFactories: [(pi) => extension(pi, me), createMcpExtension(), createCodemodeExtension(), serverGuides],
    });
    await loader.reload();
    return loader;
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
    const made = await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model: pick(), tools: ["+present", "+say", "+do", "+stop"] });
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
      steeringMode: "all",   // words and taps that pile up while it works arrive together, so it answers where they ended up
    });
    session.syncQueueModesFromSettings?.();
    heardAt ||= session.messages.findLast((m) => m.role === "user")?.timestamp || 0;
    unsubscribe = session.subscribe((e) => {
      if (e.type !== "agent_start") return;
      // a pending wake holds through other runs: only a present replaces or clears it
      main.cycle.started ||= Date.now();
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
    if (!w) return;
    if (session.isStreaming) { wakeTimer = setTimeout(fireWake, 15_000); return; }   // busy: it fires once the turn is over
    setWake(null);
    main.cycle.trigger ||= `wake: ${w.why || "check in"}`;
    onState("working");
    run(session.sendCustomMessage(
      { customType: "monad_wake", content: `wake: you asked to be woken now${w.why ? `: ${w.why}` : ""}.`, display: true },
      { deliverAs: "steer", triggerTurn: true },
    ));
  }
  try { setWake(JSON.parse(readFileSync(wakeFile, "utf8"))); } catch {}

  /** Start a copy once per call: as soon as its call is written, or else when it runs. */
  const begun = new Map();
  function begin(id, { name = "", task = "", screen: writes = false } = {}, from = main) {
    if (!begun.has(id)) begun.set(id, (async () => {
      if (jobs.has(name)) return said(`"${name}" is already at work.`);
      if (writes && writer()) return said(`Not started: "${writer()}" is changing the screen. Ask them: replace it (stop it, then do this), or after it?`);
      if (!writes && [...jobs.values()].filter((j) => !j.screen).length >= READERS) return said(`${READERS} lookups are running already.`);
      await fork(name, task, writes, from);
      return { ...said(`Started "${name}". It isn't done until you hear it is.`), terminate: true };
    })());
    return begun.get(id);
  }

  /** A copy of the main session as it was when they asked, working beside it; its last words come back. */
  async function fork(name, task, writes, from = main) {
    const file = session.sessionFile;   // always the main session: all of the memory
    // pi writes a conversation's file only after its first message: opened before that, the copy
    // would write the main session's own file first, and every later write of it fails (EEXIST)
    const manager = file && existsSync(file) ? SessionManager.open(file, world.path(".state", "forks"), world.dir) : SessionManager.inMemory(world.dir);
    let leaf = manager.getLeafId();
    const last = leaf && manager.getEntry(leaf);
    if (from === main && last?.type === "message" && last.message.role === "assistant") leaf = last.parentId;   // before the call that forks it
    if (leaf) manager.createBranchedSession(leaf);
    const job = { screen: writes, steps: [], cycle: { ...freshCycle(), started: Date.now(), trigger: name } };
    const { session: s } = await createAgentSession({
      cwd: world.dir, agentDir, modelRuntime: models, resourceLoader: await loaderFor(job), tools: ["+present"],
      sessionManager: manager, sessionStartEvent: { type: "session_start", reason: "fork", previousSessionFile: file },
    });
    await s.bindExtensions({});
    await s.setModel(session.model);
    if (thinking) s.setThinkingLevel(thinking);
    job.session = s;
    jobs.set(name, job);
    const aloud = from.voice ? recent(from.session.messages, 12) : "";
    const brief = `(You are a copy of yourself, forked to do "${name}": ${task}\n${aloud ? `Said aloud since your last turn:\n${aloud}\n` : ""}${writes ? "The screen is yours until you finish." : "You only look things up; the screen is not yours."} The conversation goes on without you; your last words go back to it, so end with what you did or found, in a few plain lines.)`;
    s.prompt(brief).then(async () => {
      const m = s.messages.findLast((x) => x.role === "assistant");
      const words = (m?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n").trim();
      return m?.stopReason === "error" ? `it failed: ${friendly(m.errorMessage)}` : words || "it finished without a word.";
    }, (e) => `it failed: ${friendly(e.message)}`).then(async (result) => {
      jobs.delete(name);
      s.dispose();
      if (job.stopped) return;
      const v = await voice?.catch(() => null), back = `(Back from "${name}"${writes ? `; they see ui/${screen.file} (v${screen.version})` : ""}: ${result.slice(0, 4000)})`;
      if (v && !v.closed && onNews?.(back)) return;                      // the voice tells it at the next quiet moment, never over a reply
      const to = v && !v.closed ? v : main, ts = to.session ?? session;   // back to whoever is talking with them
      to.cycle.trigger ||= `back: ${name}`;
      if (!ts.isStreaming) to.cycle.yields = true;
      if (to === main) onState("working");
      return run(ts.sendCustomMessage(
        { customType: "monad_done", content: back, display: true },
        { deliverAs: "steer", triggerTurn: true },
      ));
    });
  }

  /** The voice: a fast copy of the session, thinking off, made when they start talking. */
  let voice = null;
  // a small context is what makes it quick: 131k tokens of history took 3-17 s to a first word
  async function openVoice() {
    const me = { voice: true, cycle: freshCycle() };
    const { session: s } = await createAgentSession({
      cwd: world.dir, agentDir, modelRuntime: models, resourceLoader: await loaderFor(me), tools: ["+present", "+say", "+do", "+stop"],
      sessionManager: SessionManager.inMemory(world.dir),
    });
    await s.bindExtensions({});
    await s.setModel((bridged() && models.getModel(BRIDGE_PROVIDER, QUICK)) || session.model);
    s.setThinkingLevel("off");
    me.session = s;
    const lately = recent(session.messages);
    me.lately = lately ? `(The conversation lately, for reference; do knows all of it:\n${lately})\n\n` : "";
    return me;
  }

  const run = (p) => p.catch((err) => {
    if (AUTH.test(err.message)) onNeedsAuth(err.message);
    else onNotice({ level: "error", text: friendly(err.message) });
    onState("idle", wake);
  });

  return {
    get session() { return session; },
    models,
    /** The microphone is on: make the voice now and warm its cache, so their first words aren't the cold start. */
    async listen() {
      const me = await (voice ??= openVoice().catch((e) => { voice = null; throw e; }));
      const ping = (note) => {
        if (me.closed || me.session.isStreaming) return;
        me.used = Date.now(); me.warming = true;
        me.warmup = run(me.session.prompt(`${me.lately}(${note} Nothing to say: call say with no text.)`));
        me.lately = "";
      };
      ping("The microphone is on; they haven't spoken yet.");
      me.warm = setInterval(() => { if (Date.now() - me.used > WARM) ping("Still listening."); }, 30_000);
      me.warm.unref?.();
    },
    /** Their words, said aloud: answered like typing; resolves true once something was said back. */
    async hear(text, how = "Said aloud.") {
      markHeard();
      heard?.(false);
      const me = await (voice ??= openVoice().catch((e) => { voice = null; throw e; })), s = me.session;
      me.used = Date.now();
      // a turn that only reports (a copy back, earlier words) and hasn't spoken yet gives way:
      // the next one has the news and their words together, and answers them first
      if (me.warming) { await s.abort(); await me.warmup; }   // their words come first; the cache is warm by now or soon
      if (s.isStreaming && me.cycle.yields && !me.cycle.spoke) await s.abort();
      const answered = new Promise((resolve) => { heard = (v) => { heard = null; resolve(v); }; });
      me.cycle.yields = true;
      me.cycle.trigger ||= text; me.cycle.started ||= Date.now();
      const words = `${me.lately}${text}\n\n(${how})`;
      me.lately = "";                                   // told once, with their first words
      run(s.isStreaming ? s.steer(words) : s.prompt(words));
      return answered;
    },
    /** They stopped talking: the main session hears what was heard aloud, and anything left unsaid, on its next turn. */
    async quiet({ story = [], thread = null } = {}) {
      const me = await voice?.catch(() => null);
      voice = null;
      if (!me) return;
      me.closed = true;
      clearInterval(me.warm);
      await me.session.abort();
      const lines = story.map((e) => `${e.who === "them" ? "They" : "You"}: ${e.text}`);
      if (thread?.unsaid) lines.push(`(Left unsaid when they stopped: "${thread.unsaid}")`);
      me.session.dispose();
      if (lines.length) await run(session.sendCustomMessage({ customType: "monad_aloud", content: `(Said aloud just now:\n${lines.join("\n").slice(-6000)})`, display: true }, { deliverAs: "nextTurn" }));
    },
    /** The copies at work, by name. */
    get jobs() { return [...jobs.keys()]; },
    /** What each copy did since this was last asked. */
    progress: () => [...jobs].map(([name, job]) => ({ name, steps: job.steps.splice(0) })),
    get model() {
      return session.model?.provider && session.model.provider !== "unknown"
        ? `${session.model.provider}/${session.model.id}`
        : "not connected yet (sign in on the page)";
    },

    async say(text) {
      const v = await voice?.catch(() => null);
      if (v && !v.closed) return this.hear(text, "Typed while you talk.");   // one mind hears both
      markHeard();
      main.cycle.trigger ||= text;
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
      if (ev.deliver !== "later") markHeard();
      if (ev.deliver === "later") return run(session.sendCustomMessage(message, { deliverAs: "nextTurn" }));   // context for the next turn, e.g. a card they opened
      main.cycle.trigger ||= `tap: ${label || action}`;
      onState("working");
      return run(session.sendCustomMessage(message, { deliverAs: "steer", triggerTurn: true }));
    },

    /** A page's quiet word (monad.note): heard with the next thing they say. */
    note(text) {
      return run(session.sendCustomMessage({ customType: "page_note", content: `(A note from the page: ${text.slice(0, 1000)})`, display: true }, { deliverAs: "nextTurn" }));
    },

    window(note) {
      if (session.isStreaming) return;
      main.cycle.trigger ||= "window resized";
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
      main.cycle = freshCycle();
      onState("idle", wake);
    },

    keepPicture,
    async dispose() {
      clearTimeout(wakeTimer);
      for (const j of jobs.values()) { j.stopped = true; await j.session.abort(); }
      unsubscribe();
      await runtime.dispose();
    },
  };
}

/** The last words of a conversation, as plain lines: theirs, and what was said or shown back. */
function recent(messages, n = 24) {
  const text = (c) => (typeof c === "string" ? c : (c || []).filter((x) => x.type === "text").map((x) => x.text).join(" "));
  const lines = messages.flatMap((m) => {
    if (m.role === "user") return [`They: ${text(m.content).replace(/\s*\(Said aloud\.\)\s*$/, "")}`];
    if (m.role === "custom" && /monad_done|monad_aloud/.test(m.customType)) return [text(m.content)];
    if (m.role !== "assistant") return [];
    return (m.content || []).flatMap((c) => {
      if (c.type === "text" && c.text.trim()) return [`You (thought): ${c.text}`];
      if (c.type === "toolCall" && /say$/.test(c.name) && c.arguments?.text) return [`You said: ${c.arguments.text}`];
      if (c.type === "toolCall" && /present$/.test(c.name)) return [`You showed: ${c.arguments?.file || "the screen"}${c.arguments?.at ? ` #${c.arguments.at}` : ""}`];
      return [];
    });
  });
  return lines.slice(-n).map((l) => l.replace(/\s+/g, " ").slice(0, 400)).join("\n");
}

function freshCycle() {
  return {
    presented: false, nudged: false, cut: null, trigger: "",
    started: 0, steps: 0, waiting: 0,
    cost: 0, context: 0, wrote: 0, fresh: 0, read: 0, cached: 0,
  };
}

const said = (text) => ({ content: [{ type: "text", text }] });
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
