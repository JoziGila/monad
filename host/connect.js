// Connect: signing in to a model, inside Monad's own screen. No terminal.
// It speaks the same protocol as the agent: it draws views, and taps come back as
// events. Its actions start with "monad." so the host routes them here, not to the agent.
// Every sign-in flow is pi's own (OAuth, device codes, API keys); this only gives it a face.

import * as claudeCode from "./claude-code.js";

// Claude plans go through Claude Code when pi-claude-bridge is installed (uses the plan itself);
// otherwise through pi's own Claude sign-in, which Anthropic bills as extra usage.
const CLAUDE = claudeCode.available()
  ? { provider: "claude-bridge", type: "claude-code", title: "Claude Pro or Max", note: "Sign in with Claude · uses your plan, through Claude Code", model: "claude-opus-5-5" }
  : { provider: "anthropic", type: "oauth", title: "Claude Pro or Max", note: "Sign in with Claude · counts as extra usage", model: "claude-opus-5-5" };
const FEATURED = [
  { provider: "google-ai-ultra", type: "oauth", title: "Google AI Ultra", note: "Sign in with Google · Gemini 4", model: "gemini-4-hydrogen" },
  CLAUDE,
  { provider: "openai", type: "oauth", title: "ChatGPT", note: "Sign in with your ChatGPT plan", model: "gpt-6.2-sol" },
];
const PREFERRED = { ...Object.fromEntries(FEATURED.map((f) => [f.provider, f.model])), anthropic: "claude-opus-5-5" };

const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function createConnect({ runtime, session, show, done }) {
  let flow = null;          // the sign-in in progress
  let answer = null;        // resolves the prompt pi is waiting on

  const frame = (body, aside = "") => `
<main id="connect" class="grid h-full w-full max-w-5xl mx-auto grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] gap-16 items-center">
  <section id="connect-intro" class="flex flex-col gap-6">
    <div class="flex items-center gap-2 text-muted-foreground"><span class="size-2 rounded-full bg-foreground"></span><span class="font-mono text-xs tracking-wide">MONAD</span></div>
    <h1 id="connect-title" class="text-5xl font-semibold tracking-tighter leading-[1.02]">Choose a mind<br>to think with.</h1>
    <p id="connect-lede" class="text-muted-foreground text-base max-w-md">Monad thinks with a model you already pay for. Sign in once; it stays on this computer.</p>
    ${aside}
  </section>
  <section id="connect-step" class="flex flex-col gap-3">${body}</section>
</main>`;

  const choice = (action, attrs, title, note) => `
    <a class="item" data-variant="outline" data-action="${action}" ${attrs} href="#" role="button">
      <section><h3>${esc(title)}</h3><p>${esc(note)}</p></section>
      <aside class="text-muted-foreground">→</aside>
    </a>`;

  const FIRST = ["anthropic", "google", "openai", "openrouter"];
  const providers = (kind) => runtime.getProviders()
    .filter((p) => (kind === "api_key" ? p.auth?.apiKey?.login : p.auth?.oauth) && !(kind === "oauth" && FEATURED.some((f) => f.provider === p.id)))
    .sort((a, b) => ((FIRST.indexOf(a.id) + 1 || 99) - (FIRST.indexOf(b.id) + 1 || 99)) || a.name.localeCompare(b.name));

  function choose(message) {
    const rows = FEATURED.map((f) => choice("monad.login", `id="p-${f.provider}" data-provider="${f.provider}" data-type="${f.type}"`, f.title, f.note)).join("");
    const count = providers("api_key").length;
    show(frame(`
      ${message ? `<div class="alert" data-variant="destructive" id="connect-msg"><h3>${esc(message)}</h3></div>` : ""}
      <div class="item-group flex flex-col gap-3">${rows}
      ${choice("monad.pick", `id="p-key" data-kind="api_key"`, "An API key", `Anthropic, Google, OpenAI and ${count - 3} more`)}</div>
      <div><button class="btn text-muted-foreground" data-variant="ghost" data-size="sm" data-action="monad.pick" data-kind="oauth" id="p-more">Other sign-ins</button></div>
    `));
  }

  function pick(kind) {
    const list = providers(kind);
    const options = list.map((p) => `<option value="${esc(p.id)}">${esc(kind === "api_key" ? p.auth.apiKey.name || p.name : p.auth.oauth.name || p.name)}</option>`).join("");
    step({
      title: kind === "api_key" ? "Use an API key" : "Other sign-ins",
      lede: kind === "api_key" ? "Pick the provider. The key is stored by pi on this computer and never shown again." : "Subscriptions pi can sign in to.",
      body: `<form data-action="monad.login" data-type="${kind}" id="connect-pick" class="flex flex-col gap-4">
        <div class="grid gap-2"><label class="label" for="connect-provider">Provider</label><select class="select w-full" name="provider" id="connect-provider">${options}</select></div>
        <div><button type="submit" class="btn">Continue</button></div>
      </form>`,
    });
  }

  function step({ title, lede = "", body }) {
    show(frame(`${body}
      <div class="mt-2"><button class="btn" data-variant="ghost" data-size="sm" data-action="monad.cancel" id="connect-back">← Back</button></div>`,
      `<div class="flex flex-col gap-1 border-l border-border pl-4" id="connect-flow"><h3 class="text-sm font-medium">${esc(title)}</h3>${lede ? `<p class="text-sm text-muted-foreground">${esc(lede)}</p>` : ""}</div>`));
  }

  function render() {
    if (!flow) return choose();
    const { url, instructions, device, prompt, progress, title } = flow;
    const parts = [];
    if (device) {
      parts.push(`<div class="card focus items-center text-center gap-4 py-8" id="connect-device">
        <p class="text-sm text-muted-foreground">Enter this code</p>
        <div class="font-mono text-4xl font-semibold tracking-[0.15em]">${esc(device.userCode)}</div>
        <a class="btn" href="${esc(device.verificationUri)}">Open ${esc(new URL(device.verificationUri).host)}</a>
      </div>`);
    } else if (url) {
      parts.push(`<div class="card focus" id="connect-url">
        <header><h2>Finish in your browser</h2>${instructions ? `<p>${esc(instructions)}</p>` : ""}</header>
        <footer><a class="btn" href="${esc(url)}">Open sign-in page ↗</a></footer>
      </div>`);
    }
    if (prompt) {
      if (prompt.type === "select") {
        parts.push(`<p class="text-sm text-muted-foreground">${esc(prompt.message)}</p><div class="flex flex-col gap-3">` + prompt.options.map((o, i) =>
          choice("monad.answer", `id="opt-${i}" data-value="${esc(o.id)}"`, o.label, o.description || "")).join("") + `</div>`);
      } else {
        const secret = prompt.type === "secret";
        parts.push(`<form data-action="monad.answer" id="connect-answer" class="flex flex-col gap-3">
          <label class="label text-sm text-muted-foreground font-normal leading-relaxed" for="connect-input">${esc(prompt.message)}</label>
          <input class="input" name="value" id="connect-input" type="${secret ? "password" : "text"}" placeholder="${esc(prompt.placeholder || "")}" autocomplete="off"${url || device ? "" : " autofocus"}>
          <div><button type="submit" class="btn" ${url || device ? `data-variant="outline"` : ""}>Continue</button></div>
        </form>`);
      }
    }
    if (!parts.length) parts.push(`<p class="text-sm text-muted-foreground" id="connect-wait">${esc(progress || "One moment…")}</p>`);
    else if (progress) parts.push(`<p class="text-xs text-muted-foreground" id="connect-progress">${esc(progress)}</p>`);
    step({ title, body: parts.join("") });
  }

  async function login(providerId, type) {
    const provider = type === "claude-code" ? { id: providerId, name: "Claude" } : runtime.getProviders().find((p) => p.id === providerId);
    if (!provider) return choose(`Unknown provider ${providerId}.`);
    const controller = new AbortController();
    const name = type === "claude-code" ? "Claude, through Claude Code" : type === "oauth" ? provider.auth?.oauth?.name || provider.name : provider.auth?.apiKey?.name || provider.name;
    flow = { controller, provider: providerId, title: name };
    render();
    const interaction = {
      signal: controller.signal,
      prompt: (p) => new Promise((resolve, reject) => {
        flow.prompt = p;
        answer = { resolve, reject };
        p.signal?.addEventListener("abort", () => { if (flow?.prompt === p) { flow.prompt = null; render(); } reject(new Error("aborted")); }, { once: true });
        render();
      }),
      notify: (e) => {
        if (!flow) return;
        if (e.type === "auth_url") { flow.url = e.url; flow.instructions = e.instructions; }
        if (e.type === "device_code") flow.device = e;
        if (e.type === "progress" || e.type === "info") flow.progress = e.message;
        render();
      },
    };
    try {
      if (type === "claude-code") {
        if (!(await claudeCode.status()).loggedIn) await claudeCode.login(interaction);
      } else await runtime.login(providerId, type, interaction);
      flow = null;
      const models = await runtime.getAvailable(providerId);
      const model = runtime.getModel(providerId, PREFERRED[providerId] || "") || models[0];
      if (!model) return choose(`Signed in to ${name}, but it offers no models here.`);
      await session.setModel(model);
      done(`${model.provider}/${model.id}`);
    } catch (e) {
      const cancelled = controller.signal.aborted;
      flow = null;
      choose(cancelled ? "" : `Sign-in failed: ${String(e.message || e).split("\n")[0]}`);
    }
  }

  return {
    /** Is there a model we can actually use? */
    async ready() {
      if (!session.model) return false;
      if (session.model.provider === CLAUDE.provider && CLAUDE.type === "claude-code") return (await claudeCode.status()).loggedIn === true;
      try { return runtime.hasConfiguredAuth(session.model.provider) || (await runtime.checkAuth(session.model.provider)) !== undefined; }
      catch { return false; }
    },
    get active() { return true; },
    open(message) { flow?.controller.abort(); flow = null; choose(message); },

    /** A tap on a connect screen. */
    event({ action, values = {} }) {
      if (action === "monad.login") return login(values.provider, values.type || "oauth");
      if (action === "monad.pick") return pick(values.kind);
      if (action === "monad.answer") {
        const a = answer; answer = null;
        if (flow) { flow.prompt = null; render(); }
        return a?.resolve(String(values.value ?? ""));
      }
      if (action === "monad.cancel") {
        answer?.reject(new Error("cancelled")); answer = null;
        flow?.controller.abort(); flow = null;
        return choose();
      }
    },
  };
}
