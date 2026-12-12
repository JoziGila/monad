// One HTTP server: the page, Monad's ui/, screen/ assets, one WebSocket,
// and a tiny local API for bin/screen. Bound to localhost only.

import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { createRequire } from "node:module";
import { WebSocketServer } from "ws";
import { iconSvg, nearbyIcons } from "./icons.js";

const require = createRequire(import.meta.url);
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".woff2": "font/woff2", ".md": "text/markdown; charset=utf-8", ".mp4": "video/mp4",
};

// Who may use the API and the socket: only this machine, by name. The Host header must be a
// loopback name (a DNS-rebound evil.com resolving to 127.0.0.1 still sends "Host: evil.com"), and a
// browser's Origin must be that same host; tools without an Origin (bin/screen, tests) pass.
const LOOPBACK = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;
export function trusted({ host, origin }) {
  if (!LOOPBACK.test(host || "")) return false;
  return origin === undefined || origin === `http://${host}`;
}

export function createHost({ root, world, screen, api, onPage, onSound }) {
  const pkgDir = (name) => require.resolve.paths(name).map((p) => join(p, name)).find((p) => existsSync(join(p, "package.json")));
  const mounts = [
    ["/page/", join(root, "page")],
    ["/screen/", world.path("screen")],
    ["/fonts/", join(pkgDir("geist"), "dist", "fonts")],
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

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = decodeURIComponent(url.pathname);

    if (p.startsWith("/api/")) {
      // a web page elsewhere in the browser could otherwise promote commits or spend the voice key
      if (!trusted(req.headers)) { res.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "cross-origin request refused" })); return; }
      const body = await new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });
      try {
        const out = await api(p.slice(5), body ? JSON.parse(body) : {}, url.searchParams);
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
      } catch (e) {
        res.writeHead(e.status || 400, { "content-type": "application/json" }).end(JSON.stringify({ error: e.message }));
      }
      return;
    }
    if (p === "/" || p === "/index.html") return file(res, join(root, "page", "index.html"));
    if (vendor[p]) return file(res, vendor[p], "max-age=86400");
    const icon = /^\/icons\/([a-z0-9-]+)\.svg$/.exec(p);
    if (icon) {
      const svg = iconSvg(icon[1]);
      if (!svg) { res.writeHead(404, { "content-type": "text/plain" }).end(`no icon "${icon[1]}"; nearest: ${nearbyIcons(icon[1]).join(", ")}`); return; }
      res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "max-age=86400" }).end(svg);
      return;
    }
    if (p.startsWith("/ui/")) return file(res, inside(join(root, "ui"), p.slice(4)));
    const comp = /^\/components\/(m-[a-z0-9-]+)\.js$/.exec(p);
    if (comp) {                           // the agent's own in screen/local/ first, then Monad's
      const n = comp[1];
      return file(res, [world.path("screen", "local", n, `${n}.js`), world.path("screen", "local", `${n}.js`), join(root, "ui", "components", n, `${n}.js`)].find(existsSync));
    }
    for (const [prefix, base] of mounts) {
      if (p.startsWith(prefix)) return file(res, inside(base, p.slice(prefix.length)), prefix === "/fonts/" ? "max-age=86400" : "no-cache");
    }
    res.writeHead(404).end("not found");
  });

  // the socket speaks to the agent (and so to its shell): the same rule as the API
  const wss = new WebSocketServer({ server, path: "/ws", verifyClient: ({ req }) => trusted(req.headers) });
  wss.on("connection", (ws) => {
    const page = { send: (s) => ws.readyState === 1 && ws.send(s) };
    let detach = () => {};
    ws.on("message", (raw, binary) => {
      if (binary) return onSound?.(raw, page);          // the microphone, while its page has the voice
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.type === "hello") {
        detach = screen.attach(page);
        screen.setViewport(msg.viewport, page);
      }
      onPage(msg, page);
    });
    ws.on("close", () => { detach(); onPage({ type: "gone" }, page); });
  });

  return server;
}
