import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
});
