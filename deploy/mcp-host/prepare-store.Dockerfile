# Offline pnpm store preparation image for coding verification.
# Build with the repository root as context. Run with the checkout mounted at
# /src:ro and an empty writable store mounted at /pnpm/store.
FROM node:22.22-slim

WORKDIR /src

ENV COREPACK_HOME=/opt/corepack

RUN mkdir -p /opt/corepack \
    && corepack enable \
    && corepack prepare pnpm@11.21.0 --activate

COPY scripts/prepare-coding-store.mjs /usr/local/lib/neeko/prepare-coding-store.mjs

ENV NPM_CONFIG_USERCONFIG=/dev/null \
    NPM_CONFIG_GLOBALCONFIG=/dev/null \
    npm_config_ignore_scripts=true \
    npm_config_audit=false \
    npm_config_fund=false

ENTRYPOINT ["node", "/usr/local/lib/neeko/prepare-coding-store.mjs"]
