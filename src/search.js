// Monad's own SearXNG: a free metasearch engine that asks many engines at once, so no single one
// throttles an agent searching at full pace (DuckDuckGo alone blocks after a short burst). It runs
// beside Monad on 127.0.0.1, only for this machine, and bin/web finds it through SEARXNG_URL.
//
// Found at MONAD_SEARXNG (a folder holding a venv in bin/ and SearXNG's source in src/), else at
// /opt/searxng, where the image installs it. Not there, or SEARXNG_URL already set: nothing starts,
// and bin/web searches DuckDuckGo instead.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { keyless } from "./hush.js";

// general engines that load without a key (startpage and mojeek are switched off upstream: captchas)
const ENGINES = ["google", "brave", "bing", "yahoo", "yep", "mwmbl", "qwant", "wikipedia", "duckduckgo"];

const freePort = () => new Promise((ok, fail) => {
  const s = createServer().once("error", fail);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
});

/** Start SearXNG if it is installed; returns { url, close } or null. Never waits for it to be up. */
export async function startSearch({ state, log = () => {} }) {
  if (process.env.SEARXNG_URL) return null;
  const home = resolve(process.env.MONAD_SEARXNG || "/opt/searxng");
  const python = join(home, "bin", "python"), src = join(home, "src");
  if (!existsSync(python) || !existsSync(join(src, "searx"))) return null;
  const port = await freePort();
  mkdirSync(state, { recursive: true });
  const settings = join(state, "searxng.yml");
  writeFileSync(settings, [
    "use_default_settings: true",
    "general: { instance_name: monad, contact_url: \"https://github.com/JoziGila/monad\" }",   // wikipedia won't load without one
    "search: { formats: [html, json], safe_search: 0 }",
    "outgoing: { request_timeout: 2.0 }",   // an engine that is turning us away shouldn't hold every search
    `server: { secret_key: "${randomBytes(24).toString("hex")}", bind_address: "127.0.0.1", port: ${port}, limiter: false, public_instance: false, image_proxy: false }`,
    // several general engines, so one that throttles (Google did after ~45 searches a minute) never empties a burst
    "engines:",
    ...ENGINES.map((name) => `  - { name: ${name}, disabled: false }`),
    "",
  ].join("\n"));
  const child = spawn(python, ["-m", "searx.webapp"], {
    cwd: src, stdio: ["ignore", "ignore", "pipe"],
    env: { ...keyless(), SEARXNG_SETTINGS_PATH: settings, SEARXNG_PORT: String(port), SEARXNG_BIND_ADDRESS: "127.0.0.1" },
  });
  let tail = "";
  child.stderr.on("data", (d) => { tail = (tail + d).slice(-2000); });
  child.on("error", (e) => log(`! SearXNG didn't start (${e.message}); searching DuckDuckGo`));
  child.on("exit", (code) => {
    if (code && !closing) log(`! SearXNG stopped (exit ${code}); searching DuckDuckGo. ${tail.trim().split("\n").pop() || ""}`);
    if (process.env.SEARXNG_URL === url) delete process.env.SEARXNG_URL;
  });
  let closing = false;
  const url = `http://127.0.0.1:${port}`;
  process.env.SEARXNG_URL = url;   // shells and subagents inherit it; bin/web falls back to DuckDuckGo until it answers
  log(`search: SearXNG at ${url}`);
  return { url, close() { closing = true; child.kill(); } };
}
