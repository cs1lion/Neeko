# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-04 (PR `#76` / `#63` merged; full 5-PDF Project `#1` roadmap hardening synced — added `#77` Wave 1.1b & `#78` 3D LookDev V3)
- **Active Wave**: **Wave 1 — OTel Trajectory & Independent Eval** (`Wave 0` `#62` Done; `Wave 1.1` `#63` Done; **`#77` Wave 1.1b P0 hardening next** before `#64`)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: **`#77`** (`[Wave 1.1b]` OTel P0 Hardening) → **`#64`** (`[Wave 1.2]` Voice FDB-v3 & Roark) · `#65` (`[Wave 1.3]` Eval Firewall & `Pass^3`) · `#78` *(Parallel 3D LookDev V3)*
- **Green Gate Baseline**: `pnpm typecheck && pnpm test` — `79` test files / `531` tests passing

## 1. Completed in Wave 1.1 (#63 / PR #76) & Tracked Gaps (#77)
- **Shipped in `#63`**: `@neeko/telemetry` (`NodeTracerProvider` + `BatchSpanProcessor` + per-service JSONL + non-fatal OTLP), W3C `traceparent` across synchronous Gateway→Brain→MCP submit + Span Link on async MCP callbacks, Brain SQLite v4 (`traceparent` columns), zero-SDK `apps/client` `createW3CTraceparent()` (`no-otel.test.ts` enforced), token/key redaction + `NEEKO_TRACE_CAPTURE_CONTENT=1` opt-in.
- **P0/P1 Gaps Exposed in Post-Merge Audit (Tracked in `#77` Wave 1.1b)**:
  1. Voice turns emit **0 spans** (`VoiceSessionCoordinator` not instrumented; `neeko.voice.turn` only fired on Brain hops).
  2. `JsonlSpanExporter` drops `span.events` (losing all `recordException` stacks).
  3. OTLP exporter bypasses redaction; `status.message` unredacted; zero PII regexes (email/phone/CN ID/card).
  4. 3 of 4 LLM paths dark (Stage B Persona Brain, Dreaming, Voice Fast LLM, FastDecision); missing OpenInference attrs, `prompt_template_hash`/`soul_hash` inversion, approval/injection spans, `VoiceTaskCompletedDelta.traceparent`, and JSONL 50MB/14d rotation.

## 2. Roadmap Hardening Baseline (2026-12-04 5-PDF Deep Audit)
- **Wave 1 (`#77`, `#64`, `#65`)**: `#64` fixes real 3-level Voice OTel tree, FDB-v3 (`dispatch_brain_task` blocking TTS + `fillerTimer` `userSpeaking` race), Roark 5 metrics & `voice.turn.client_metrics`; `#65` enforces Deterministic-vs-LLM Firewall, Coval calibration (`Catch Rate >= 0.90`, `κ >= 0.70`), `X-Teaming`, DFS loop check, and 3-way alignment.
- **Wave 2 (`#66`–`#68`, `#75`)**: Step 0 fixes live `decayMood()` + `isMomentExpired()`, provider `AbortSignal`, and single-box `fireDueTimers()`; dual-column CJK bigram FTS5; full 3-channel `TMA-NM`; `HaluMem`/`llm-dream` quote gate; `HERMES`-safe `imHotContext` vs `<=450`-tok Voice + Gateway `VoiceMiniIndex`.
- **Wave 3 (`#69`–`#71`, `#78`)**: Iceberg `soul/` + Tool-Brain `soul/ops/tool-routing.md` + multi-turn IM + cache-stable Voice; `AsapRealizer` selective interrupts + 4-stem Foley + MFCC 5-vowel + `overrideBlink` + `combineMorphs`; Storylets + zero-wake Deco; parallel `#78` (`neeko.vrm` `176.5 MB -> <=25 MB` KTX2, Face SDF XZ fix).
- **Wave 4 (`#72`–`#74`)**: Fused System-1.5 Router/Mind + `LLM-Modulo` verifier + 3-table Checkpointer; `SayPlan` + 6-rule `COAST` breaker + Voice `cancel`/`supersede`; acoustic 160ms Jev/JEV-VAD + 35B anti-bias + License Firewall.

## 3. Eval Scorecard Baseline (Wave 1 Will Populate Live Numbers)
- Unit/Integration Gate: `79` files / `531` tests green | Eval `Pass^3` / DQA / SMR / TTFA: *Pending Wave 1 (`#77`, `#64`, `#65`)*

## 4. Next Concrete 30-Min Step (For Next Session)
1. **Start `#77` (`[Wave 1.1b]`)**: `gh issue view 77` — implement `RedactingSpanProcessor` (+ PII + `span.events`), OpenInference attrs, Stage B / Dreaming / Voice LLM / FastDecision spans, approval/injection spans, `VoiceTaskCompletedDelta.traceparent`, and JSONL 50MB/14d rotation.
2. **Proceed to `#64` (`[Wave 1.2]`)**: `gh issue view 64` — build real 3-level Voice OTel tree inside `VoiceSessionCoordinator`, FDB-v3 3-stage + Roark 5-metric alignment, `voice.turn.client_metrics`, and fix `fillerTimer` / `dispatch_brain_task` blocking bugs.
3. **Deployment & Parallel 3D Note**: `apps/mcp-host` does not load root `.env` (containers must inject `NEEKO_TRACE_DIR`, `NEEKO_DATA_DIR`, `OTEL_EXPORTER_OTLP_ENDPOINT`); Blender/KTX2/Face SDF asset work tracks independently in `#78`.

## 5. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn` *(Brain hops only until `#64`)*, `gen_ai.chat` *(Tool Brain only until `#77`)*, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved / Wave 1.1b+: `neeko.voice.call`, `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act`, `neeko.mcp.webhook_dispatch`, `evaluation.assertion_check`.
