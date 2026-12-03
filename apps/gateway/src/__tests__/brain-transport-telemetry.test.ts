import { readdirSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { InboxEvent } from '@neeko/protocol';
import {
  ATTR,
  SPAN_NAMES,
  initTelemetry,
  type JsonlSpanRecord,
  type TelemetryHandle,
} from '@neeko/telemetry';
import { HttpBrainTransport } from '../brain-transport.js';

const ORIGINAL_TRACEPARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

function readSpans(traceDir: string): JsonlSpanRecord[] {
  return readdirSync(traceDir)
    .filter((file) => file.endsWith('-neeko-gateway.jsonl'))
    .flatMap((file) =>
      readFileSync(path.join(traceDir, file), 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JsonlSpanRecord),
    );
}

describe('HttpBrainTransport telemetry propagation', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.().catch(() => undefined);
    }
  });

  it('forwards a turn traceparent and starts a linked callback span', async () => {
    const received: Array<Record<string, unknown>> = [];
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ inserted: true }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    cleanups.push(async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-gw-telemetry-'));
    cleanups.push(() => fs.rm(tmpDir, { recursive: true, force: true }));
    const traceDir = path.join(tmpDir, 'traces');
    const telemetry: TelemetryHandle = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      env: {},
      registerGlobal: false,
    });
    cleanups.push(async () => {
      await telemetry.forceFlush();
      await telemetry.shutdown();
    });

    const transport = new HttpBrainTransport({
      brainBaseUrl: `http://127.0.0.1:${port}`,
      internalToken: 'test-token',
      tracer: telemetry.tracer,
    });

    const turnEvent: InboxEvent = {
      id: 'evt_turn',
      source: 'user_im',
      idempotencyKey: 'evt_turn',
      timestamp: '2026-12-03T12:00:00.000Z',
      trustLevel: 'trusted',
      payload: { text: 'hello', channelId: 'voice' },
      traceparent: ORIGINAL_TRACEPARENT,
    };
    await transport.enqueueEvent(turnEvent);
    const forwardedTurn = received[0] as { traceparent?: string };
    expect(forwardedTurn.traceparent?.split('-')[1]).toBe(
      ORIGINAL_TRACEPARENT.split('-')[1],
    );
    expect(forwardedTurn.traceparent).not.toBe(ORIGINAL_TRACEPARENT);

    const callbackEvent: InboxEvent = {
      id: 'evt_callback',
      source: 'mcp_host',
      idempotencyKey: 'evt_callback',
      timestamp: '2026-12-03T12:01:00.000Z',
      trustLevel: 'untrusted',
      payload: { eventId: 'evt_callback', jobId: 'job-1' },
      traceparent: ORIGINAL_TRACEPARENT,
    };
    await transport.enqueueEvent(callbackEvent);
    const forwardedCallback = received[1] as { traceparent?: string };
    expect(forwardedCallback.traceparent?.split('-')[1]).not.toBe(
      ORIGINAL_TRACEPARENT.split('-')[1],
    );

    const timerEvent: InboxEvent = {
      id: 'evt_timer',
      source: 'timer',
      idempotencyKey: 'evt_timer',
      timestamp: '2026-12-03T12:02:00.000Z',
      trustLevel: 'trusted',
      payload: { timerId: 'tmr_test' },
    };
    await transport.enqueueEvent(timerEvent);

    await telemetry.forceFlush();
    const spans = readSpans(traceDir);
    const turnSpan = spans.find((span) => span.name === SPAN_NAMES.VOICE_TURN);
    expect(turnSpan?.attributes[ATTR.NEEKO_CHANNEL]).toBe('voice');
    const callbackSpan = spans.find((span) => span.name === SPAN_NAMES.MCP_CALLBACK);
    expect(callbackSpan?.links[0]?.trace_id).toBe(ORIGINAL_TRACEPARENT.split('-')[1]);
    expect(callbackSpan?.attributes[ATTR.NEEKO_REMOTE_TASK_ID]).toBe('job-1');
    const systemSpan = spans.find((span) => span.name === SPAN_NAMES.SYSTEM_TURN);
    expect(systemSpan?.attributes[ATTR.NEEKO_CHANNEL]).toBe('system');
  });
});
