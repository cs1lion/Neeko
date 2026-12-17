# Multi-stage Dockerfile for Neeko Gateway + static 3D Web/PWA Client

FROM node:22-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.21.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/protocol/package.json ./packages/protocol/package.json
COPY packages/telemetry/package.json ./packages/telemetry/package.json
COPY packages/live2d/package.json ./packages/live2d/package.json
COPY packages/rendering-core/package.json ./packages/rendering-core/package.json
COPY packages/vrm-adapter/package.json ./packages/vrm-adapter/package.json
COPY apps/client/package.json ./apps/client/package.json
COPY apps/gateway/package.json ./apps/gateway/package.json

RUN pnpm install --frozen-lockfile --filter @neeko/client... --filter @neeko/gateway... --filter neeko-monorepo

COPY packages/protocol ./packages/protocol
COPY packages/telemetry ./packages/telemetry
COPY packages/live2d ./packages/live2d
COPY packages/rendering-core ./packages/rendering-core
COPY packages/vrm-adapter ./packages/vrm-adapter
COPY apps/client ./apps/client
COPY apps/gateway ./apps/gateway

RUN pnpm --filter @neeko/client build

FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEEKO_GATEWAY_HOST=0.0.0.0
ENV NEEKO_GATEWAY_PORT=4100
ENV NEEKO_CLIENT_DIST_DIR=/app/apps/client/dist

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml /app/tsconfig.base.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/protocol ./packages/protocol
COPY --from=builder /app/packages/telemetry ./packages/telemetry
COPY --from=builder /app/packages/live2d ./packages/live2d
COPY --from=builder /app/packages/rendering-core ./packages/rendering-core
COPY --from=builder /app/packages/vrm-adapter ./packages/vrm-adapter
COPY --from=builder /app/apps/gateway ./apps/gateway
COPY --from=builder /app/apps/client/dist ./apps/client/dist

RUN chown -R node:node /app
USER node

EXPOSE 4100

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || process.env.NEEKO_GATEWAY_PORT || 4100) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "node_modules/tsx/dist/cli.mjs", "apps/gateway/src/main.ts"]
