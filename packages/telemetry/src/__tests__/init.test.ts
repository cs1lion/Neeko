import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { context } from '@opentelemetry/api';
import { afterEach, describe, expect, it } from 'vitest';
import { SPAN_NAMES } from '../constants.js';
import { initTelemetry, type TelemetryHandle } from '../init.js';
import type { JsonlSpanRecord } from '../jsonl-exporter.js';
import {
  createSpanLinkFromTraceparent,
  extractContextFromTraceparent,
  generateTraceparent,
  injectTraceparent,
  injectTraceparentFromSpan,
} from '../w3c.js';

describe('initTelemetry & cross-process trace continuity', () => {
  const tempDirs: string[] = [];
  const handles: TelemetryHandle[] = [];

  afterEach(async () => {
    for (const h of handles.splice(0)) {
      await h.shutdown();
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function readAllSpans(traceDir: string): JsonlSpanRecord[] {
    const files = readdirSync(traceDir).filter((f) => f.endsWith('.jsonl'));
    return files.flatMap((file) =>
      readFileSync(path.join(traceDir, file), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JsonlSpanRecord),
    );
  }

  it('preserves context.active() across await even when registerGlobal is false', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-ctx-'));
    tempDirs.push(traceDir);

    const handle = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    handles.push(handle);

    const observed = await handle.tracer.startActiveSpan(
      SPAN_NAMES.CLIENT_TURN,
      async (span) => {
        await Promise.resolve();
        const fromActive = injectTraceparent(context.active());
        const fromSpan = injectTraceparentFromSpan(span);
        span.end();
        return { fromActive, fromSpan };
      },
    );

    expect(observed.fromActive).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(observed.fromActive).toBe(observed.fromSpan);
  });

  it('defaults to jsonl-only mode and switches cleanly to dual-write via OTEL_EXPORTER_OTLP_ENDPOINT', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-init-'));
    tempDirs.push(traceDir);

    const jsonlOnly = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    handles.push(jsonlOnly);
    expect(jsonlOnly.mode).toBe('jsonl-only');
    expect(jsonlOnly.otlpEndpoint).toBeUndefined();

    const dual = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:19999' },
      registerGlobal: false,
      onOtlpError: () => undefined,
    });
    handles.push(dual);
    expect(dual.mode).toBe('dual-jsonl-otlp');
    expect(dual.otlpEndpoint).toBe('http://127.0.0.1:19999/v1/traces');

    const span = dual.tracer.startSpan(SPAN_NAMES.IM_TURN);
    span.end();
    await expect(dual.forceFlush()).resolves.toBeUndefined();

    const records = readAllSpans(traceDir);
    expect(records.some((r) => r.name === SPAN_NAMES.IM_TURN)).toBe(true);
  });

  it('keeps one trace_id across sync hops and links the async mcp-host root span back', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-e2e-'));
    tempDirs.push(traceDir);

    const gateway = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    const brain = initTelemetry({
      serviceName: 'neeko-brain',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    const mcpHost = initTelemetry({
      serviceName: 'neeko-mcp-host',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    handles.push(gateway, brain, mcpHost);

    // 1. Client generates W3C traceparent
    const clientTp = generateTraceparent();
    const expectedTraceId = clientTp.split('-')[1];
    expect(expectedTraceId).toBeDefined();

    // 2. Gateway extracts client traceparent and propagates via context.active()
    const gwParentCtx = extractContextFromTraceparent(clientTp);
    const brainInboundTp = await gateway.tracer.startActiveSpan(
      SPAN_NAMES.VOICE_TURN,
      {},
      gwParentCtx,
      async (gwSpan) => {
        await Promise.resolve();
        const tp = injectTraceparent(context.active());
        gwSpan.end();
        return tp;
      },
    );

    // 3. Brain continues trace and persists traceparent for async remote_task
    const brainParentCtx = extractContextFromTraceparent(brainInboundTp);
    const persistedTaskTp = await brain.tracer.startActiveSpan(
      SPAN_NAMES.GEN_AI_CHAT,
      {},
      brainParentCtx,
      async (brainSpan) => {
        await Promise.resolve();
        const tp = injectTraceparent(context.active());
        brainSpan.end();
        return tp;
      },
    );

    // 4. Async MCP Host picks up remote_task with Span Link back to Brain span
    const link = createSpanLinkFromTraceparent(persistedTaskTp);
    expect(link).toBeDefined();
    const mcpSpan = mcpHost.tracer.startSpan(SPAN_NAMES.MCP_EXECUTE, {
      links: link ? [link] : [],
      root: true,
    });
    mcpSpan.end();

    await Promise.all([
      gateway.forceFlush(),
      brain.forceFlush(),
      mcpHost.forceFlush(),
    ]);

    const records = readAllSpans(traceDir);
    expect(records).toHaveLength(3);
    for (const rec of records.filter((r) => r.service !== 'neeko-mcp-host')) {
      expect(rec.trace_id).toBe(expectedTraceId);
    }

    const mcpRecord = records.find((r) => r.service === 'neeko-mcp-host');
    expect(mcpRecord?.trace_id).not.toBe(expectedTraceId);
    expect(mcpRecord?.links).toHaveLength(1);
    const firstLink = mcpRecord?.links[0];
    expect(firstLink?.trace_id).toBe(expectedTraceId);
  });
});
