// One HTTP server: the page runtime, the living world's ui/, Lucide icons, vendor bundles and one
// WebSocket, behind the lock (src/lock.js). /healthz is open and says only "ok";
// the token doors (/keys, /helper, /proof) skip the lock for this machine's own programs.

import { keyHosts, passOn, TOKEN_HEADER } from "./hush.js";
import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { createRequire } from "node:module";
import { WebSocketServer } from "ws";
import { iconSvg, nearbyIcons } from "./icons.js";
import { cookie, local } from "./lock.js";
import { PROBE_COOKIE } from "./browser.js";
import { randomBytes, timingSafeEqual } from "node:crypto";

const require = createRequire(import.meta.url);

const DAY = "max-age=86400";
const PROOF_CHARS = 4_000_000;   // a would-be screen; far past any page a person reads

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".woff2": "font/woff2",
  ".md": "text/markdown; charset=utf-8", ".mp4": "video/mp4",
};

// Doors for the mind's tools and its helpers (src/bin/proof, src/bin/pi, src/bin/web): from this
// machine, with the token Monad hands to the shells it starts. /proof lays a would-be screen out at
// the person's size; /keys/<token>/ passes a call on with Monad's key in it (src/hush.js); /helper tells
// bin/pi where pi's logins and MCP servers are, and the extensions the mind loaded.
process.env.MONAD_TOKEN ||= randomBytes(24).toString("hex");
// in bytes: a header's characters past 0x7f are two bytes each, and timingSafeEqual throws on unequal lengths
const same = (a, b) => { if (typeof a !== "string") return false; const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const ours = (req) => same(req.headers[TOKEN_HEADER], process.env.MONAD_TOKEN) && local(req.headers);

export function createServer({ src, world, screen, onPage, onSound, lock = async (headers) => local(headers), extensions = [], probeSecret = () => null }) {
  // the server's own headless page (src/browser.js): from this machine, with the secret only this process knows
  const isProbe = (headers) => {
    const want = probeSecret(), got = cookie(headers.cookie, PROBE_COOKIE);
    return Boolean(want && same(got, want) && local(headers));
  };
  const allowed = async (headers) => isProbe(headers) || lock(headers);
  const pkgDir = (name) => require.resolve.paths(name).map((p) => join(p, name)).find((p) => existsSync(join(p, "package.json")));
  const mounts = [
    ["/page/", join(src, "page")],
    ["/ui/", world.path("ui")],
    ["/shots/", world.path(".state", "shots")],
    ["/fonts/", join(pkgDir("geist"), "dist", "fonts"), DAY],
  ];
  const vendor = {
    "/vendor/idiomorph.js": join(pkgDir("idiomorph"), "dist", "idiomorph.esm.js"),
    "/vendor/basecoat.css": join(pkgDir("basecoat-css"), "dist", "basecoat.cdn.min.css"),
    "/vendor/basecoat.js": join(pkgDir("basecoat-css"), "dist", "js", "all.min.js"),
    "/vendor/screenshot.js": join(pkgDir("modern-screenshot"), "dist", "index.mjs"),
    "/vendor/tailwind.js": join(pkgDir("@tailwindcss/browser"), "dist", "index.global.js"),
  };

  function file(res, path, cache = "no-cache") {
    if (!path || !existsSync(path) || !statSync(path).isFile()) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream", "cache-control": cache });
    createReadStream(path).pipe(res);
  }
  const inside = (base, rel) => { const p = normalize(join(base, rel)); return p.startsWith(base + sep) || p === base ? p : null; };

  const server = http.createServer(async (req, res) => {
    if (req.url === "/healthz") { res.writeHead(200, { "content-type": "text/plain" }).end("ok"); return; }
    const door = /^\/keys\/([0-9a-f]+)(\/.*)$/.exec(req.url);   // the token is in the path: a provider's own calls carry no header of ours
    if (door && same(door[1], process.env.MONAD_TOKEN) && local(req.headers)) {
      try { await passOn(req, res, door[2]); }
      catch (e) { if (!res.headersSent) res.writeHead(e.status || 502).end(`keys: ${e.message}`); else res.end(); }
      return;
    }
    if (req.url === "/helper" && ours(req)) {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ agentDir: process.env.PI_CODING_AGENT_DIR || null, extensions, keys: Object.keys(keyHosts()).filter((n) => process.env[n]) }));
      return;
    }
    if (req.url.split("?")[0] === "/proof" && req.method === "POST" && ours(req)) {
      let html = "";
      req.setEncoding("utf8");   // a character split across two chunks stays whole
      for await (const chunk of req) if ((html += chunk).length > PROOF_CHARS) { res.writeHead(413).end("too big"); return; }
      const { problems, image } = await screen.proof(html, { picture: /[?&]picture\b/.test(req.url) });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ viewport: screen.viewport, problems, image }));
      return;
    }
    if (!(await allowed(req.headers))) {
      res.writeHead(403).end("forbidden");
      return;
    }
    const url = new URL(req.url, "http://localhost");
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end("bad path"); return; }

    if (p === "/" || p === "/index.html") return file(res, join(src, "page", "index.html"));
    if (vendor[p]) return file(res, vendor[p], DAY);
    const icon = /^\/icons\/([a-z0-9-]+)\.svg$/.exec(p);
    if (icon) {
      const svg = iconSvg(icon[1]);
      if (!svg) { res.writeHead(404, { "content-type": "text/plain" }).end(`no icon "${icon[1]}"; nearest: ${nearbyIcons(icon[1]).join(", ")}`); return; }
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": DAY }).end(svg);
      return;
    }
    for (const [prefix, base, cache] of mounts) {
      if (p.startsWith(prefix)) return file(res, inside(base, p.slice(prefix.length)), cache);
    }
    res.writeHead(404).end("not found");
  });

  const wss = new WebSocketServer({
    server,
    path: "/ws",
    verifyClient: ({ req }, done) => allowed(req.headers).then((ok) => done(ok, 403), () => done(false, 403)),
  });
  // A ping every 30 s keeps proxies in front (Cloudflare drops a socket quiet for 100 s) from
  // closing a page that is only watching.
  const ping = setInterval(() => { for (const ws of wss.clients) ws.ping(); }, 30_000);
  ping.unref();
  server.on("close", () => clearInterval(ping));
  // An upgraded socket is no longer the server's: "all connections" ends each page's line too.
  const closeHttp = server.closeAllConnections.bind(server);
  server.closeAllConnections = () => { for (const ws of wss.clients) ws.terminate(); closeHttp(); };
  wss.on("connection", (ws, req) => {
    const page = { send: (s) => ws.readyState === 1 && ws.send(s), probe: isProbe(req.headers) };
    let detach = () => {};
    ws.on("message", (raw, binary) => {
      if (binary) return onSound(raw, page);          // the microphone, while its page has the voice
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg !== "object") return;   // "null" or 1 parses too
      if (msg.type === "hello") detach = screen.attach(page, msg.viewport);
      onPage(msg, page);
    });
    ws.on("close", () => { detach(); onPage({ type: "gone" }, page); });
  });

  return server;
}
