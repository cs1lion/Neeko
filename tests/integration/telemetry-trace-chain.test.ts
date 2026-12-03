import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  generateTraceparent,
  initTelemetry,
  parseTraceparent,
  type JsonlSpanRecord,
  type TelemetryHandle,
} from '../../packages/telemetry/src/index.js';
import { FileMemoryStore, removeTreeRobust } from '../../packages/memory/src/index.js';
import { createFixedClock, type InboxEvent } from '../../packages/protocol/src/index.js';
import { AlwaysOnBrain, SqliteBrainStore } from '../../apps/brain/src/index.js';
import { HttpBrainTransport } from '../../apps/gateway/src/brain-transport.js';
import {
  JobManager,
  MockCodingRunner,
} from '../../apps/mcp-host/src/index.js';

async function startInboxReceiver(): Promise<{
  url: string;
  received: InboxEvent[];
  close: () => Promise<void>;
}> {
  const received: InboxEvent[] = [];
  const server = http.createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      received.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as InboxEvent);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"inserted":true}');
    })().catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function readRecords(traceDir: string): Promise<JsonlSpanRecord[]> {
  const files = (await fs.readdir(traceDir)).filter((file) => file.endsWith('.jsonl'));
  const records: JsonlSpanRecord[] = [];
  for (const file of files) {
    const text = await fs.readFile(path.join(traceDir, file), 'utf8');
    for (const line of text.split('\n')) {
      if (line.trim().length > 0) records.push(JSON.parse(line) as JsonlSpanRecord);
    }
  }
  return records;
}

describe('Wave 1.1 cross-process trace chain', () => {
  const tempDirs: string[] = [];
  const handles: TelemetryHandle[] = [];

  afterEach(async () => {
    for (const handle of handles.splice(0)) {
      await handle.shutdown().catch(() => undefined);
    }
    for (const dir of tempDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('keeps one trace_id across client -> gateway -> brain and links the async mcp-host root back', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-trace-chain-'));
    tempDirs.push(root);
    const traceDir = path.join(root, 'traces');
    const clock = createFixedClock('2026-12-03T00:00:00.000Z');

    const gatewayTelemetry = initTelemetry({
      serviceName: 'neeko-gateway',
      traceDir,
      registerGlobal: false,
    });
    const brainTelemetry = initTelemetry({
      serviceName: 'neeko-brain',
      traceDir,
      registerGlobal: false,
    });
    const mcpHostTelemetry = initTelemetry({
      serviceName: 'neeko-mcp-host',
      traceDir,
      registerGlobal: false,
    });
    handles.push(gatewayTelemetry, brainTelemetry, mcpHostTelemetry);

    const receiver = await startInboxReceiver();
    try {
      const transport = new HttpBrainTransport({
        brainBaseUrl: receiver.url,
        internalToken: 'test-token',
        tracer: gatewayTelemetry.tracer,
      });

      const clientTraceparent = generateTraceparent();
      const clientParsed = parseTraceparent(clientTraceparent)!;
      const clientEvent: InboxEvent = {
        id: 'evt_client_turn',
        source: 'user_im',
        idempotencyKey: 'idem_client_turn',
        timestamp: '2026-12-03T00:00:00.000Z',
        trustLevel: 'trusted',
        payload: { text: '今晚几点睡？' },
        traceparent: clientTraceparent,
      };

      // Hop 1: Gateway creates a SERVER span under the client traceparent and
      // forwards its own child traceparent into the Brain inbox.
      await transport.enqueueEvent(clientEvent);
      expect(receiver.received).toHaveLength(1);
      const forwarded = receiver.received[0]!;
      const forwardedParsed = parseTraceparent(forwarded.traceparent)!;
      expect(forwardedParsed.traceId).toBe(clientParsed.traceId);
      expect(forwardedParsed.spanId).not.toBe(clientParsed.spanId);

      // Hop 2: the real Brain consumes the persisted traceparent in a child span.
      const memoryStore = new FileMemoryStore({
        rootDir: path.join(root, 'memory'),
        clock,
      });
      const brainStore = new SqliteBrainStore({
        dbPath: path.join(root, 'brain.sqlite'),
        clock,
      });
      const brain = new AlwaysOnBrain({
        brainStore,
        memoryStore,
        clock,
        workerId: 'trace-chain-test',
        tracer: brainTelemetry.tracer,
      });
      await brain.start();
      brainStore.enqueueEvent(forwarded);
      await brain.flush();
      await brain.stop();
      brainStore.close();

      await gatewayTelemetry.forceFlush();
      await brainTelemetry.forceFlush();
      const records = await readRecords(traceDir);

      const gatewaySpan = records.find(
        (record) => record.service === 'neeko-gateway' && record.name === 'neeko.im.turn',
      );
      const brainSpan = records.find(
        (record) => record.service === 'neeko-brain' && record.name === 'neeko.im.turn',
      );
      expect(gatewaySpan).toBeDefined();
      expect(brainSpan).toBeDefined();
      expect(gatewaySpan!.trace_id).toBe(clientParsed.traceId);
      expect(gatewaySpan!.parent_span_id).toBe(clientParsed.spanId);
      expect(brainSpan!.trace_id).toBe(clientParsed.traceId);
      expect(brainSpan!.parent_span_id).toBe(gatewaySpan!.span_id);

      // Hop 3: mcp-host runs the remote task on a fresh trace but keeps a Span
      // Link back to the Brain span (async queue handoff, not a child span).
      const brainTurnTraceparent = `00-${brainSpan!.trace_id}-${brainSpan!.span_id}-01`;
      const jobManager = new JobManager({
        hostId: 'neeko-pc',
        runner: new MockCodingRunner(async (ctx) => {
          await ctx.emitProgress('mock runner: working');
          return { summary: 'trace chain completed', artifactRefs: [] };
        }),
        stateDir: path.join(root, 'mcp-state'),
        workspaceDir: path.join(root, 'mcp-workspace'),
        tracer: mcpHostTelemetry.tracer,
      });
      const accepted = jobManager.submit({
        requestId: 'req_trace_chain',
        toolName: 'coding.run_task',
        domain: 'general',
        arguments: { prompt: 'noop' },
        traceparent: brainTurnTraceparent,
      });

      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        if (jobManager.getStatus(accepted.jobId)?.status === 'completed') break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(jobManager.getStatus(accepted.jobId)?.status).toBe('completed');
      await mcpHostTelemetry.forceFlush();

      const mcpSpan = (await readRecords(traceDir)).find(
        (record) => record.service === 'neeko-mcp-host' && record.name === 'neeko.mcp.execute',
      );
      expect(mcpSpan).toBeDefined();
      expect(mcpSpan!.trace_id).not.toBe(clientParsed.traceId);
      expect(mcpSpan!.links).toHaveLength(1);
      expect(mcpSpan!.links[0]!.trace_id).toBe(clientParsed.traceId);
      expect(mcpSpan!.links[0]!.span_id).toBe(brainSpan!.span_id);
      expect(mcpSpan!.links[0]!.attributes?.['neeko.remote_task_id']).toBe(accepted.jobId);
    } finally {
      await receiver.close();
    }
  });
});
