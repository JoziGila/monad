// One HTTP server: the page runtime, the living world's ui/, Lucide icons, vendor bundles,
// one WebSocket, and one local route (/api/promote). Bound to localhost with Origin/Host checks.

import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { createRequire } from "node:module";
import { WebSocketServer } from "ws";
import { iconSvg, nearbyIcons } from "./icons.js";

const require = createRequire(import.meta.url);

// Who may use this server: only this machine, by name. The Host header must be a loopback name (a
// DNS-rebound evil.com resolving to 127.0.0.1 still sends "Host: evil.com"), and a browser's Origin
// must be that same host, not another local port; tools without an Origin (src/bin, tests) pass.
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
export const trusted = ({ host = "", origin }) => LOOPBACK.test(host) && (!origin || origin.toLowerCase() === `http://${host.toLowerCase()}`);
const DAY = "max-age=86400";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".woff2": "font/woff2",
  ".md": "text/markdown; charset=utf-8", ".mp4": "video/mp4",
};

export function createServer({ src, world, screen, promote, onPage, onSound }) {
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
    if (!trusted(req.headers)) {
      res.writeHead(403).end("forbidden");
      return;
    }
    const url = new URL(req.url, "http://localhost");
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end("bad path"); return; }

    if (p === "/api/promote") {
      let body = "";
      for await (const chunk of req) body += chunk;
      try {
        const out = await promote(body ? JSON.parse(body) : {});
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
      } catch (e) {
        res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ error: e.message }));
      }
      return;
    }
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
    verifyClient: ({ req }) => trusted(req.headers),
  });
  wss.on("connection", (ws) => {
    const page = { send: (s) => ws.readyState === 1 && ws.send(s) };
    let detach = () => {};
    ws.on("message", (raw, binary) => {
      if (binary) return onSound(raw, page);          // the microphone, while its page has the voice
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === "hello") detach = screen.attach(page, msg.viewport);
      onPage(msg, page);
    });
    ws.on("close", () => { detach(); onPage({ type: "gone" }, page); });
  });

  return server;
}
