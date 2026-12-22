# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-22 (`feat/resilience-media-closure` from `main` @ `ac3737b`; Slices 1–3 commits `36e9f73`, `e9f2e97`, `bb83860` + Slice 3 closure).
- **Active Plan**: Multi-box deployment readiness & resilience/media closure — inbound HoL fix, async Agnes Video 2.5 Flash driver, streaming media artifacts + Feishu `sendVideo`, host health/reconnect.
- **Current Slice**: Slice 3 closure (`feat/resilience-media-closure`) — ready to redeploy live InstaBox and verify `worker-a`/`worker-b`.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: measured on PR `#157` (`6fa5339`) remote CI: `Repository hygiene` PASS (7s); `Typecheck, test, eval & client build` PASS (5m5s). Local (base `342a9f1`): `typecheck` 16/16 PASS (33.4s, concurrency=8), `lint:arch` 14/14 PASS (6.85s), `ci:hygiene` PASS (1,231 files; 14/14 tests), `@neeko/client build` PASS (1.33s; `SelfAwarenessDrawer` 17.41 kB / 5.12 kB gzip), `eval:unit` 4/4 (24/24 PASS, 4.25s), `test:unit` 238/239 (1,531/1,532; `session-projection-wiring.test.ts` 3.57ms vs `<2ms` under parallel Windows forks, rerun isolated `--maxWorkers=1` 3/3 PASS in 133ms), `test:integration:l2` 1/1 PASS (107.6s), `test:latency` 2/2 (4/4) PASS (4.98s), `test:platform` 1/1 (5/5) PASS (12.38s).
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `chore/post-156-closure` (from `main @ 6fa5339`) — 10 `.tmp_*`/`walk35.cjs` scripts and 5 completed `HANDOFF_*.md` archived reversibly to gitignored `.mcp-trash/`; `.trae/`, `artifacts/`, `HANDOFF_FEISHU_EDGE_WORKER_20261221.md`, and intro video bible kept untouched.
  - Cleanup: removed 3 clean worktrees (`feishu-edge`, `self-r11`, `viseme-v3`), pruned 2 dangling entries (`proc-gestures`, `self`; disk folders untouched), deleted 12 merged/remote-backed local branches.
  - Preserved worktrees: `D:\Neeko-project-lab` (`2611bd9`), `motion-r2-batch2`, `reply-format` (WIP), `v1-p0`, `viseme-v2`, `wave` kept untouched.

## 1. Completed Flow-Closure Slices
- **M0** `[x]`: orchestrator checkpoint `d45ec02`, docs `2ee66b8`, agent-base merge `fa17d97`, L4 security paths + Rule 12 `48ba206`, orchestrator rebase `3f575f9`.
- **M1** `[x]`: session projection (<2ms), SessionMonitor, RoomAmbient/HudBridge/CollaborativeMemory dual-WS fan-out, Deferred Stage B narration, persisted idempotency (`dea2fbd`, `72ff230`, `8a03e35`, `1c009d2`, `4aaebd7`, `f6d4d13`).
- **M2** `[x]`: nonlinear AffectStimulus/AffectDelta, 9 primary stimuli, Stage B/voice taint firewall, emotional residue episodes, room-entry somaticPriming (`4aaebd7`, `8ace5a1`).
- **M3** `[x]`: `@neeko/memory` engine + standalone `memory.sqlite` + v7 migration, Rule 13, FTS5+CJK / Top-8, live-delta, fast-recall 25ms fuse, `SplitBrainStore` routing (`3358e76`, `1f717d0`, `f37bb9d`, `3541485`, `25f5e9f`, `308a7d7`).
- **M4** `[x]`: TTS prosody, VRMA timing, 25-channel expressions, SAIBA PerformanceScore IR, headless session orchestrator, VRM/Live2D BodyRealizer, somatic bias, protocol/brain/client tests (`7dab007`, `44e4771`).
- **M5** `[x]`: numeric-only TelemetryDigestor, Self-Evo bridge, production span attrs (`b6fc107`, `3985c20`, `fd4bbb3`).
- **M6** `[~]`: M6.1 `c72d511` deterministic closure 6/6·73 checks PASS; M6.2 `439b58f` compose/digest/network isolation; live LLM/mic and slow image rebuild still environment-blocked.
- **M7** `[x]`: evidence view/provenance, flexible mind routing, hybrid escalation gate, cross-channel closure, Dreaming preview/baseline guards, causal `asOfIso`, 50-probe SMR benchmark (`c47cd55`…`52c73b6`, see [M7 evolution log](memory/M7_EVOLUTION_LOG.md)).
- **M8** `[x]`: M8.1 flow-race fixes + M8.2 prompt/expressions + M8.3 OralAudioArbiter + M8.4 `@neeko/live2d` + M8.5 Live2D canvas/hot-swap merged on `main` (`900f59b`, `4d0b4f4`).
- **G0–G8 Rendering LookDev** `[x]`: `neeko_g4_v2.vrm` LookDev polish, KTX2 textures, bangs shadow, material/outline fixes (`4a9749d`, `e9ea099`, `83ea2d6`).
- **CI Governance / Fast Brain v2 P0·P1 / Repo Slimming / Dual Character Assets / Hygiene Flush / Room UX** `[x]`: PR #86/#87 governance; Fast Brain v2 P0 slices + P1 voice providers; repo slimming; PR #95 dual Live2D/vrm manifests; PR #96/#97 hygiene + headless flush; PR #98 authenticated `room.chat` + mobile HUD + `CreatorDrawer` separation.
- **Recent PRs (merged on `main`)**:
  - #104 Mandarin lip-sync voice profile calibrated from real TTS (V1 Task 01); #105 V1 Task 01–04 archive; #106 Motion Factory 2.0 (12 HY-Motion v2 clips); #107 FTS5 `CROSS JOIN` driving order.
  - #108 / #109 Self-Evo execution-domain git & verification receipts + L4 gate hardening (B4a/B4b); #112 CI isolation (`test:integration:l2`, `test:latency`).
  - #111 / #117 / #124 [PC delivery](NEEKO_PC_DELIVERY.md): Phase 2 PR-A (`pi-durable` accounting), PR-B (isolated `pi-coding` RPC + verifier + SHA-256 artifacts), PR-C (optional read-only research intermediary & MCP bridge).
  - #118 Motion R2-A: retarget four repaired gestures + four daily micro-actions.
  - #114 Self-awareness M1: grounded self-profile, introspection context, idea book & proactive gate (`GET /internal/self-awareness`).
  - #110 (`3a4e0bb`) natural relaxed idle pose + zero-allocation wrist clamp (±32° flex).
  - #125 (`86db08f`) client body capability overlay (`body-capabilities.ts`, `hand-pose-controller.ts`, `secondary-motion.ts`) with normalized hand bone binding, zero-DC-bias gait & stop follow-through, and intent-vs-achieved residual tracking.
  - #128 (`70728f2`) Porcelain Cream Atelier UI/UX upgrade + model switcher popover; #129 (`1193806`) `@neeko/model-pool` quota pool & free TinyFish `web.search`; #130 (`4e05156`) persisted AI primary model view/switch.
  - #134 (`7cf0b5b`) PC-cloud `/src:ro` manifest staging + fail-safe coding workspace GC CLI (`coding-gc.ts`); #135 (`4d7de16`) pluggable `local|daytona|hybrid` `CodingExecutor` (default `local`) + bounded `409 verifier_busy` retry (`5536133` records review & `/daytona` enablement checklist).
  - #121 (`62eedeb`) `recenter_hips_horizontal` + closed-loop `idle_relaxed_shift`; #120 (`649d876`) 3 re-baked gestures + 3 new micro-actions (`drink_sip`, `sigh_relax`, `listen_head_tilt`); #136 (`f4ada2a`) CI hotfix (#120 `KNOWN_MOTION_LABELS` + `coding-gc` test parent dir mtime); #123 (`7b3826e`) `read_note_nod` + `tilt_head_curious` (34 → **39** slots, net -40.8 KiB VRMA).
  - #139 (`45e34ff`) **M-1 & M-3** multi-host `HostRegistry`/`TaskRouter` (`INV-01` sticky routing, `INV-02` single-writer `self_dev`), per-host HMAC (`NEEKO_MCP_CALLBACK_SECRETS_JSON`), Simular Box `native_mcp_computer` (`0600` token provider, `trustRemoteReadOnlyHints: false`, `DeferredApproval.takeoverUrl`).
  - #141 (`e368ace`) **M-1.5** 10 multi-box/quota OTel attrs (`@opentelemetry/api` pinned `1.9.0`), hardened redaction (`dtn_`/`ibp_`/`ibk_`/`AIza`/`ya29.`/`1//`/`takeoverUrl`), numeric-only `TelemetryDigestor`, offline trajectory eval (`tests/eval/multibox-trajectory-eval.test.ts`).
  - #142 (`ef6b53b`) **M-2** `@neeko/model-gateway` (`:4102`, dual-token `timingSafeEqual`, proxy blocked on `/internal/*`/`/health/quota`/`decision`, 400/safety no-failover, SSE no-retry post-first-chunk), Brain/Gateway `NEEKO_MODEL_GATEWAY_URL` hooks, `/neeko` + `/github` + `/daytona` `agentgateway.yaml` (validated v1.8.1).
  - #143 (`f90f0e7`) **M-4** Porcelain Cream read-only `SelfAwarenessDrawer` (`lazy()`, `--neeko-*` tokens, MindMem+ 21 slots + provenance + residue + history) & native `GET /api/room/self-awareness` mount in `GatewayServer` (zero PNGs, zero `governed-brain.ts` hijack).
  - #144 (`dfd8daf`) state/env template refresh post M-1..M-4; #152 (`f0f8131`) Feishu report cards, Opus voice delivery, `owner.send_report`, and `takeoverUrl` approval buttons; #154 (`a38b090`) `user_im` IM lock + opt-in `NEEKO_AUTO_RESUME_AFTER_APPROVAL` & `NEEKO_WORKSPACE_AUTO_APPROVE_WRITE`; #155 (`dca036b`) Feishu live status board card + exact approval ID prompt; #156 (`342a9f1`) model-gateway profile alias routing + Gemini `extra_content` echo + persona fallback clarification; #157 (`6fa5339`) Cloudflare Worker & Aliyun FC 3.0 Feishu edge gatekeepers (`deploy/feishu-worker/` + 19 integration tests).
  - **Resilience & Media Closure (`feat/resilience-media-closure`, local)**: `36e9f73` Slice 1 (`user_im` 45s deadline, anti-HoL retry priority, `cloudSleepMode` retry wakeup, Stage A fallback, pool/gateway total deadline, 2-strike transient cooldown); `e9f2e97` Slice 2a (`media` domain/mode, SQLite v12 `external_async_jobs` + `daily_media_usage`, `AgnesVideo25FlashDriver` dual-region fallback & quota, terminal IM outbox cards); `bb83860` Slice 2b (Brain/Gateway streaming media artifact routes, path-bound HMAC signed URLs, Feishu `sendVideo`); Slice 3 (offline host health exclusion + throttled reconnect + `runtime.env` non-secret alignment).
- **Closed / Parked PRs**:
  - **Closed (lab-archived)**: `#115` DirectorNet-V1 (0 callers, lost to rules), `#116` Viseme TCN V2 (347 KiB static bundle, >1M MACs/frame, `#104` 1.7 KB MFCC stronger).
  - **Closed (superseded by `#143`)**: `#119/#122/#127/#131/#132/#133` old self-awareness Draft stack.
  - **Open (untouched)**: `#138` (`feat/procedural-gestures`).

## 2. Local Lab / Colab Snapshot (NOT in runtime)
- **Colab**: `111.50 CU / 0 active` (2026-12-20 18:27 CST snapshot; not re-queried since). `CONTINUOUS_LOOP.md` now enforces on-demand stop-immediately-after-download (`Usage=0`).
- **LoRA V2–V7**: V3 ep12 (`ok 8/12, mis-anchor 1/12` vs V1.3 `4/12`) kept as offline side-by-side candidate; Illustrious SDXL tuning frozen.
- **Viseme / Director / Jev**: B-3, DirectorNet-V1/V2, and Jev 100-clip replay archived in lab. Next lip-sync/motion iterations require forced alignment or GVHMR video mocap.
- **Round-37 offline audition (`v3-loft`)**: `thumb40b` fixed `takeId===3` (thumb-to-finger gap 5.75 mm → 2.14 mm, `cuts=0`); runtime overlay shipped via #125.

## 3. Next 30-Min Entry
1. Merge/deploy `feat/resilience-media-closure` to live `neeko` box, verify `NEEKO_AGNES_API_KEY` stays in Org Secrets (or add per-region INTL/CN secrets), and confirm `NEEKO_VIDEO_DAILY_SECONDS` / `NEEKO_USER_IM_DEADLINE_MS` in `runtime.env`.
2. Diagnose why live `worker-a` / `worker-b` reported `fetch failed` at startup (tailscale mesh / port / service health) while `simular-main` connected 41 tools.
3. Run live QA (IM fallback under 429/503, Agnes Video end-to-end → Feishu video + signed preview button), then update untracked local `docs/NEEKO_INTRO_VIDEO_PRODUCTION_BIBLE_20261220.md` (Kling → Agnes 720P).

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
