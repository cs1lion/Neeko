# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-14 (M0 complete @ `3f575f9`: agent-base-v2 substrate + rebased performance orchestrator merged on `main`)
- **Active Plan**: [docs/FLOW_CLOSURE_PLAN.md](FLOW_CLOSURE_PLAN.md) — 21 atomic slices (M0–M6) for 6 flow closures, 5 primitives & MindMem (arXiv:2611.16223v1); Wave 0–4 + MindMem+ Fast-Clock + Bionic Closure previously merged.
- **Current Slice**: **M1.1** — protocol `session.projected` + snapshot fields, `submitTask` `agent_sessions` creation, on-demand `SessionMonitor`.
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck` PASS; `pnpm lint:arch` 12/12; `pnpm test` 119 files / 740 tests PASS; `pnpm eval:golden` 18/18; `pnpm eval:orchestration` PASS; `pnpm verify:all` 5/5 pillars PASS.
- **Workspace Snapshot**:
  - `D:\Neeko-project` (`main` @ `3f575f9`) — active implementation tree
  - `D:\Neeko-agent-base` (`feat/agent-base-v2` @ `c5be89f`) — merged via `fa17d97`
  - `D:\Neeko-orchestrator` (`feat/performance-orchestrator` @ `3f575f9`) — merged fast-forward
  - `D:\Neeko-Mem` — docs-only (3 files), zero `src/`, pending M3.1 absorption/archive
  - `D:\Neeko-lookdev` — absent (verified); `D:\Neeko-rendering-lab` untouched

## 1. Completed on `main` (pre-flow-closure baseline)
- **Wave 1–2 (`#63/#66/#67/#68/#75/#77`)**: telemetry redaction/W3C, single-box patrol, MindMem 21 slots + byte-stable IM/voice contexts, Conway MindReasoner, chunked Dreaming v2, anticipatory cards/open-loop engine.
- **Wave 3 (`#69/#70/#78`)**: persona/prompt cache split, ChannelSelective choreography + Foley, 5-vowel MFCC lipsync, VRM KTX2 slimming (~9.44 MB).
- **Wave 4 P0 (`#72/#73/#74`)**: async idle FastDecision, greeting skip + approval dedup, stub cleanup + 3-strike breaker + voice task cancel.
- **MindMem+ Fast-Clock (`9ba0b7b`)**: compiled dual-clock recall, SQLite v7 `trigger_cues_json`, MemReal-Bench `14/14` (DQA 4 + SMR-5 5 + Beyond-MindMem 5).
- **Bionic Closure/Phoenix/Eval (`5e13bb7`)**: 7 AV disconnections closed, Protobuf OTLP to Phoenix, `seed:mindmem`, `eval:golden` `14/14`.
- **Post-wave merges (`5dee2a1`, `ee77919`, `2cf8fa6`, `652f46e`)**: 11 AST invariants + timer FIFO tie-breakers; Live2D/VRM showcase comparison; desktop cel-shading pipeline; natural stance + LookDev QA switches.

## 2. Flow Closure Progress (SSOT: FLOW_CLOSURE_PLAN.md)
- **M0** `[x]` DONE: orchestrator protected (`d45ec02`), docs (`2ee66b8`), agent-base merged (`fa17d97`) + L4/Rule 12 (`48ba206`), orchestrator rebased + merged (`3f575f9`).
- **M3.5 预置** `[~]` DONE (L2 slice): `tests/eval/datasets/{timeline-30d-v1,queries-v1}.jsonl` + `memory-l2-replay-v1.json` frozen; `scripts/validate-memory-dataset.ts` + `scripts/eval-memory-l2.ts` wired into `memory-suite.ts` (static contract + 30-day FixedClock replay metrics/gates), `pnpm eval:l2`, `pnpm validate:memory-dataset`, `pnpm eval:memory`, CI `Validate memory L2 dataset` + `Memory L2 30-day replay`, contract/replay tests and `baselines/main.json`. Replay baseline: overall Recall@K 0.9571 / Noise 0 / Supersede 1.0 / Compliance 1.0 / mean 179.2 tokens; L1/L3 & M3.3/M3.4 engine features remain.
- **M1** `[~]` IN_PROGRESS: M1.1 protocol/session projection wiring next; M2–M6 pending in order.

## 3. Next Concrete 30-Min Step
1. Execute **M1.1**: add `session.projected` + snapshot fields (`activeAgentSessions`, `somaticPriming`, `somaticBias`); auto-create `agent_sessions` in `RemoteTaskCoordinator.submitTask()`; on-demand `SessionMonitor` start/stop.
2. Then **M1.2** projection subscribers (`RoomAmbient` / `HudBridge` / `CollaborativeMemory`) and **M1.3** milestone narration.
3. Then **M2** affective appraisal + somatic priming.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
