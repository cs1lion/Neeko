import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  BrainEventPushBatchSchema,
  ClientToServerMessageSchema,
  EmotionMomentTypeSchema,
  InboxEventSourceSchema,
  PROTOCOL_VERSION,
  SimulateEventRequestSchema,
  type BrainDeltaEvent,
  type InboxEvent,
  type InboxEventSource,
  type ServerToClientMessage,
} from '@neeko/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import type { BrainTransport } from './brain-transport.js';
import {
  InvalidJsonBodyError,
  PayloadTooLargeError,
  readJsonBody,
  sendJson,
  verifyInternalToken,
} from './http-utils.js';

export interface GatewayServerOptions {
  readonly brainTransport: BrainTransport;
  readonly internalToken: string;
  readonly host?: string;
  readonly port?: number;
  readonly heartbeatIntervalMs?: number;
}

const ALLOWED_WEBHOOK_SOURCES: ReadonlySet<InboxEventSource> = new Set([
  'github',
  'email',
  'website',
]);

const DebugEmotionSchema = z.object({
  action: z.enum(['trigger_moment', 'fast_forward_decay', 'reset']),
  momentType: EmotionMomentTypeSchema.optional(),
});

interface TrackedSocket {
  readonly ws: WebSocket;
  missedPongs: number;
}

export class GatewayServer {
  public readonly serverEpoch: string;
  private readonly brainTransport: BrainTransport;
  private readonly internalToken: string;
  private readonly host: string;
  private readonly port: number;
  private readonly heartbeatIntervalMs: number;

  private seq = 0;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly clients = new Set<TrackedSocket>();

  constructor(options: GatewayServerOptions) {
    this.serverEpoch = crypto.randomUUID();
    this.brainTransport = options.brainTransport;
    this.internalToken = options.internalToken;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 4100;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25_000;
  }

  private nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  public async start(): Promise<{ host: string; port: number; url: string; wsUrl: string }> {
    if (this.httpServer) {
      const addr = this.httpServer.address() as AddressInfo;
      return {
        host: this.host,
        port: addr.port,
        url: `http://${this.host}:${addr.port}`,
        wsUrl: `ws://${this.host}:${addr.port}`,
      };
    }

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.httpServer = server;

    const wss = new WebSocketServer({ noServer: true, maxPayload: 1_048_576 });
    this.wss = wss;

    server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    });

    wss.on('connection', (ws) => {
      this.handleWsConnection(ws);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (client.missedPongs >= 2) {
          client.ws.terminate();
          this.clients.delete(client);
          continue;
        }
        client.missedPongs += 1;
        if (client.ws.readyState === client.ws.OPEN) {
          client.ws.ping();
        }
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();

    const addr = server.address() as AddressInfo;
    return {
      host: this.host,
      port: addr.port,
      url: `http://${this.host}:${addr.port}`,
      wsUrl: `ws://${this.host}:${addr.port}`,
    };
  }

  public async stop(): Promise<void> {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const client of this.clients) {
      client.ws.terminate();
    }
    this.clients.clear();

    if (this.wss) {
      const w = this.wss;
      this.wss = null;
      for (const client of w.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => {
        w.close(() => resolve());
      });
    }

    if (this.httpServer) {
      const srv = this.httpServer;
      this.httpServer = null;
      srv.closeIdleConnections?.();
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        srv.close(() => resolve());
      });
    }
  }

  private handleWsConnection(ws: WebSocket): void {
    const tracked: TrackedSocket = { ws, missedPongs: 0 };
    this.clients.add(tracked);

    ws.on('pong', () => {
      tracked.missedPongs = 0;
    });

    ws.on('close', () => {
      this.clients.delete(tracked);
    });

    ws.on('error', () => {
      this.clients.delete(tracked);
    });

    ws.on('message', (rawData) => {
      void this.handleWsMessage(ws, rawData.toString());
    });

    void this.sendAuthoritativeSnapshot(ws);
  }

  private async sendAuthoritativeSnapshot(ws: WebSocket): Promise<void> {
    try {
      // Gateway always passes through directly to Brain without maintaining a stale snapshot cache
      const snapshot = await this.brainTransport.getSnapshot();
      if (ws.readyState !== ws.OPEN) return;

      const msg: ServerToClientMessage = {
        type: 'session.snapshot',
        protocolVersion: PROTOCOL_VERSION,
        serverEpoch: this.serverEpoch,
        seq: this.seq,
        timestamp: new Date().toISOString(),
        snapshot,
      };
      ws.send(JSON.stringify(msg));
    } catch {
      // If Brain is unreachable during connect, close with retryable code so client reconnects cleanly
      if (ws.readyState === ws.OPEN) {
        ws.close(1013, 'Brain temporarily unavailable');
      }
    }
  }

  private async handleWsMessage(ws: WebSocket, rawText: string): Promise<void> {
    try {
      const parsed = ClientToServerMessageSchema.parse(JSON.parse(rawText));
      const nowIso = new Date().toISOString();

      switch (parsed.type) {
        case 'ping': {
          const pong: ServerToClientMessage = {
            type: 'pong',
            protocolVersion: PROTOCOL_VERSION,
            serverEpoch: this.serverEpoch,
            seq: this.seq,
            timestamp: nowIso,
            clientTimeMs: parsed.clientTimeMs,
          };
          if (ws.readyState === ws.OPEN) {
            ws.send(JSON.stringify(pong));
          }
          break;
        }
        case 'snapshot.request': {
          await this.sendAuthoritativeSnapshot(ws);
          break;
        }
        case 'approval.decide': {
          const event: InboxEvent = {
            id: `evt_appr_${crypto.randomUUID()}`,
            source: 'approval_decision',
            idempotencyKey: `appr_decide:${parsed.approvalId}:${parsed.clientRequestId}`,
            timestamp: nowIso,
            trustLevel: 'trusted',
            // Strictly forward only approvalId, decision, and clientRequestId (never client action args)
            payload: {
              approvalId: parsed.approvalId,
              decision: parsed.decision,
              clientRequestId: parsed.clientRequestId,
            },
          };
          await this.brainTransport.enqueueEvent(event);
          break;
        }
        case 'call.response': {
          const event: InboxEvent = {
            id: `evt_call_${crypto.randomUUID()}`,
            source: 'call_response',
            idempotencyKey: `call_resp:${parsed.callId}:${parsed.outcome}`,
            timestamp: nowIso,
            trustLevel: 'trusted',
            payload: {
              callId: parsed.callId,
              outcome: parsed.outcome,
            },
          };
          await this.brainTransport.enqueueEvent(event);
          break;
        }
      }
    } catch {
      // Ignore malformed client WS messages cleanly without crashing socket loop
    }
  }

  private broadcastDeltaEvents(events: readonly BrainDeltaEvent[]): void {
    for (const delta of events) {
      const msg = this.mapDeltaToServerMessage(delta);
      const serialized = JSON.stringify(msg);
      for (const client of this.clients) {
        if (client.ws.readyState === client.ws.OPEN) {
          client.ws.send(serialized);
        }
      }
    }
  }

  private mapDeltaToServerMessage(delta: BrainDeltaEvent): ServerToClientMessage {
    const base = {
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: this.serverEpoch,
      seq: this.nextSeq(),
      timestamp: delta.timestamp,
    };

    switch (delta.kind) {
      case 'emotion.updated':
        return { ...base, type: 'emotion.updated', emotionState: delta.emotionState };
      case 'avatar.command':
        return { ...base, type: 'avatar.command', avatarCommand: delta.avatarCommand };
      case 'ambient.updated':
        return { ...base, type: 'ambient.updated', ambientState: delta.ambientState };
      case 'outbox.message':
        return { ...base, type: 'outbox.message', message: delta.message };
      case 'approval.updated':
        return { ...base, type: 'approval.updated', approval: delta.approval };
      case 'call.invited':
        return { ...base, type: 'call.invited', invite: delta.invite };
      case 'call.resolved':
        return { ...base, type: 'call.resolved', callId: delta.callId, outcome: delta.outcome };
      case 'memory.updated':
        return { ...base, type: 'memory.updated', memorySummary: delta.memorySummary };
    }
  }

  private async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const method = req.method ?? 'GET';

      if (method === 'POST' && url.pathname === '/internal/brain-events') {
        if (!verifyInternalToken(req.headers['x-neeko-internal-token'], this.internalToken)) {
          sendJson(res, 401, { error: 'Unauthorized internal request' });
          return;
        }
        const body = await readJsonBody(req);
        const batch = BrainEventPushBatchSchema.parse(body);
        this.broadcastDeltaEvents(batch.events);
        sendJson(res, 200, { ok: true, count: batch.events.length });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/health') {
        const brainOk = await this.brainTransport.healthCheck();
        sendJson(res, 200, {
          ok: true,
          service: 'neeko-gateway',
          serverEpoch: this.serverEpoch,
          brainReachable: brainOk,
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/snapshot') {
        const snapshot = await this.brainTransport.getSnapshot();
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'POST' && url.pathname === '/api/events/simulate') {
        const body = await readJsonBody(req);
        const simReq = SimulateEventRequestSchema.parse(body);
        const result = await this.brainTransport.simulate(simReq);
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (method === 'POST' && url.pathname.startsWith('/api/webhooks/')) {
        const rawSource = url.pathname.slice('/api/webhooks/'.length);
        const source = InboxEventSourceSchema.parse(rawSource);
        if (!ALLOWED_WEBHOOK_SOURCES.has(source)) {
          sendJson(res, 403, { error: `Webhook source "${source}" is not allowed` });
          return;
        }
        const rawBody = await readJsonBody(req);
        if (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody)) {
          sendJson(res, 400, { error: 'Webhook payload must be a JSON object' });
          return;
        }
        const body = rawBody as Record<string, unknown>;
        const nowIso = new Date().toISOString();
        const event: InboxEvent = {
          id: `evt_wh_${crypto.randomUUID()}`,
          source,
          idempotencyKey:
            typeof body.idempotencyKey === 'string' && body.idempotencyKey.length > 0
              ? body.idempotencyKey
              : `wh:${source}:${crypto.randomUUID()}`,
          timestamp: nowIso,
          trustLevel: 'untrusted',
          payload: body,
        };
        const result = await this.brainTransport.enqueueEvent(event);
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/debug/emotion') {
        const body = await readJsonBody(req);
        const parsed = DebugEmotionSchema.parse(body);
        const result = await this.brainTransport.debugEmotion(parsed);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && url.pathname === '/api/debug/dreaming') {
        await readJsonBody(req);
        const result = await this.brainTransport.debugDreaming();
        sendJson(res, 202, result);
        return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof InvalidJsonBodyError || err instanceof z.ZodError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      sendJson(res, 502, {
        error: err instanceof Error ? err.message : 'Bad Gateway',
      });
    }
  }
}
