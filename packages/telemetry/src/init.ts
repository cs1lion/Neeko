import { context, trace, type Attributes, type Context, type Tracer } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  ExportResultCode,
  W3CTraceContextPropagator,
  type ExportResult,
} from '@opentelemetry/core';
import { ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer';
import { Resource } from '@opentelemetry/resources';
import {
  BatchSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
  type SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { ENV_KEYS } from './constants.js';
import { JsonlSpanExporter, resolveTraceDir } from './jsonl-exporter.js';
import { redactSpanAttributes, redactString } from './redact.js';

export interface TelemetryOptions {
  serviceName: string;
  traceDir?: string;
  otlpEndpoint?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  registerGlobal?: boolean;
  onOtlpError?: (error: Error) => void;
}

export interface TelemetryHandle {
  provider: NodeTracerProvider;
  tracer: Tracer;
  mode: 'jsonl-only' | 'dual-jsonl-otlp';
  traceDir: string;
  otlpEndpoint?: string;
  forceFlush: () => Promise<void>;
  shutdown: () => Promise<void>;
}

let asyncContextManagerRegistered = false;

/**
 * Registers AsyncLocalStorageContextManager once when `registerGlobal: false`
 * (e.g. multi-service tests in a single process) so `startActiveSpan` +
 * `context.active()` works across `await` without duplicate registration in
 * production (where `provider.register()` registers it once).
 */
export function ensureAsyncContextManager(): void {
  if (asyncContextManagerRegistered) {
    return;
  }
  const manager = new AsyncLocalStorageContextManager().enable();
  const registered = context.setGlobalContextManager(manager);
  asyncContextManagerRegistered = registered;
}

/**
 * Sends OTLP/HTTP `application/x-protobuf` trace batches so both Arize Phoenix
 * (`/v1/traces`, which rejects `application/json` with 415) and standard OTel
 * Collectors ingest spans cleanly.
 */
class ProtobufOtlpHttpExporter implements SpanExporter {
  private readonly pending = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly timeoutMillis = 2000,
  ) {}

  export(
    spans: ReadableSpan[],
    resultCallback: (result: ExportResult) => void,
  ): void {
    if (this.stopped || spans.length === 0) {
      resultCallback({ code: ExportResultCode.SUCCESS });
      return;
    }
    const serialized = ProtobufTraceSerializer.serializeRequest(spans);
    if (!serialized || serialized.byteLength === 0) {
      resultCallback({ code: ExportResultCode.SUCCESS });
      return;
    }

    const reqPromise = (async () => {
      try {
        const res = await fetch(this.url, {
          method: 'POST',
          headers: {
            'content-type': 'application/x-protobuf',
          },
          body: Buffer.from(serialized),
          signal: AbortSignal.timeout(this.timeoutMillis),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => res.statusText);
          resultCallback({
            code: ExportResultCode.FAILED,
            error: new Error(`OTLP HTTP ${res.status}: ${text || res.statusText}`),
          });
          return;
        }
        resultCallback({ code: ExportResultCode.SUCCESS });
      } catch (err) {
        resultCallback({
          code: ExportResultCode.FAILED,
          error: err instanceof Error ? err : new Error(String(err)),
        });
      }
    })();

    this.pending.add(reqPromise);
    void reqPromise.finally(() => {
      this.pending.delete(reqPromise);
    });
  }

  async forceFlush(): Promise<void> {
    if (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    await this.forceFlush();
  }
}

/**
 * Wraps an OTLP SpanExporter so an unreachable local Arize Phoenix instance
 * never crashes or blocks primary IM/Voice turns. Failures are surfaced through
 * a rate-limited warning instead of an unbounded log stream.
 */
class NonFatalOtlpExporter implements SpanExporter {
  constructor(
    private readonly inner: SpanExporter,
    private readonly onError?: (error: Error) => void,
  ) {}

  export(
    spans: ReadableSpan[],
    resultCallback: (result: ExportResult) => void,
  ): void {
    try {
      this.inner.export(spans, (result) => {
        if (result.code !== ExportResultCode.SUCCESS && result.error) {
          this.onError?.(result.error);
        }
        // Always report success upstream so the JSONL sink and turn path stay
        // healthy; the failure has already been surfaced by the rate-limited
        // onError hook above.
        resultCallback({ code: ExportResultCode.SUCCESS });
      });
    } catch (err) {
      this.onError?.(err instanceof Error ? err : new Error(String(err)));
      resultCallback({ code: ExportResultCode.SUCCESS });
    }
  }

  async forceFlush(): Promise<void> {
    try {
      await this.inner.forceFlush?.();
    } catch (err) {
      this.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  async shutdown(): Promise<void> {
    try {
      await this.inner.shutdown();
    } catch (err) {
      this.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

function normalizeOtlpUrl(rawEndpoint: string): string {
  const trimmed = rawEndpoint.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/v1/traces')) {
    return trimmed;
  }
  return `${trimmed}/v1/traces`;
}

/**
 * Returns a read-only shallow clone of `span` whose `attributes`,
 * `status.message`, `events[].attributes` (incl. `exception.message` /
 * `exception.stacktrace`) and `links[].attributes` are redacted.
 *
 * The OTel `ReadableSpan` is never mutated in place: the clone inherits every
 * other field/method through the prototype chain, so exporters (JSONL and
 * OTLP) keep working while both sinks see exactly the same scrubbed data.
 */
export function redactReadableSpan(span: ReadableSpan): ReadableSpan {
  const attributes = redactSpanAttributes(span.attributes as Attributes);
  const events = (span.events ?? []).map((event) => ({
    ...event,
    attributes: redactSpanAttributes(event.attributes as Attributes),
  }));
  const links = (span.links ?? []).map((link) => ({
    ...link,
    ...(link.attributes
      ? { attributes: redactSpanAttributes(link.attributes as Attributes) }
      : {}),
  }));
  const status =
    span.status && typeof span.status.message === 'string' && span.status.message.length > 0
      ? { code: span.status.code, message: redactString(span.status.message) }
      : span.status;

  return Object.create(span, {
    attributes: { value: attributes, enumerable: true, configurable: true },
    events: { value: events, enumerable: true, configurable: true },
    links: { value: links, enumerable: true, configurable: true },
    status: { value: status, enumerable: true, configurable: true },
  }) as ReadableSpan;
}

/**
 * Wraps a downstream `SpanProcessor` so every span reaching it is redacted
 * first. Mounted upstream of BOTH the JSONL and the OTLP `BatchSpanProcessor`,
 * which is what removes the "OTLP bypasses redaction" hole left by #63.
 *
 * Non-fatal by construction: any redaction failure falls back to the original
 * span and never propagates into the business turn.
 */
export class RedactingSpanProcessor implements SpanProcessor {
  constructor(private readonly inner: SpanProcessor) {}

  onStart(span: Parameters<SpanProcessor['onStart']>[0], parentContext: Context): void {
    try {
      this.inner.onStart(span, parentContext);
    } catch {
      // Telemetry must never break the instrumented call path.
    }
  }

  onEnd(span: ReadableSpan): void {
    let safeSpan = span;
    try {
      safeSpan = redactReadableSpan(span);
    } catch {
      safeSpan = span;
    }
    try {
      this.inner.onEnd(safeSpan);
    } catch {
      // Exporter/processor failures stay off the hot path.
    }
  }

  async forceFlush(): Promise<void> {
    try {
      await this.inner.forceFlush();
    } catch {
      // ignore
    }
  }

  async shutdown(): Promise<void> {
    try {
      await this.inner.shutdown();
    } catch {
      // ignore
    }
  }
}

export interface RateLimitedOtlpErrorLoggerOptions {
  readonly intervalMs?: number;
  readonly now?: () => number;
  readonly warn?: (message: string) => void;
}

/**
 * Rate-limited warning for OTLP export failures. The primary JSONL sink keeps
 * working when Phoenix is down, but operators still need one actionable signal
 * instead of a totally silent trace gap.
 */
export function createRateLimitedOtlpErrorLogger(
  prefix: string,
  options: RateLimitedOtlpErrorLoggerOptions = {},
): (error: Error) => void {
  const intervalMs = options.intervalMs ?? 60_000;
  const now = options.now ?? Date.now;
  const warn = options.warn ?? ((message: string) => console.warn(message));
  let lastLoggedAt: number | null = null;
  let suppressed = 0;

  return (error: Error): void => {
    const at = now();
    if (lastLoggedAt !== null && at - lastLoggedAt < intervalMs) {
      suppressed += 1;
      return;
    }
    const detail = error.message.replace(/\s+/g, ' ').slice(0, 300);
    const suffix = suppressed > 0 ? ` (${suppressed} similar errors suppressed)` : '';
    warn(`[neeko-telemetry] ${prefix}: ${detail}${suffix}`);
    lastLoggedAt = at;
    suppressed = 0;
  };
}

/**
 * Initializes OpenTelemetry for a Neeko Node service (`neeko-gateway`,
 * `neeko-brain`, `neeko-mcp-host`).
 *
 * - When `registerGlobal !== false`, delegates global ContextManager &
 *   Propagator setup to `provider.register()` (avoiding duplicate-registration
 *   diag warnings). When `registerGlobal === false`, enables
 *   `AsyncLocalStorageContextManager` once for in-process multi-service tests.
 * - Local JSONL exporter is ALWAYS active (zero external services required).
 * - Setting `OTEL_EXPORTER_OTLP_ENDPOINT` attaches an additional OTLP HTTP
 *   exporter (dual-write to local Arize Phoenix) with a non-fatal,
 *   rate-limited offline warning.
 */
export function initTelemetry(options: TelemetryOptions): TelemetryHandle {
  const env = options.env ?? process.env;
  const traceDir = resolveTraceDir(options.traceDir, env, options.cwd);

  const rawOtlp = options.otlpEndpoint ?? env[ENV_KEYS.OTLP_ENDPOINT];
  const otlpEndpoint =
    rawOtlp && rawOtlp.trim().length > 0 ? normalizeOtlpUrl(rawOtlp) : undefined;

  const spanProcessors: SpanProcessor[] = [
    new RedactingSpanProcessor(
      new BatchSpanProcessor(
        new JsonlSpanExporter({ traceDir, env, cwd: options.cwd }),
        {
          scheduledDelayMillis: 200,
          exportTimeoutMillis: 2000,
          maxExportBatchSize: 64,
          maxQueueSize: 2048,
        },
      ),
    ),
  ];

  if (otlpEndpoint) {
    const otlpExporter = new ProtobufOtlpHttpExporter(otlpEndpoint, 2000);
    const onOtlpError =
      options.onOtlpError ??
      createRateLimitedOtlpErrorLogger(
        `OTLP export failed for ${options.serviceName}`,
      );
    spanProcessors.push(
      new RedactingSpanProcessor(
        new BatchSpanProcessor(
          new NonFatalOtlpExporter(otlpExporter, onOtlpError),
          {
            scheduledDelayMillis: 500,
            exportTimeoutMillis: 2000,
          },
        ),
      ),
    );
  }

  const provider = new NodeTracerProvider({
    resource: new Resource({
      [ATTR_SERVICE_NAME]: options.serviceName,
    }),
    spanProcessors,
  });

  if (options.registerGlobal === false) {
    ensureAsyncContextManager();
  } else {
    provider.register({
      propagator: new W3CTraceContextPropagator(),
    });
    asyncContextManagerRegistered = true;
  }

  const tracer = provider.getTracer(options.serviceName);

  return {
    provider,
    tracer,
    mode: otlpEndpoint ? 'dual-jsonl-otlp' : 'jsonl-only',
    traceDir,
    otlpEndpoint,
    forceFlush: async () => {
      await provider.forceFlush();
    },
    shutdown: async () => {
      await provider.shutdown();
    },
  };
}

export function getTracer(name = '@neeko/telemetry'): Tracer {
  return trace.getTracer(name);
}
