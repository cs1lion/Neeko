# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-03 (Wave 0 completed & pushed to `main`; GitHub Project #1 live)
- **Active Wave**: **Wave 1 — OTel Trajectory & Independent Eval** (`Wave 0` `#62` done)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: `#63` (`[Wave 1.1] OTel + W3C traceparent`) · `#64` (`[Wave 1.2] Voice FDB-v3 & Roark`)
- **Green Gate Baseline**: `pnpm typecheck && pnpm test` — `67` test files / `500` tests passing

## 1. Completed in Wave 0
- **P0 Security & Harness Fixes**: [governed-brain.ts](../apps/brain/src/governed-brain.ts#L1660-L1767) now scans/wraps `mcp.*` & `remote_task.*` as `untrusted` (`source: 'mcp_host'`, blocks injection writes) and preserves `toolObservation` as `tool_brain_observation` when `facts.length > 0`; +2 unit tests in [dual-brain-budget.test.ts](../apps/brain/src/__tests__/dual-brain-budget.test.ts#L345-L570).
- **Cross-Session Continuity Docs**: Added [ROADMAP.md](ROADMAP.md), `CURRENT_STATE.md`, updated [AGENTS.md](../AGENTS.md) & [ARCHITECTURE.md](ARCHITECTURE.md) (Epic #25 marked `Done`).
- **Workspace & GitHub Hygiene**: Removed `.worktrees/` & `.cindy-worktrees/`; renamed `deepreserch/` -> `deepresearch/` (tracked in Git, includes full-paper MindMem × Mem0 blueprint); closed `#15`/`#16`; created Wave 0–4 Milestones, labels, Issues `#62`–`#75`, and Project #1.

## 2. Locked Decisions & 10–100× Multiplier Targets
- **Board**: Pure GitHub Projects v2 + Issues (`cs1lion/Neeko`), no Notion board sync (`devlog/` keeps `pnpm devlog:sync`).
- **Eval / Obs**: Standard OTel + W3C `traceparent` + local JSONL/SQLite + CLI Diff (`Pass^3`, DQA vs SMR, FDB-v3, Roark) + local single-container **Arize Phoenix** (`OTLP`).
- **Memory V2**: Local-First **Mem0 infra** (multimodal `episodes` + `Intl.Segmenter` FTS5 BM25 `<10ms`, `character_id` + `visibility_scope`) × **MindMem cognitive** (~20-dim `MentalStateSnapshot` + `silent_inform` Membrane + **0ms Dual-Clock Speculative Voice Mind** + Pre-Verbal Somatic Priming, `#66`–`#68`, `#75`).
- **Persona & Foley**: 5-layer believability + `FoleyDirector` Step A/B + non-call lazy `AudioContext` Foley unlock.
- **Agentic & Jev**: Custom neuro-symbolic Harness + SQLite Step Checkpointer + 80/20 Jev router + `Jev-Tiny`/`JEV-VAD`.

## 3. Eval Scorecard Baseline (Wave 1 Will Populate Live Numbers)
- Unit/Integration Gate: `67` files / `500` tests green | Eval `Pass^3` / DQA / SMR / TTFA: *Pending Wave 1 (`#63`–`#65`)*

## 4. Next Concrete 30-Min Step (For Next Session)
1. **Start `#63` (`[Wave 1.1]`)**: read `gh issue view 63` and `deepresearch/语音助手Eval与轨迹评测调研.pdf` (§1.2, §5.2).
2. **Implement OTel + W3C `traceparent` Spine**: wire `@opentelemetry/api` + `@opentelemetry/sdk-node` across the 3 Node services (`Gateway -> Brain -> MCP Host`, `gen_ai.*` + `neeko.*`), defaulting to local JSONL trajectory sink with env toggle to local Arize Phoenix OTLP; keep `apps/client` zero-OTel-SDK (`src/engine/` untouched, only lightweight `traceparent` string pass-through at discrete WS/audio boundaries).
