// Who may use this server.
//
// Local (no MONAD_ORIGIN): only this machine, by name. The Host header must be a loopback name (a
// DNS-rebound evil.com resolving to 127.0.0.1 still sends "Host: evil.com"), and a browser's Origin
// must be that same host, not another local port; tools without an Origin (src/bin, tests) pass.
//
// On the web (MONAD_ORIGIN=https://monad.example.com): Host must be that origin's host, a browser's
// Origin must be that origin, and a login in front of Monad must vouch for the person, who must be
// one of MONAD_OWNER (comma-separated emails). Monad never keeps passwords. Two kinds of login:
//   - Cloudflare Access: MONAD_ACCESS_TEAM (team.cloudflareaccess.com) and MONAD_ACCESS_AUD (the
//     application's audience tag). Every request carries Access's signed token, which is checked
//     here against the team's public keys, so a request that skipped Access is refused.
//   - A platform proxy that puts the signed-in email in a header: MONAD_IDENTITY_HEADER. Only safe
//     where nothing but that proxy can reach Monad.
// Web mode with neither fails closed: Monad refuses to start. So does listening beyond this machine
// (MONAD_HOST=0.0.0.0) without MONAD_ORIGIN: a Host header is the client's to write, so the local
// lock would let in anyone who can reach the port.

import { createPublicKey, verify } from "node:crypto";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const LOOPBACK_ADDRESS = /^(localhost|127(\.\d+){3}|::1)$/i;
export const local = ({ host = "", origin }) => LOOPBACK.test(host) && (!origin || origin.toLowerCase() === `http://${host.toLowerCase()}`);
const KEYS_TTL = 60 * 60_000;

/** The lock from the environment, for a server listening on `address`: (headers) => Promise<boolean>. */
export function lockFromEnv(env = process.env, fetchImpl = fetch, address = "127.0.0.1") {
  if (!env.MONAD_ORIGIN) {
    if (!LOOPBACK_ADDRESS.test(address)) throw new Error(`listening on ${address} needs MONAD_ORIGIN and a login in front (docs/deploy.md)`);
    return async (headers) => local(headers);
  }
  return createWebLock({
    origin: env.MONAD_ORIGIN, owners: env.MONAD_OWNER, team: env.MONAD_ACCESS_TEAM, aud: env.MONAD_ACCESS_AUD,
    identityHeader: env.MONAD_IDENTITY_HEADER, fetchImpl,
  });
}

export function createWebLock({ origin, owners, team, aud, identityHeader, fetchImpl = fetch, now = () => Date.now() }) {
  const site = new URL(origin);
  if (site.protocol !== "https:" && !LOOPBACK.test(site.host)) throw new Error("MONAD_ORIGIN must be https");
  const allowed = new Set(String(owners || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean));
  if (!allowed.size) throw new Error("MONAD_OWNER must name at least one email when MONAD_ORIGIN is set");
  if (!(team && aud) && !identityHeader) {
    throw new Error("MONAD_ORIGIN needs a login in front: MONAD_ACCESS_TEAM + MONAD_ACCESS_AUD, or MONAD_IDENTITY_HEADER");
  }
  const issuer = team ? `https://${team.replace(/^https?:\/\//, "").replace(/\/$/, "")}` : null;
  const keys = accessKeys(issuer, fetchImpl, now);

  const sameSite = ({ host = "", origin: o }) =>
    host.toLowerCase() === site.host.toLowerCase() && (!o || o.toLowerCase() === site.origin.toLowerCase());

  async function who(headers) {
    if (issuer) {
      const token = headers["cf-access-jwt-assertion"] || cookie(headers.cookie, "CF_Authorization");
      const claims = token && await verifyJwt(token, keys, now);
      if (!claims || claims.iss !== issuer || ![].concat(claims.aud).includes(aud)) return null;
      return claims.email;
    }
    return headers[identityHeader.toLowerCase()];
  }

  return async (headers) => {
    if (!sameSite(headers)) return false;
    try {
      const email = await who(headers);
      return typeof email === "string" && allowed.has(email.trim().toLowerCase());
    } catch { return false; }
  };
}

export function cookie(header = "", name) {
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** The Access team's signing keys by kid, fetched at most hourly and again for an unknown kid. */
function accessKeys(issuer, fetchImpl, now) {
  let byKid = new Map(), at = 0, tried = -Infinity, pending = null;
  const load = async () => {
    const res = await fetchImpl(`${issuer}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error(`Access keys: HTTP ${res.status}`);
    const { keys = [] } = await res.json();
    byKid = new Map(keys.filter((k) => k.kty === "RSA").map((k) => [k.kid, createPublicKey({ key: k, format: "jwk" })]));
    at = now();
  };
  return async (kid) => {
    // at most one fetch a minute, failed or not: random kids, or an endpoint that is down, can't make every request a fetch
    if ((!byKid.has(kid) || now() - at > KEYS_TTL) && now() - tried > 60_000) {
      pending ??= (tried = now(), load().finally(() => { pending = null; }));
      await pending;
    }
    return byKid.get(kid);
  };
}

const b64 = (s) => Buffer.from(s, "base64url");

/** The claims of an RS256 token signed by one of `keys`, unexpired; otherwise null. */
export async function verifyJwt(token, keys, now = () => Date.now()) {
  const parts = String(token).split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const header = JSON.parse(b64(h));
  if (header.alg !== "RS256") return null;
  const key = await keys(header.kid);
  if (!key || !verify("sha256", Buffer.from(`${h}.${p}`), key, b64(s))) return null;
  const claims = JSON.parse(b64(p));
  const t = now() / 1000;
  if (typeof claims.exp !== "number" || claims.exp < t - 30) return null;
  if (typeof claims.nbf === "number" && claims.nbf > t + 30) return null;
  return claims;
}
