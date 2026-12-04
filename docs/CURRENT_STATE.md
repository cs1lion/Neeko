# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-04 (Stratified `#64`–`#75`, `#77`, `#78` into P0 Core vs Advanced/Condition-Triggered; enforced anti-overengineering rules in `AGENTS.md`)
- **Active Wave**: **Wave 1 — OTel Trajectory & Independent Eval** (`Wave 0` `#62` Done; `Wave 1.1` `#63` Done; **`#77` Wave 1.1b minimal bleed-stop PR next**)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: **`#77`** (`[Wave 1.1b]` OTel Bleed-Stop PR) → **`#64`** (`[Wave 1.2]` Voice Bugfixes + FDB-v3) · `#65` (`[Wave 1.3]` 0-Cost Deterministic Guardrails) · `#78` *(Parallel `<=30MB` VRM Slimming)*
- **Green Gate Baseline**: `pnpm typecheck && pnpm test` — `79` test files / `531` tests passing

## 1. Completed in Wave 1.1 (#63 / PR #76) & #77 Bleed-Stop Scope
- **Shipped in `#63`**: `@neeko/telemetry` (`NodeTracerProvider` + `BatchSpanProcessor` + per-service JSONL + non-fatal OTLP), W3C `traceparent` across Gateway→Brain→MCP, SQLite v4 `traceparent`, zero-SDK `apps/client` `createW3CTraceparent()`, token redaction + `NEEKO_TRACE_CAPTURE_CONTENT=1`.
- **P0 Bleed-Stop Fixes in `#77` (Awaiting owner approval before coding)**:
  1. Unified `RedactingSpanProcessor` (`attributes` + `status.message` + `events`) for both JSONL & OTLP + 4 basic PII regexes (email, CN phone, CN ID, bank card).
  2. Verbatim `span.events` serialization in `jsonl-exporter.ts` (preserves `recordException` stacks).
  3. Basic `neeko.voice.turn` timing (`finally`) in `voice-coordinator.ts` + `result.usage` / `stream_options.include_usage` + duration/token spans for Stage B Persona, Voice LLM & Dreaming *(no OpenInference mapping)*.
  4. Native `fs` 50MB rotation & 14-day cleanup in `jsonl-exporter.ts` *(no SQLite trace index)*.

## 2. Stratified Roadmap Baseline (2026-12-04 Anti-Overengineering Audit)
- **P0 Core Execution Order**: `#77` (OTel bleed-stop) → `#64` (1–4s TTS tool-dispatch block + `userSpeaking` filler check) → `#65` (0-cost deterministic CI redlines) → Wave 2 P0 bugfixes (`fireDueTimers()`, `loadLiveMoodState()`, `AbortSignal`, `tainted`, CJK 2-gram FTS5, `security.ts`, IM/Voice context split, Gateway 3–5 memory cards) → Wave 3 P0 (`tool-routing.md` split, true multi-turn IM, selective interrupts, MFCC 5-vowel, `overrideBlink`, `combineMorphs`, `#78` `<=30MB` VRM) → Wave 4 P0 (dedup stubs, 3-strike loop breaker, Voice `cancel`, `"早安"` skip, idle Jev async).
- **Advanced Specs & Condition-Triggered**: Deeper designs (full `TMA-NM`, `HaluMem`, `llm-dream`, `FadeMem`, `Homeostasis`, 4-stem `OralAudioArbiter`, 3-table Checkpointer, `SayPlan`) remain preserved in Issue Advanced sections with clean interfaces; compute/ops-heavy tracks (`#71` Storylets/Deco, `#74` Colab/2B/35B R&D) are `P2` condition-triggered in `docs/IDEAS_BACKLOG.md`.

## 3. Eval Scorecard Baseline (Wave 1 Will Populate Live Numbers)
- Unit/Integration Gate: `79` files / `531` tests green | Eval `Pass^3` / DQA / SMR / TTFA: *Pending Wave 1 (`#77`, `#64`, `#65`)*

## 4. Next Concrete 30-Min Step (For Next Session)
1. **Await owner go-ahead on `#77` (`[Wave 1.1b]`)**: once approved, create isolated worktree and implement the 4 minimal OTel bleed-stop items.
2. **Proceed to `#64` (`[Wave 1.2]`)**: fix `dispatch_brain_task` waiting behind TTS & `fillerTimer` missing `state.userSpeaking`, plus FDB-v3 timing.
3. **Deployment note**: `apps/mcp-host` does not load root `.env` (containers must inject `NEEKO_TRACE_DIR`, `NEEKO_DATA_DIR`, `OTEL_EXPORTER_OTLP_ENDPOINT`).

## 5. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn` *(Brain hops only until `#77`)*, `gen_ai.chat` *(Tool Brain only until `#77`)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
