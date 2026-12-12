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
//   context   built for the prompt cache: the system prompt holds only what rarely changes
//             (AGENTS.md, pieces); each run appends a short note of now (time, stage, mind.md
//             when it changed); the window and the stubs for past screens move in steps, so
//             between steps every request extends the last one and is read back from cache.
//             Compaction keeps the agent's own mind.md instead of a summary
//   sleep     (MONAD_SLEEP=1, on trial) once they've been away a while after a few exchanges, the
//             agent gets a quiet turn of its own: it looks back over the log since it last slept and
//             distills it: tools into bin/, know-how into skills/, pieces into screen/local/, its own
//             source through promote, and mind.md corrected. Nothing new to call, nothing shown; they come first.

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
const STEP = 4;            // the window and the stubs move every few exchanges, not every one
const AUTH = /no api key|no model selected|authentication failed|unauthori[sz]ed|invalid x-api-key|401/i;
// Through the Claude bridge, Claude Code sees every tool under an MCP prefix, so "present" in the
// prompt isn't the name it can call. Saying the real name once keeps the first call from missing.
const BRIDGED = "claude-bridge", PREFIX = "mcp__custom-tools__";
const QUICK = "claude-sonnet-5-5";            // for a copy that must answer at once, on a Claude plan
const MAX_WAKE = 24 * 60;  // minutes
const STARTS = new Set(["ui_event", "monad_wake", "monad_window", "monad_sleep"]);   // what can begin an exchange
const starts = (messages) => messages.map((m, i) => (m.role === "user" || (m.role === "custom" && STARTS.has(m.customType))) ? i : -1).filter((i) => i >= 0);
const moves = (n) => n > WINDOW && (n - WINDOW) % STEP === 0;          // the window's front moves on this exchange
// MONAD_CONTEXT=fold (on trial): instead of a window, every finished exchange but the last
// MONAD_FOLD_KEEP (0, 1 or 2; default 1) folds into one line of what they said and what it led
// to; the screen and mind.md carry the state, and log/ holds the rest. A trial Jozi asked for:
// it stays until the lab has judged it.
const FOLD = process.env.MONAD_CONTEXT === "fold", KEEP = Number(process.env.MONAD_FOLD_KEEP ?? 1);
// MONAD_SLEEP=1 (on trial): sleep after MONAD_SLEEP_AFTER quiet minutes (default 20), once at least
// MONAD_SLEEP_MIN exchanges (default 3) happened since the last sleep. Stays until the lab has judged it.
const MIND = 2000;         // mind.md's budget in tokens: it rides along with every run, so it stays about a page
const SLEEP = process.env.MONAD_SLEEP === "1", SLEEP_AFTER = Number(process.env.MONAD_SLEEP_AFTER ?? 20), SLEEP_MIN = Number(process.env.MONAD_SLEEP_MIN ?? 3);

export async function createAgent({ world, screen, here, model: modelSpec, thinking, modelRuntime, extensions = [], onState, onNotice, onThought = () => {}, onStep = () => {}, onNeedsAuth = () => {} }) {
  // the prompt is AGENTS.md of the running version: the agent refines it like any code, and a
  // change reaches it through a handover
  const prompt = () => read(join(here, "..", "AGENTS.md"));

  // pieces are pi skills, rescanned every run: Monad's own, the agent's own in screen/local/, and the
  // know-how it distilled in skills/;
  // by name, the agent's wins
  const skills = () => {
    const byName = new Map();
    for (const dir of [join(here, "..", "ui"), world.path("screen", "local"), world.path("skills")])
      if (existsSync(dir)) for (const skill of loadSkillsFromDir({ dir, source: "world" }).skills) byName.set(skill.name, skill);
    return formatSkillsForPrompt([...byName.values()], "read").trim();
  };

  // each run begins with a note of now, added to the story so the cached prefix holds:
  // the time and stage, and mind.md whenever it changed or the window is about to drop the last copy
  let lastMind, listed;
  // pi's MCP extension reports servers that need sign-in or failed through ui.notify, which has no listener
  // here; a server like that registers no tools, so it is simply absent from codemode. The report is kept
  // and told to the agent every turn, and to the person as a notice.
  let mcpTrouble = "";
  const hearMcp = (ctx) => {
    ctx.ui.notify = (text, level) => {
      if (!/^MCP servers need attention/.test(text)) return;
      mcpTrouble = text.replace(/\nRun \/mcp to fix\.$/, "");
      onNotice({ level: level === "error" ? "error" : "info", text: mcpTrouble });
    };
  };
  const now = () => {
    const { width, height, scheme = "dark" } = screen.viewport;
    const lines = [`Now: ${new Date().toLocaleString("en-GB", { dateStyle: "full", timeStyle: "short" })} (${Intl.DateTimeFormat().resolvedOptions().timeZone}). ` +
      `They see screen v${screen.version} on a ${width}×${height} px stage, a ${sizeClass(screen.viewport)}, in ${scheme} mode.`];
    if (mcpTrouble) lines.push(`${mcpTrouble}\nThese servers' tools are not available to you; they cannot be called. Anything that needed them is not in your reach: say so on the screen, and leave their figures off.`);
    if (FOLD) lines.push(`Screen v${screen.version} (screen/view.html): ${outline(screen.html)}`);
    const asks = world.lastLines(400).filter((e) => e.type === "say" && e.deliver !== "later").map((e) => `- ${e.text.slice(0, 200)}`);
    const aloud = world.lastLines(400).filter((e) => e.type === "spoken" && Date.now() - Date.parse(e.at) < 30 * 60_000).slice(-12).map((e) => `- ${e.who === "them" ? "they" : "you"}: ${e.text.slice(0, 240)}`);
    if (aloud.length) lines.push(`Said aloud lately, with your voice (another Monad, awake while you build):\n${aloud.join("\n")}`);
    if (asks.length > 1 && !FOLD) lines.push(`What they asked so far, oldest first (all still in force unless they changed or dropped it):\n${asks.slice(-12).join("\n")}`);
    const text = read(world.path("mind.md"));
    const n = starts(session?.messages ?? []).length + 1;
    if (text !== lastMind || moves(n) || FOLD) {
      lastMind = text;
      lines.push(`Your mind.md:\n${text || "(empty: write mind.md)"}`);
      if (moves(n)) lines.push("Older exchanges have left your context; log/thread.jsonl keeps them.");
    } else {
      let since = 0, t = 0;
      try { t = statSync(world.path("mind.md")).mtimeMs; since = world.lastLines(400).filter((e) => (e.type === "say" || e.type === "event") && Date.parse(e.at) > t).length; } catch {}
      lines.push(`mind.md is as above, last changed ${clock(t)}, ${since} exchange${since === 1 ? "" : "s"} ago.`);
    }
    return lines.join("\n\n");
  };

  let cycle = freshCycle();
  const meter = () => meterLine(cycle, session?.model?.contextWindow);
  const bridged = () => session?.model?.provider === BRIDGED;
  const toolName = (name) => (bridged() ? PREFIX + name : name);
  function freshCycle() { return { presented: false, nudged: false, cut: null, trigger: "", started: 0, steps: [], presents: 0, presentS: 0, tools: 0, cost: 0, context: 0, wrote: 0, fresh: 0, read: 0, cached: 0, waiting: 0 }; }

  // the world's bin/ is the agent's own toolbox, on PATH; its scripts can require Monad's packages (Playwright)
  for (const bin of [join(here, "..", "bin"), world.path("bin")])     // the world's own copy first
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

  // sleep: once they've been away, a quiet turn of its own to look back over the story and grow.
  // .monad/sleep.json remembers where in log/thread.jsonl the last one began.
  const sleepFile = world.path(".monad", "sleep.json");
  let sleepTimer = null;
  const sleepSoon = () => { clearTimeout(sleepTimer); sleepTimer = SLEEP ? setTimeout(() => sleep(), SLEEP_AFTER * 60_000) : null; };
  const sleep = (always = false) => {
    if (!session || session.isStreaming || !session.model) return false;
    let last = { at: 0, line: 0 };
    try { last = JSON.parse(readFileSync(sleepFile, "utf8")); } catch {}
    const text = read(world.path("log", "thread.jsonl")), story = text ? text.split("\n") : [];
    const n = story.slice(last.line).filter((l) => /"type":"(say|event)"/.test(l) && !/"deliver":"later"/.test(l)).length;
    if (!always && n < SLEEP_MIN) return false;
    const mind = Math.round(read(world.path("mind.md")).length / 4);       // ~tokens, logged so its growth has a shape
    world.log({ type: "sleep", exchanges: n, from: last.line + 1, mind });
    writeFileSync(sleepFile, JSON.stringify({ at: Date.now(), line: story.length + 1 }));
    cycle = { ...freshCycle(), sleep: true, trigger: "sleep", draft: draft() };
    onState("sleeping");
    run(session.sendCustomMessage({ customType: "monad_sleep", content: sleepNote(n, last, mind), display: false }, { deliverAs: "steer", triggerTurn: true }));
    return true;
  };
  // the screen is theirs: whatever a sleep did to the draft is put back before anyone can see it
  const draft = () => { try { return readFileSync(world.path("screen", "view.html"), "utf8"); } catch { return null; } };
  const keepDraft = () => {
    if (cycle.draft == null || draft() === cycle.draft) return;
    writeFileSync(world.path("screen", "view.html"), cycle.draft);
    world.log({ type: "note", text: "a sleep's edit to the screen draft was put back" });
  };
  // they speak, tap or a wake comes due while it sleeps: the turn becomes theirs
  const rouse = () => {
    if (!cycle.sleep) return;
    keepDraft();
    cycle.sleep = false; cycle.trigger = "";
    onState("working");
  };

  const extension = (pi) => {
    pi.on("session_start", (_e, ctx) => hearMcp(ctx));
    // every run starts from the same things: the world's facts, my mind, the recent story, my pieces
    pi.on("before_agent_start", (e) => {
      // every run thinks at Monad's level, whatever level a model switch brought with it
      if (thinking && pi.getThinkingLevel() !== thinking) pi.setThinkingLevel(thinking);
      const sections = e.systemPromptOptions.sections;
      if (bridged()) sections.world = `Your tools reach you through Claude Code, under its prefix: wherever this says present, call ${PREFIX}present (and ${PREFIX}read, ${PREFIX}bash, ${PREFIX}edit, ${PREFIX}write).`;
      sections.skills = SLEEP ? (listed ??= skills()) : skills();   // with sleep on, the list changes only when it ends: the cached prompt holds all day
      return { message: { customType: "monad_now", content: now(), display: false } };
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
        if (cycle.sleep) throw new Error("You're asleep and they aren't watching: nothing was shown, and the screen stays as they left it.");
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
        const unfit = (await screen.proof(readFileSync(world.path("screen", "view.html"), "utf8"))).filter((p) => p.startsWith("cut off"));
        if (unfit.length) {
          screen.settleStream(id);           // anything already streamed is taken back
          const { width, height } = screen.viewport;
          cycle.presentS += (Date.now() - t0) / 1000;
          return { content: [{ type: "text", text: [
            `Not shown: it doesn't fit their ${sizeClass(screen.viewport)} (${width}×${height} stage), and the stage never scrolls. They still see v${screen.version}.`,
            ...unfit,
            MAKE_FIT,
          ].join("\n") }], details: { shown: false, problems: unfit } };
        }
        cycle.presented = true; cycle.presents += 1;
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
        if (!params.at) lines.push(...deadControls(readFileSync(world.path("screen", "view.html"), "utf8")));
        if (cut.length) lines.push(MAKE_FIT);
        else if (!report.unseen && !report.problems.length) lines.push("Nothing is cut off or broken.");
        if (minutes > 0) lines.push(`You'll be woken at ${clock(wake.at)}.`);
        // a filled-in part comes back as words alone, unless something broke: the rhythm stays quick
        const whole = !params.at || typeof params.html !== "string";
        const shot = !report.unseen && (whole || report.problems.length) && session?.model?.input?.includes("image") ? await screen.look() : null;
        cycle.presentS += (Date.now() - t0) / 1000;
        return { content: [{ type: "text", text: lines.join("\n") }, ...(shot ? [{ type: "image", data: shot.slice(shot.indexOf(",") + 1), mimeType: "image/jpeg" }] : [])], details: { v, commit, problems: report.problems } };
      },
    });

    const MAKE_FIT = "Make it fit: condense, rearrange, or put depth behind a tap (data-zoom, details, a popover), then present again.";

    // speech streams: a present's html reaches the screen while the model is still writing it
    pi.on("message_update", (e) => {
      const ev = e.assistantMessageEvent;
      if (ev?.type !== "toolcall_delta" && ev?.type !== "toolcall_start") return;
      const call = ev.partial?.content?.[ev.contentIndex];
      if (call?.type === "toolCall" && call.name === "present" && !cycle.sleep) screen.stream(call.id, call.arguments?.at?.replace?.(/^#/, ""), call.arguments?.html);
    });
    // each step as it starts, for the voice to say while it waits (never while asleep)
    pi.on("tool_execution_start", (e) => { if (!e.parentToolCallId && !cycle.sleep) onStep(e.toolName, e.args); });
    // and a present that never lands is taken back
    pi.on("tool_execution_end", (e) => { if (e.toolName === "present" && e.isError) screen.settleStream(e.toolCallId); });

    pi.on("tool_result", (e) => {
      const add = [];
      // data.json is live; a broken edit is worth knowing about at once
      if (["write", "edit"].includes(e.toolName) && DATA.test(e.input?.path || "")) {
        screen.syncData();
        if (screen.dataError) add.push(screen.dataError);
      }
      // the meter rides on the step's last result, so it is written once and stays cache-stable.
      // A codemode script's own calls (parentToolCallId) answer the script, not the model: they don't
      // count, and their results stay whole (replacing content drops an MCP structuredContent).
      if (!e.parentToolCallId && --cycle.waiting === 0) add.push(meter());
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
      if (u) { cycle.cost += u.cost?.total || 0; cycle.wrote += u.output || 0; cycle.fresh += u.input || 0; cycle.read += u.cacheRead || 0; cycle.cached += u.cacheWrite || 0; cycle.context = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0); }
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
      if (!cycle.trigger || cycle.nudged || cycle.sleep) return;
      const content = !cycle.presented
        ? `Nothing reached them this turn: your words are private, and no present ran. ${toolName("present")} is available; if the screen should change, call it now. If not, you can stop.`
        : cycle.cut && `v${cycle.cut} is still cut off on their screen, and they can't scroll to the rest. ${MAKE_FIT}`;
      if (!(cycle.nudged = !!content)) return;
      return { entries: [...e.entries, { type: "custom_message", customType: "monad_nudge", content, display: false }], continue: true };
    });

    pi.on("agent_settled", () => {
      if (cycle.sleep) { keepDraft(); listed = lastMind = undefined; }   // what it distilled is offered from the next run
      world.commit(`notes: ${cycle.trigger || "turn"}`);    // mind.md and anything else it touched
      // how the turn went, so slowness has a shape: total seconds, each model call, tools, presents
      if (cycle.started) world.log({ type: "turn", s: Math.round((Date.now() - cycle.started) / 100) / 10, calls: cycle.steps, tools: cycle.tools, presents: cycle.presents, presentS: Math.round(cycle.presentS * 10) / 10, context: cycle.context, wrote: cycle.wrote, input: { fresh: cycle.fresh, cacheRead: cycle.read, cacheWrite: cycle.cached }, cost: Math.round(cycle.cost * 1000) / 1000, model: session?.model?.id, thinking: session?.thinkingLevel, ...(cycle.sleep && { sleep: true }) });
      cycle = freshCycle();
      onState("idle", wake);
      sleepSoon();
    });

    // compaction keeps what the agent chose to remember, not a third party's summary
    pi.on("session_before_compact", (e) => ({
      compaction: {
        summary: `Your working memory (mind.md) when the transcript was compacted:\n\n${read(world.path("mind.md")) || "(empty)"}\n\nThe story just before:\n${world.lastLines(30).map(line).join("\n")}`,
        firstKeptEntryId: e.preparation.firstKeptEntryId,
        tokensBefore: e.preparation.tokensBefore,
      },
    }));

    // context: only the last WINDOW to WINDOW+STEP exchanges stay, and before the latest step only
    // the last draft and picture stay whole; earlier ones shrink to stubs. Both move every STEP
    // exchanges, together, so between steps the history is byte-stable and is read from cache.
    pi.on("context", (e) => {
      e = { ...e, messages: awake(e.messages) };
      if (FOLD) return { messages: nowFirst(folded(e.messages)) };
      const at = starts(e.messages), k = at.length;
      const run = at[Math.max(0, Math.floor(k / STEP) * STEP - 1)] ?? 0;          // stale copies before here shrink
      const cut = k > WINDOW ? at[Math.floor((k - WINDOW) / STEP) * STEP] : 0;   // keep the last few exchanges, cut where one begins
      const calls = [];
      let lastLook = null;
      e.messages.forEach((m, i) => {
        if (m.role === "assistant") for (const c of m.content || []) {
          if (c.type !== "toolCall") continue;
          if ((VIEW.test(c.arguments?.path || "") && ["write", "read"].includes(c.name)) || (c.name === "present" && typeof c.arguments?.html === "string")) calls.push([c, i]);
        }
        if (i < run && m.role === "toolResult" && m.toolName === "present" && m.content?.some((c) => c.type === "image")) lastLook = m;
      });
      const stale = new Set(calls.filter(([, i]) => i < run).slice(0, -1).map(([c]) => c));   // the last one before it stays whole
      const staleIds = new Set([...stale].map((c) => c.id));
      const shrink = (c) => c.name === "present"
        ? { ...c, arguments: { ...c.arguments, html: `[earlier screen html, ${c.arguments.html.length} chars; superseded, see screen/view.html]` } }
        : { ...c, arguments: { ...c.arguments, content: `[an earlier draft, ${c.arguments.content?.length ?? 0} chars; superseded, see screen/view.html]` } };
      const messages = e.messages.map((m, i) => {
        if (i >= run) return m;
        if (m.role === "assistant" && m.content?.some((c) => stale.has(c) && (c.name === "write" || c.name === "present"))) {
          return { ...m, content: m.content.map((c) => stale.has(c) && (c.name === "write" || c.name === "present") ? shrink(c) : c) };
        }
        if (m.role === "toolResult" && staleIds.has(m.toolCallId) && m.toolName === "read") {
          return { ...m, content: [{ type: "text", text: "[an earlier read of the draft; superseded, see screen/view.html]" }] };
        }
        if (m.role === "toolResult" && m.toolName === "present" && m !== lastLook && m.content?.some((c) => c.type === "image")) {
          return { ...m, content: [...m.content.filter((c) => c.type !== "image"), { type: "text", text: "[picture of an earlier version]" }] };
        }
        return m;
      });
      return { messages: nowFirst(messages.slice(cut)) };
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

  // pi's own session file is the full transcript; link it into the world so the agent can grep it
  const file = session.sessionManager?.getSessionFile?.();
  if (file) {
    const link = world.path("log", "session.jsonl");
    try { rmSync(link, { force: true }); symlinkSync(file, link); } catch {}
  }

  session.subscribe((e) => {
    if (e.type !== "agent_start") return;
    cycle.started ||= Date.now(); clearTimeout(sleepTimer);
    if (cycle.sleep) return;                       // sleep is quiet: no orb, and a promised wake stands
    if (wake && wake.at > Date.now() + 1000) setWake(null);
    onState("working");
  });
  sleepSoon();                                     // a story left unslept before a restart

  fireWake = () => {
    const w = wake; setWake(null);
    if (!w) return;
    world.log({ type: "wake", why: w.why });
    if (session.isStreaming && !cycle.sleep) return;
    rouse();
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
    get model() { return session.model?.provider && session.model.provider !== "unknown" ? `${session.model.provider}/${session.model.id}` : "not connected yet (sign in on the page)"; },

    /** The person spoke. */
    say(text) {
      rouse();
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
      rouse();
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
    /** Sleep now, however little happened (the lab and tests); false if a turn is running. */
    sleepNow() { return sleep(true); },
    stop() { return session.abort(); },
    // session_shutdown lets extensions let go (pi's MCP closes its servers)
    async dispose() { clearTimeout(wakeTimer); clearTimeout(sleepTimer); await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" }); session.dispose(); },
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

/** What a sleep begins with: why now, where the story since the last one is, and what this time is for. */
function sleepNote(n, last, mind) {
  return [
    `sleep: they've been away a while, and nobody is watching; this time is yours. Since you last ${last.at ? `slept (${new Date(last.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })})` : "woke into this world"}, ` +
      `${n} exchange${n === 1 ? "" : "s"} happened: log/thread.jsonl from line ${last.line + 1} (log/session.jsonl has every step).`,
    "Look back over them as they lived them: where they were pleased, where they corrected you, repeated themselves, waited or let it drop. " +
      "Then distill what would make the next time better. Tools: work you did by hand and will do again becomes a script in bin/. " +
      "Skills: know-how you'd otherwise rediscover becomes skills/<name>/SKILL.md, a name and a description of when to read it in its front matter; skills are listed for you every run and read when they fit. " +
      "Write methods, not lookups: the way that worked and why, the trap you fell into, the correction you made. " +
      "No ids, name lists, figures or dates that will go stale and a query can fetch; anything true only for now becomes where to check it first. " +
      "Keep a lesson only if you saw it hold, or check it once now: a failure that may have passed (a key, a site, the network) gets tried again, not believed. " +
      "One skill per kind of task, not per subject; when one grows a section per case, rewrite it around what the cases share, including notes you jotted during the day. A piece of screen you'll want again goes in screen/local/<name>/, like ui/components/. " +
      `Mind: mind.md rides along with every run, so it holds who they are, their standing rules (those apply everywhere, so they stay here), what they're after and what's open now, about a page (it is ~${mind} tokens; keep it under ${MIND}). ` +
      "Correct it where the record says otherwise, move lasting know-how out of it into skills, and drop what no longer matters. " +
      "Source: when Monad itself is what fell short (host/, page/, ui/, the prompt), change it and promote. " +
      "Better an improved page than a new one, and prune what no longer earns its place. If you can see what they'll want next, get it ready.",
    "Ground every change in what the log shows. Leave the screen they left as it is and don't present. If they speak, they come first.",
  ].join("\n\n");
}

/** A sleep leaves its work in the world, not in the story: its exchanges never reach a later run. */
function awake(messages) {
  const at = starts(messages);
  const asleep = at.filter((s) => messages[s].customType === "monad_sleep").map((s) => [s, at.find((t) => t > s) ?? Infinity]);
  const last = asleep.at(-1);
  if (last && last[1] === Infinity) asleep.pop();        // the sleep running now sees itself
  return asleep.length ? messages.filter((_, i) => !asleep.some(([a, b]) => i >= a && i < b)) : messages;
}

/** Each run's note of now goes just before what began it, so their words stay last. */
function nowFirst(messages) {
  const story = [];
  for (const m of messages) {
    if (m.customType === "monad_now") story.splice(story.findLastIndex((x) => x.role === "user" || STARTS.has(x.customType)), 0, m);
    else story.push(m);
  }
  return story;
}

/** This exchange and the last `whole` finished ones stay whole; each earlier one folds to a line, the same every time, so the story only grows. */
export function folded(messages, whole = KEEP) {
  const at = starts(messages), n = Math.max(0, at.length - 1 - whole);
  if (!at.length) return messages;
  const records = at.slice(0, n).map((s, j) => {
    const seg = messages.slice(s, at[j + 1]), first = seg[0];
    const shown = seg.filter((m) => m.role === "toolResult" && m.toolName === "present" && m.details?.v).map((m) => `v${m.details.v}`);
    const tools = seg.filter((m) => m.role === "toolResult" && m.toolName !== "present").length;
    const mind = seg.some((m) => m.role === "assistant" && m.content?.some((c) => c.type === "toolCall" && /(^|\/)mind\.md$/.test(c.arguments?.path || "")));
    const said = words(first).replace(/\s+/g, " ").slice(0, 300);
    const text = `Earlier, ${clock(first.timestamp)}: ${first.role === "user" ? `they said "${said}"` : said} → ${shown.length ? `you showed ${shown.join(", ")}` : "nothing shown"}` +
      `${tools ? `, ${tools} tool call${tools === 1 ? "" : "s"}` : ""}${mind ? ", mind.md changed" : ""}.`;
    return { role: "custom", customType: "monad_record", content: text, display: false, timestamp: first.timestamp };
  });
  return [...messages.slice(0, at[0] ?? 0), ...records, ...messages.slice(at[n] ?? messages.length)];
}

/** What a screen promises but can't do: no control to move forward with, or buttons wired to nothing. */
export function deadControls(html = "") {
  const wired = /\bdata-action="[^"]+"/.test(html), buttons = (html.match(/<button\b[^>]*>/gi) || []);
  const idle = buttons.filter((b) => !/\bdata-action=|\btype="submit"|\bdata-zoom|\bpopovertarget/i.test(b)).length;
  return [
    ...wired || /<(input|form|summary)\b/i.test(html) ? [] : ["Nothing on this screen can be tapped. End it with a button (data-action) for the next step they'd take, or a slider or chips for the dimension they can explore."],
    ...idle ? [`${idle} button${idle === 1 ? " has" : "s have"} no data-action, so tapping ${idle === 1 ? "it does" : "them does"} nothing. Wire ${idle === 1 ? "it" : "each"} or remove it.`] : [],
  ];
}

/** A screen in a few hundred characters: its parts by id, its headings and its controls. */
export function outline(html = "") {
  const parts = [];
  for (const [, tag, attrs, inner] of html.matchAll(/<([a-z][\w-]*)\b([^>]*)>(?:([^<]{0,80}))?/gi)) {
    const id = /\bid="([^"]+)"/.exec(attrs)?.[1], action = /\bdata-action="([^"]+)"/.exec(attrs)?.[1];
    const heading = /^h[1-3]$/i.test(tag) && inner?.trim();
    if (id || action || heading) parts.push(`${tag}${id ? `#${id}` : ""}${action ? `[${action}]` : ""}${heading ? ` "${inner.trim().slice(0, 60)}"` : ""}`);
  }
  return parts.slice(0, 60).join(", ") || "(empty)";
}

const words = (m) => typeof m.content === "string" ? m.content : (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join(" ");
const read = (path) => { try { return readFileSync(path, "utf8").trim(); } catch { return ""; } };
const clock = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/** One log entry as a short line for the prompt. */
function line(e) {
  const t = new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  if (e.type === "say") return `${t} they said: ${e.text.slice(0, 200)}${e.about ? ` (looking at ${e.about.label})` : ""}`;
  if (e.type === "spoken") return `${t} ${e.who === "them" ? "they" : "you"} said aloud: ${e.text.slice(0, 200)}`;
  if (e.type === "event") return `${t} they ${e.action === "zoom" ? "opened" : "tapped"} ${e.label || e.action}${e.target ? ` [${e.target}]` : ""}`;
  if (e.type === "screen") return `${t} screen v${e.v} (${e.commit})`;
  if (e.type === "window") return `${t} their screen changed from ${e.from} to ${e.to} (${e.size})`;
  if (e.type === "wake") return `${t} you woke${e.why ? `: ${e.why}` : ""}`;
  if (e.type === "sleep") return `${t} you slept, looking back over ${e.exchanges} exchanges`;
  if (e.type === "turn") return `${t} that turn took ${e.s}s`;
  if (e.type === "thought") return `${t} you thought: ${e.text.replace(/\s+/g, " ").slice(0, 160)}`;
  return `${t} ${e.type}`;
}

function friendly(message = "") {
  return message.split("\n")[0].slice(0, 240);
}
