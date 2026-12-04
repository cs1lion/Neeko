# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-04 (Added anti-overengineering rules to `AGENTS.md`; scoped `#77` Wave 1.1b to minimal bleed-stop PR)
- **Active Wave**: **Wave 1 — OTel Trajectory & Independent Eval** (`Wave 0` `#62` Done; `Wave 1.1` `#63` Done; **`#77` Wave 1.1b minimal hardening next** before `#64`)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: **`#77`** (`[Wave 1.1b]` Minimal OTel P0 Hardening) → `#64` (`[Wave 1.2]`) · `#65` (`[Wave 1.3]`) · `#78` *(Parallel 3D VRAM Slimming)*
- **Green Gate Baseline**: `pnpm typecheck && pnpm test` — `79` test files / `531` tests passing

## 1. Completed in Wave 1.1 (#63 / PR #76) & Tracked #77 Scope
- **Shipped in `#63`**: `@neeko/telemetry` (`NodeTracerProvider` + `BatchSpanProcessor` + per-service JSONL + non-fatal OTLP), W3C `traceparent` across Gateway→Brain→MCP, SQLite v4 `traceparent`, zero-SDK `apps/client` `createW3CTraceparent()`, token redaction + `NEEKO_TRACE_CAPTURE_CONTENT=1`.
- **P0 Fixes Scoped in `#77` (Minimal Bleed-Stop PR — awaiting owner go-ahead)**:
  1. Unified `RedactingSpanProcessor` covering `attributes` + `status.message` + `events` for both JSONL & OTLP, plus basic PII regexes (email, phone, CN ID, bank card).
  2. Serialize `span.events` verbatim in `jsonl-exporter.ts` (preserves `recordException` stacks).
  3. Basic `neeko.voice.turn` timing in `voice-coordinator.ts` (`finally`) + `result.usage` / `stream_options.include_usage` + duration/token spans for Stage B Persona, Voice LLM & Dreaming *(no OpenInference mapping)*.
  4. Native `fs` 50MB file rotation & 14-day cleanup in `jsonl-exporter.ts` *(no SQLite trace index)*.

## 2. Roadmap Governance (Anti-Overengineering Iron Rules in `AGENTS.md`)
- **Execution Discipline**: Core real bugs first, minimal viable change per PR, preserve clean interfaces for deeper designs (memory provenance, anti-sycophancy, 3D alignment, deterministic eval) without premature abstraction; compute-heavy items (Colab Jev, 2B/35B fine-tuning, Deco scraping) are condition-triggered / unscheduled.
- **Wave 2–4 Scope Gate**: Re-trim `#64`–`#75` into "P0 Core vs Optional/Condition-Triggered" right before implementing each wave (`#78` tracks `neeko.vrm` `176.5 MB -> <=30 MB` slimming in parallel).

## 3. Eval Scorecard Baseline (Wave 1 Will Populate Live Numbers)
- Unit/Integration Gate: `79` files / `531` tests green | Eval `Pass^3` / DQA / SMR / TTFA: *Pending Wave 1 (`#77`, `#64`, `#65`)*

## 4. Next Concrete 30-Min Step (For Next Session)
1. **Execute `#77` (`[Wave 1.1b]`)**: once owner approves the 4-item minimal scope, branch in a worktree and land `RedactingSpanProcessor` + `span.events` + Voice/3-LLM basic spans + 50MB/14d JSONL rotation.
2. **Proceed to `#64` (`[Wave 1.2]`)**: fix `dispatch_brain_task` waiting behind TTS (1–4s latency) & `fillerTimer` missing `state.userSpeaking`, plus `VoiceTaskCompletedDelta.traceparent` and FDB-v3 timing.
3. **Deployment note**: `apps/mcp-host` does not load root `.env` (containers must inject `NEEKO_TRACE_DIR`, `NEEKO_DATA_DIR`, `OTEL_EXPORTER_OTLP_ENDPOINT`).

## 5. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn` *(Brain hops only until `#77`)*, `gen_ai.chat` *(Tool Brain only until `#77`)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`.
