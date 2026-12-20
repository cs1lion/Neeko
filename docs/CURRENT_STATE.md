# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-20 (`main` @ `86db08f`; PR #110, #114, #124, #125 all MERGED, remote CI green).
- **Active Plan**: Local 0-CU closure — land real-device verification (iPhone Safari & desktop) for merged v3 VRM pose/wrist (#110) + body capability overlay (#125) + Live2D/dual-character switch, then promote pre-releases. Open feature PRs (`#115`, `#116`, `#119`–`#123`) stay tracked on their own branches.
- **Current Slice**: docs refresh to `main@86db08f` (post-#110/#114/#124/#125 merge); recording local `v3-loft` `thumb40b` / `walk37c` QA facts as audition-only.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: measured on PR #125 (`86db08f`) remote CI: `Repository hygiene` PASS (11s); `Typecheck, test, eval & client build` PASS (3m43s). Local client suite: `typecheck` PASS, `lint:arch` 14/14 PASS, `apps/client` vitest 53 files / 395 tests PASS, `ci:hygiene` PASS.
- **Workspace Snapshot**:
  - `D:\Neeko-project` on `main` @ `86db08f` — main worktree; untracked `.tmp_*.py`, `.trae/`, `walk35.cjs`, and local handoff docs left as-is.
  - `D:\Neeko-project-lab` on `feat/neeko-v1-lab-drop` (based `2611bd9`) — local V0 prototypes (`director-v0*`, `viseme-tcn*`) and V2 eval artifacts under `data/`; not merged.
  - Other feature worktrees (`director-v1`, `viseme-v2`, `motion-r2*`, `self`, `model-pool`, `web-search`, `pc-cloud`, `pose-fix`, `wave`, `v1-p0`) hold separate tracks; do not cross-switch or remove without owner confirmation.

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
- **Open PRs (not merged)**: `#115` DirectorNet-V1, `#116` Viseme TCN V2 runtime, `#119`/`#122` self-awareness M2/M3, `#120`/`#121`/`#123` motion R2-A2/A3/A4.

## 2. Local Lab / Audition WIP (NOT in runtime)
- **Viseme TCN V2** — THCHS-30 frame-level CTC alignment (val 6-class 0.8916, closed recall 0.9584 / precision 0.9554; Fish zero-shot sentence top-1 0.3429; weak `oh` class). Tracked in PR `#116`.
- **LoRA V2 candidates** — 31 pure-2D images, ep8/ep10/ep12 in lab `data/lora-v2-clean/run_v2_20261219/checkpoints/`; ep12 held as tied A/B candidate (do not replace V1.3 without visible gain).
- **Round-37 offline audition (`v3-loft`)** — `thumb40b` fixed the `takeId===3` branch (min thumb-to-finger gap 5.75 mm → 2.14 mm, `cuts=0`), confirming remaining rounded-fist look is a root mesh/palm-volume limit; runtime overlay shipped via #125.

## 3. Next Concrete Step
1. Real-device check (iPhone Safari & desktop) on merged `main @ 86db08f`: verify #110 relaxed pose/wrists + #125 hand grip/thumb opposition/stop follow-through + v3 VRM/Live2D dual-character switch & `room.chat`, then promote pre-releases.
2. Wire `bodyCapabilityReportRef` (throttled ≤3Hz / change-triggered) into `SceneBridge` when ready to feed body residuals to Brain / self-awareness (remember single-writer body arbitration under multi-Brain).
3. Review/triage open PRs (`#115`, `#116`, `#119`–`#123`); optionally author `neeko_v3_handfix_01.vrm` in DCC if a sharper anatomical fist is needed, and port full foot-IK `gait-controller.ts` later.
4. Worktree/docs cleanup and Dependabot/P1 debt triage proceed only with owner confirmation.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
