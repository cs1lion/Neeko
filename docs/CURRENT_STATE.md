# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-14 (M0–M2 complete; M3.1–M3.4, M4.1–M4.2, M5 merged on `main`; M3.5-L1, M4.3–M4.4, split-memory.sqlite wiring & M6.1 closure in final parallel pass)
- **Active Plan**: [docs/FLOW_CLOSURE_PLAN.md](FLOW_CLOSURE_PLAN.md) — 21 atomic slices (M0–M6) for 6 flow closures, 5 primitives & MindMem (arXiv:2611.16223v1); Wave 0–4 + MindMem+ Fast-Clock + Bionic Closure previously merged.
- **Current Slice**: **M6.1** closure + final merges (M4.3/M4.4, M3.5 L1, memory.sqlite split store, voice stress golden).
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` PASS; `pnpm lint:arch` 13/13; `pnpm eval:golden` 19/19; `pnpm eval:orchestration` PASS; `pnpm verify:self-evo` 4/4; `pnpm verify:all` 5/5 PASS. Full `pnpm test` grows past 130 files / 790 tests; isolated timing flakes under heavy parallel load (must rerun final green after all merges).
- **Workspace Snapshot**:
  - `D:\Neeko-project` (`main`) — integration tree; HEAD `1f717d0` + M4/M5/M6.2 merges
  - `D:\Neeko-agent-base` (`feat/agent-base-v2` @ `c5be89f`) — merged (`fa17d97`)
  - `D:\Neeko-orchestrator` (`feat/performance-orchestrator` @ `3f575f9`) — merged
  - `D:\Neeko-Mem` — docs archived to `docs/memory/`; `D:\Neeko-lookdev` absent; `D:\Neeko-rendering-lab` untouched

## 1. Completed Flow-Closure Slices
- **M0** `[x]`: orchestrator checkpoint `d45ec02`, docs `2ee66b8`, agent-base merge `fa17d97`, L4 security paths + Rule 12 `48ba206`, orchestrator rebase `3f575f9`.
- **M1** `[x]`: `dea2fbd` + `72ff230` + `8a03e35` (session.projected, submitTask agent_sessions + <2ms, on-demand SessionMonitor, snapshot fields); `1c009d2` + `4aaebd7` (RoomAmbient/HudBridge/CollaborativeMemory, dual-WS fan-out, `session_hud_consistency_rate == 1`); `f6d4d13` (Deferred Stage B milestone narration, structured coordinator notify, voice gap queue / IM fallback, persisted idempotency).
- **M2** `[x]`: `4aaebd7` + `8ace5a1` (nonlinear boundary-damped AffectStimulus/AffectDelta, 9 primary 0ms stimuli, Stage B/voice summary affectDelta + taint firewall, emotional residue episodes, 0ms room-entry somaticPriming).
- **M3** `[~]`: `3358e76` + `669b49c` (@neeko/memory 6-method engine + 5 ports, standalone `memory.sqlite` + idempotent v7 migration, Rule 13, R02/R06/W05/混合 FTS5+ / Top-8); `1f717d0` (live-delta W02/W05/W09 + SomaticBias snapshot wired); `f37bb9d` (M3.4 fast-recall endpoint + 25ms fuse + voice.somatic_event); M3.5 L2 datasets/replay `25f5e9f`/`66ab116`/`97e88f5` + L3 `e40b255`; L1 redlines and production split-store wiring in parallel.
- **M4** `[~]`: M4.1/M4.2 `7dab007` + merge `d417f13` (TTS prosody, WSS segment_timing, VRMA clip duration, 100ms anticipation, 25-channel data-driven expressions + 7 new expressions + mouth/blink guards); M4.3/M4.4 in parallel.
- **M5** `[x]`: `b6fc107` + merge `3985c20` (numeric-only TelemetryDigestor, N>=30 tolerance gating, legal `telemetry_aggregate` SelfEvo bridge, zero prose leakage, verify:self-evo/all).
- **M6** `[~]`: M6.2 `439b58f` + merge `91cd2c0` (agentgateway v1.8.1 digest pin, compose config validated, live internal coding_net + backendAuth injection, zero-secret sandbox env, durable restart tests; current-code image rebuild blocked by slow external downloads); M6.1 closure pending.

## 2. Next Concrete Step
1. Merge final parallel branches (M4.3/M4.4, M3.5 L1, split memory.sqlite production store, voice stress golden) and resolve conflicts.
2. Run deterministic 6-act M6.1 closure verification + final full gates: `pnpm typecheck && pnpm lint:arch && pnpm test && pnpm eval:golden && pnpm eval:orchestration && pnpm verify:all`.
3. Update FLOW_CLOSURE_PLAN/CURRENT_STATE evidence; document external-dependency limits (real LLM/mic, Docker image download).

## 3. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
