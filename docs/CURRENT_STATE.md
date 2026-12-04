# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-05 (Completed `#64` Wave 1.2 voice bugfixes + FDB-v3 telemetry on `feat/issue-64-voice-bugfix-telemetry` after `#77` / `PR #79`)
- **Active Wave**: **Wave 1 — OTel Trajectory & Independent Eval** (`Wave 0` `#62` Done; `Wave 1.1` `#63` Done; `Wave 1.1b` `#77` Done / `PR #79`; **`#64` Wave 1.2 PR ready**)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: **`#65`** (`[Wave 1.3]` 0-Cost Deterministic Guardrails) · **`#78`** *(Parallel `<=30MB` VRM Slimming)* → Wave 2 (`#66`, `#67`, `#68`, `#75` after scope re-trim)
- **Green Gate Baseline**: `pnpm typecheck && pnpm test` — `85` test files / `558` tests passing

## 1. Completed in Wave 1 (#63, #77 / PR #79) & #64 (PR Pending Merge)
- **Shipped in `#63` & `#77` (`df7bdd6`)**: `@neeko/telemetry` unified `RedactingSpanProcessor` (JSONL + OTLP + 4 PII regexes), verbatim `span.events`, 50MB/14d native rotation, W3C `traceparent` across Gateway→Brain→MCP, SQLite v4 `traceparent`, zero-SDK `apps/client`, `neeko.voice.turn` span + Stage B Persona / Voice LLM / Dreaming usage spans.
- **Implemented in `#64` (`feat/issue-64-voice-bugfix-telemetry`)**:
  1. Early async `toolDispatchRequests` dispatch before `ttsSendChain`/`finishText()` in `voice-coordinator.ts` (non-fatal enqueue failure) + `event.traceparent` passthrough on `voice.task_completed` in `governed-brain.ts`.
  2. `state.userSpeaking` guard inside `fillerTimer` callback + optional `vadHangoverMs` passthrough in `voice-session-controller.ts` (`AdaptiveVadOptions.hangoverMs` default `550ms` verified).
  3. `VoiceTurnTelemetry` & FDB-v3 3-stage latencies (`firstResponseLatencyMs`, `toolCallLatencyMs`, `taskCompletionLatencyMs` via `pendingTaskTelemetry` + `delta.traceparent` span linking) + pure-sync `detectNarratedFalseDone` guardrail.

## 2. Stratified Roadmap Baseline (2026-12-04 Anti-Overengineering Audit)
- **P0 Core Execution Order**: `#77` *(Done)* → `#64` *(PR)* → `#65` (0-cost deterministic CI redlines) → Wave 2 P0 bugfixes (`fireDueTimers()`, `loadLiveMoodState()`, `AbortSignal`, `tainted`, CJK 2-gram FTS5, `security.ts`, IM/Voice context split, Gateway 3–5 memory cards) → Wave 3 P0 (`tool-routing.md` split, true multi-turn IM, selective interrupts, MFCC 5-vowel, `overrideBlink`, `combineMorphs`, `#78` `<=30MB` VRM) → Wave 4 P0 (dedup stubs, 3-strike loop breaker, Voice `cancel`, `"早安"` skip, idle Jev async).
- **Advanced Specs & Condition-Triggered**: Deeper designs (full `TMA-NM`, `HaluMem`, `llm-dream`, `FadeMem`, `Homeostasis`, 4-stem `OralAudioArbiter`, 3-table Checkpointer, `SayPlan`) remain preserved in Issue Advanced sections with clean interfaces; compute/ops-heavy tracks (`#71` Storylets/Deco, `#74` Colab/2B/35B R&D) are `P2` condition-triggered in `docs/IDEAS_BACKLOG.md`.

## 3. Eval Scorecard Baseline (Wave 1 Populating Live Metrics)
- Unit/Integration Gate: `85` files / `558` tests green | Voice FDB-v3 3-stage spans + `narratedFalseDone` wired (`#64`) | CI redlines `Pass^3` / DQA / SMR: *Next in `#65`*

## 4. Next Concrete 30-Min Step (For Next Session)
1. **Merge `#64` PR** into `main`, remove `../Neeko-wt-64` worktree, and `git pull` on `main`.
2. **Proceed to `#65` (`[Wave 1.3]`)**: re-trim scope and implement 0-cost deterministic CI regression redlines (or run parallel `#78` VRM slimming).
3. **Deployment note**: `apps/mcp-host` does not load root `.env` (containers must inject `NEEKO_TRACE_DIR`, `NEEKO_DATA_DIR`, `OTEL_EXPORTER_OTLP_ENDPOINT`).

## 5. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn` *(with FDB-v3 3-stage latencies & `narrated_false_done`)*, `gen_ai.chat` *(Tool Brain, Stage B Persona, Voice LLM, FastDecision, Dreaming)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
