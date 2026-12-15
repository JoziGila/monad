# Monad on the web

One container, one volume. The engine is the image, built by CI from `main`
(`ghcr.io/jozigila/monad:main`, and `:sha-<commit>` for pinning; `:main` moves only once the
tests pass). The world, the
sessions and the keys live on the volume at `/data`:

```
/data/world   the agent's world, its own git
/data/keys    logins and secrets (env, pi/, claude/, gh/); never in git
```

The engine files belong to root and Monad runs as `monad` (uid 10001), so the
agent's shell can't change its own code. It changes the engine by opening a pull
request, which goes live after a merge, a CI build and a redeploy. A redeploy
waits up to five minutes for a running turn to end; conversations reopen from
their session files.

## The lock

Locally Monad only answers this machine. On the web set:

| Setting | |
| --- | --- |
| `MONAD_ORIGIN` | the page's own address, `https://monad.example.com` |
| `MONAD_OWNER` | who may use it: emails, comma-separated |
| `MONAD_ACCESS_TEAM`, `MONAD_ACCESS_AUD` | Cloudflare Access: the team domain (`team.cloudflareaccess.com`) and the application's audience tag. Monad checks Access's signed token on every request and the socket, so a request that went around Access is refused. |
| `MONAD_IDENTITY_HEADER` | instead of Access: the header a platform proxy puts the signed-in email in. Only safe where nothing but that proxy can reach Monad. |

With `MONAD_ORIGIN` and no login Monad refuses to start. `/healthz` is the one
open route; it answers `ok` and nothing else.

## Run it

```sh
docker run -d --name monad -p 4747:4747 -v monad:/data \
  -e MONAD_ORIGIN=https://monad.example.com -e MONAD_OWNER=you@example.com \
  -e MONAD_ACCESS_TEAM=team.cloudflareaccess.com -e MONAD_ACCESS_AUD=... \
  ghcr.io/jozigila/monad:main
```

Sign in to a model from the page: a Claude plan shows a link and takes the code
it gives you back, so it works from anywhere. Put API keys (web search, MCP
tokens) in `/data/keys/env`, MCP servers in `/data/keys/pi/mcp.json`, and for
engine pull requests a fine-grained GitHub token that can only open pull
requests on this repo (`gh auth login --with-token`, stored in `/data/keys/gh`).

Plan on 4 GB of memory: Monad, Claude Code and one headless Chromium. Voice is
left out of the image for now.
