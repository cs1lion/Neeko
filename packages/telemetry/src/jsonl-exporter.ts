import { existsSync } from 'node:fs';
import { appendFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import {
  ExportResultCode,
  hrTimeToNanoseconds,
  type ExportResult,
} from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { ATTR, ENV_KEYS } from './constants.js';
import { redactValue } from './redact.js';

export interface JsonlSpanRecord {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  links: Array<{
    trace_id: string;
    span_id: string;
    attributes?: Record<string, unknown>;
  }>;
  service: string;
  name: string;
  kind: string;
  start_ns: string;
  end_ns: string;
  duration_ms: number;
  status: {
    code: string;
    message: string;
  };
  attributes: Record<string, unknown>;
}

export interface JsonlSpanExporterOptions {
  traceDir?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  dateProvider?: () => string;
}

const SPAN_KIND_LABELS: Record<SpanKind, string> = {
  [SpanKind.INTERNAL]: 'INTERNAL',
  [SpanKind.SERVER]: 'SERVER',
  [SpanKind.CLIENT]: 'CLIENT',
  [SpanKind.PRODUCER]: 'PRODUCER',
  [SpanKind.CONSUMER]: 'CONSUMER',
};

const STATUS_CODE_LABELS: Record<SpanStatusCode, string> = {
  [SpanStatusCode.UNSET]: 'UNSET',
  [SpanStatusCode.OK]: 'OK',
  [SpanStatusCode.ERROR]: 'ERROR',
};

/**
 * Tool payloads are serialized strings at the span boundary. Parse JSON-shaped
 * payloads back into objects before redacting so nested `token` / `apiKey`
 * fields are caught too, then re-serialize to preserve the attribute contract.
 */
function redactToolPayload(value: unknown): unknown {
  if (typeof value !== 'string') {
    return redactValue(value);
  }
  const trimmed = value.trim();
  const isJsonShaped =
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'));
  if (!isJsonShaped) {
    return redactValue(value);
  }
  try {
    return JSON.stringify(redactValue(JSON.parse(trimmed)));
  } catch {
    return redactValue(value);
  }
}

function redactSpanAttributes(
  attributes: ReadableSpan['attributes'],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    out[key] =
      key === ATTR.NEEKO_TOOL_ARGS || key === ATTR.NEEKO_TOOL_RESULT
        ? redactToolPayload(value)
        : redactValue(value);
  }
  return out;
}

function defaultDateString(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Walks upward from `startDir` to locate the monorepo root (`pnpm-workspace.yaml`),
 * falling back to `startDir` if not inside a pnpm workspace.
 */
export function findWorkspaceRoot(startDir: string = process.cwd()): string {
  let current = path.resolve(startDir);
  while (true) {
    if (existsSync(path.join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return path.resolve(startDir);
    }
    current = parent;
  }
}

/**
 * Resolves a unified trajectory sink directory so `gateway`, `brain`, and
 * `mcp-host` never scatter traces across separate app `cwd` folders even when
 * `NEEKO_DATA_DIR` is a relative path such as `./data/neeko`.
 *
 * Priority: explicit `traceDir` > `NEEKO_TRACE_DIR` > `<NEEKO_DATA_DIR>/traces` > `<workspaceRoot>/data/traces`.
 */
export function resolveTraceDir(
  traceDir?: string,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string {
  const baseRoot = findWorkspaceRoot(cwd);
  const resolveFromRoot = (target: string): string =>
    path.isAbsolute(target) ? path.resolve(target) : path.resolve(baseRoot, target);

  if (traceDir && traceDir.trim().length > 0) {
    return resolveFromRoot(traceDir.trim());
  }
  const explicit = env[ENV_KEYS.TRACE_DIR]?.trim();
  if (explicit) {
    return resolveFromRoot(explicit);
  }
  const dataDir = env[ENV_KEYS.DATA_DIR]?.trim();
  if (dataDir) {
    return path.resolve(resolveFromRoot(dataDir), 'traces');
  }
  return path.resolve(baseRoot, 'data', 'traces');
}

export function formatSpanAsJsonlRecord(span: ReadableSpan): JsonlSpanRecord {
  const spanContext = span.spanContext();
  const startNs = hrTimeToNanoseconds(span.startTime);
  const endNs = hrTimeToNanoseconds(span.endTime);
  const durationMs = Math.max(0, Number(((endNs - startNs) / 1e6).toFixed(3)));
  const serviceAttr = span.resource.attributes[ATTR_SERVICE_NAME];

  return {
    trace_id: spanContext.traceId,
    span_id: spanContext.spanId,
    parent_span_id: span.parentSpanId ?? null,
    links: span.links.map((link) => ({
      trace_id: link.context.traceId,
      span_id: link.context.spanId,
      ...(link.attributes && Object.keys(link.attributes).length > 0
        ? { attributes: { ...link.attributes } }
        : {}),
    })),
    service: typeof serviceAttr === 'string' ? serviceAttr : 'unknown',
    name: span.name,
    kind: SPAN_KIND_LABELS[span.kind] ?? 'INTERNAL',
    start_ns: String(Math.trunc(startNs)),
    end_ns: String(Math.trunc(endNs)),
    duration_ms: durationMs,
    status: {
      code: STATUS_CODE_LABELS[span.status.code] ?? 'UNSET',
      message: span.status.message ?? '',
    },
    // Defensive redaction: call sites should already use serializeAndTruncate(),
    // but this keeps secrets out of the local sink if one forgets.
    attributes: redactSpanAttributes(span.attributes),
  };
}

function serviceFilePart(service: string): string {
  const sanitized = service.trim().replace(/[^A-Za-z0-9._-]+/g, '_');
  return sanitized.length > 0 ? sanitized : 'unknown';
}

/**
 * Zero-daemon OpenTelemetry SpanExporter that appends normalized NDJSON span
 * records into per-service daily files:
 * `<traceDir>/YYYY-MM-DD-<service>.jsonl`.
 *
 * Per-service files avoid concurrent append interleaving when gateway, brain
 * and mcp-host share the same trace directory. Pair this exporter with a
 * BatchSpanProcessor (as initTelemetry does) so disk I/O is batched off the
 * hot span path.
 */
export class JsonlSpanExporter implements SpanExporter {
  private readonly traceDir: string;
  private readonly dateProvider: () => string;
  private dirEnsured = false;
  /** Serializes async appends so multi-service batches never interleave. */
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: JsonlSpanExporterOptions = {}) {
    this.traceDir = resolveTraceDir(options.traceDir, options.env, options.cwd);
    this.dateProvider = options.dateProvider ?? defaultDateString;
  }

  getTraceDir(): string {
    return this.traceDir;
  }

  getCurrentFilePath(service = 'unknown'): string {
    return path.join(
      this.traceDir,
      `${this.dateProvider()}-${serviceFilePart(service)}.jsonl`,
    );
  }

  export(
    spans: ReadableSpan[],
    resultCallback: (result: ExportResult) => void,
  ): void {
    if (spans.length === 0) {
      resultCallback({ code: ExportResultCode.SUCCESS });
      return;
    }

    const write = this.writeChain.then(() => this.writeSpans(spans));
    // Keep the chain alive even if one batch fails; the next batch should still
    // be attempted. The caller receives the failure via resultCallback.
    this.writeChain = write.catch(() => undefined);
    void write.then(
      () => resultCallback({ code: ExportResultCode.SUCCESS }),
      (error) =>
        resultCallback({
          code: ExportResultCode.FAILED,
          error: error instanceof Error ? error : new Error(String(error)),
        }),
    );
  }

  private async writeSpans(spans: ReadableSpan[]): Promise<void> {
    if (!this.dirEnsured) {
      await mkdir(this.traceDir, { recursive: true });
      this.dirEnsured = true;
    }

    const recordsByService = new Map<string, JsonlSpanRecord[]>();
    for (const span of spans) {
      const record = formatSpanAsJsonlRecord(span);
      const bucket = recordsByService.get(record.service) ?? [];
      bucket.push(record);
      recordsByService.set(record.service, bucket);
    }

    // Async appends keep disk I/O off the event-loop hot path. The write chain
    // serializes batches; per-service files remain append-only NDJSON.
    for (const [service, records] of recordsByService) {
      const payload = `${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
      await appendFile(this.getCurrentFilePath(service), payload, 'utf8');
    }
  }

  async forceFlush(): Promise<void> {
    await this.writeChain;
  }

  async shutdown(): Promise<void> {
    await this.writeChain;
  }
}
