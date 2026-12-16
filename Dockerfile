# Monad on the web: the engine is this image, the world is a volume at /data.
#   docker build -t monad . && docker run -p 4747:4747 -v monad:/data -e MONAD_ORIGIN=... monad
# The engine is owned by root and Monad runs as "monad", so its shell can't change its own code;
# it changes the engine by opening a pull request (src/prompt.md, last lines).
# Office engines (Excel, PowerPoint, Word), built from pinned upstream commits; MIT or Apache-2.0.
# Everything down to the "tools" stage is the slow part (~15 min of Rust). CI builds it once per pin as
# ghcr.io/<repo>:tools-<hash of these lines> and hands it to the image build in place of the stage, so a
# usual build never compiles it (.github/workflows/ci.yml). A plain `docker build .` still builds it all.
# The Rust build folder (~2.6 GB) lives in a cache mount and the sources are removed, so the stage keeps only
# the binaries (~90 MB) and its cache uploads in seconds.
FROM rust:1.95-bookworm AS office
ARG GRIDCRAFT=0a7149122223aeceef92076189c9a6ab55c7f03b
ARG DECKCRAFT=f6060fbf913d5bde377ae4e54f1feb9790feab7a
ARG WORDCRAFT=d63e7af4c662ddb76732993000b5132e12b6d7f8
ENV CARGO_PROFILE_RELEASE_STRIP=symbols CARGO_TARGET_DIR=/target
RUN --mount=type=cache,target=/target --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    for e in gridcraft:$GRIDCRAFT deckcraft:$DECKCRAFT wordcraft:$WORDCRAFT; do \
      name=${e%%:*}; rev=${e#*:}; \
      git init -q /src/$name && cd /src/$name \
      && git fetch -q --depth 1 https://github.com/storytold/$name.git $rev && git checkout -q FETCH_HEAD \
      && cargo build --release --locked -p $name-cli \
      && mkdir -p /out/bin /out/licenses/$name && cp /target/release/$name-cli /out/bin/ \
      && cp LICENSE-APACHE LICENSE-MIT NOTICE ATTRIBUTION.md /out/licenses/$name/ || exit 1; \
    done && rm -rf /src

# SearXNG, Monad's free search (src/search.js): many engines at once, so none throttles an agent. AGPL-3.0,
# run unchanged as its own program. Built on the same base as the image, so the venv runs as copied.
FROM node:22-bookworm-slim AS search
ARG SEARXNG=24d2ed53d4df3d2693700beae5c2db3a610e67e3
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates python3 python3-venv python3-dev build-essential \
 && git init -q /opt/searxng/src && cd /opt/searxng/src \
 && git fetch -q --depth 1 https://github.com/searxng/searxng.git $SEARXNG && git checkout -q FETCH_HEAD \
 && python3 -m venv /opt/searxng \
 && /opt/searxng/bin/pip install -q -U pip setuptools wheel pyyaml msgspec typing-extensions pybind11 \
 && cd /opt/searxng/src && /opt/searxng/bin/pip install -q --use-pep517 --no-build-isolation -e . \
 && rm -rf /root/.cache

# The slow parts in one stage. CI swaps in the prebuilt image here; keep this stage last before the runtime.
FROM scratch AS tools
COPY --from=office /out/ /office/
COPY --from=search /opt/searxng /opt/searxng

# ---- runtime: nothing above this line is rebuilt when only the code changes ----
FROM node:22-bookworm-slim

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_ENV=production
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl patch tini fonts-noto-color-emoji python3 \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
COPY patches ./patches
# Voice stays off on the web until it is timed on the box: its models are left out. So is the agent
# SDK's musl build (this is glibc) and full Chromium: every launch is headless, so the shell is enough.
RUN npm ci --no-audit --no-fund \
 && rm -rf node_modules/onnxruntime-node node_modules/onnxruntime-common node_modules/sherpa-onnx-* \
      node_modules/@anthropic-ai/claude-agent-sdk-*-musl \
 && npx playwright install --with-deps --only-shell chromium \
 && npm cache clean --force
COPY --from=tools /office/bin/ /usr/local/bin/
COPY --from=tools /office/licenses/ /usr/share/licenses/
COPY --from=tools /opt/searxng /opt/searxng
COPY src ./src

RUN useradd --uid 10001 --create-home --home-dir /home/monad monad \
 && mkdir -p /data && chown monad:monad /data
USER monad
ENV MONAD_WORLD=/data/world \
    MONAD_KEYS=/data/keys \
    CLAUDE_CONFIG_DIR=/data/keys/claude \
    GH_CONFIG_DIR=/data/keys/gh \
    MONAD_HOST=0.0.0.0 \
    MONAD_PORT=4747
VOLUME /data
EXPOSE 4747
HEALTHCHECK --interval=30s --timeout=5s CMD curl -fsS http://127.0.0.1:4747/healthz || exit 1
ENTRYPOINT ["tini", "--"]
CMD ["node", "src/monad.js", "--no-open"]
