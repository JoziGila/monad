// Claude through Claude Code: the compliant way to use a Claude Pro or Max plan.
// pi-claude-bridge (an optional dependency) runs Claude Code through Anthropic's own Agent SDK
// as a pi provider, so turns count against the plan like Claude Code does. Signing in is
// Claude Code's own `auth login`; this drives it so it happens on Monad's screen, not in a terminal.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname } from "node:path";

const require = createRequire(import.meta.url);
const SDK = "@anthropic-ai/claude-agent-sdk";

/** The bridge package folder (a pi package), or null when it isn't installed. */
export function bridgePath() {
  try { return dirname(require.resolve("pi-claude-bridge/package.json")); } catch { return null; }
}

// Without this the API buffers a tool's input and Claude Code hands present's html over in one
// burst at the end, so the screen can't build up while the model writes it.
process.env.CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING ??= "1";

/** The Claude Code binary bundled with the Agent SDK, found the way the SDK finds it. */
export function claudeBinary() {
  const bridge = bridgePath();
  if (!bridge) return null;
  try {
    const sdk = createRequire(createRequire(`${bridge}/package.json`).resolve(SDK));
    const { platform, arch } = process;
    const names = platform === "linux" ? [`${SDK}-linux-${arch}`, `${SDK}-linux-${arch}-musl`] : [`${SDK}-${platform}-${arch}`];
    for (const name of names) {
      try { return sdk.resolve(`${name}/claude${platform === "win32" ? ".exe" : ""}`); } catch {}
    }
  } catch {}
  return null;
}

export const available = () => Boolean(claudeBinary());

function run(args, { signal } = {}) {
  return spawn(claudeBinary(), args, { stdio: ["pipe", "pipe", "pipe"], signal, env: { ...process.env, PI_CODING_AGENT: "true" } });
}

/** Is Claude Code signed in to a Claude plan? */
export function status() {
  return new Promise((resolve) => {
    if (!available()) return resolve({ loggedIn: false });
    const child = run(["auth", "status"]);
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.on("error", () => resolve({ loggedIn: false }));
    child.on("close", () => { try { resolve(JSON.parse(out)); } catch { resolve({ loggedIn: false }); } });
    setTimeout(() => { child.kill(); resolve({ loggedIn: false }); }, 15_000).unref();
  });
}

/**
 * Sign in with a Claude plan. Claude Code prints a sign-in link and, if the browser can't
 * hand the result back by itself, asks for the code the page shows. Speaks pi's login
 * interaction (notify, prompt, signal) so connect.js renders it like any other sign-in.
 */
export function login({ notify, prompt, signal }) {
  return new Promise((resolve, reject) => {
    const child = run(["auth", "login", "--claudeai"], { signal });
    let out = "", shown = false, asked = null, settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      asked?.abort();
      err ? reject(err) : resolve();
    };
    const read = (d) => {
      out += d;
      const url = /https:\/\/\S+oauth\S+/.exec(out)?.[0];
      if (url && !shown) { shown = true; notify({ type: "auth_url", url, instructions: "Sign in with your Claude account. If the page shows a code, paste it below." }); }
      if (!asked && /paste code/i.test(out)) {
        asked = new AbortController();
        prompt({ type: "text", message: "Code from the Claude page", placeholder: "Paste the code", signal: asked.signal })
          .then((code) => { child.stdin.write(`${code.trim()}\n`); notify({ type: "progress", message: "Checking the code…" }); })
          .catch(() => {});
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (e) => finish(signal?.aborted ? new Error("aborted") : e));
    child.on("close", (code) => {
      if (code === 0) return finish();
      const why = out.split("\n").map((l) => l.trim()).filter((l) => l && !/paste code|opening browser|visit:/i.test(l)).pop();
      finish(new Error(signal?.aborted ? "aborted" : why || `Claude Code sign-in ended (${code})`));
    });
  });
}

/**
 * One short answer on their Claude plan, outside Monad's session: Haiku with web search and the
 * weather page, no other tools, settings or MCP servers. The words go in on stdin, so they are
 * never read as flags; an API key in the environment is left out, so the plan is what's used.
 */
export function once({ system, text, signal, model = "haiku" }) {
  return new Promise((resolve, reject) => {
    const { ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ...env } = process.env;
    const child = spawn(claudeBinary(), ["-p", "--model", model, "--system-prompt", system, "--tools", "WebSearch,WebFetch",
      "--allowedTools", "WebSearch,WebFetch(domain:wttr.in)", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--output-format", "json"],
    { cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"], signal, env: { ...env, PI_CODING_AGENT: "true" } });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.on("close", () => {
      try {
        const r = JSON.parse(out);
        r.is_error ? reject(new Error(String(r.result))) : resolve(String(r.result));
      } catch (e) { reject(e); }
    });
    child.stdin.end(text);
  });
}
