# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-14 (Baseline `main` @ `652f46e`: desktop cel pipeline + natural stance/LookDev switches merged)
- **Active Plan**: [docs/FLOW_CLOSURE_PLAN.md](FLOW_CLOSURE_PLAN.md) — 21 atomic slices (M0–M6) for 6 flow closures, 5 primitives & MindMem (arXiv:2611.16223v1); Wave 0–4 + MindMem+ Fast-Clock + Bionic Closure previously merged.
- **Current Slice**: **M0.2** — fix L4 security core paths, add AST Rule 12, merge `feat/agent-base-v2` (`c5be89f`); next M0.3 merge `feat/performance-orchestrator` (`d45ec02`).
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (sync at M-stage milestones per D-07)
- **Green Gate Baseline**: `pnpm typecheck && pnpm lint:arch && pnpm test && pnpm verify:all` (11→13 AST invariants, 5 pillars); full counts refreshed after M0.3.
- **Workspace Snapshot**:
  - `D:\Neeko-project` (`main` @ `652f46e` + docs) — active implementation tree
  - `D:\Neeko-agent-base` (`feat/agent-base-v2` @ `c5be89f`) — clean, pending M0.2 merge
  - `D:\Neeko-orchestrator` (`feat/performance-orchestrator` @ `d45ec02`) — clean, pending M0.3 merge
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
- **M0** `[~]` M0.1 done: orchestrator protected (`d45ec02`), docs refreshed; M0.2/M0.3 pending.
- **M1–M6** `[ ]` Pending in order: projection spine → affective appraisal → `@neeko/memory` + MindMem → SAIBA/7 expressions/BodyRealizer → telemetry digestor → live closure & Docker smoke.

## 3. Next Concrete 30-Min Step
1. Execute **M0.2**: add real L4 paths (`owner-auth.ts`, `feishu-webhook.ts`, both `http-utils.ts`, MCP guards) + Rule 12 + tests; merge `feat/agent-base-v2`.
2. Execute **M0.3**: merge `feat/performance-orchestrator` (`d45ec02`) resolving client/protocol/package conflicts; verify all gates.
3. Then start **M1.1** protocol/session projection wiring.

## 4. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
- Reserved: `(none)`.
