# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-25 (Final Freeze + CI N-18 merged via PR `#168`; `main @ ad716face235d1b4e99c29e10baec2a3f9ec8fd0` = `origin/main` before this local state commit; `main` CI run `51711562267` PASS; tag `stage-a-pass-2026-12-24` → `32d90aa`; freeze `STAGE_A_AND_PRE_DEPLOY_CUTOVER_FROZEN`; `DEPLOYMENT_NOT_AUTHORIZED`).
- **Stage A Status**: **`STAGE_A_PASS`** (T1–T10 merged; dual-platform 264/264 PASS; independent Final Re-Gate PASS; RR-10 tracked as Issue `#167`; Q12 5 items — identity root, Voice-TTS audit, sub-agent memory scope, 3-space UI, Eval frozen hashes — moved out of Stage A scope; frozen, do not reopen T1–T10).
- **Stage B Status**: **NOT STARTED** — D-16 Option A approved for research/design only; `main` CI N-18 prerequisite gate is now **UNLOCKED** (PR `#168` merged & CI green), waiting for separate Owner instruction to start B-1 `MVP-01..10`; B-2+ not authorized; Pi/Chord fusion not automatically in B-1.
- **Deploy Status**: **`DEPLOYMENT_NOT_AUTHORIZED`** — live `neeko` box is **still on the old build** (`~4100abc2` / `brain.sqlite v11`); **NOT deployed**. Stage A PASS and Cutover 6/6 CLEARED are pre-deploy gates only, not Owner deployment authorization.
- **Pre-Deploy Cutover Status**: **`CUTOVER_6_OF_6_CLEARED`** — Gate-2 `CLEARED` (Tailscale ACL APPLIED & VERIFIED + Firewall 3B COMPLETE & VERIFIED); `CUTOVER_GATE_SIGNOFF.md` generated 2026-12-25; evidence sealed; no redo required. Gates cleared: 1. `:4101/:4102` loopback + `EXTRA_HOSTS` allowlist; 2. host firewall + Tailscale ACL; 3. `worker-a/b` & Simular Box reconciliation; 4. `49.233.207.18` SSH trust retired (not remote identity verification); 5. `brain.sqlite v11 → v13` backup & restore drill; + `NEW-07` callback secrets.
- **Production Runtime**: `neeko` InstaBox instance is **`Running`** (resumed from suspended for ACL verification on 2026-12-25 08:47 CST; not re-suspended). Read-only `instabox ls` at 2026-12-25 09:01 CST: `state=running`, `desiredState=running`, `runStartedAt=2026-12-25T00:47:08Z`. Status record only — not authorization to change runtime; this freeze task changed no instance state.
- **N-18 Status**: **`PASS & MERGED via PR #168`** (squash merge `ad716fa` from `09acc8c`; PR CI run `51706699184` PASS; `main` CI run `51711562267` PASS; independent review `N18_FOLLOWUP_REVIEW_PASS_WITH_NON_BLOCKING_FINDINGS`; Owner-accepted non-blocking observations `FU-F1`/`FU-F2` Low & `FU-F3` Info; `F3` & out-of-repo `F5` `verify.sh` tracked separately; temp N-18 worktrees/branches cleaned).
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: Final Re-Gate `a0ae6eeb` dual-platform 264/264 PASS; PR `#168` (`ad716fa`) remote GitHub Actions CI (`51711562267`) PASS (hygiene 10s + full typecheck/test/eval/client build 5m18s); prior Stage A closeout logs in `D:\Neeko-Audit-Archive\StageA-Closeout-2026-12-24\`.
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `main @ ad716face235d1b4e99c29e10baec2a3f9ec8fd0` (this local `docs/CURRENT_STATE.md` commit pending Owner push approval); tag `stage-a-pass-2026-12-24` → `32d90aa`; `d46472c` (Stage A squash) is parent of `32d90aa`.
  - Offline bundle & evidence archived outside repo in `D:\Neeko-Audit-Archive\StageA-Closeout-2026-12-24\`, `StageA-Evidence-2026-12-24\`, `N18-Followup-2026-12-25\`, and `N18-Followup-Review-2026-12-25\`.
  - 5 protected untracked items preserved untouched: `R3-Followup-R4-WSL2-Verification/`, `R3_REM_01_04_REMEDIATION_R2_INDEPENDENT_FINAL_REVIEW.md`, `docs/HANDOFF_FEISHU_EDGE_WORKER_20261221.md`, `docs/NEEKO_INTRO_VIDEO_PRODUCTION_BIBLE_20261220.md`, `docs/audit/stage-a-2026-12-22/`.
  - Remaining worktree/branch untouched: `.worktrees/stage-b-b1` (`stage-b/b1-orchestrator-mvp @ 32d90aa`, stale `M docs/CURRENT_STATE.md`, pending Owner align decision); unrelated branch `docs/devlog-012-018-and-sync-hardening` untouched. Cleaned: `.worktrees/ci-n18`, `.worktrees/ci-n18-followup`, `fix/ci-n18-pinned-lookup`, `fix/ci-n18-followup-f1f2f4`.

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
  - **#163** (`40f1dac`) P0 multi-box deploy/reconnect hardening; **#164** (`3841355`) P1 quota/model selection control + Agnes region fallback/download + voice route governance; **#165** (`32b6ca4`) P2 closure hardening.
  - **Stage A local squash** (`d46472c`, from `a0ae6eeb`): T1–T10 (`fix/t01`…`fix/t10`) — MCP pinned egress, self-evo owner approval binding, L4 coverage, child env/high-risk gates, browser egress proxy, import approval digest, submit idempotency, lease fencing, verifier auth, steer race.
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
1. **Owner review gate**: approve pushing this local `docs/CURRENT_STATE.md` commit and decide whether to align/reset `.worktrees/stage-b-b1` (`32d90aa` + stale `M docs/CURRENT_STATE.md`) to `main` and authorize starting Stage B B-1 `MVP-01..10`.
2. **Deferred / not authorized**: do not deploy (`DEPLOYMENT_NOT_AUTHORIZED`); do not reopen Stage A T1–T10 or redo Cutover 3A/3B/ACL; F3 & out-of-repo F5 (`verify.sh`) remain separate follow-ups; B-1 implementation still waits for explicit Owner start command.
3. **Open owner decisions**: D4 (root), D5 (Funnel), D6 (Simular Box external credential), deployment decision, and whether to re-suspend the Running `neeko` instance; keep `docs/NEEKO_INTRO_VIDEO_PRODUCTION_BIBLE_20261220.md` untracked update deferred until after live QA.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.

## 5. Final Freeze Record — 2026-12-25 (`FINAL_FREEZE_COMPLETE`)
- **A. Stage A Final Status**: `STAGE_A_PASS`; tag `stage-a-pass-2026-12-24`; final main baseline `32d90aa16d1807266a8c2100e0d475608a344817`; Stage A completed and frozen; T1–T10 not reopened.
- **B. Pre-Deploy Cutover Final Status**: `CUTOVER_6_OF_6_CLEARED`; Gate-2 `CLEARED`; `CUTOVER_GATE_SIGNOFF.md` generated; ACL and Firewall 3B final verification complete; Cutover evidence sealed; no redo.
- **C. Production Runtime Status**: `neeko` instance is `Running` after verification; not re-suspended; status record only, not authorization to change runtime; this freeze task changed no production instance state.
- **D. N-18 Status**: **`PASS & MERGED via PR #168`** (`ad716fa`); PR CI `51706699184` & `main` CI `51711562267` both PASS; independent review `N18_FOLLOWUP_REVIEW_PASS_WITH_NON_BLOCKING_FINDINGS` (`FU-F1`/`FU-F2` Low, `FU-F3` Info accepted); `F3`/`F5` tracked separately; temp worktrees/branches cleaned.
- **E. Stage B Authorization**: D-16 Option A approved; B-1 scope is `MVP-01..10`; `main` CI N-18 prerequisite gate is now unlocked, awaiting separate Owner start command (do not start automatically); B-2+ not authorized; Pi/Chord fusion not automatically included in B-1.
- **F. Deployment Authorization**: **`DEPLOYMENT_NOT_AUTHORIZED`** — Stage A PASS and Cutover 6/6 CLEARED only mean the phases/pre-deploy gates are complete, not that the Owner has authorized deployment.
- **G. Freeze Boundary**: **`STAGE_A_AND_PRE_DEPLOY_CUTOVER_FROZEN`** — frozen: Stage A T1–T10; Stage A historical audit and final sign-off evidence; Pre-Deploy Cutover 6/6; Firewall 3B and ACL final evidence. Future work requires a new explicitly authorized task; no automatic extension from this freeze.
