# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-15 (M7.0–M7.3 + B4 memory evolution committed on `main` @ `52c73b6`; starting M8 orchestration finale in isolated worktree)
- **Active Plan**: M8 Language × Voice × 2D/3D Orchestration Finale (`M8.0`–`M8.6`, `D-M8-1=A`, `D-M8-2=A`, `D-M8-3=worktree`) · prior [docs/memory/M7_EVOLUTION_LOG.md](memory/M7_EVOLUTION_LOG.md) & [docs/FLOW_CLOSURE_PLAN.md](FLOW_CLOSURE_PLAN.md)
- **Current Slice**: **M8.0** complete on `main` → entering **M8.1** (11 flow-race/sleep/zero-alloc fixes) on `feat/m8-orchestration-finale` (`D:\Neeko-m8-orchestration`).
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` PASS; `pnpm lint:arch` 13/13; `pnpm test` 155 files / 882 tests (154/155 concurrent + `platform.test.ts` 5/5 isolated PASS); `pnpm eval:golden` 29/29; `pnpm eval:l1` 6/6 (`5k p95=2.81ms`); `pnpm eval:memory` PASS (`1159x` vs 2B); `pnpm verify:all` 5/5 pillars PASS (memory 27/27·30 gates, sync 32/32·11 gates, chaos 6/6, agent 6/6, self_evo 4/4); `pnpm verify:closure` 6/6 acts·73 checks; `eval-memory-l3.ts --dry-run` (20 scenarios & 50 SMR probes) PASS.
- **Workspace Snapshot**:
  - `D:\Neeko-project` (`main`) — clean integration tree @ `52c73b6` (M7 + B4)
  - `D:\Neeko-m8-orchestration` (`feat/m8-orchestration-finale`) — M8 active worktree
  - `D:\Neeko-agent-base` (`feat/agent-base-v2` @ `c5be89f`) & `D:\Neeko-orchestrator` (`feat/performance-orchestrator` @ `3f575f9`) — merged
  - `D:\Neeko-Mem` — docs archived to `docs/memory/`; `D:\Neeko-rendering-lab` untouched

## 1. Completed Flow-Closure Slices
- **M0** `[x]`: orchestrator checkpoint `d45ec02`, docs `2ee66b8`, agent-base merge `fa17d97`, L4 security paths + Rule 12 `48ba206`, orchestrator rebase `3f575f9`.
- **M1** `[x]`: `dea2fbd` + `72ff230` + `8a03e35` (session.projected, submitTask agent_sessions + <2ms, on-demand SessionMonitor, snapshot fields); `1c009d2` + `4aaebd7` (RoomAmbient/HudBridge/CollaborativeMemory, dual-WS fan-out, `session_hud_consistency_rate == 1`); `f6d4d13` (Deferred Stage B milestone narration, structured coordinator notify, voice gap queue / IM fallback, persisted idempotency).
- **M2** `[x]`: `4aaebd7` + `8ace5a1` (nonlinear boundary-damped AffectStimulus/AffectDelta, 9 primary 0ms stimuli, Stage B/voice summary affectDelta + taint firewall, emotional residue episodes, 0ms room-entry somaticPriming).
- **M3** `[x]`: `3358e76` + `669b49c` (@neeko/memory 6-method engine + 5 ports, standalone `memory.sqlite` + idempotent v7 migration, Rule 13, R02/R06/W05/混合 FTS5+ / Top-8); `1f717d0` (live-delta W02/W05/W09 + SomaticBias snapshot); `f37bb9d` (M3.4 fast-recall + 25ms fuse + voice.somatic_event); `3541485` (`SplitBrainStore` production routing to memory.sqlite); M3.5 `25f5e9f`/`66ab116`/`97e88f5`/`e40b255` + L1 `308a7d7` (taint/scope/provenance 0, CJK 1.0, 5k p95 ≈1.5–2.5ms, prefix 1.0; CI + baseline wired).
- **M4** `[x]`: M4.1/M4.2 `7dab007` + merge `d417f13` (TTS prosody, WSS segment_timing, VRMA clip duration, 100ms anticipation, 25-channel expressions + 7 new expressions + mouth/blink guards); M4.3/M4.4 `44e4771` (SAIBA PerformanceCue/Score IR + IM Stage B guarded cue; headless `ClientSessionOrchestrator` + SceneBridge port; VRM/Live2D `BodyRealizer` + shared lip-sync reverse mapping; hard-clamped zero-alloc SomaticBias habit drift; AST Rule 5b extended to session/; `text_voice_action_sync_skew_ms` 6ms gate; protocol/brain/client/orchestrator/realizer/somatic tests).
- **M5** `[x]`: `b6fc107` + merge `3985c20` (numeric-only TelemetryDigestor, N>=30 tolerance gating, legal `telemetry_aggregate` SelfEvo bridge, zero prose leakage, verify:self-evo/all); `fd4bbb3` (production span attrs: voice/embodiment tts_vendor, segment_text_chars, memory fast_confidence/escalated; protocol/stitcher/controller/gateway wiring).
- **M6** `[~]`: M6.1 `c72d511` (`pnpm verify:closure` deterministic 6-act loop 6/6·73 checks PASS; real LLM/mic not run locally; 390×844 offline preview visual check done, live caption overlay not exercised); M6.2 `439b58f` + merge `91cd2c0` (digest pin, compose config, live coding_net egress injection, zero-secret sandbox env, durable restart tests; current-code image rebuild blocked by slow external downloads).
- **M7** `[x]` (`c47cd55` + `f3de6fb` + `68cd1e4` + `719f32b` + `8150be0` + `a61180e` + `245a0a8` + `52c73b6` — see [docs/memory/M7_EVOLUTION_LOG.md](memory/M7_EVOLUTION_LOG.md)): M7.0 (shared `evidence.ts` active/expired view, append-order provenance + tail-first lookup, text-only cards & `FixedClock` parity, Stage A cache-safe work membrane, 25ms wake-abort fuse); M7.1 (flexible `mind`/`dreaming` model routing with keyless loopback, `DISABLE_THINKING`, end-to-end timeouts, `/internal/health` routes, OTel `gen_ai.request.model` + USD accounting, 4-state hybrid escalation gate); M7.2 (cross-channel B2/B3/B4/B5/B7/B8 closure: live 3D somatic delta, voice `firedCardIds` reset & `turnTainted`/highlight micro-consolidation, aggregated somatic events & live `user.somatic_trace` bias, fuzzy mention cooldown, clean control-plane remote-task facts, open-loop summary recompute & auto timers, Dreaming full preview/baseline guard/anti-self-provenance); M7.3 (`asOfIso` causal cutoff, 50-probe `smr-probes-v1.jsonl` + 4-arm `eval-memory-l3.ts` Knowing-Using Gap, `digest-telemetry.ts` L2 targets & single-sided `escalation_benefit` calibration).

## 2. Next Concrete Step
1. Execute **M8.1** (11 flow-race, InstaBox sleep & `useFrame` zero-alloc fixes) on `feat/m8-orchestration-finale` (`D:\Neeko-m8-orchestration`).
2. Continue sequentially through `M8.2` (Prompt slimming + 7 new expressions + `fit="auto"`), `M8.3` (OralAudioArbiter + TTS prosody + IM cues), `M8.4` (`@neeko/live2d` + `BodyRealizer v2`), `M8.5` (2D 19-dim + client hot-switch), `M8.6` (2D/3D parity ratchet & 390×844 visual audit).
3. Optional `controlled_live` 4-arm SMR run & M6.2 Docker compose rebuild when quota/network allow.

## 3. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
