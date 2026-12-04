import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Resource } from '@opentelemetry/resources';
import { SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { afterEach, describe, expect, it } from 'vitest';
import { ATTR, SPAN_NAMES } from '../constants.js';
import {
  JsonlSpanExporter,
  resolveTraceDir,
  type JsonlSpanRecord,
} from '../jsonl-exporter.js';

describe('JsonlSpanExporter', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves relative NEEKO_DATA_DIR against workspace root across all app cwds', () => {
    const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'neeko-ws-'));
    tempDirs.push(repoRoot);
    writeFileSync(path.join(repoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    const gatewayCwd = path.join(repoRoot, 'apps', 'gateway');
    const brainCwd = path.join(repoRoot, 'apps', 'brain');
    mkdirSync(gatewayCwd, { recursive: true });
    mkdirSync(brainCwd, { recursive: true });

    const env = { NEEKO_DATA_DIR: './data/neeko' };
    const expected = path.resolve(repoRoot, 'data', 'neeko', 'traces');

    expect(resolveTraceDir(undefined, env, gatewayCwd)).toBe(expected);
    expect(resolveTraceDir(undefined, env, brainCwd)).toBe(expected);
    expect(
      resolveTraceDir(
        undefined,
        { NEEKO_TRACE_DIR: '/tmp/custom-traces', ...env },
        gatewayCwd,
      ),
    ).toBe(path.resolve('/tmp/custom-traces'));
  });

  it('writes normalized NDJSON span records with zero external services', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-traces-'));
    tempDirs.push(traceDir);

    const exporter = new JsonlSpanExporter({
      traceDir,
      dateProvider: () => '2026-12-03',
    });
    const provider = new NodeTracerProvider({
      resource: new Resource({ [ATTR_SERVICE_NAME]: 'neeko-brain' }),
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });

    const tracer = provider.getTracer('neeko-brain');
    const link = {
      context: {
        traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
        spanId: '00f067aa0ba902b7',
        traceFlags: 1,
        isRemote: true,
      },
      attributes: { 'neeko.remote_task_id': 'task-1' },
    };
    const span = tracer.startSpan(SPAN_NAMES.GEN_AI_CHAT, {
      attributes: {
        [ATTR.GEN_AI_REQUEST_MODEL]: 'gemini-2.5-flash',
        [ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]: 1024,
        [ATTR.NEEKO_PROMPT_HASH]: 'a1b2c3d4e5f6',
        [ATTR.NEEKO_TOOL_ARGS]: 'Bearer eyJhbGciOi.payload.sig',
        [ATTR.NEEKO_TOOL_RESULT]: JSON.stringify({
          token: 'secret-token',
          input_tokens: 12,
        }),
      },
      links: [link],
    });
    span.end();

    await provider.forceFlush();
    await exporter.forceFlush();
    await provider.shutdown();

    const filePath = path.join(traceDir, '2026-12-03-neeko-brain.jsonl');
    const lines = readFileSync(filePath, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);

    const firstLine = lines[0];
    expect(firstLine).toBeDefined();
    const record = JSON.parse(firstLine ?? '') as JsonlSpanRecord;
    expect(record.service).toBe('neeko-brain');
    expect(record.name).toBe(SPAN_NAMES.GEN_AI_CHAT);
    expect(record.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(record.span_id).toMatch(/^[0-9a-f]{16}$/);
    expect(record.attributes[ATTR.GEN_AI_REQUEST_MODEL]).toBe(
      'gemini-2.5-flash',
    );
    expect(record.attributes[ATTR.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]).toBe(
      1024,
    );
    expect(record.attributes[ATTR.NEEKO_TOOL_ARGS]).toBe('Bearer [REDACTED]');
    expect(record.attributes[ATTR.NEEKO_TOOL_RESULT]).toBe(
      '{"token":"[REDACTED]","input_tokens":12}',
    );
    expect(record.links[0]?.trace_id).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(record.links[0]?.attributes?.['neeko.remote_task_id']).toBe('task-1');
  });

  it('persists span.events (recordException stacks + custom events) with redaction', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-traces-events-'));
    tempDirs.push(traceDir);

    const exporter = new JsonlSpanExporter({
      traceDir,
      dateProvider: () => '2026-12-03',
    });
    const provider = new NodeTracerProvider({
      resource: new Resource({ [ATTR_SERVICE_NAME]: 'neeko-brain' }),
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });

    const span = provider.getTracer('neeko-brain').startSpan(SPAN_NAMES.GEN_AI_CHAT);
    span.recordException(new Error('upstream 500 for owner@example.com'));
    span.addEvent('neeko.approval.proposed', {
      'neeko.approval.target': 'repo-x',
      'neeko.injection.matched_rules': 'ignore_previous',
    });
    span.end();

    await provider.forceFlush();
    await exporter.forceFlush();
    await provider.shutdown();

    const lines = readFileSync(path.join(traceDir, '2026-12-03-neeko-brain.jsonl'), 'utf8')
      .trim()
      .split('\n');
    const record = JSON.parse(lines[0] ?? '') as JsonlSpanRecord;

    expect(record.events).toHaveLength(2);
    const exception = record.events.find((e) => e.name === 'exception');
    expect(String(exception?.attributes['exception.message'])).toContain('[REDACTED_EMAIL]');
    expect(String(exception?.attributes['exception.stacktrace'])).toContain('Error:');
    expect(String(exception?.attributes['exception.stacktrace'])).not.toContain(
      'owner@example.com',
    );
    expect(String(exception?.time_ns)).toMatch(/^\d+$/);
    const approval = record.events.find((e) => e.name === 'neeko.approval.proposed');
    expect(approval?.attributes['neeko.approval.target']).toBe('repo-x');
    expect(approval?.attributes['neeko.injection.matched_rules']).toBe('ignore_previous');
  });

  it('rotates at the injected size threshold and prunes .jsonl files older than retention', async () => {
    const traceDir = mkdtempSync(path.join(os.tmpdir(), 'neeko-traces-rotate-'));
    tempDirs.push(traceDir);

    const staleBase = path.join(traceDir, '2026-11-01-neeko-brain.jsonl');
    const staleRotated = path.join(traceDir, '2026-11-01-neeko-brain.1.jsonl');
    const recent = path.join(traceDir, '2026-12-02-neeko-brain.jsonl');
    const notATrace = path.join(traceDir, 'notes.txt');
    for (const file of [staleBase, staleRotated, recent, notATrace]) {
      writeFileSync(file, '{}\n');
    }
    const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60_000);
    utimesSync(staleBase, fortyDaysAgo, fortyDaysAgo);
    utimesSync(staleRotated, fortyDaysAgo, fortyDaysAgo);
    utimesSync(recent, new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000));

    const warnings: string[] = [];
    const exporter = new JsonlSpanExporter({
      traceDir,
      dateProvider: () => '2026-12-03',
      maxFileBytes: 400,
      retentionDays: 14,
      warn: (line) => warnings.push(line),
    });
    const provider = new NodeTracerProvider({
      resource: new Resource({ [ATTR_SERVICE_NAME]: 'neeko-brain' }),
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });

    const tracer = provider.getTracer('neeko-brain');
    for (let i = 0; i < 6; i += 1) {
      const span = tracer.startSpan(`span-${i}`, {
        attributes: { idx: i, pad: 'x'.repeat(200) },
      });
      span.end();
    }

    await provider.forceFlush();
    await exporter.forceFlush();
    await provider.shutdown();

    const names = readdirSync(traceDir).sort();
    expect(names).not.toContain('2026-11-01-neeko-brain.jsonl');
    expect(names).not.toContain('2026-11-01-neeko-brain.1.jsonl');
    expect(names).toContain('2026-12-02-neeko-brain.jsonl');
    expect(names).toContain('notes.txt');

    const today = names.filter((n) => n.startsWith('2026-12-03-neeko-brain'));
    expect(today.length).toBeGreaterThan(1); // base + at least one rotated segment
    expect(today.every((n) => n.endsWith('.jsonl'))).toBe(true);
    expect(today.some((n) => /^2026-12-03-neeko-brain\.\d+\.jsonl$/.test(n))).toBe(true);

    const totalRecords = today.reduce(
      (sum, name) =>
        sum + readFileSync(path.join(traceDir, name), 'utf8').trim().split('\n').length,
      0,
    );
    expect(totalRecords).toBe(6);
    expect(warnings).toEqual([]);
  });
});
