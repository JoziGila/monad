// Keys stay with Monad. It reads ~/.monad/keys/env into its own process; no shell and no helper
// ever holds a key or learns where they are kept:
// - every bash command, the mind's or a helper's, starts by unsetting what MONAD_HUSH names (the
//   keys, and where they live), so `env` or a stray log can't send one to a model;
// - a helper (bin/pi) gets a stand-in, "monad-key:<NAME>", for each key Monad holds, and its
//   providers point at Monad's own /keys/<token>/ door, which swaps the stand-in for the key and passes
//   the call on, to that key's own service only. bin/web searches through the same door.
// Trust boundary: this keeps keys out of the model's sight, not out of reach. A shell runs as the
// same user, so a command that goes looking (the keys file, Monad's own environment) finds them.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Which service each key may go to. MONAD_KEY_HOSTS adds more: "NAME=host,NAME=host". */
const HOSTS = {
  OPENROUTER_API_KEY: "openrouter.ai", DEEPSEEK_API_KEY: "api.deepseek.com", OPENCODE_API_KEY: "opencode.ai",
  OPENAI_API_KEY: "api.openai.com", ANTHROPIC_API_KEY: "api.anthropic.com", GEMINI_API_KEY: "generativelanguage.googleapis.com",
  BRAVE_API_KEY: "api.search.brave.com", EXA_API_KEY: "api.exa.ai",
};
export const keyHosts = () => ({ ...HOSTS, ...Object.fromEntries((process.env.MONAD_KEY_HOSTS || "").split(",").filter(Boolean).map((p) => p.split("=").map((s) => s.trim()))) });
export const STANDIN = "monad-key:";
export const TOKEN_HEADER = "x-monad-token";
const hushNames = () => (process.env.MONAD_HUSH || "").split(/\s+/).filter((n) => /^[A-Za-z_]\w*$/.test(n));

/** Where the Monad this shell runs under listens, from the world it is in; null when it isn't running. */
export function monadUrl() {
  try { return JSON.parse(readFileSync(join(".state", "server.json"), "utf8")).url; } catch { return null; }
}

/** The Monad this shell runs under, from the world it is in: its url, and what /helper tells (pi's
 *  logins, the keys it holds); { url: null } when none answers. */
export async function fromMonad() {
  const url = monadUrl();
  const helper = url && process.env.MONAD_TOKEN && await fetch(`${url}/helper`, { headers: { [TOKEN_HEADER]: process.env.MONAD_TOKEN } }).then((r) => r.ok && r.json()).catch(() => null);
  return { url, helper: helper || null, door: url && `${url}/keys/${process.env.MONAD_TOKEN}` };
}

/** Load the keys file into this process, and note what no shell may hold: its names, any
 *  *_API_KEY, and where keys and logins live. */
export function loadKeys(dir) {
  let text = "";
  try { text = readFileSync(join(dir, "env"), "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (text) process.loadEnvFile(join(dir, "env"));
  const names = new Set([...text.matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map((m) => m[1]));
  for (const name of Object.keys(process.env)) if (/_API_KEY$/.test(name)) names.add(name);
  names.add("MONAD_KEYS").add("PI_CODING_AGENT_DIR");
  for (const keep of ["MONAD_ORIGIN", "MONAD_HOST", "MONAD_PORT", "SEARXNG_URL"]) names.delete(keep);   // settings, not secrets
  process.env.MONAD_HUSH = [...names].sort().join(" ");
}

/** A bash command that runs without the keys in its environment. */
function hushed(command) {
  const names = hushNames();
  return names.length && typeof command === "string" ? `unset ${names.join(" ")}\n${command}` : command;
}

/** This process's environment without the keys, for a program Monad starts that needs none. */
export function keyless() {
  const env = process.env, out = { ...env };
  for (const n of (env.MONAD_HUSH || "").split(/\s+/)) if (n) delete out[n];   // every name, odd or not: fails closed
  for (const n of ["MONAD_TOKEN", "MONAD_BROWSER"]) delete out[n];
  return out;
}

/** For a helper: a stand-in for each key Monad holds, never the key. */
export function standIns(env = process.env) {
  return Object.fromEntries(Object.keys(keyHosts()).filter((n) => env[n] && !env[n].startsWith(STANDIN)).map((n) => [n, STANDIN + n]));
}

/** Monad's /keys/<token>/<scheme>/<host>/<path> door (rest is what follows the token): the call goes on to that host with each stand-in
 *  swapped for its key, only where the key belongs to that host. Streams both ways. */
export async function passOn(req, res, rest) {
  const [, scheme, host, path = ""] = /^\/(https?)\/([^/]+)(\/.*)?$/.exec(rest) || [];
  const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host || "");
  if (!host || (scheme === "http" && !local)) { res.writeHead(400).end("keys: /keys/<token>/https/<host>/<path>"); return; }
  const hosts = keyHosts();
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (["host", "connection", "content-length", "accept-encoding", TOKEN_HEADER].includes(k)) continue;
    headers[k] = String(v).replace(new RegExp(`${STANDIN}([A-Za-z_]\\w*)`, "g"), (all, name) => {
      if (hosts[name] !== host.replace(/:\d+$/, "") || !process.env[name]) throw Object.assign(new Error(`${name} doesn't go to ${host}`), { status: 403 });
      return process.env[name];
    });
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const r = await fetch(`${scheme}://${host}${path}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual" });
  const out = {};
  r.headers.forEach((v, k) => { if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) out[k] = v; });
  res.writeHead(r.status, out);
  if (r.body) for await (const c of r.body) res.write(c);
  res.end();
}

/** As a pi extension (bin/pi loads it into every helper): its shells hold no keys, and its
 *  providers call through Monad's door. */
export default function (pi) {
  pi.on("tool_call", (e) => { if (e.toolName === "bash" && e.input) e.input.command = hushed(e.input.command); });
  const door = process.env.MONAD_DOOR;
  if (!door) return;
  const hosts = keyHosts();
  const held = new Set(Object.keys(hosts).filter((n) => process.env[n]?.startsWith(STANDIN)).map((n) => hosts[n]));
  // each model keeps its own path (a provider's models don't all share one base address)
  const through = (m) => {
    if (!m?.baseUrl || m.baseUrl.startsWith(door)) return;
    const u = new URL(m.baseUrl);
    if (held.has(u.hostname)) m.baseUrl = `${door}/${u.protocol.slice(0, -1)}/${u.host}${u.pathname.replace(/\/$/, "")}`;
  };
  pi.on("session_start", (_e, ctx) => {
    for (const m of ctx.modelRegistry.getAll()) through(m);
    through(ctx.model);   // the one it runs on may be its own copy
  });
  pi.on("model_select", (e) => through(e.model));
}
