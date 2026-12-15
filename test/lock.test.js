// The lock: who may use a Monad that faces the web.
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createWebLock, lockFromEnv, local } from "../src/lock.js";
import { createServer } from "../src/server.js";

const TEAM = "team.example-access.com", AUD = "aud-tag", ORIGIN = "https://monad.example.com";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };
const keysFetch = async (url) => {
  assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
  return { ok: true, json: async () => ({ keys: [jwk] }) };
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function token(claims, { kid = "k1", key = privateKey } = {}) {
  const head = `${b64({ alg: "RS256", kid })}.${b64(claims)}`;
  return `${head}.${sign("sha256", Buffer.from(head), key).toString("base64url")}`;
}
const good = (over = {}) => ({ iss: `https://${TEAM}`, aud: [AUD], email: "Owner@Example.com", exp: Date.now() / 1000 + 600, ...over });
const lock = () => createWebLock({ origin: ORIGIN, owners: "owner@example.com, second@example.com", team: TEAM, aud: AUD, fetchImpl: keysFetch });
/** A server with no world behind it, listening on a free local port. */
async function serve(over) {
  const world = { path: (...p) => "/nonexistent/" + p.join("/") };
  const server = createServer({ src: import.meta.dirname + "/../src", world, screen: { attach: () => () => {} }, onPage() {}, onSound() {}, ...over });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return server;
}
const req = (t, over = {}) => ({ host: "monad.example.com", origin: ORIGIN, "cf-access-jwt-assertion": t, ...over });

test("on the web, a signed Access token for an owner opens the lock, by header or cookie", async () => {
  const l = lock();
  assert.equal(await l(req(token(good()))), true);
  assert.equal(await l({ host: "monad.example.com", cookie: `a=b; CF_Authorization=${token(good({ email: "second@example.com" }))}` }), true);
});

test("Access's keys are fetched at most once a minute, for unknown key ids and while the endpoint fails", async () => {
  let t = 1e9, fetches = 0, down = false;
  const counted = async (url) => { fetches++; if (down) return { ok: false, status: 502 }; return keysFetch(url); };
  const open = createWebLock({ origin: ORIGIN, owners: "owner@example.com", team: TEAM, aud: AUD, fetchImpl: counted, now: () => t });
  const at = (kid) => open(req(token(good({ exp: t / 1000 + 600 }), { kid })));
  assert.equal(await at("k1"), true);
  for (const kid of ["x1", "x2", "x3"]) assert.equal(await at(kid), false);
  assert.equal(fetches, 1, "random kids within the minute fetch nothing more");
  t += 61_000; down = true;
  for (const kid of ["y1", "y2", "y3"]) assert.equal(await at(kid), false);
  assert.equal(fetches, 2, "a failing endpoint is asked once, not on every request");
  assert.equal(await at("k1"), true, "keys already known still open the lock");
});

test("on the web, everything else is refused", async () => {
  const l = lock();
  const { privateKey: other } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const cases = {
    "no token": req(undefined),
    "not an owner": req(token(good({ email: "someone@else.com" }))),
    "expired": req(token(good({ exp: Date.now() / 1000 - 600 }))),
    "another application": req(token(good({ aud: ["other"] }))),
    "another team": req(token(good({ iss: "https://evil.example-access.com" }))),
    "signed by another key": req(token(good(), { key: other })),
    "unknown key id": req(token(good(), { kid: "nope" })),
    "garbage": req("a.b.c"),
    "another host": req(token(good()), { host: "evil.example" }),
    "another origin": req(token(good()), { origin: "https://evil.example" }),
    "localhost is not special": { host: "localhost:4747" },
  };
  for (const [why, headers] of Object.entries(cases)) assert.equal(await l(headers), false, why);
});

test("a web setting without a login fails closed: Monad refuses to start", () => {
  assert.throws(() => lockFromEnv({ MONAD_ORIGIN: ORIGIN, MONAD_OWNER: "o@example.com" }), /login in front/);
  assert.throws(() => lockFromEnv({ MONAD_ORIGIN: ORIGIN, MONAD_ACCESS_TEAM: TEAM, MONAD_ACCESS_AUD: AUD }), /MONAD_OWNER/);
  assert.throws(() => lockFromEnv({ MONAD_ORIGIN: "http://monad.example.com", MONAD_OWNER: "o@example.com", MONAD_IDENTITY_HEADER: "x-email" }), /https/);
});

test("a platform identity header works where only the proxy reaches Monad", async () => {
  const l = lockFromEnv({ MONAD_ORIGIN: ORIGIN, MONAD_OWNER: "o@example.com", MONAD_IDENTITY_HEADER: "X-Email" });
  assert.equal(await l({ host: "monad.example.com", "x-email": "o@example.com" }), true);
  assert.equal(await l({ host: "monad.example.com", "x-email": "x@example.com" }), false);
  assert.equal(await l({ host: "monad.example.com" }), false);
});

test("listening beyond this machine without MONAD_ORIGIN refuses to start: its Host header is the client's to write", () => {
  for (const address of ["0.0.0.0", "::", "192.168.1.5"]) assert.throws(() => lockFromEnv({}, fetch, address), /needs MONAD_ORIGIN/);
  for (const address of ["127.0.0.1", "localhost", "::1"]) assert.doesNotThrow(() => lockFromEnv({}, fetch, address));
});

test("locally, only this machine by name, as before", async () => {
  const l = lockFromEnv({});
  assert.equal(await l({ host: "localhost:4747", origin: "http://localhost:4747" }), true);
  assert.equal(await l({ host: "evil.example:4747" }), false);
  assert.equal(local({ host: "localhost:4747", origin: "http://localhost:3000" }), false);
  assert.equal(local({ host: "localhost:4747", origin: "https://evil.example" }), false);
});

test("the server: /healthz is open and says nothing, every other route and the socket are locked", async () => {
  const server = await serve({ lock: lock() });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.equal(await health.text(), "ok");
    assert.equal((await fetch(`${base}/`)).status, 403);
    const { request } = await import("node:http");
    const status = (headers) => new Promise((r, j) => request(`${base}/`, { headers }, (res) => { res.resume(); r(res.statusCode); }).on("error", j).end());
    assert.equal(await status({ host: "monad.example.com", "cf-access-jwt-assertion": token(good()) }), 200);
    const { WebSocket } = await import("ws");
    const refused = await new Promise((r) => {
      const ws = new WebSocket(`${base.replace("http", "ws")}/ws`);
      ws.on("open", () => { ws.close(); r(false); });
      ws.on("error", () => r(true));
    });
    assert.equal(refused, true);
    const opened = await new Promise((r) => {
      const ws = new WebSocket(`${base.replace("http", "ws")}/ws`, { headers: { host: "monad.example.com", origin: ORIGIN, "cf-access-jwt-assertion": token(good()) } });
      ws.on("open", () => { ws.close(); r(true); });
      ws.on("error", () => r(false));
    });
    assert.equal(opened, true);
  } finally { server.close(); }
});

test("a token or probe cookie of the right length in characters but not in bytes is refused, and the server stays up", async () => {
  const server = await serve({ lock: async () => false, probeSecret: () => "a".repeat(48) });
  const { port } = server.address(), { connect } = await import("node:net");
  try {
    for (const header of ["Cookie: monad_probe=", "x-monad-token: "]) {
      const reply = await new Promise((r) => {
        const s = connect(port, "127.0.0.1", () => s.end(Buffer.concat([Buffer.from(`GET /proof HTTP/1.1\r\nHost: localhost\r\n${header}`), Buffer.alloc(48, 0xff), Buffer.from("\r\n\r\n")])));
        let got = ""; s.on("data", (d) => { got += d; }); s.on("close", () => r(got)); s.on("error", () => r(got));
      });
      assert.match(reply, /^HTTP\/1\.1 403/, header);
    }
    assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200, "still up");
  } finally { server.close(); }
});

test("the probe passes the lock with its cookie only, never with a header any site could be sent", async () => {
  const server = await serve({ lock: async () => false, probeSecret: () => "s3cret" });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const status = (headers) => fetch(`${base}/page/nothing.css`, { headers }).then((r) => r.status);
    assert.equal(await status({ cookie: "monad_probe=s3cret" }), 404, "let in: the file just isn't there");
    assert.equal(await status({ "x-monad-probe": "s3cret" }), 403);
    assert.equal(await status({ cookie: "monad_probe=wrong!" }), 403);
  } finally { server.close(); }
});

test("a proof's page arrives whole, even when a character is split between two chunks", async () => {
  let got;
  const server = await serve({ screen: { attach: () => () => {}, viewport: {}, proof: async (html) => { got = html; return { problems: [] }; } } });
  const { connect } = await import("node:net");
  try {
    const body = Buffer.from("<p>café</p>"), at = body.indexOf(0xa9);   // between é's two bytes
    await new Promise((done) => {
      const s = connect(server.address().port, "127.0.0.1", async () => {
        s.write(`POST /proof HTTP/1.1\r\nHost: localhost\r\nx-monad-token: ${process.env.MONAD_TOKEN}\r\nContent-Length: ${body.length}\r\n\r\n`);
        s.write(body.subarray(0, at));
        await new Promise((r) => setTimeout(r, 50));
        s.end(body.subarray(at));
      });
      s.on("data", () => s.destroy()); s.on("close", done);
    });
    assert.equal(got, "<p>café</p>");
  } finally { server.close(); }
});
