# apps/mcp-host control plane image (Phase 4, issue #40)
# Multi-stage build for the @neeko/mcp-host workspace package.

FROM node:22-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json ./packages/protocol/package.json
COPY apps/mcp-host/package.json ./apps/mcp-host/package.json

RUN pnpm install --frozen-lockfile --filter @neeko/mcp-host... --filter neeko-monorepo

COPY packages/protocol ./packages/protocol
COPY apps/mcp-host ./apps/mcp-host

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEEKO_MCP_HOST_BIND=0.0.0.0
ENV NEEKO_MCP_HOST_PORT=4200
ENV NEEKO_MCP_STATE_DIR=/data/state

# tsx runtime (used to run TS entrypoint directly, matching brain/gateway style)
RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml /app/tsconfig.base.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/protocol ./packages/protocol
COPY --from=builder /app/apps/mcp-host ./apps/mcp-host

RUN mkdir -p /data/state && chown -R node:node /app /data
USER node

EXPOSE 4200

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.NEEKO_MCP_HOST_PORT||4200)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "node_modules/tsx/dist/cli.mjs", "apps/mcp-host/src/main.ts"]
