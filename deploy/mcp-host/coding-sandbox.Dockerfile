# Restricted coding sandbox (Phase 4, issue #40) — dual-domain isolation.
#
# This image is the execution domain for the open-source coding agent. It is
# deliberately SEPARATE from the mcp-host control plane and from the Phase 5
# browser-runtime:
#   - NO Neeko control-plane secrets (auth token / callback secret) ever mount here
#   - NO browser profile / social-account login state is shared with this domain
#   - non-root, no privilege escalation, dropped capabilities, CPU/mem capped
#
# The coding CLI is expected to be baked in or mounted read-only; the workspace
# volume is the only writable path the agent touches.

FROM node:22-slim

# Minimal, auditable toolchain: git + node + build essentials for the coding CLI.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates ripgrep \
  && rm -rf /var/lib/apt/lists/*

RUN useradd --create-home --uid 10001 coder

# Only the shared coding workspace is writable; owned by the non-root user.
RUN mkdir -p /workspace && chown -R coder:coder /workspace
WORKDIR /workspace

USER coder

# Keep the image free of baked credentials; anything the CLI needs (e.g. a model
# API key) is injected via the allowlisted env names at runtime, never here.
ENV HOME=/home/coder

CMD ["sleep", "infinity"]
