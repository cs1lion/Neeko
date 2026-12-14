# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-14 (M0–M5 + M6.1 DONE; only M6.2 current-code Docker compose rebuild blocked by slow outer downloads)
- **Active Plan**: [docs/FLOW_CLOSURE_PLAN.md](FLOW_CLOSURE_PLAN.md) — 21 slices (M0–M6). All local slices complete; M6.2 partial with documented external blocker.
- **Current Slice**: none local — optional retry `docker compose -f deploy/mcp-host/docker-compose.yml build && up -d` when network allows.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` PASS; `pnpm lint:arch` 13/13; `pnpm test` 149 files / 853 tests PASS; `pnpm eval:golden` 29/29; `pnpm eval:orchestration` PASS; `pnpm eval:l1` 6/6; `pnpm eval:memory` 14/14; `pnpm verify:all` 5/5 pillars PASS (memory 27/27·30 gates, sync 32/32·11 gates, chaos 6/6, agent 6/6, self_evo 4/4); `pnpm verify:closure` 6/6 acts·73 checks.
- **Workspace Snapshot**:
  - `D:\Neeko-project` (`main`) — integration tree; HEAD `fd4bbb3` + docs update
  - `D:\Neeko-agent-base` (`feat/agent-base-v2` @ `c5be89f`) — merged (`fa17d97`)
  - `D:\Neeko-orchestrator` (`feat/performance-orchestrator` @ `3f575f9`) — merged
  - `D:\Neeko-Mem` — docs archived to `docs/memory/`; `D:\Neeko-lookdev` absent; `D:\Neeko-rendering-lab` untouched

## 1. Completed Flow-Closure Slices
- **M0** `[x]`: orchestrator checkpoint `d45ec02`, docs `2ee66b8`, agent-base merge `fa17d97`, L4 security paths + Rule 12 `48ba206`, orchestrator rebase `3f575f9`.
- **M1** `[x]`: `dea2fbd` + `72ff230` + `8a03e35` (session.projected, submitTask agent_sessions + <2ms, on-demand SessionMonitor, snapshot fields); `1c009d2` + `4aaebd7` (RoomAmbient/HudBridge/CollaborativeMemory, dual-WS fan-out, `session_hud_consistency_rate == 1`); `f6d4d13` (Deferred Stage B milestone narration, structured coordinator notify, voice gap queue / IM fallback, persisted idempotency).
- **M2** `[x]`: `4aaebd7` + `8ace5a1` (nonlinear boundary-damped AffectStimulus/AffectDelta, 9 primary 0ms stimuli, Stage B/voice summary affectDelta + taint firewall, emotional residue episodes, 0ms room-entry somaticPriming).
- **M3** `[x]`: `3358e76` + `669b49c` (@neeko/memory 6-method engine + 5 ports, standalone `memory.sqlite` + idempotent v7 migration, Rule 13, R02/R06/W05/混合 FTS5+ / Top-8); `1f717d0` (live-delta W02/W05/W09 + SomaticBias snapshot); `f37bb9d` (M3.4 fast-recall + 25ms fuse + voice.somatic_event); `3541485` (`SplitBrainStore` production routing to memory.sqlite); M3.5 `25f5e9f`/`66ab116`/`97e88f5`/`e40b255` + L1 `308a7d7` (taint/scope/provenance 0, CJK 1.0, 5k p95 ≈1.5–2.5ms, prefix 1.0; CI + baseline wired).
- **M4** `[x]`: M4.1/M4.2 `7dab007` + merge `d417f13` (TTS prosody, WSS segment_timing, VRMA clip duration, 100ms anticipation, 25-channel expressions + 7 new expressions + mouth/blink guards); M4.3/M4.4 `44e4771` (SAIBA PerformanceCue/Score IR + IM Stage B guarded cue; headless `ClientSessionOrchestrator` + SceneBridge port; VRM/Live2D `BodyRealizer` + shared lip-sync reverse mapping; hard-clamped zero-alloc SomaticBias habit drift; AST Rule 5b extended to session/; `text_voice_action_sync_skew_ms` 6ms gate; protocol/brain/client/orchestrator/realizer/somatic tests).
- **M5** `[x]`: `b6fc107` + merge `3985c20` (numeric-only TelemetryDigestor, N>=30 tolerance gating, legal `telemetry_aggregate` SelfEvo bridge, zero prose leakage, verify:self-evo/all); `fd4bbb3` (production span attrs: voice/embodiment tts_vendor, segment_text_chars, memory fast_confidence/escalated; protocol/stitcher/controller/gateway wiring).
- **M6** `[~]`: M6.1 `c72d511` (`pnpm verify:closure` deterministic 6-act loop 6/6·73 checks PASS; real LLM/mic not run locally; 390×844 offline preview visual check done, live caption overlay not exercised); M6.2 `439b58f` + merge `91cd2c0` (digest pin, compose config, live coding_net egress injection, zero-secret sandbox env, durable restart tests; current-code image rebuild blocked by slow external downloads).

## 2. Next Concrete Step
1. Retry M6.2 current-code image build/compose up when network/disk download speed allows; re-verify coding_net isolation + zero-secret env + durable restart.
2. Optional real-dependency smoke: real commercial LLM / real microphone / live caption overlay at 390×844 (deterministic closure covers the corresponding code paths).
3. Sync Project #1 at M-stage milestone if desired.

## 3. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
