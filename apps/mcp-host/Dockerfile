# apps/mcp-host control plane image (Phase 4, issue #40)
# Multi-stage build for the @neeko/mcp-host workspace package.

FROM node:22.22-slim AS builder
WORKDIR /app

# Server-side only: playwright-core drives the remote Chromium over CDP, so the
# ~300MB browser bundle is never downloaded into this image.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV PLAYWRIGHT_SKIP_BROWSER_GC=1

RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json ./packages/protocol/package.json
COPY packages/telemetry/package.json ./packages/telemetry/package.json
COPY apps/mcp-host/package.json ./apps/mcp-host/package.json

RUN pnpm install --frozen-lockfile --filter @neeko/mcp-host... --filter neeko-monorepo

COPY packages/protocol ./packages/protocol
COPY packages/telemetry ./packages/telemetry
COPY apps/mcp-host ./apps/mcp-host

FROM node:22.22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEEKO_MCP_HOST_BIND=0.0.0.0
ENV NEEKO_MCP_HOST_PORT=4200
ENV NEEKO_MCP_STATE_DIR=/data/state
ENV NEEKO_MCP_WORKSPACE_DIR=/data/workspace
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

# tsx runtime (used to run TS entrypoint directly, matching brain/gateway style)
RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml /app/tsconfig.base.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/protocol ./packages/protocol
COPY --from=builder /app/packages/protocol/node_modules ./packages/protocol/node_modules
COPY --from=builder /app/packages/telemetry ./packages/telemetry
COPY --from=builder /app/packages/telemetry/node_modules ./packages/telemetry/node_modules
COPY --from=builder /app/apps/mcp-host ./apps/mcp-host
COPY --from=builder /app/apps/mcp-host/node_modules ./apps/mcp-host/node_modules

# Shared GID with coding-sandbox (10000) so the read side of the workspace
# volume works across containers. setgid keeps new subdirs group-inherited.
RUN groupadd --gid 10000 neeko-shared \
  && usermod -aG neeko-shared node \
  && install -d -o node -g neeko-shared -m 2775 /data/workspace \
  && install -d -o node -g neeko-shared -m 2775 /data/state/logs \
  && install -d -o node -g neeko-shared -m 0750 /app/data \
  && chown -R node:neeko-shared /data
USER node

EXPOSE 4200

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.NEEKO_MCP_HOST_PORT||4200)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "node_modules/tsx/dist/cli.mjs", "apps/mcp-host/src/main.ts"]
