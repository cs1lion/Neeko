import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import {
  ExportResultCode,
  hrTimeToNanoseconds,
  type ExportResult,
} from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { ENV_KEYS } from './constants.js';
import { redactSpanAttributes, redactString } from './redact.js';

export interface JsonlSpanEventRecord {
  name: string;
  time_ns: string;
  attributes: Record<string, unknown>;
}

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
  /** Verbatim span events (recordException stacks + custom events) — #77. */
  events: JsonlSpanEventRecord[];
}

export interface JsonlSpanExporterOptions {
  traceDir?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  dateProvider?: () => string;
  /** Rotate the active per-service file once it reaches this size (default 50MB). */
  maxFileBytes?: number;
  /** Delete `.jsonl` files whose mtime is older than this many days (default 14). */
  retentionDays?: number;
  nowMs?: () => number;
  warn?: (line: string) => void;
}

export const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const DEFAULT_RETENTION_DAYS = 14;
const MAX_ROTATION_SEQUENCE = 10_000;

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
        ? { attributes: redactSpanAttributes(link.attributes) }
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
      message: redactString(span.status.message ?? ''),
    },
    // Defensive redaction: call sites should already use serializeAndTruncate(),
    // but this keeps secrets out of the local sink if one forgets. The upstream
    // RedactingSpanProcessor already scrubbed everything; this is idempotent.
    attributes: redactSpanAttributes(span.attributes),
    // #77: exception stacks (recordException) and custom events used to be
    // dropped entirely, which made local traces unusable for debugging.
    events: (span.events ?? []).map((event) => ({
      name: event.name,
      time_ns: String(Math.trunc(hrTimeToNanoseconds(event.time))),
      attributes: redactSpanAttributes(event.attributes),
    })),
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
  private readonly maxFileBytes: number;
  private readonly retentionDays: number;
  private readonly nowMs: () => number;
  private readonly warn: (line: string) => void;
  private dirEnsured = false;
  private pruneDone = false;
  /** Per base file name rotation sequence; only advanced inside `writeChain`. */
  private readonly rotationSeq = new Map<string, number>();
  /** Serializes async appends so multi-service batches never interleave. */
  private writeChain: Promise<void> = Promise.resolve();

  constructor(options: JsonlSpanExporterOptions = {}) {
    this.traceDir = resolveTraceDir(options.traceDir, options.env, options.cwd);
    this.dateProvider = options.dateProvider ?? defaultDateString;
    this.maxFileBytes = Math.max(
      1,
      options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
    );
    this.retentionDays = Math.max(
      0,
      options.retentionDays ?? DEFAULT_RETENTION_DAYS,
    );
    this.nowMs = options.nowMs ?? Date.now;
    this.warn = options.warn ?? ((line: string) => console.warn(line));
  }

  getTraceDir(): string {
    return this.traceDir;
  }

  getCurrentFilePath(service = 'unknown'): string {
    return path.join(this.traceDir, this.baseFileName(service));
  }

  private baseFileName(service: string): string {
    return `${this.dateProvider()}-${serviceFilePart(service)}.jsonl`;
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
    if (!this.pruneDone) {
      this.pruneDone = true;
      await this.pruneExpiredFiles();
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
      const target = await this.resolveWritableFilePath(service);
      await appendFile(target, payload, 'utf8');
    }
  }

  /**
   * Returns the file this batch must be appended to, rolling over to
   * `YYYY-MM-DD-<service>.<seq>.jsonl` once the active file reaches
   * `maxFileBytes`. Runs inside `writeChain`, so concurrent batches can never
   * pick the same sequence twice.
   */
  private async resolveWritableFilePath(service: string): Promise<string> {
    const base = this.baseFileName(service);
    const stem = base.slice(0, -'.jsonl'.length);
    let seq = this.rotationSeq.get(base) ?? 0;

    for (; seq <= MAX_ROTATION_SEQUENCE; seq += 1) {
      const candidate = path.join(
        this.traceDir,
        seq === 0 ? base : `${stem}.${seq}.jsonl`,
      );
      const size = await this.fileSize(candidate);
      if (size < this.maxFileBytes) {
        this.rotationSeq.set(base, seq);
        return candidate;
      }
      if (seq === 0) {
        // A rollover just happened: re-run retention so archived files from
        // previous days do not pile up behind the new segment.
        await this.pruneExpiredFiles();
      }
      this.rotationSeq.set(base, seq + 1);
    }

    return path.join(this.traceDir, `${stem}.${MAX_ROTATION_SEQUENCE}.jsonl`);
  }

  private async fileSize(filePath: string): Promise<number> {
    try {
      const stats = await stat(filePath);
      return stats.size;
    } catch {
      return 0;
    }
  }

  /**
   * Deletes `.jsonl` files (base + rotated segments) whose last-modified time is
   * older than `retentionDays`. Failures only warn: retention must never block
   * or crash the write path.
   */
  private async pruneExpiredFiles(): Promise<void> {
    const cutoffMs = this.nowMs() - this.retentionDays * 24 * 60 * 60_000;
    let names: string[] = [];
    try {
      names = await readdir(this.traceDir);
    } catch {
      return;
    }

    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const fullPath = path.join(this.traceDir, name);
      try {
        const stats = await stat(fullPath);
        if (stats.mtimeMs < cutoffMs) {
          await unlink(fullPath);
        }
      } catch (err) {
        this.warn(
          `[neeko-telemetry] failed to prune ${name}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  async forceFlush(): Promise<void> {
    await this.writeChain;
  }

  async shutdown(): Promise<void> {
    await this.writeChain;
  }
}
