// Monad's own SearXNG: started when installed, found by bin/web through SEARXNG_URL, and left
// for DuckDuckGo when it isn't. A stand-in "python" plays SearXNG, so no network is needed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { promisify } from "node:util";
import { startSearch } from "../src/search.js";
import { until } from "./faux.js";

const run = promisify(execFile);
const web = new URL("../src/bin/web", import.meta.url).pathname;

test("Monad starts its SearXNG and web search asks it", async () => {
  const home = mkdtempSync(join(tmpdir(), "searxng-"));
  mkdirSync(join(home, "bin")); mkdirSync(join(home, "src", "searx"), { recursive: true });
  const python = join(home, "bin", "python");
  writeFileSync(python, `#!/usr/bin/env node
const http = require("node:http");
http.createServer((req, res) => {
  const q = new URL(req.url, "http://x").searchParams;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ results: [{ title: "Found " + q.get("q"), url: "https://example.org/a", content: process.env.SEARXNG_SETTINGS_PATH + " secret:" + (process.env.FAKE_SECRET || "none") }] }));
}).listen(Number(process.env.SEARXNG_PORT), "127.0.0.1");
`);
  chmodSync(python, 0o755);
  const before = process.env.SEARXNG_URL;
  delete process.env.SEARXNG_URL;
  process.env.MONAD_SEARXNG = home;
  const hush = process.env.MONAD_HUSH;
  process.env.FAKE_SECRET = "real"; process.env.MONAD_HUSH = "FAKE_SECRET";
  const state = join(home, "state");
  const search = await startSearch({ state });
  try {
    assert.ok(search, "started");
    assert.equal(process.env.SEARXNG_URL, search.url);
    const settings = readFileSync(join(state, "searxng.yml"), "utf8");
    assert.match(settings, /formats: \[html, json\]/);
    assert.match(settings, /limiter: false/);
    const out = await until("SearXNG answers", async () => {
      const o = (await run(process.execPath, [web, "search", "tide tables"], { env: process.env }).catch((e) => e)).stdout || "";
      return o.includes("Found") && o;
    });
    assert.match(out, /1\. Found tide tables/);
    assert.match(out, /searxng\.yml secret:none/, "SearXNG runs without Monad's keys");
  } finally {
    search?.close();
    delete process.env.MONAD_SEARXNG; delete process.env.FAKE_SECRET; process.env.MONAD_HUSH = hush ?? "";
    if (before) process.env.SEARXNG_URL = before; else delete process.env.SEARXNG_URL;
  }
});

test("without SearXNG installed nothing starts", async () => {
  process.env.MONAD_SEARXNG = join(tmpdir(), "no-searxng-here");
  const before = process.env.SEARXNG_URL;
  delete process.env.SEARXNG_URL;
  try {
    assert.equal(await startSearch({ state: mkdtempSync(join(tmpdir(), "s-")) }), null);
    assert.equal(process.env.SEARXNG_URL, undefined);
  } finally {
    delete process.env.MONAD_SEARXNG;
    if (before) process.env.SEARXNG_URL = before;
  }
});

test("web reads a page with an impossible character, refuses a file that isn't text, and keeps a -word in a query", async () => {
  const asked = [];
  const site = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/search") { asked.push(u.searchParams.get("q")); res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ results: [] })); }
    if (u.pathname === "/doc.pdf") { res.setHeader("content-type", "application/pdf"); return res.end("%PDF-1.7 binary"); }
    res.setHeader("content-type", "text/html");
    res.end(`<html><head><title>Tides</title></head><body><main><h1>Tide tables</h1><p>High water at 6:12 &#99999999; and low at noon, every day this week on the coast.</p></main></body></html>`);
  }).listen(0, "127.0.0.1");
  await new Promise((r) => site.once("listening", r));
  const at = `http://127.0.0.1:${site.address().port}`;
  const cwd = mkdtempSync(join(tmpdir(), "web-"));
  const env = { ...process.env, SEARXNG_URL: at };
  try {
    const page = await run(process.execPath, [web, "read", `${at}/tides`], { cwd, env });
    assert.match(page.stdout, /High water at 6:12 &#99999999; and low/);
    const pdf = await run(process.execPath, [web, "read", `${at}/doc.pdf`], { cwd, env }).catch((e) => e);
    assert.match(pdf.stdout + pdf.stderr, /application\/pdf isn't text/);
    assert.doesNotMatch(pdf.stdout, /%PDF/);
    await run(process.execPath, [web, "search", "rust", "-lang", "go"], { cwd, env }).catch((e) => e);
    assert.deepEqual(asked, ["rust -lang go"]);
  } finally { site.close(); }
});
