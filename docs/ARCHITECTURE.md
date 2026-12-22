# Neeko Architecture — Single Source of Truth (Phase 5C Reality)

Neeko is an always-on 3D digital lifeform running in a cloud microVM (`instabox.sh`) or local host, interacting with a single owner across a mobile-first 3D Web/PWA Cyber-Cream Loft and asynchronous IM channels (Feishu primary, Telegram & Bark supported).

> **Related Docs**: [AGENTS.md](../AGENTS.md) · [CURRENT_STATE.md](CURRENT_STATE.md) · [ROADMAP.md](ROADMAP.md) · [ASSET_GUIDE.md](ASSET_GUIDE.md) · [CLOUD_SETUP_GUIDE.md](CLOUD_SETUP_GUIDE.md) · [IDEAS_BACKLOG.md](IDEAS_BACKLOG.md)

---

## 1. Phase & Step Status

| Step / Phase | Scope | Status |
| :--- | :--- | :---: |
| **Step 1 (Phase 1)** | TypeScript Monorepo, Zod schemas, deterministic Mood/Emotion engine, file-backed Memory & Dreaming | **Done** |
| **Step 2 (Phase 2)** | Mobile-first iOS 3D VRM Room (R3F + `@pixiv/three-vrm`), swappable outfits/skins, adaptive 60/30fps loop | **Done** |
| **Step 3 (Phase 3/4)** | Always-On Brain (SQLite Inbox/Timers/Outbox/Approvals), lease heartbeat, live Gateway/Client WS bridge | **Done** |
| **Step 4 (Phase 4/5)** | InstaBox Cloud House, dual OpenAI-Compatible brains, Feishu/Telegram/Bark adapters, public Gateway hardening | **Done** |
| **Step 5 (Single-Box)** | ¥0 single-box `allinone` deployment (`deploy:cloud`), Feishu HTTP Webhook + AES/signature verify, GitHub Actions cron wake | **Done** |
| **Step 5B (Living Loft)** | Cyber-Cream 4-zone loft, `RoomBlueprint`, dual-track `.vrma`, 5-camera director, camera awareness, `silent_remember` + Dreaming loop | **Done** |
| **Step 5C (LookDev V2)** | Anime MToon grading, shape-key-safe face normals, 3-material outlines, `AgX` + Bloom `1.35`, 9-in-1 QA suite | **Done** |
| **Step 5A (Realtime Voice)** | Modular voice pipeline (`Paraformer` ASR + `FastVoiceLLM` + `MiniMax/Fish` TTS), `AudioWorklet`s, `turn_id` barge-in fence, `<act/>` + `FillerRouter`, ≤1fps vision | **Done** |
| **Epic #25 (Remote MCP Host)** | `apps/mcp-host` subsystem (its own Phases 1–5): remote-task protocol + `remote_tasks` store, Brain MCP client adapter, Gateway signed callbacks + coordinator/tick reconciliation, host MVP with coding runner, 3-tier browser governance + dual-domain compose. PR #45 review hardening: host-issued `approvalId` round-trip, control-plane decoupled from actions, coding CLI moved into `coding-sandbox`, browser request guard, reconcile off the tick chain, 3 real cross-app integration suites (`tests/integration/`) | **Done** |
| **Future Ideas** | Owner-paced enhancements (micro-expressions, Desktop Peek, `ActionPlugin` games, CallKit, etc.) | **Backlog** → [IDEAS_BACKLOG.md](IDEAS_BACKLOG.md) |

---

## 2. Monorepo Boundaries (STRICT)

Node 22+ `pnpm` workspace with TypeScript `strict: true` — **14 workspace modules** (`7 packages` + `7 apps`), plus top-level `soul/` and `devlog/`:

| Package / Dir | Responsibility | Strict Boundary |
| :--- | :--- | :--- |
| `packages/protocol` | Single source of truth for Zod schemas (`avatar`, `emotion`, `always-on`, `providers`, `realtime`, `remote-task`, `room`, `voice`, `fast-decision`), deterministic `emotion-engine.ts`, and provider/adapter/plugin interfaces | **Zero** network I/O, **zero** AI vendor SDK imports (`zod` only) |
| `packages/memory` | Markdown + YAML frontmatter durable memory (`memory-store.ts`, `dreaming.ts`, `atomic-fs.ts`), `hot_state.sqlite` WAL hot-state store + JSON checkpoint export, and SQLite memory repository (`storage/sqlite-repo.ts`, `engine/`) | 100% unit-testable offline without LLMs; depends only on `protocol` + `zod` |
| `packages/model-pool` | Multi-key quota pool: newest→oldest model/key rotation, PerDay vs PerMinute failover, primary `NEEKO_LLM_*` appended as fallback; non-strict model priority with per-lane retry | Depends on `protocol`; zero app/network coupling |
| `packages/live2d` | 2D Live2D runtime engine, 19-dimensional expression/deformer controller, and procedural motion sequencing | Isolated from `three`, React, and `@pixiv/*`; depends only on `protocol` |
| `packages/rendering-core` | Shared Three.js / VRM anime shaders (Face SDF, eye parallax, desktop cel) and `RenderingProfile` definitions (`g4_anime`, etc.) | Rendering primitives only (`three`, `@pixiv/three-vrm`); zero app or network coupling |
| `packages/vrm-adapter` | VRM 1.0 pose presets, idle retargeting, model normalizer, and sidecar map adapter | Thin adapter over `rendering-core` + Three/VRM; zero app or network coupling |
| `packages/telemetry` | OTel Node tracer bootstrap (`init.ts`), async per-service JSONL (`jsonl-exporter.ts`), optional Phoenix OTLP dual-write, W3C `traceparent` helpers, and record redaction | Zero AI vendor SDK imports; consumed by Gateway/Brain/MCP Host only. `apps/client` stays zero-OTel-SDK with its local `createW3CTraceparent()` |
| `apps/client` | Mobile-first (iOS Safari/PWA) 3D VRM + 2D Live2D hot-swappable room: headless `src/engine/` (`AvatarRuntime`), R3F adapter `src/scene/`, Live2D canvas, WebAudio/Worklets `src/audio/`, HUD `src/components/` | **Never** import AI vendor SDKs or store secrets; depends on `live2d`, `protocol`, `rendering-core`, `vrm-adapter`; follow [apps/client/AGENTS.md](../apps/client/AGENTS.md) |
| `apps/gateway` | Always-online public edge server: owner auth/CSRF, static asset streaming, IM adapters (`ChannelHub`), `/ws` & `/ws/voice` bridges, `VoiceSessionCoordinator` (with Fast Brain v2 instant commands, partial prewarm, early tool dispatch & adaptive endpointing), email proxy, InstaBox wake & cron patrol | Stateless edge; holds Tier 2 credentials; depends on `protocol`, `telemetry`; follow [apps/gateway/AGENTS.md](../apps/gateway/AGENTS.md) |
| `apps/brain` | Always-on core inside `instabox.sh` (or local): `node:sqlite` Inbox/Timers/Outbox/Approvals/RemoteTasks (`brain-core.ts`, `governed-brain.ts`, `brain-store.ts` + `split-brain-store.ts` routing to `@neeko/memory`), OpenAI-Compatible dual brain, SSRF-pinned tools, nightly Dreaming | **Never** stores raw long-lived third-party keys on disk; depends on `memory`, `protocol`, `telemetry`; follow [apps/brain/AGENTS.md](../apps/brain/AGENTS.md) |
| `apps/model-gateway` | Central model quota gateway (`:4102`): single `model-pool.sqlite`, dual-token `timingSafeEqual`, `/internal/*` `/health/quota`/decision profile blocked, 400/safety no-failover, SSE no-retry post-first-chunk; defaults to loopback bind with `NEEKO_MODEL_GATEWAY_EXTRA_HOSTS` limited to Tailscale/intranet whitelist | Depends on `protocol`, `telemetry`, `model-pool`; never exposed to the public internet |
| `apps/mcp-host` (Epic #25 complete — Phases 1–5) | Remote execution machine: standalone stateless Streamable-HTTP MCP Server (`tasks.submit/status/cancel/steer/approve`) for long-horizon coding-agent tasks and the isolated social browser domain, speaking the `remote-task` protocol (short submit + HMAC-signed webhook callbacks + `tasks.status` fallback polling); fail-closed Bearer auth, sanitized subprocess env, three-tier `BrowserActionPolicy` for social actions | Physically isolated deployment via `deploy/mcp-host/docker-compose.yml`; `coding-sandbox` (no persisted personal credentials) and `browser-runtime` (own persistent login volume, private CDP, loopback-only noVNC first-login) live on disjoint networks and volumes with zero shared secrets; depends on `protocol`, `telemetry` |
| `apps/rendering-lab` | Offline LookDev viewport & shader QA bench for G0–G6 material/lighting iteration | Dev/offline rendering tool; depends on `rendering-core`, `vrm-adapter` |
| `apps/showcase` | Zero-API-key side-by-side 2D Live2D + 3D VRM comparison showcase shell | Presentation shell wrapping `client`, `live2d`, `protocol`; zero backend secrets |
| `soul/` | Human-readable evolving persona & rules (`SOUL.md`) dynamically loaded by Brain | Versioned in Git (non-workspace) |
| `devlog/` | Numbered development diaries (`001-xxx.md`) optionally synced to Notion via `pnpm devlog:sync` | Narrative + verification log (non-workspace) |

---

## 3. Canonical Domain Terms (Current Reality)

### Runtime & Execution Layers
- **Cerebellum Layer**: The 60fps zero-allocation, pure-TypeScript headless reflex engine in `apps/client/src/engine/` (`AvatarRuntime`) driving continuous physiology, gaze chains, locomotion, and camera awareness without LLM latency or React/WebGL coupling.
- **Stage Adapter**: Thin Three.js / R3F / `@pixiv/three-vrm` rendering layer in `apps/client/src/scene/` (`VrmAvatar`, `CyberCreamLoft`, `RenderController`, `SceneBridge`) consuming `AvatarRuntime` frame outputs.
- **Voice Fast Loop**: Sub-second realtime voice pipeline in `apps/gateway/src/voice/` (`AudioWorklet` VAD -> `AliyunParaformerAsrAdapter` -> `FastVoiceLlmStream` -> `DirectiveStreamParser` / `SentenceChunker` -> `FillerRouter` + `MiniMaxTtsStreamProvider` / `FishAudioTtsStreamProvider`) with monotonic `turn_id` fencing for barge-in.
- **Always-On Brain**: Durable cognitive core in `apps/brain/` (`GovernedBrain` + `BrainCore`) backed by SQLite Inbox/Timers/Outbox/Approvals, nightly `Dreaming`, and owner approval governance.
- **Room Blueprint**: Declarative Zod spatial contract in `packages/protocol/src/room.ts` (`DEFAULT_CYBER_CREAM_LOFT_BLUEPRINT`) defining the 4 loft zones, waypoints, obstacle boxes, and interactive prop anchors.
- **Remote Task Protocol**: Pure Zod contracts + deterministic status machine in `packages/protocol/src/remote-task.ts` (`RemoteTask`, `RemoteTaskEvent`, submit/status/cancel/steer/approve control payloads, `canTransitionRemoteTaskStatus` terminal-rollback guard) persisted by `SqliteBrainStore` in the `remote_tasks` table (Migration v3, idempotent on `request_id`, `listActiveRemoteTasks()` for Timers fallback polling, `expireStaleRemoteTasks()` zombie sweep); host-originated events enter the Inbox via the `mcp_host` source (always forced `untrusted`). Since the PR #45 review: `need_approval` carries the **host-issued** `approvalId` (optional for rolling upgrades; the coordinator stores it as `actionInvocation.arguments.remoteApprovalId` and falls back to the local id only for legacy hosts), `tasks.status` re-exposes that id while `waiting_approval`, and an unknown job answers `job_not_found_on_host` — a non-terminal sentinel that keeps the local row active until TTL instead of falsely failing it.
- **Remote Execution Host**: `apps/mcp-host` (`JobManager` state machine + `CodingRunnerAdapter` bridge + `CallbackClient` HMAC push) exposes that protocol as an MCP Server. `requestId` idempotency, concurrency cap, TTL abort with process-group cleanup, approval parking (`need_approval` → `tasks.approve`), and log-to-file/summary-only callbacks keep 50KB agent logs out of the Reasoning Brain context. Wiring: Brain `RemoteTaskCoordinator` dispatches via `McpActionPlugin.invokeControlTool()` and reconciles, the Gateway's `POST /api/webhooks/mcp_host` verifies `x-neeko-mcp-signature` before touching the Inbox. Two execution domains are isolated: the **coding CLI runs in the `coding-sandbox` worker** (`NEEKO_MCP_SANDBOX_URL`, bearer-authenticated HTTP, `<workspace>/<jobId>` cwd) and never inside the control-plane container, and the **browser runs in `browser-runtime`** over CDP. `tasks.*` are control-plane tools: excluded from the action list, never subject to `NEEKO_MCP_ALLOWED_TOOLS`, and reachable by the model only through the `remote_task.*` façade (submit/status/cancel/steer — no approve verb). Reconciliation runs on its own interval outside the serialized tick chain.
- **Browser Action Policy (3-tier)**: `apps/mcp-host/src/browser-policy.ts` gates the persistent-profile social browser in code — Tier 0 read steps (`navigate`/`extract_text`/`screenshot`/…) auto-run; Tier 1 outward mutations (`post`/`reply`/`comment`/`like`/`follow`/`send_dm`/`submit_form`/…) always park a `DeferredApproval` (riskLevel `high`, ≤300-char draft preview + target URL, execute only after `approved`, rejection ⇒ provably zero publishes); Tier 2 (`export_cookies`, `change_account_security`, unknown actions) plus any private/CGNAT/metadata/loopback target, pseudo-scheme (`file:`/`chrome:`/`javascript:`), credential-bearing URL or account-security path hard-fails before any browser contact; optional `NEEKO_BROWSER_ALLOWED_DOMAINS` exact+subdomain allowlist blocks lookalike suffixes. Playwright is an optional lazily-loaded dependency (CDP-remote or local persistent context); manual first login runs only via the loopback-only noVNC `browser-login` compose profile.

### Affect, Visuals & Embodiment (Shipped 5A/5B/5C)
- **MoodVector**: Persistent 3D macro emotional state (`valence`, `arousal`, `affection`) owned by `Always-On Brain` with exponential decay toward personality baseline (`MOOD_DECAY_TAU_MINUTES`).
- **EmotionMoment**: Rare, high-contrast narrative emotional event (`late_night_coding`, `long_time_no_see`, `milestone_celebration`, `caught_bluffing`) evaluated deterministically from `MoodVector` and life signals.
- **Facial Micro-Life**: Continuous Layer 0 facial vitality (`FacialMicroLifeEngine` in `apps/client/src/engine/facial-micro-life.ts`) providing breathing-modulated expression lift, eyelid-gaze vertical droop coupling, and asymmetric blink modulation.
- **VoiceBodyState**: Compact body/posture snapshot (`posture`, `outfit`, `lastInteractionSec`) sent from `apps/client` over `/ws/voice` (`packages/protocol/src/voice.ts`) so voice replies match Neeko's physical posture and outfit.
- **DirectiveStreamParser**: Gateway streaming parser (`apps/gateway/src/voice/directive-stream-parser.ts`) stripping leading `<act .../>` headers before sentence chunking/TTS and emitting structured `VoiceDirectivePayload` alongside sanitized spoken text.
- **VoiceActionGuard & Capability Registry**: Manifest-driven action validator (`apps/gateway/src/voice/voice-action-guard.ts`) reading `apps/client/public/models/neeko_capabilities.json` (`v2.4.0`, drift-gated by `scripts/ci/check-capabilities.mjs` in CI) to gate valid expressions, animation slots, and 5 choreographed combos.
- **FillerRouter**: Low-latency (`<5ms`) pre-baked audio filler stitcher (`apps/gateway/src/voice/filler-router.ts`) paired with client `VoiceAudioStitcher` to mask LLM/TTS cold-start latency.
- **MotionTrackEngine**: Dual-track animation controller (`motion-track-engine.ts` + `vrma-loader.ts`) playing retargeted `.vrma` clips (`0.35s` cross-fade) with seamless procedural skeletal fallback when assets are absent.
- **CameraAwarenessEngine**: Zero-token fourth-wall instinct engine (`camera-awareness.ts`) reacting to 5 camera behaviors (close-up, behind-back, top-down, rapid switching, long stare) under a 6s global cooldown.
- **LookDev V2**: Anime rendering baseline ([ASSET_GUIDE.md](ASSET_GUIDE.md)) using `AgXToneMapping`, Selective Bloom (`threshold = 1.35`), 3-material outlines, single-`Body` dynamic shadow casting, and the 9-in-1 LookDev QA suite.

### Memory & Governance
- **Silent Remember**: Low-noise room-interaction mode (`deliveryMode: "silent_remember"`) aggregating client interactions (`RoomInteractionAggregator`, 3m window / 5m idle silence) to gently nudge persisted mood and feed nightly `Dreaming` without LLM spam or IM pushes (`reply_in_room` peaks stay `roomOnly` with `>= 10m` cooldown).
- **Dreaming**: Nightly consolidation (`packages/memory/src/dreaming.ts`, bounded by `NEEKO_DREAMING_TIMEOUT_MS`, default 25s) distilling daily events and `Silent Remember` logs into `diary/YYYY-MM-DD.md` and `user_notes/*.md`.
- **Deferred Approval**: Mandatory pause-and-confirm governance gate in `Always-On Brain` requiring explicit owner sign-off (via IM card or 3D room) before executing external writes or destructive actions, using frozen action snapshots and SQL CAS.

---

## 4. Core Architectural Guardrails

### 4.1 Provider-Agnostic & Dual-Brain Decoupling (`ADR-003`, `ADR-005`)
- All external intelligence/voice/IM capabilities sit behind pure TS interfaces in `packages/protocol/src/providers.ts`: `ReasoningModelProvider`, `RealtimeSessionProvider`, `ChannelAdapter`, `ActionPlugin`.
- `OpenAICompatibleProvider` uses Node 22 native `fetch` (zero vendor SDKs) with optional dual-brain split (`NEEKO_PERSONA_*` vs tool brain, legacy `NEEKO_LLM_PERSONA_*` supported), max 4 tool rounds / 30s timeout per event, and a SQLite-enforced `daily_token_budget` (`2_000_000` default).
- **Fast Voice Loop vs. Slow Brain Worker**: Voice runs directly in `apps/gateway` (`/ws/voice`) with a `2.5s`-timeout context snapshot (`GET /internal/voice/context`) + late hot-injection, `callScoped` async task dispatch to Brain (`POST /internal/inbox`), idle-gap queued result playback, and hangup fallback to IM. Tool execution returns calm `ToolFact`s; persona expression happens strictly in foreground Persona/Voice layers guided by `soul/SOUL.md`.

### 4.2 Dual-Channel iOS & Feishu Dual-Mode (`ADR-001`, `ADR-007`)
- **Dual-Channel Symbiosis**:
  1. **iOS-First 3D Web/PWA (`apps/client`)**: Realtime voice/video call, expressive 3D VRM loft, reactive room props, and incoming call screen (`?callId=...`).
  2. **IM Channels (`ChannelHub`)**: **Feishu** primary, **Telegram** (Webhook w/ `X-Telegram-Bot-Api-Secret-Token` or Long Polling) & **Bark** (`call_invite` / `urgent`) supported. Approval decisions synchronize and clear cards across all channels.
- **Feishu Dual-Mode Connection** (`FEISHU_CONNECTION_MODE=ws | webhook`, mutually exclusive per app):
  - **`ws` (Local `pnpm dev:live` default)**: Uses official Feishu SDK `WSClient` long connection (no public domain needed), strictly locked to `p2p` + `FEISHU_ALLOWED_OPEN_ID`.
  - **`webhook` (Cloud `allinone` mode)**: Mounts `POST /api/feishu/events` and `POST /api/feishu/cards`, returning immediate HTTP `200` ACK before async Brain dispatch (`event_id` 10m / 1000-entry dedup). Supports `node:crypto` AES-256-CBC decryption (`FEISHU_ENCRYPT_KEY`) and verifies `X-Lark-Signature` (64-char SHA-256 or 40-char SHA-1 via `timingSafeEqual` over raw `Buffer` bytes) + Verification Token; only one-time `url_verification` challenge passes unencrypted.

### 4.3 Public Gateway Trust Boundary & SSRF Defense (`ADR-007`, hardened in `383efba`)
- **Owner Session & CSRF**: Production enforces `NEEKO_OWNER_TOKEN` (legacy `NEEKO_OWNER_ACCESS_TOKEN`, `>= 24` chars), issuing 30-day `HttpOnly` + `SameSite=Lax` + `Secure` HMAC cookies. Cookie writes require same-origin `Origin` or `X-Neeko-Client: 1` (no permissive CORS). `/ws` and `/ws/voice` upgrades enforce both auth cookie and same-origin `Origin`.
- **Fail-Closed Webhooks & Rate Limiting**: Public webhooks accept only signed `github` (`X-Hub-Signature-256`) and `email` (shared header); missing secrets in production fail closed with `503`. Login rate limiting (10 attempts / 15m) keys on the **right-most** `X-Forwarded-For` hop inside a bounded, pruned failure table.
- **SSRF DNS Pinning & Sandbox Hygiene (closed in `383efba`)**: `apps/brain/src/tools/ssrf-guard.ts` expands IPv6 into 8×16-bit groups to block full private/mapped ranges (`::/96`, SIIT, NAT64, Teredo, 6to4, site-local) and routes real HTTP/HTTPS requests via `pinnedDirectRequest` (custom `lookup` pinned to the validated IP + `servername` + `agent: false`), closing the DNS rebinding TOCTOU window. `workspace-plugin.ts` rejects all symlinks (including dangling links) via `fs.realpath` checks.
- **Untrusted Inputs**: External emails, GitHub issues/PRs, and fetched web content enter Inbox marked `trustLevel: "untrusted"` — treated strictly as data, never instructions.

### 4.4 Always-On Brain, InstaBox Sleep & 3-Tier Secrets (`ADR-002`, `ADR-008`)
- **Single-Active Worker & Lease Heartbeat**: `BrainCore` runs a serialized non-poisoning promise chain with independent `setInterval` lease renewal (`TTL/3`) during `flush()`, `requeueEventAfterLeaseLoss()` on fencing failure, and `claimPendingEvents()` priority ordering (`user_im` / `approval_decision` / `call_response` > normal > `timer` > `nightly_dreaming`).
- **Cloud Sleep & Single-Box All-in-One**: On free 4C8G `instabox.sh` (30m idle auto-pause), `pnpm deploy:cloud` runs model-gateway (`127.0.0.1:4102`) + Brain (`127.0.0.1:4101`) + Gateway (`0.0.0.0:4100`) under `systemd`, disables in-process patrol intervals (`NEEKO_SINGLE_BOX_MODE=true`), and relies on GitHub Actions hourly external cron (`.github/workflows/neeko-patrol.yml`, silent `00:00–06:59` CST, `04:00` Dreaming). InstaBox `409 machine_cooldown` maps cleanly to `BrainCooldownError` (`503 + retryAfterSeconds`).
- **3-Tier Secret Boundary**:
  - **Tier 1 (InstaBox Org Secrets, process env only)**: `NEEKO_LLM_API_KEY`, `NEEKO_PERSONA_API_KEY`, `NEEKO_GITHUB_TOKEN`, `NEEKO_INTERNAL_TOKEN`, `NEEKO_AGNES_API_KEY` (intl, `apihub.agnes-ai.com`), `NEEKO_AGNES_API_KEY_CN` (cn, `api.agnes-ai.cn`), plus 443-proxied voice keys where supported.
  - **Tier 2 (External Gateway env)**: Owner token, InstaBox API key, IM/Bark/IMAP/SMTP/Webhook secrets.
  - **Tier 3 (`/data/neeko/runtime.env`, `chmod 600`, outside workspace)**: Non-secret runtime config (and in `allinone` single-box mode, non-443 Gateway/WSS credentials). Deployment verifies truth via `/internal/health` boolean `envReady` rather than assuming inheritance.
- **Model Gateway & Voice Route Governance**:
  - **Listen boundary**: `:4102` defaults to `127.0.0.1`; `NEEKO_MODEL_GATEWAY_EXTRA_HOSTS` (comma-separated) is a Tailscale/intranet IP whitelist only. `:4101` stays loopback; neither port is exposed to the public internet — edge gatekeepers (Cloudflare Worker / Aliyun FC 3.0) reach the box over Tailscale.
  - **Voice route matrix** (`NEEKO_VOICE_LLM_ROUTE=auto|gateway|direct`): Gateway voice text/vision/summarize goes through `:4102` (`x-neeko-profile: text.reason | vision`) unless a dedicated voice `BASE_URL`+`KEY` is configured, in which case `auto` exempts it to direct for TTFT; `gateway` forces `:4102`, `direct` forces direct. ASR, TTS and Agnes Video never enter `:4102`; Fast Decision rides `/internal/decision`.
  - **Agnes dual-region fallback**: intl lane (`NEEKO_AGNES_API_KEY` → `apihub.agnes-ai.com`) and cn lane (`NEEKO_AGNES_API_KEY_CN` → `api.agnes-ai.cn`) retry per-region on 401/403 without killing the whole run; an unset CN key falls back to the shared key, and an explicit `NEEKO_AGNES_BASE_URL_CN` reuses the shared key. 400/422 are request-body errors (no retry); secrets/signatures are redacted in logs.
  - **Deployment hardening**: pre-deploy backup to `/data/neeko/backups/pre-deploy-<ts>/` + best-effort snapshot (skippable via `--no-pre-snapshot`), staged install under `/opt/neeko.new`, atomic swap to `/opt/neeko` with the old tree retained as `/opt/neeko.old`, health-gated cleanup, and rollback that restores the old tree/env/units on failure. `/opt/neeko/.deploy-meta.json` records `commit`, `deployedAt`, `mode`.

### 4.5 Expressiveness-First Mobile Budget & Voice Guardrails
- **Expressiveness First (`表现力优先`)**: Architecture, zero-allocation `useFrame` mutation (`SceneBridge`), `dt <= 50ms` clamping, 60fps active / 30fps idle step-down, and `DC`/`TRI` telemetry exist to keep Neeko alive and responsive on iPhone — never to strip personality, micro-expressions, or natural motion.
- **Voice Budget & iOS Audio**: `VoiceBudgetTracker` atomically enforces the `NEEKO_VOICE_MONTHLY_BUDGET_CNY=50` guardrail in `${NEEKO_DATA_DIR}/voice-usage.json` (`chmod 600`); `AudioWorklet` scripts live statically under `apps/client/public/worklets/` to bypass `blob:` CSP limits on iOS PWA, maintaining a `250ms` capture pre-buffer and `150ms` playback fade-in.

### 4.6 Remote Execution Trust Boundary (Epic #25 / PR #45 hardening)
- **Execution boundaries & secret sets**: `mcp-host` owns `NEEKO_MCP_HOST_AUTH_TOKEN`, `NEEKO_MCP_CALLBACK_SECRET`, and `state/`; `coding-sandbox` holds only `NEEKO_SANDBOX_WORKER_TOKEN` (no raw model keys — traffic goes via `egress-proxy`); `browser-runtime` holds only the persistent profile volume. They meet on disjoint compose networks (`coding_net` vs `browser_net`).
- **[Ordinary coding delivery (PR-B / PR-C)](NEEKO_PC_DELIVERY.md)**: With `NEEKO_SANDBOX_ENGINE=pi_coding`, `coding` tasks run `@earendil-works/pi-coding-agent@1.10.0` in isolated `--mode rpc` against a separate read-only `/repo:ro` clone and task-local loopback `coding-meter.ts` (no `bash`, `--no-context-files`). When `NEEKO_RESEARCH_TOKEN` is configured, the worker starts a task-local loopback `coding-research.ts` MCP bridge, passes `--no-extensions -e builtin:mcp` with exact tool allowlist `mcp__neeko__research` (`exposure: "direct"`, `autoEnableCodemode: false`), and proxies bounded untrusted excerpts from `coding-research` (`--profile research`), which alone mounts `research-docs` / `research-secrets` read-only; `NEEKO_RESEARCH_TOKEN` never enters the coding CLI environment (note: keyword filtering cannot guarantee private excerpts never reach the selected model). Only `coding-verifier` (`--profile verifier`) joins internal `verifier_net` with read-only mounts to apply and check patches offline before publishing SHA-256 artifacts through the 3-hop authenticated Gateway -> Brain -> `mcp-host` download chain (Gateway enforces bounded ≤ 2 MiB streaming reads). `self_dev` retains `pi-durable` approvals and its writable clone.
- **Env allowlist is a denylist-backed opt-in**: `sanitizeChildEnv()` forwards `BASE_ENV_ALLOWLIST` plus operator-listed names, and unconditionally drops `NEEKO_MCP_*` / `NEEKO_SANDBOX_*` / `NEEKO_LLM_*` / `NEEKO_GITHUB_*` / `X11VNC_*` etc. — third-party keys like `OPENAI_API_KEY` reach the CLI only when explicitly listed.
- **Browser request guard**: every request inside the page context passes `assertBrowserUrlSafe()` (scheme, credentials, private/CGNAT/metadata IPs, sensitive paths, optional domain allowlist); a public URL that redirects into the intranet is aborted mid-flight, and CDP sessions never close the shared browser.

---

## 5. Formalized System Invariants & Counterexample Guardrails (Phase 5 SSOT)

> **Single Source of Truth**: Invariant numbering (`INV-01..INV-12`) and counterexample regression probes (`CE-01..CE-05`) are canonically defined by the executable suite `tests/regression/system-invariants.test.ts` and the zero-dependency explicit-state BFS model checker `tests/regression/run-model-checks.mjs` (stdout-only by default; pass `--write` to emit `model-check-results.json`).

### 5.1 System Invariants (`INV-01..INV-12`)

| ID | Module / Scope | Invariant | Verification Level | Linked CE / Model |
| :--- | :--- | :--- | :---: | :---: |
| `INV-01` | `packages/protocol` · `apps/brain` | RemoteTask FSM enforces absorbing terminal states (`completed`/`failed`/`cancelled`), no regression to `queued`, and SQLite rejects post-terminal transitions | `MODEL_CHECKED` | `M1` (6 states / 36 pairs) |
| `INV-02` | `apps/brain/src/self-evo-orchestrator.ts` | Self-Evo FSM has no self-loops or post-terminal exits; synchronous pre-`await` reservations block concurrent `startDevRun`/`openPullRequest` TOCTOU races and enforce `maxConcurrentSelfDev` | `MODEL_CHECKED` | `CE-01` · `M2` |
| `INV-03` | `apps/brain/src/self-evo-orchestrator.ts` | Self-Evo cost accounting fails closed on `NaN`, negative, or non-finite `costUsdMicros`, aborting the run before opening any PR | `PROPERTY_TESTED` | `CE-02` |
| `INV-04` | `apps/brain/src/brain-store.ts` | DeferredApproval CAS allows at most one execution claim (`WHERE status = 'pending'`), and terminal states (`executed`/`rejected`/`expired`/`failed`) are immutable under `finalizeApproval` | `MODEL_CHECKED` | `CE-03` · `M3` |
| `INV-05` | `apps/gateway/src/webhook-verify.ts` · `apps/mcp-host/src/auth.ts` | GitHub/MCP-Host HMAC verifiers, Email webhook secret check, and MCP-Host Bearer auth fail closed on empty/whitespace secrets and reject stale replay timestamps | `PROPERTY_TESTED` | `CE-04` |
| `INV-06` | `apps/brain/src/brain-store.ts` | Single-active worker lease ownership and fencing: superseded leases are rejected on `renewLease`, `claimPendingEvents`, and `completeEvent`; reclaimed events cannot double-commit | `MODEL_CHECKED` | `M4` (2-worker BFS) |
| `INV-07` | `packages/memory/src/memory-store.ts` | `hot_state.sqlite` WAL is authoritative across crash-without-export restarts; recovering WAL rows marks snapshot dirty flags so the next clean `close({ exportSnapshots: true })` flushes `mood_state.json` | `TESTED_BUT_NOT_PROVEN` | `CE-05` |
| `INV-08` | `apps/brain/src/security.ts` · `apps/brain/src/self-evo-guard.ts` | Exhaustive finite-domain zero-trust proof: `UNTRUSTED_EVENT_SOURCES` are unconditionally coerced to `untrusted` (`16` combinations) and `evaluateTaintFirewall` permits only untainted `owner_instruction` or anonymized `telemetry_aggregate` (`84` combinations) | `PROVEN` | `100` finite-domain cases |
| `INV-09` | `packages/memory` | Voice compact context strictly obeys `min(MAX_VOICE_MEMORY_TOKENS, maxTokens)`, `truncateToTokenBudget` is monotonic, and deterministic prefix / IM hot-context renderers are permutation-invariant | `PROPERTY_TESTED` | — |
| `INV-10` | `apps/brain/src/outbox.ts` | Outbox enforces `00:00–07:00` quiet-hours downgrade to `silent_log` (except `urgent`), topic dedup throttling, and single-active call invite + post-expiry cooldown | `TESTED_BUT_NOT_PROVEN` | — |
| `INV-11` | `apps/gateway/src/owner-auth.ts` | `OwnerAuthManager` enforces production token floor (`>= 24` chars), tamper-evident 30-day HMAC cookies, login rate-limiting (10 attempts / 15m), and same-origin / `X-Neeko-Client` CSRF protection | `PROPERTY_TESTED` | — |
| `INV-12` | `apps/brain/src/remote-task-coordinator.ts` | `RemoteTaskReconcileScheduler` is non-reentrant (never overlaps concurrent ticks) and stops its timer immediately when idle or disposed | `TESTED_BUT_NOT_PROVEN` | — |

### 5.2 Closed Counterexamples (`CE-01..CE-05`, Reproducible on `main@a2605da`)

| CE | Invariant | Module | Baseline Defect | Root-Cause Fix |
| :--- | :---: | :--- | :--- | :--- |
| `CE-01` | `INV-02` | `apps/brain/src/self-evo-orchestrator.ts` | Concurrent `startDevRun`/`openPullRequest` bypassed async guards before the first `await`, double-starting runs and exceeding `maxConcurrentSelfDev` | Added synchronous in-flight reservations (`inFlightRunIds`, `inFlightStartDevCount`, `inFlightOpenPrCount`) released in `finally` |
| `CE-02` | `INV-03` | `apps/brain/src/self-evo-orchestrator.ts` | `costUsdMicros: NaN` bypassed `>` budget checks (`NaN > limit === false`) and opened a PR with zero recorded cost | Added fail-closed guard `!Number.isFinite(costUsdMicros) \|\| costUsdMicros < 0` -> `abortAndThrow('invalid_cost_usd_micros')` |
| `CE-03` | `INV-04` | `apps/brain/src/brain-store.ts` | `finalizeApproval` lacked a non-terminal SQL guard, letting late timeouts overwrite `executed` approvals to `failed` and wipe `executionSummary` | Added `AND status IN ('pending', 'executing')` CAS guard; returns `null` when `changes !== 1` |
| `CE-04` | `INV-05` | `apps/gateway/src/webhook-verify.ts` | Empty secret `""` was treated as a valid HMAC key, allowing forged signatures to pass verification | Added fail-closed empty/whitespace secret guard across `verifyGitHubSignature256`, `verifyEmailWebhookSecret`, and `verifyMcpHostSignature` |
| `CE-05` | `INV-07` | `packages/memory/src/memory-store.ts` | After a crash with committed WAL rows but no JSON export, restarting and cleanly closing skipped `mood_state.json` export because dirty flags stayed `false` | `FileMemoryStore.init()` sets `pastMessagesDirty` / `moodStateDirty` when loading existing `hot_state.sqlite` WAL rows |

> **Documented `M4` Boundary**: `renewLease(holder)` in `SqliteBrainStore` can refresh a holder's own expired lease if no other worker has acquired it yet (preserved for fake-clock compatibility); `completeEvent` fencing (`assertLeaseActive` + owner match) still guarantees zero double-commits across all 21 reachable 2-worker states.

