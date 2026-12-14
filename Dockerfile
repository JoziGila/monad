# Monad on the web: the engine is this image, the world is a volume at /data.
#   docker build -t monad . && docker run -p 4747:4747 -v monad:/data -e MONAD_ORIGIN=... monad
# The engine is owned by root and Monad runs as "monad", so its shell can't change its own code;
# it changes the engine by opening a pull request (src/prompt.md, last lines).
FROM node:22-bookworm-slim

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_ENV=production
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl patch tini fonts-liberation fonts-noto-color-emoji \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
COPY patches ./patches
# Voice stays off on the web until it is timed on the box: its models are left out.
RUN npm ci --no-audit --no-fund \
 && rm -rf node_modules/onnxruntime-node node_modules/onnxruntime-common node_modules/sherpa-onnx-* \
 && patch -d node_modules/pi-claude-bridge -p1 < patches/pi-claude-bridge.patch \
 && npx playwright install --with-deps chromium \
 && npm cache clean --force
COPY src ./src
COPY checks ./checks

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
