# Restricted coding sandbox (Phase 4, issue #40; hardened for PR #45)
#
# This image is the ONLY place a coding CLI is spawned. It is deliberately
# SEPARATE from the mcp-host control plane and from the browser-runtime:
#   - NO Neeko control-plane secrets (host auth token / callback HMAC secret)
#   - NO browser profile / social-account login state
#   - non-root `coder`, dropped capabilities, CPU/mem capped (compose)
#
# It runs `sandbox-worker.ts` (a tiny authenticated HTTP job API on coding_net),
# so the control plane never needs a Docker socket or a shared PID namespace.

# ── deps layer: only what the worker needs to run TS ─────────────────────────
FROM node:22.22-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json ./packages/protocol/package.json
COPY packages/telemetry/package.json ./packages/telemetry/package.json
COPY apps/mcp-host/package.json ./apps/mcp-host/package.json

RUN pnpm install --frozen-lockfile --filter @neeko/mcp-host... --filter neeko-monorepo

# ── full-workspace verification deps layer (P0-B4b offline overlay) ──────────
FROM node:22.22-slim AS verify-deps
WORKDIR /opt/neeko-verify-deps

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV PLAYWRIGHT_SKIP_BROWSER_GC=1

RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/live2d/package.json ./packages/live2d/package.json
COPY packages/memory/package.json ./packages/memory/package.json
COPY packages/protocol/package.json ./packages/protocol/package.json
COPY packages/rendering-core/package.json ./packages/rendering-core/package.json
COPY packages/telemetry/package.json ./packages/telemetry/package.json
COPY packages/vrm-adapter/package.json ./packages/vrm-adapter/package.json
COPY apps/brain/package.json ./apps/brain/package.json
COPY apps/client/package.json ./apps/client/package.json
COPY apps/gateway/package.json ./apps/gateway/package.json
COPY apps/mcp-host/package.json ./apps/mcp-host/package.json
COPY apps/rendering-lab/package.json ./apps/rendering-lab/package.json
COPY apps/showcase/package.json ./apps/showcase/package.json

RUN pnpm install --frozen-lockfile --ignore-scripts

# ── isolated offline patch verifier (--profile verifier) ─────────────────────
FROM node:22.22-slim AS verifier
WORKDIR /app

ENV COREPACK_HOME=/opt/corepack
RUN mkdir -p /opt/corepack \
  && corepack enable \
  && corepack prepare pnpm@11.21.0 --activate \
  && chmod -R a+rX /opt/corepack

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates ripgrep curl jq python3 patch diffutils fd-find \
  && ln -s /usr/bin/fdfind /usr/local/bin/fd \
  && rm -rf /var/lib/apt/lists/*
RUN git config --system --add safe.directory '*'

# Match the shared workspace group (GID 10000) used by mcp-host and coding-sandbox
# so read-only access to 0750/0640 job directories never hits EACCES.
RUN groupadd --gid 10000 neeko-shared \
  && usermod -aG neeko-shared node

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/mcp-host/node_modules ./apps/mcp-host/node_modules
COPY apps/mcp-host/package.json ./apps/mcp-host/
COPY scripts/prepare-coding-store.mjs /usr/local/lib/neeko/prepare-coding-store.mjs
COPY apps/mcp-host/src/coding-project.ts apps/mcp-host/src/coding-verifier*.ts ./apps/mcp-host/src/
USER node
CMD ["node", "node_modules/tsx/dist/cli.mjs", "apps/mcp-host/src/coding-verifier-main.ts"]

# ── isolated read-only research intermediary (--profile research) ────────────
FROM node:22.22-slim AS research
WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/mcp-host/node_modules ./apps/mcp-host/node_modules
COPY apps/mcp-host/package.json ./apps/mcp-host/
COPY apps/mcp-host/src/research-service.ts \
  apps/mcp-host/src/research-worker.ts \
  apps/mcp-host/src/auth.ts \
  ./apps/mcp-host/src/
USER node
CMD ["node", "node_modules/tsx/dist/cli.mjs", "apps/mcp-host/src/research-worker.ts"]

# ── runtime ──────────────────────────────────────────────────────────────────
FROM node:22.22-slim

# Optional open-source coding CLI, baked at build time:
#   docker compose build --build-arg CODING_CLI_PACKAGE=opencode-ai coding-sandbox
#   docker compose build --build-arg CODING_CLI_PACKAGE=aider-chat coding-sandbox
RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

ARG CODING_CLI_PACKAGE=""

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates ripgrep curl jq python3 patch diffutils fd-find \
  && ln -s /usr/bin/fdfind /usr/local/bin/fd \
  && rm -rf /var/lib/apt/lists/*
# Worktrees are created from a bind-mounted host clone whose UID differs from
# `coder`; git would otherwise refuse with "dubious ownership". The sandbox is
# already the untrusted-code boundary, so trust every path inside this image.
RUN git config --system --add safe.directory '*'

RUN if [ -n "$CODING_CLI_PACKAGE" ]; then npm install -g "$CODING_CLI_PACKAGE"; fi

# Shared GID with the mcp-host image so the workspace volume is readable by both
# (the host reads artifacts; the sandbox owns writes). setgid on the directory
# makes every per-job subdir inherit the shared group.
RUN groupadd --gid 10000 neeko-shared \
  && useradd --create-home --uid 10001 --gid 10000 coder

COPY --from=builder /app/node_modules /app/node_modules
COPY --from=builder /app/package.json /app/package.json
COPY --from=builder /app/apps/mcp-host/package.json /app/apps/mcp-host/package.json
COPY --from=builder /app/apps/mcp-host/node_modules /app/apps/mcp-host/node_modules
# Workspace link targets for @neeko/protocol and @neeko/telemetry, plus their OWN dependency links:
# `**/node_modules` is .dockerignored, so `packages/*/node_modules` are
# rebuilt in the builder and must be carried over explicitly — otherwise a
# value import from @neeko/protocol or @neeko/telemetry fails at runtime with
# ERR_MODULE_NOT_FOUND under pnpm's isolated layout.
COPY packages/protocol /app/packages/protocol
COPY --from=builder /app/packages/protocol/node_modules /app/packages/protocol/node_modules
COPY packages/telemetry /app/packages/telemetry
COPY --from=builder /app/packages/telemetry/node_modules /app/packages/telemetry/node_modules
RUN mkdir -p /app/apps/mcp-host/node_modules/@neeko \
  && ln -sfn /app/packages/protocol /app/apps/mcp-host/node_modules/@neeko/protocol \
  && ln -sfn /app/packages/telemetry /app/apps/mcp-host/node_modules/@neeko/telemetry
# Only the execution-side sources — the control plane (mcp-server/job-manager/
# auth/callbacks) is deliberately absent from this image.
COPY apps/mcp-host/src/coding-runner.ts \
  apps/mcp-host/src/coding-executor.ts \
  apps/mcp-host/src/daytona-coding-executor.ts \
  apps/mcp-host/src/coding-artifacts.ts \
  apps/mcp-host/src/coding-meter.ts \
  apps/mcp-host/src/coding-project.ts \
  apps/mcp-host/src/coding-research.ts \
  apps/mcp-host/src/coding-verifier.ts \
  apps/mcp-host/src/pi-coding-client.ts \
  apps/mcp-host/src/pi-coding-driver.ts \
  apps/mcp-host/src/durable-driver.ts \
  apps/mcp-host/src/git-receipt.ts \
  apps/mcp-host/src/verification-runner.ts \
  apps/mcp-host/src/sqlite-warning.ts \
  apps/mcp-host/src/sandbox-worker.ts \
  apps/mcp-host/src/sandbox-worker-main.ts \
  /app/apps/mcp-host/src/

COPY --from=verify-deps /opt/neeko-verify-deps /opt/neeko-verify-deps

RUN install -d -o coder -g neeko-shared -m 2775 /workspace \
  && install -d -o coder -g neeko-shared -m 2775 /workspace/.logs \
  && install -d -o coder -g neeko-shared -m 2775 /data/pi-state

WORKDIR /workspace
USER coder
ENV HOME=/home/coder
ENV NEEKO_SANDBOX_WORKSPACE_DIR=/workspace
ENV NEEKO_VERIFY_DEPS_ROOT=/opt/neeko-verify-deps

EXPOSE 4210

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4210/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "/app/node_modules/tsx/dist/cli.mjs", "/app/apps/mcp-host/src/sandbox-worker-main.ts"]
