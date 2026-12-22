# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-22 (`main @ 3841355`, P2 closure hardening; P0/P1 merged via #163 / #164).
- **Active Plan**: P2 closure hardening — deploy backup / staged swap / rollback + deploy-meta, Gateway 400 passthrough & media 100MiB byte limits, Agnes signature redaction / 422, Feishu timeout & projection milestone idempotency, media façade, L2 timeout platformization, docs hygiene.
- **Deploy Status**: live `neeko` box is **still on the old build**; this round's new features are **not deployed**. Deployment is paused pending verification — do not treat the box as redeployed.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: measured on PR `#157` (`6fa5339`) remote CI: hygiene PASS; typecheck / test / eval / client build PASS. Local: `typecheck` 16/16 PASS, `lint:arch` 14/14 PASS, `ci:hygiene` PASS, `@neeko/client build` PASS, `eval:unit` 4/4, `test:unit` 238/239 (1 flaky `session-projection-wiring.test.ts` passes isolated `--maxWorkers=1`), `test:integration:l2` 1/1, `test:latency` 2/2, `test:platform` 1/1.
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `main` (`3841355`) — main working tree.
  - Old closure worktree `D:\Neeko-project-closure` (`feat/resilience-media-closure`) pending cleanup; untouched this round.
  - P2 worktree `D:\Neeko-project-p2-fix` (`fix/p2-closure-hardening`) — isolated verification only; no deploy to the live box.

## 1. Completed Flow-Closure Slices
- **M0** `[x]`: orchestrator checkpoint `d45ec02`, docs `2ee66b8`, agent-base merge `fa17d97`, L4 security paths + Rule 12 `48ba206`, orchestrator rebase `3f575f9`.
- **M1** `[x]`: session projection (<2ms), SessionMonitor, RoomAmbient/HudBridge/CollaborativeMemory dual-WS fan-out, Deferred Stage B narration, persisted idempotency (`dea2fbd` … `f6d4d13`).
- **M2** `[x]`: nonlinear AffectStimulus/AffectDelta, 9 primary stimuli, Stage B/voice taint firewall, emotional residue episodes, room-entry somaticPriming (`4aaebd7`, `8ace5a1`).
- **M3** `[x]`: `@neeko/memory` engine + standalone `memory.sqlite` + v7 migration, Rule 13, FTS5+CJK / Top-8, live-delta, fast-recall 25ms fuse, `SplitBrainStore` routing (`3358e76` … `308a7d7`).
- **M4** `[x]`: TTS prosody, VRMA timing, 25-channel expressions, SAIBA PerformanceScore IR, headless session orchestrator, VRM/Live2D BodyRealizer, somatic bias, protocol/brain/client tests (`7dab007`, `44e4771`).
- **M5** `[x]`: numeric-only TelemetryDigestor, Self-Evo bridge, production span attrs (`b6fc107`, `3985c20`, `fd4bbb3`).
- **M6** `[~]`: M6.1 `c72d511` deterministic closure 6/6·73 checks PASS; M6.2 `439b58f` compose/digest/network isolation; live LLM/mic and slow image rebuild still environment-blocked.
- **M7** `[x]`: evidence view/provenance, flexible mind routing, hybrid escalation gate, cross-channel closure, Dreaming preview/baseline guards, causal `asOfIso`, 50-probe SMR benchmark (`c47cd55`…`52c73b6`, see memory/M7_EVOLUTION_LOG.md).
- **M8** `[x]`: M8.1 flow-race fixes + M8.2 prompt/expressions + M8.3 OralAudioArbiter + M8.4 `@neeko/live2d` + M8.5 Live2D canvas/hot-swap merged on `main` (`900f59b`, `4d0b4f4`).
- **G0–G8 Rendering LookDev** `[x]`: `neeko_g4_v2.vrm` LookDev polish, KTX2 textures, bangs shadow, material/outline fixes (`4a9749d`, `e9ea099`, `83ea2d6`).
- **CI Governance / Fast Brain v2 P0·P1 / Repo Slimming / Dual Character Assets / Hygiene Flush / Room UX** `[x]`: PR #86/#87 governance; Fast Brain v2 P0 slices + P1 voice providers; repo slimming; #95 dual Live2D/vrm manifests; #96/#97 hygiene + headless flush; #98 authenticated `room.chat` + mobile HUD + `CreatorDrawer` separation.
- **Recent PRs (merged on `main`)**:
  - #104 Mandarin lip-sync voice profile; #105 V1 Task 01–04 archive; #106 Motion Factory 2.0 (12 HY-Motion v2 clips); #107 FTS5 `CROSS JOIN` driving order.
  - #108/#109 Self-Evo execution-domain git & verification receipts + L4 gate hardening (B4a/B4b); #112 CI isolation (`test:integration:l2`, `test:latency`).
  - #111/#117/#124 PC delivery: Phase 2 PR-A (`pi-durable` accounting), PR-B (isolated `pi-coding` RPC + verifier + SHA-256 artifacts), PR-C (optional read-only research intermediary & MCP bridge).
  - #118 Motion R2-A: four repaired gestures + four daily micro-actions. #114 Self-awareness M1: grounded self-profile, introspection context, idea book & proactive gate.
  - #110 (`3a4e0bb`) natural relaxed idle pose + zero-allocation wrist clamp (±32° flex). #125 (`86db08f`) client body capability overlay + normalized hand bone binding, zero-DC-bias gait, intent-vs-achieved residual tracking.
  - #128 Porcelain Cream Atelier UI/UX + model switcher popover; #129 (`1193806`) `@neeko/model-pool` quota pool & free TinyFish `web.search`; #130 (`4e05156`) persisted AI primary model view/switch.
  - #134 (`7cf0b5b`) PC-cloud `/src:ro` manifest staging + fail-safe coding workspace GC CLI; #135 (`4d7de16`) pluggable `local|daytona|hybrid` `CodingExecutor` (default `local`) + bounded `409 verifier_busy` retry.
  - #121 (`62eedeb`) `recenter_hips_horizontal` + closed-loop `idle_relaxed_shift`; #120 (`649d876`) 3 re-baked gestures + 3 micro-actions; #136 (`f4ada2a`) CI hotfix; #123 (`7b3826e`) `read_note_nod` + `tilt_head_curious` (34 → **39** slots, net -40.8 KiB VRMA).
  - #139 (`45e34ff`) **M-1/M-3** multi-host `HostRegistry`/`TaskRouter` (sticky routing, single-writer `self_dev`), per-host HMAC, Simular Box `native_mcp_computer`. #141 (`e368ace`) **M-1.5** 10 multi-box/quota OTel attrs, hardened redaction, offline trajectory eval.
  - #142 (`ef6b53b`) **M-2** `@neeko/model-gateway` (`:4102`, dual-token `timingSafeEqual`, `/internal/*`/`/health/quota`/decision blocked, 400/safety no-failover, SSE no-retry post-first-chunk), Brain/Gateway `NEEKO_MODEL_GATEWAY_URL` hooks.
  - #143 (`f90f0e7`) **M-4** read-only `SelfAwarenessDrawer` + native `GET /api/room/self-awareness` mount. #144 (`dfd8daf`) state/env template refresh; #152 (`f0f8131`) Feishu report cards, Opus voice delivery, `owner.send_report`, takeoverUrl approval buttons; #154 (`a38b090`) `user_im` IM lock + opt-in resume/auto-approve flags; #155 (`dca036b`) Feishu live status board card; #156 (`342a9f1`) model-gateway profile alias routing + Gemini `extra_content` echo; #157 (`6fa5339`) Cloudflare Worker & Aliyun FC 3.0 Feishu edge gatekeepers.
  - **#163** (`40f1dac`) P0 multi-box deploy/reconnect hardening; **#164** (`3841355`) P1 quota/model selection control + Agnes region fallback/download + voice route governance.
- **Closed / Parked PRs**:
  - **Closed (lab-archived)**: `#115` DirectorNet-V1 (0 callers), `#116` Viseme TCN V2 (347 KiB static bundle, >1M MACs/frame).
  - **Closed (superseded by `#143`)**: `#119/#122/#127/#131/#132/#133` old self-awareness Draft stack.
  - **Open (untouched)**: `#138` (`feat/procedural-gestures`).

## 2. Local Lab / Colab Snapshot (NOT in runtime)
- **Colab**: `111.50 CU / 0 active` (2026-12-20 18:27 CST snapshot; not re-queried since). `CONTINUOUS_LOOP.md` enforces on-demand stop-immediately-after-download (`Usage=0`).
- **LoRA V2–V7**: V3 ep12 (`ok 8/12, mis-anchor 1/12`) kept as offline side-by-side candidate; Illustrious SDXL tuning frozen.
- **Viseme / Director / Jev**: B-3, DirectorNet-V1/V2, Jev 100-clip replay archived in lab. Next lip-sync/motion iterations require forced alignment or GVHMR video mocap.
- **Round-37 offline audition (`v3-loft`)**: `thumb40b` fixed `takeId===3` (thumb-to-finger gap 5.75 mm → 2.14 mm, `cuts=0`); runtime overlay shipped via #125.

## 3. Next 30-Min Entry
1. **Pre-deploy checks (live box still old build)**: on the main box `/data/neeko/runtime.env` set `NEEKO_MODEL_GATEWAY_HOST=127.0.0.1` + `NEEKO_MODEL_GATEWAY_EXTRA_HOSTS=100.104.222.121`; verify `NEEKO_VIDEO_DAILY_SECONDS` / `NEEKO_USER_IM_DEADLINE_MS` / `NEEKO_AGNES_API_KEY_CN` process inheritance. Deploy does an automatic pre-deploy backup + best-effort snapshot (skip with `--no-pre-snapshot`).
2. **Post-deploy verification**: confirm `neeko-model-gateway` / `neeko-brain` / `neeko-gateway` units are active, `:4102` and `:4101` listen on loopback (EXTRA_HOSTS only Tailscale/intranet), and the CN Agnes key is inherited by the process.
3. Live QA (IM fallback under 429/503, Agnes Video end-to-end → Feishu video + signed preview button); then update untracked local `docs/NEEKO_INTRO_VIDEO_PRODUCTION_BIBLE_20261220.md` (Kling → Agnes 720P).

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
