# browser-runtime — persistent social-login browser domain (Phase 5, issue #43)
#
# Isolation red lines (compose): own `browser_profile` volume, own
# `browser_net`, ZERO shares with coding-sandbox (no coding_workspace, no
# NEEKO_MCP_* control-plane secrets). The mcp-host reaches this container ONLY
# via the CDP endpoint inside browser_net (never published to the host).
#
# Topology: mcp-host runs with NEEKO_BROWSER_CDP_URL=http://browser-runtime:9222
# (PlaywrightBrowserRunner -> connectOverCDP), reusing the persistent login
# state stored in /data/browser-profile.

FROM mcr.microsoft.com/playwright:v1.52.0-noble AS base

# pwuser is the non-root user baked into the official Playwright image.
USER pwuser
ENV HOME=/home/pwuser
ENV PROFILE_DIR=/data/browser-profile

RUN mkdir -p /data/browser-profile

# ── Default: persistent headless Chromium, CDP on the private browser_net only ─
# executablePath() resolves the exact Chromium build shipped in this image.
FROM base AS browser-runtime
EXPOSE 9222
CMD ["sh", "-c", "exec \"$(node -e 'console.log(require(\"playwright\").chromium.executablePath())')\" --headless=new --no-sandbox --disable-dev-shm-usage --remote-debugging-address=0.0.0.0 --remote-debugging-port=9222 --user-data-dir=\"$PROFILE_DIR\" about:blank"]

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
CMD ["sh", "-c", "if [ -z \"$X11VNC_PASSWORD\" ]; then echo 'browser-login requires X11VNC_PASSWORD (NEEKO_BROWSER_VNC_PASSWORD) — refusing to start an open VNC.' >&2; exit 1; fi; Xvfb :99 -screen 0 1440x900x24 & sleep 1; DISPLAY=:99 \"$(node -e 'console.log(require(\"playwright\").chromium.executablePath())')\" --no-sandbox --disable-dev-shm-usage --user-data-dir=\"$PROFILE_DIR\" about:blank & x11vnc -display :99 -forever -shared -passwd \"$X11VNC_PASSWORD\" -localhost -rfbport 5900 & exec /usr/share/novnc/utils/novnc_proxy --vnc localhost:5900 --listen 6080 --web /usr/share/novnc"]
