# Neeko Current State (Live Snapshot)

> **Rule**: Strictly ≤80 lines. Update at the end of every session/PR so any new session recovers exact progress in <2 minutes.

- **Last Updated**: 2026-12-03 (Wave 1.1 implemented on `feat/wave-1-1-otel-spine`; [PR #76](https://github.com/cs1lion/Neeko/pull/76) `Closes #63`)
- **Active Wave**: **Wave 1 — OTel Trajectory & Independent Eval** (`Wave 0` `#62` done; `Wave 1.1` `#63` in PR)
- **Project Board (SSOT)**: [Neeko Evolution Board #1](https://github.com/users/cs1lion/projects/1) (`gh project item-list 1 --owner cs1lion`)
- **Next Ready Slices**: `#64` (`[Wave 1.2] Voice FDB-v3 & Roark`) · `#65` (`[Wave 1.3] Eval Pass^3 & CLI Diff`)
- **Green Gate Baseline**: `pnpm typecheck && pnpm test` — `79` test files / `531` tests passing

## 1. Completed in Wave 1.1 (#63)
- **`@neeko/telemetry` package**: `initTelemetry()` boots `NodeTracerProvider` + `BatchSpanProcessor` + async per-service JSONL (`YYYY-MM-DD-<service>.jsonl`), optional dual-write `OTEL_EXPORTER_OTLP_ENDPOINT` (local Arize Phoenix), and rate-limited offline OTLP warnings.
- **W3C `traceparent` spine**: Gateway `enqueueEvent` -> Brain `withEventSpan` -> `governed-brain` `gen_ai.chat` -> tool calls -> MCP Host `neeko.mcp.execute`; async host callbacks use fresh root spans + Span Links (same `trace_id` only where causally synchronous).
- **Brain SQLite v4**: `inbox_events.traceparent` and `remote_tasks.traceparent` migrated in place with all explicit-column queries updated; remote-task callbacks echo `traceparent` back to the Gateway/Brain.
- **MCP control plane**: `tasks.submit/status/cancel/steer/approve` emit `gen_ai.tool.call` spans; `_meta.traceparent` crosses the MCP wire and survives `jobs.json` / host restart.
- **Client zero-SDK boundary**: `apps/client` uses a ~40-line `createW3CTraceparent()`; production bundle test asserts no `@opentelemetry/*` module, while voice + approval/call/room turns still join the Gateway trace.
- **Redaction & content gate**: `Bearer`, bare `sk-…` / `ghp_…` / `github_pat_…` / `xoxb-…` / `AKIA…` / JWT, camelCase sensitive keys (`accessToken`, `refreshToken`, `clientSecret`), plus `*_tokens` metrics preserved; `neeko.tool.args/result` JSON payloads are re-parsed and redacted; raw prompt/completion is opt-in via `NEEKO_TRACE_CAPTURE_CONTENT=1`, hashes by default.

## 2. Wave 0 Baseline (Still True)
- **P0 Security & Harness Fixes**: `governed-brain.ts` scans/wraps `mcp.*` & `remote_task.*` as `untrusted` and preserves `toolObservation` as `tool_brain_observation`.
- **Board & Docs**: GitHub Projects v2 + Issues (`cs1lion/Neeko`), Wave 0–4 issues `#62`–`#75`; `docs/ROADMAP.md`, `docs/ARCHITECTURE.md`, `docs/ASSET_GUIDE.md`, `docs/CLOUD_SETUP_GUIDE.md` are canonical.
- **Locked Decisions**: Standard OTel + W3C `traceparent` + local JSONL/SQLite + CLI Diff (`Pass^3`, DQA vs SMR, FDB-v3, Roark); local single-container Phoenix via OTLP; Memory V2 local-first Mem0 (`episodes` + FTS5 BM25, `character_id` + `visibility_scope`) × MindMem (`MentalStateSnapshot`, `silent_inform`, 0ms Dual-Clock Speculative Voice Mind, `#66`–`#68`, `#75`); persona/Foley 5-layer stack.

## 3. Eval Scorecard Baseline (Wave 1 Will Populate Live Numbers)
- Unit/Integration Gate: `79` files / `531` tests green | Eval `Pass^3` / DQA / SMR / TTFA: *Pending Wave 1 (`#64`–`#65`)*

## 4. Next Concrete 30-Min Step (For Next Session)
1. **Start `#64` (`[Wave 1.2]`)**: read `gh issue view 64` and `deepresearch/语音助手Eval与轨迹评测调研.pdf` (§1.2, §5.2); add the three-stage Voice latency breakdown (`ASR final -> LLM first token -> TTS first audio`) to the existing `neeko.voice.turn` span.
2. **Run the Wave 1.1 PR CI**: verify `pnpm typecheck && pnpm test`, the client production-bundle zero-OTel assertion, and the v3→v4 migration test; then move Project #1 card to `Done` and link the PR.
3. **Deployment note**: `apps/mcp-host` does not load the root `.env`; containers must explicitly inject `NEEKO_TRACE_DIR`, `NEEKO_DATA_DIR`, and `OTEL_EXPORTER_OTLP_ENDPOINT` or JSONL falls back to the container cwd and OTLP stays disabled.

## 5. Reserved Span Inventory
- Emitted now: `neeko.client.turn`, `neeko.im.turn`, `neeko.system.turn`, `neeko.voice.turn`, `gen_ai.chat`, `gen_ai.tool.call`, `neeko.mcp.execute`, `neeko.mcp.callback`.
- Reserved constants for later slices: `neeko.memory.retrieve`, `neeko.memory.consolidate`, `neeko.jev.route`, `neeko.embodiment.act` (wire when each domain gets a single choke point).
