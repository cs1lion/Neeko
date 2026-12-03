# `@neeko/telemetry`

Shared OpenTelemetry + W3C `traceparent` trajectory backbone for Neeko (`apps/gateway`, `apps/brain`, `apps/mcp-host`).

> **SDK Choice Note**: Uses `@opentelemetry/sdk-trace-node` + `@opentelemetry/context-async-hooks` instead of `@opentelemetry/sdk-node` intentionally to avoid unwanted auto-instrumentations and keep startup lean. `@opentelemetry/api` is pinned to `1.9.0` to match the `>=1.0.0 <1.10.0` peer range of the `1.30.1` OTel SDK packages.

## Commands

```bash
pnpm --filter @neeko/telemetry typecheck
pnpm --filter @neeko/telemetry test
```

## Environment Variables

- `NEEKO_TRACE_DIR`: Explicit directory for daily JSONL trace files (highest priority; relative paths resolve from the monorepo root containing `pnpm-workspace.yaml`).
- `NEEKO_DATA_DIR`: Shared data root; if `NEEKO_TRACE_DIR` is unset, resolves to `<NEEKO_DATA_DIR>/traces` (relative paths also resolve from the monorepo root so `gateway`, `brain`, and `mcp-host` write to a single sink).
- `OTEL_EXPORTER_OTLP_ENDPOINT`: Optional OTLP HTTP trace endpoint (e.g. `http://localhost:6006/v1/traces` for local Arize Phoenix). Enables dual-write alongside JSONL; unreachable endpoints fall back to JSONL-only with a rate-limited `console.warn` instead of failing a turn.
- `NEEKO_TRACE_CAPTURE_CONTENT`: Set to `1` to record raw prompt/completion content; otherwise only 12-char SHA-256 hashes (`neeko.prompt_hash`, `neeko.soul_hash`) are recorded.

## Local JSONL Sink

- One file per UTC day **and per service**: `<traceDir>/YYYY-MM-DD-<service>.jsonl` (e.g. `2026-12-03-neeko-gateway.jsonl`). Per-service files prevent concurrent append interleaving when all three services share `NEEKO_TRACE_DIR`.
- `initTelemetry()` wires the JSONL exporter through `BatchSpanProcessor` (`scheduledDelayMillis: 200`, `maxExportBatchSize: 64`, `maxQueueSize: 2048`) and async append-only writes, so disk I/O stays off the request hot path. Call `forceFlush()`/`shutdown()` on graceful exit.
- Each NDJSON record keeps `trace_id`, `span_id`, `parent_span_id`, `links` (with link `attributes`), `service`, `name`, `kind`, timing, status, and redacted `attributes`.

## Cross-Process Correlation

- Gateway creates the turn span (`neeko.im.turn` / `neeko.voice.turn` / `neeko.client.turn`) and forwards its W3C `traceparent` inside the `InboxEvent`.
- Brain persists that value in SQLite (migration v4) and starts the matching `neeko.im.turn` / `neeko.voice.turn` / `neeko.client.turn` / `neeko.system.turn` child; `gen_ai.chat` / `gen_ai.tool.call` nest under it.
- `apps/client` stays SDK-free: `createW3CTraceparent()` is a ~40-line zero-dependency generator, so voice + approval/call/room turns still join the same trace in the Gateway.
- Remote tasks are asynchronous, so `apps/mcp-host` starts `neeko.mcp.execute` on a fresh trace and attaches a **Span Link** back to the submitting Brain span instead of pretending to be its child.

## Redaction

- Sensitive keys are matched case-insensitively on token/secret segments (`access_token`, `apiKey`, `accessToken`, `clientSecret`, `Authorization`, `private-key`), while metrics such as `input_tokens` / `output_tokens` / `max_tokens` are left intact.
- `Bearer …`, bare `sk-…` / `ghp_…` / `github_pat_…` / `xoxb-…` / `AKIA…` / JWTs, and camelCase keys such as `accessToken` / `clientSecret` are replaced with `[REDACTED]`; `neeko.tool.args` / `neeko.tool.result` are re-parsed (when JSON-shaped), redacted recursively, and truncated again by the JSONL formatter as a defensive backstop.
- Tool args/results are capped at 4 KB and redacted by default but are **not** gated by `NEEKO_TRACE_CAPTURE_CONTENT` (the eval trajectory needs them); treat untrusted external payloads accordingly.
