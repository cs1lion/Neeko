# browser-runtime — persistent social-login browser domain (Phase 5, issue #43)
#
# Isolation red lines (compose): own `browser_profile` volume, own
# `browser_net`, ZERO shares with coding-sandbox (no coding_workspace, no
# NEEKO_MCP_* control-plane secrets). The mcp-host reaches this container ONLY
# via the CDP endpoint inside browser_net (never published to the host).

FROM mcr.microsoft.com/playwright:v1.52.0-noble AS base

# Directory ownership must be fixed as root BEFORE dropping to pwuser — the
# previous `USER pwuser` + `RUN mkdir -p /data/browser-profile` failed the build
# with EACCES because `/` is root-owned.
USER root
RUN install -d -o pwuser -g pwuser -m 0755 /data/browser-profile /opt/neeko
COPY --chown=pwuser:pwuser deploy/mcp-host/browser-launch.mjs /opt/neeko/browser-launch.mjs
# socat is the loopback→network bridge for CDP (see the CMD below).
RUN apt-get update \
  && apt-get install -y --no-install-recommends socat \
  && rm -rf /var/lib/apt/lists/*

# pwuser is the non-root user baked into the official Playwright image.
USER pwuser
ENV HOME=/home/pwuser
ENV PROFILE_DIR=/data/browser-profile
# Enforce Playwright MCP --no-webmcp isolation so untrusted web pages cannot
# register WebMCP tools into the agent control plane.
ENV NEEKO_BROWSER_NO_WEBMCP=true

# Build-time sanity probe: fail loudly here instead of at first navigation if
# the base image ever stops shipping a usable Chromium. Tolerant of whether the
# `playwright` module or only the browser bundle is present.
RUN node -e "const fs=require('fs');let ok=false;try{ok=!!require('playwright').chromium.executablePath()}catch{};if(!ok){const b=process.env.PLAYWRIGHT_BROWSERS_PATH||'/ms-playwright';ok=fs.existsSync(b)&&fs.readdirSync(b).some(d=>d.startsWith('chromium'))}if(!ok){throw new Error('no chromium in base image')};console.log('chromium ok')"

# ── Default: persistent headless Chromium, CDP on the private browser_net only ─
#
# Chromium ≥136 ignores `--remote-debugging-address` and always binds the
# DevTools socket to 127.0.0.1, so a sibling container cannot reach it directly.
# socat publishes 0.0.0.0:9222 on the private network and forwards to the
# loopback-only DevTools port. Nothing is published to the host.
FROM base AS browser-runtime
EXPOSE 9222
CMD ["sh", "-c", "socat TCP-LISTEN:9222,fork,reuseaddr TCP:127.0.0.1:9223 & exec node /opt/neeko/browser-launch.mjs --headless=new --no-sandbox --disable-dev-shm-usage --remote-debugging-port=9223 about:blank"]

# ── First-time manual login (docker compose --profile browser-login) ──────────
# Xvfb + x11vnc + noVNC on loopback only. The startup script enforces a
# password (never rely on compose interpolation for secrets in helper images).
FROM base AS browser-login

USER root
RUN apt-get update \
  && apt-get install -y --no-install-recommends xvfb x11vnc novnc \
  && rm -rf /var/lib/apt/lists/*
USER pwuser

# noVNC web files live at /usr/share/novnc on Ubuntu (websockify included).
CMD ["sh", "-c", "if [ -z \"$X11VNC_PASSWORD\" ]; then echo 'browser-login requires X11VNC_PASSWORD (NEEKO_BROWSER_VNC_PASSWORD) — refusing to start an open VNC.' >&2; exit 1; fi; Xvfb :99 -screen 0 1440x900x24 & sleep 1; DISPLAY=:99 node /opt/neeko/browser-launch.mjs --no-sandbox --disable-dev-shm-usage about:blank & x11vnc -display :99 -forever -shared -passwd \"$X11VNC_PASSWORD\" -localhost -rfbport 5900 & exec /usr/share/novnc/utils/novnc_proxy --vnc localhost:5900 --listen 6080 --web /usr/share/novnc"]
