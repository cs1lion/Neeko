import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { AddressInfo } from 'node:net';
import { trace } from '@opentelemetry/api';
import {
  BrainCooldownError,
  BrainEventPushBatchSchema,
  ClientToServerMessageSchema,
  EmotionMomentTypeSchema,
  InboxEventSchema,
  InboxEventSourceSchema,
  OwnerLoginRequestSchema,
  PROTOCOL_VERSION,
  RemoteTaskEventSchema,
  SetLlmModelRequestSchema,
  SimulateEventRequestSchema,
  type BrainDeltaEvent,
  type InboxEvent,
  type InboxEventSource,
  type ServerToClientMessage,
} from '@neeko/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { BrainHttpError, type BrainTransport } from './brain-transport.js';
import { mapBrainDeltaToServerMessage } from './brain-event-mapping.js';
import { EmailProxyService, EmailRateLimitError } from './email-proxy.js';
import {
  InvalidJsonBodyError,
  PayloadTooLargeError,
  readJsonBody,
  readRawAndJsonBody,
  sendJson,
  verifyInternalAuthorization,
  verifyInternalToken,
} from './http-utils.js';
import type { CronPatrolRequest, CronPatrolResult } from './cron-patrol.js';
import { OwnerAuthManager } from './owner-auth.js';
import { tryHandleSelfAwarenessRoute } from './self-awareness-proxy.js';
import { tryServeStaticAsset } from './static-assets.js';
import { VoiceWsServer, type VoiceWsSessionFactory } from './voice/voice-ws-server.js';
import { verifyEmailWebhookSecret, verifyGitHubSignature256, verifyMcpHostSignature } from './webhook-verify.js';

export interface GatewayServerOptions {
  readonly brainTransport: BrainTransport;
  readonly internalToken: string;
  readonly host?: string;
  readonly port?: number;
  readonly heartbeatIntervalMs?: number;
  /**
   * Optional idle timeout (ms) for `/ws` sockets with no real business activity.
   * Protocol `ping`/`pong` frames never refresh this timer (InstaBox 30-min sleep safe).
   * Set to `0` or omit to disable.
   */
  readonly wsIdleTimeoutMs?: number;
  readonly ownerAuth?: OwnerAuthManager;
  readonly clientDistDir?: string;
  readonly emailProxy?: EmailProxyService;
  readonly githubWebhookSecret?: string;
  readonly emailWebhookSecret?: string;
  /** Shared HMAC secret for `POST /api/webhooks/mcp_host` (Phase 3 #37). Legacy-only fallback: verified when no per-host map is configured, or when `mcpCallbackLegacyFallback` is explicitly opted in. Unset (along with empty per-host map) = route disabled (503). */
  readonly mcpCallbackSecret?: string;
  /** Per-host HMAC secrets (`hostId -> secret`) parsed from `NEEKO_MCP_CALLBACK_SECRETS_JSON` (Slice M-1). Strict binding: when a hostId is present here, ONLY its per-host secret may pass (never falls back to `mcpCallbackSecret`). */
  readonly mcpCallbackSecretsByHost?: ReadonlyMap<string, string>;
  /**
   * Opt-in legacy compatibility for per-host deployments: allow the legacy
   * shared `mcpCallbackSecret` to verify callbacks whose hostId is NOT in the
   * per-host map. Defaults to `false` — when the per-host map is configured,
   * unknown/missing hostIds fail closed with 401 instead of silently falling
   * back to the shared secret (AUD-26 sub-item 3).
   */
  readonly mcpCallbackLegacyFallback?: boolean;
  readonly mcpCallbackMaxSkewMs?: number;
  readonly voiceHandler?: VoiceWsSessionFactory;
  readonly voiceHeartbeatIntervalMs?: number;
  readonly onBrainDeltaEvents?: (events: readonly BrainDeltaEvent[]) => void | Promise<void>;
  readonly onCronPatrol?: (
    request: CronPatrolRequest,
  ) => CronPatrolResult | Promise<CronPatrolResult>;
  readonly onExtraRoute?: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ) => Promise<boolean>;
}

const ALLOWED_WEBHOOK_SOURCES: ReadonlySet<InboxEventSource> = new Set([
  'github',
  'email',
  'mcp_host',
]);

/**
 * Parse `NEEKO_MCP_CALLBACK_SECRETS_JSON` (`{"host-a":"secret-a",...}`) into a
 * strict `Map<hostId, secret>`. Fails closed on invalid JSON, non-object roots,
 * empty hostIds, or empty/whitespace secrets without echoing secret values.
 */
/**
 * AUD-26b: bound and sanitize untrusted callback `hostId` values before writing
 * them to logs. Keeps a short printable prefix, escapes control/non-ASCII bytes,
 * and appends the true length when truncated so log injection cannot forge lines.
 */
export function formatHostIdForLog(hostId: string | undefined): string {
  if (hostId === undefined || hostId.length === 0) return 'missing';
  const sample = hostId.slice(0, 64);
  const escaped = sample.replace(/[^\x20-\x7e]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return `\\x${code.toString(16).padStart(2, '0')}`;
  });
  return hostId.length > 64 ? `${escaped}…(len=${hostId.length})` : escaped;
}

export function parseMcpCallbackSecretsByHost(
  raw: string | undefined,
): Map<string, string> {
  const result = new Map<string, string>();
  const trimmed = raw?.trim() ?? '';
  if (trimmed.length === 0) {
    return result;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Invalid NEEKO_MCP_CALLBACK_SECRETS_JSON: must be a valid JSON object');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      'Invalid NEEKO_MCP_CALLBACK_SECRETS_JSON: root value must be a JSON object mapping hostId -> secret',
    );
  }
  for (const [rawHostId, rawSecret] of Object.entries(parsed as Record<string, unknown>)) {
    const hostId = rawHostId.trim();
    if (hostId.length === 0) {
      throw new Error('Invalid NEEKO_MCP_CALLBACK_SECRETS_JSON: hostId key must be non-empty');
    }
    if (typeof rawSecret !== 'string' || rawSecret.trim().length === 0) {
      throw new Error(
        `Invalid NEEKO_MCP_CALLBACK_SECRETS_JSON: secret for host "${hostId}" must be a non-empty string`,
      );
    }
    result.set(hostId, rawSecret.trim());
  }
  return result;
}

const DebugEmotionSchema = z.object({
  action: z.enum(['trigger_moment', 'fast_forward_decay', 'reset']),
  momentType: EmotionMomentTypeSchema.optional(),
});

const CronPatrolRequestSchema = z
  .object({
    force: z.boolean().optional(),
  })
  .strict();

interface TrackedSocket {
  readonly ws: WebSocket;
  missedPongs: number;
  lastBusinessActivityMs: number;
  lastPingSentMs: number;
  snapshotInFlight: boolean;
  snapshotPending: boolean;
  readonly bufferedDeltas: Array<{ readonly seq: number; readonly serialized: string }>;
}

const MAX_SNAPSHOT_BUFFERED_DELTAS = 256;

export class GatewayServer {
  public readonly serverEpoch: string;
  private readonly brainTransport: BrainTransport;
  private readonly internalToken: string;
  private readonly host: string;
  private readonly port: number;
  private readonly heartbeatIntervalMs: number;
  private readonly wsIdleTimeoutMs: number;
  private readonly ownerAuth: OwnerAuthManager;
  private readonly clientDistDir?: string;
  private readonly emailProxy?: EmailProxyService;
  private readonly githubWebhookSecret?: string;
  private readonly emailWebhookSecret?: string;
  private readonly mcpCallbackSecret?: string;
  private readonly mcpCallbackSecretsByHost: ReadonlyMap<string, string>;
  private readonly mcpCallbackLegacyFallback: boolean;
  private readonly mcpCallbackMaxSkewMs: number;
  private readonly onBrainDeltaEvents?: (
    events: readonly BrainDeltaEvent[],
  ) => void | Promise<void>;
  private readonly onCronPatrol?: (
    request: CronPatrolRequest,
  ) => CronPatrolResult | Promise<CronPatrolResult>;
  private readonly onExtraRoute?: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ) => Promise<boolean>;

  private seq = 0;
  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private voiceWss: WebSocketServer | null = null;
  private readonly voiceServer: VoiceWsServer;
  private readonly voiceEnabled: boolean;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private readonly clients = new Set<TrackedSocket>();

  constructor(options: GatewayServerOptions) {
    this.serverEpoch = crypto.randomUUID();
    this.brainTransport = options.brainTransport;
    this.internalToken = options.internalToken;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 4100;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25_000;
    this.wsIdleTimeoutMs =
      options.wsIdleTimeoutMs !== undefined && Number.isFinite(options.wsIdleTimeoutMs)
        ? Math.max(0, Math.floor(options.wsIdleTimeoutMs))
        : 0;
    this.ownerAuth = options.ownerAuth ?? new OwnerAuthManager({ nodeEnv: 'development' });
    this.clientDistDir = options.clientDistDir;
    this.emailProxy = options.emailProxy;
    this.githubWebhookSecret = options.githubWebhookSecret;
    this.emailWebhookSecret = options.emailWebhookSecret;
    this.mcpCallbackSecret = options.mcpCallbackSecret;
    this.mcpCallbackSecretsByHost = options.mcpCallbackSecretsByHost
      ? new Map(options.mcpCallbackSecretsByHost)
      : new Map();
    this.mcpCallbackLegacyFallback = options.mcpCallbackLegacyFallback === true;
    this.mcpCallbackMaxSkewMs = options.mcpCallbackMaxSkewMs ?? 300_000;
    this.onBrainDeltaEvents = options.onBrainDeltaEvents;
    this.onCronPatrol = options.onCronPatrol;
    this.onExtraRoute = options.onExtraRoute;
    this.voiceEnabled = Boolean(options.voiceHandler);
    this.voiceServer = new VoiceWsServer({
      sessionFactory: options.voiceHandler,
      heartbeatIntervalMs: options.voiceHeartbeatIntervalMs,
      onDiagnosticError: (msg) => {
        console.warn(`[gateway/voice] ${msg}`);
      },
    });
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
    const voiceWss = new WebSocketServer({ noServer: true, maxPayload: 262_144 });
    this.voiceWss = voiceWss;

    server.on('upgrade', (request, socket, head) => {
      try {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (url.pathname !== '/ws' && url.pathname !== '/ws/voice') {
          socket.destroy();
          return;
        }
        if (!this.ownerAuth.isRequestAuthenticated(request)) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        // Block cross-site WebSocket hijacking: browsers attach the owner cookie to
        // cross-origin upgrade requests, so a present-but-mismatched Origin is fatal.
        const originHeader =
          typeof request.headers.origin === 'string' ? request.headers.origin : '';
        if (originHeader && !this.ownerAuth.isOriginAllowed(request)) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
        const targetWss = url.pathname === '/ws/voice' ? voiceWss : wss;
        targetWss.handleUpgrade(request, socket, head, (ws) => {
          targetWss.emit('connection', ws, request);
        });
      } catch {
        socket.destroy();
      }
    });

    wss.on('connection', (ws) => {
      this.handleWsConnection(ws);
    });

    voiceWss.on('connection', (ws) => {
      if (!this.voiceEnabled) {
        try {
          ws.send(
            JSON.stringify({
              type: 'voice.error',
              code: 'VOICE_DISABLED',
              message: '实时语音通道未启用',
              recoverable: false,
            }),
          );
          ws.close(1008, 'Voice disabled');
        } catch {
          ws.terminate();
        }
        return;
      }
      this.voiceServer.handleConnection(ws);
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });

    const addr = server.address() as AddressInfo;
    return {
      host: this.host,
      port: addr.port,
      url: `http://${this.host}:${addr.port}`,
      wsUrl: `ws://${this.host}:${addr.port}`,
    };
  }

  private ensureHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null || this.clients.size === 0) return;
    const tickIntervalMs =
      this.wsIdleTimeoutMs > 0
        ? Math.min(this.heartbeatIntervalMs, Math.max(25, Math.floor(this.wsIdleTimeoutMs / 2)))
        : this.heartbeatIntervalMs;
    this.heartbeatTimer = setInterval(() => {
      const nowMs = Date.now();
      for (const client of this.clients) {
        if (
          this.wsIdleTimeoutMs > 0 &&
          nowMs - client.lastBusinessActivityMs >= this.wsIdleTimeoutMs
        ) {
          this.clients.delete(client);
          if (
            client.ws.readyState === client.ws.OPEN ||
            client.ws.readyState === client.ws.CONNECTING
          ) {
            try {
              client.ws.close(1000, 'Idle timeout');
            } catch {
              client.ws.terminate();
            }
          }
          continue;
        }
        if (client.lastPingSentMs > 0 && nowMs - client.lastPingSentMs < this.heartbeatIntervalMs) {
          continue;
        }
        if (client.missedPongs >= 2) {
          client.ws.terminate();
          this.clients.delete(client);
          continue;
        }
        client.missedPongs += 1;
        client.lastPingSentMs = nowMs;
        if (client.ws.readyState === client.ws.OPEN) {
          client.ws.ping();
        }
      }
      if (this.clients.size === 0) {
        this.stopHeartbeatTimer();
      }
    }, tickIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeatTimer(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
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
    this.voiceServer.stop();

    if (this.voiceWss) {
      const vw = this.voiceWss;
      this.voiceWss = null;
      for (const client of vw.clients) {
        client.terminate();
      }
      await new Promise<void>((resolve) => {
        vw.close(() => resolve());
      });
    }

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
    const nowMs = Date.now();
    const tracked: TrackedSocket = {
      ws,
      missedPongs: 0,
      lastBusinessActivityMs: nowMs,
      lastPingSentMs: 0,
      snapshotInFlight: false,
      snapshotPending: false,
      bufferedDeltas: [],
    };
    this.clients.add(tracked);
    this.ensureHeartbeatTimer();

    const removeClient = () => {
      this.clients.delete(tracked);
      tracked.bufferedDeltas.length = 0;
      tracked.snapshotPending = false;
      if (this.clients.size === 0) {
        this.stopHeartbeatTimer();
      }
    };

    ws.on('pong', () => {
      tracked.missedPongs = 0;
    });

    ws.on('close', removeClient);

    ws.on('error', removeClient);

    ws.on('message', (rawData) => {
      void this.handleWsMessage(tracked, rawData.toString());
    });

    void this.sendAuthoritativeSnapshot(tracked);
  }

  private async sendAuthoritativeSnapshot(tracked: TrackedSocket): Promise<void> {
    if (tracked.snapshotInFlight) {
      tracked.snapshotPending = true;
      return;
    }
    const ws = tracked.ws;
    tracked.snapshotInFlight = true;
    try {
      do {
        tracked.snapshotPending = false;
        // Anchor seq BEFORE awaiting Brain snapshot, and buffer concurrent deltas
        // so they replay strictly AFTER the snapshot instead of being clobbered.
        const baseSeq = this.seq;
        tracked.bufferedDeltas.length = 0;

        const snapshot = await this.brainTransport.getSnapshot();
        if (ws.readyState !== ws.OPEN) return;

        const msg: ServerToClientMessage = {
          type: 'session.snapshot',
          protocolVersion: PROTOCOL_VERSION,
          serverEpoch: this.serverEpoch,
          seq: baseSeq,
          timestamp: new Date().toISOString(),
          snapshot,
        };
        ws.send(JSON.stringify(msg));

        if (tracked.snapshotPending) {
          // Overflow or newer snapshot requested while in flight: discard the
          // potentially truncated delta buffer and immediately resync.
          tracked.bufferedDeltas.length = 0;
        } else if (tracked.bufferedDeltas.length > 0) {
          const pending = tracked.bufferedDeltas.splice(0, tracked.bufferedDeltas.length);
          for (const item of pending) {
            if (ws.readyState !== ws.OPEN) return;
            if (item.seq > baseSeq) {
              ws.send(item.serialized);
            }
          }
        }
      } while (tracked.snapshotPending && ws.readyState === ws.OPEN);
    } catch {
      // If Brain is unreachable during connect, close with retryable code so client reconnects cleanly
      if (ws.readyState === ws.OPEN) {
        ws.close(1013, 'Brain temporarily unavailable');
      }
    } finally {
      tracked.snapshotInFlight = false;
      tracked.bufferedDeltas.length = 0;
    }
  }

  private async handleWsMessage(tracked: TrackedSocket, rawText: string): Promise<void> {
    const ws = tracked.ws;
    try {
      const parsed = ClientToServerMessageSchema.parse(JSON.parse(rawText));
      const nowIso = new Date().toISOString();
      if (parsed.type !== 'ping') {
        tracked.lastBusinessActivityMs = Date.now();
      }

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
          await this.sendAuthoritativeSnapshot(tracked);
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
            ...(parsed.traceparent ? { traceparent: parsed.traceparent } : {}),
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
              ...(parsed.voiceTakeover !== undefined
                ? { voiceTakeover: parsed.voiceTakeover }
                : {}),
            },
            ...(parsed.traceparent ? { traceparent: parsed.traceparent } : {}),
          };
          await this.brainTransport.enqueueEvent(event);
          break;
        }
        case 'room.interaction': {
          const event: InboxEvent = {
            id: `evt_room_${crypto.randomUUID()}`,
            source: 'room_interaction',
            idempotencyKey: `room:${parsed.interaction.clientEventId}`,
            timestamp: nowIso,
            trustLevel: 'trusted',
            payload: parsed.interaction,
            ...(parsed.traceparent ? { traceparent: parsed.traceparent } : {}),
          };
          await this.brainTransport.enqueueEvent(event);
          break;
        }
        case 'room.chat': {
          const event: InboxEvent = {
            id: `evt_rchat_${crypto.randomUUID()}`,
            source: 'user_im',
            idempotencyKey: `room_chat:${parsed.clientMessageId}`,
            timestamp: nowIso,
            trustLevel: 'trusted',
            payload: {
              text: parsed.text,
              channelId: 'web_room',
              roomOnly: true,
              clientMessageId: parsed.clientMessageId,
            },
            ...(parsed.traceparent ? { traceparent: parsed.traceparent } : {}),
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
    const nowMs = Date.now();
    for (const delta of events) {
      const msg = this.mapDeltaToServerMessage(delta);
      if (!msg) continue;
      const serialized = JSON.stringify(msg);
      for (const client of this.clients) {
        if (client.ws.readyState !== client.ws.OPEN) continue;
        client.lastBusinessActivityMs = nowMs;
        if (client.snapshotInFlight) {
          if (client.bufferedDeltas.length < MAX_SNAPSHOT_BUFFERED_DELTAS) {
            client.bufferedDeltas.push({ seq: msg.seq, serialized });
          } else {
            client.snapshotPending = true;
          }
        } else {
          client.ws.send(serialized);
        }
      }
      // Fan the converged projection event out to the active /ws/voice socket as
      // well (kept physically separate from /ws; never merges sockets).
      if (msg.type === 'session.projected') {
        this.voiceServer.sendToActive({
          type: 'voice.session_projected',
          projection: msg.projection,
        });
      }
    }
  }

  private mapDeltaToServerMessage(delta: BrainDeltaEvent): ServerToClientMessage | null {
    return mapBrainDeltaToServerMessage(delta, {
      protocolVersion: PROTOCOL_VERSION,
      serverEpoch: this.serverEpoch,
      seq: this.nextSeq(),
    });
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
        if (this.onBrainDeltaEvents) {
          try {
            await this.onBrainDeltaEvents(batch.events);
          } catch {
            // Listener failures should not break brain event ingestion
          }
        }
        sendJson(res, 200, { ok: true, count: batch.events.length });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/cron-patrol') {
        if (!verifyInternalAuthorization(req.headers, this.internalToken)) {
          sendJson(res, 401, { error: 'Unauthorized internal request' });
          return;
        }
        if (!this.onCronPatrol) {
          sendJson(res, 503, { error: 'Cron patrol is not configured' });
          return;
        }
        const body = await readJsonBody(req);
        const parsed = CronPatrolRequestSchema.parse(body);
        const result = await this.onCronPatrol(parsed);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && url.pathname.startsWith('/internal/proxy/email/')) {
        if (!verifyInternalToken(req.headers['x-neeko-internal-token'], this.internalToken)) {
          sendJson(res, 401, { error: 'Unauthorized internal request' });
          return;
        }
        if (!this.emailProxy) {
          sendJson(res, 503, { error: 'Email proxy is not configured' });
          return;
        }
        const body = await readJsonBody(req);
        const op = url.pathname.slice('/internal/proxy/email/'.length);
        if (op === 'list') {
          const result = await this.emailProxy.list(body);
          sendJson(res, 200, result);
          return;
        }
        if (op === 'read') {
          const result = await this.emailProxy.read(body);
          sendJson(res, 200, result);
          return;
        }
        if (op === 'send') {
          const result = await this.emailProxy.send(body);
          sendJson(res, 200, result);
          return;
        }
        sendJson(res, 404, { error: 'Unknown email proxy operation' });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/auth/me') {
        sendJson(res, 200, {
          ...this.ownerAuth.getAuthStatus(req),
          voiceEnabled: this.voiceEnabled,
        });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const parsed = OwnerLoginRequestSchema.parse(body);
        const clientIp = this.ownerAuth.resolveClientKey(req);
        const verification = this.ownerAuth.verifyLoginToken(clientIp, parsed.token);
        if (verification.rateLimited) {
          sendJson(res, 429, { error: 'Too many login attempts; please retry later' });
          return;
        }
        if (!verification.ok) {
          sendJson(res, 401, { error: 'Invalid owner access token' });
          return;
        }
        res.setHeader('set-cookie', this.ownerAuth.issueSessionCookie(req));
        sendJson(res, 200, {
          ok: true,
          authenticated: true,
          authRequired: this.ownerAuth.authRequired,
          debugRoutesEnabled: this.ownerAuth.debugRoutesEnabled,
        });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/auth/logout') {
        if (!this.ownerAuth.isRequestAuthenticated(req)) {
          sendJson(res, 401, { error: 'Authentication required' });
          return;
        }
        if (!this.ownerAuth.verifyCsrfForCookieWrite(req)) {
          sendJson(res, 403, { error: 'CSRF validation failed' });
          return;
        }
        res.setHeader('set-cookie', this.ownerAuth.clearSessionCookie(req));
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === 'GET' && url.pathname === '/api/health') {
        if (!this.ownerAuth.isRequestAuthenticated(req)) {
          sendJson(res, 200, { ok: true });
          return;
        }
        const brainOk = await this.brainTransport.healthCheck();
        sendJson(res, 200, {
          ok: true,
          service: 'neeko-gateway',
          serverEpoch: this.serverEpoch,
          brainReachable: brainOk,
        });
        return;
      }

      if (method === 'POST' && url.pathname.startsWith('/api/webhooks/')) {
        const rawSource = url.pathname.slice('/api/webhooks/'.length);
        const source = InboxEventSourceSchema.parse(rawSource);
        if (!ALLOWED_WEBHOOK_SOURCES.has(source)) {
          sendJson(res, 403, { error: `Webhook source "${source}" is not allowed` });
          return;
        }

        // mcp_host callbacks (Phase 3 #37 + Slice M-1 per-host HMAC):
        // strictly fail-closed — disabled (503) when neither per-host secrets
        // nor the legacy shared secret is configured. When a hostId has a
        // per-host secret in `mcpCallbackSecretsByHost`, ONLY that secret may
        // verify it (never falls back to the shared secret).
        if (source === 'mcp_host') {
          if (!this.hasConfiguredMcpCallbackSecret()) {
            sendJson(res, 503, { error: 'MCP callback secret not configured' });
            return;
          }
          const { rawBuffer, json } = await readRawAndJsonBody(req);

          const rawHeaderHostId = req.headers['x-neeko-mcp-host-id'];
          if (Array.isArray(rawHeaderHostId)) {
            sendJson(res, 401, { error: 'Invalid MCP host webhook signature' });
            return;
          }
          let headerHostId: string | undefined;
          if (typeof rawHeaderHostId === 'string') {
            const trimmedHeader = rawHeaderHostId.trim();
            if (trimmedHeader.length === 0) {
              sendJson(res, 401, { error: 'Invalid MCP host webhook signature' });
              return;
            }
            headerHostId = trimmedHeader;
          }

          const rawBodyHostId =
            json !== null &&
            typeof json === 'object' &&
            !Array.isArray(json) &&
            typeof (json as Record<string, unknown>)['hostId'] === 'string'
              ? ((json as Record<string, unknown>)['hostId'] as string)
              : undefined;
          if (
            rawBodyHostId !== undefined &&
            rawBodyHostId.length > 0 &&
            rawBodyHostId !== rawBodyHostId.trim()
          ) {
            sendJson(res, 401, { error: 'Invalid MCP host webhook signature' });
            return;
          }
          const bodyHostId =
            rawBodyHostId !== undefined && rawBodyHostId.length > 0
              ? rawBodyHostId
              : undefined;

          // If the optional x-neeko-mcp-host-id header is present, it MUST
          // match the payload hostId verbatim (reject mismatches with 401).
          if (headerHostId !== undefined && headerHostId !== bodyHostId) {
            sendJson(res, 401, { error: 'Invalid MCP host webhook signature' });
            return;
          }

          // Strict per-host secret selection. A registered hostId may ONLY be
          // verified by its per-host secret. In a per-host deployment an
          // unknown/missing hostId must NOT fall back to the legacy shared
          // secret; that fallback is only allowed in legacy-only mode (no
          // per-host map) or when `mcpCallbackLegacyFallback` is explicitly
          // opted in (AUD-26 sub-item 3).
          const perHostConfigured = this.mcpCallbackSecretsByHost.size > 0;
          const registeredHostId =
            bodyHostId !== undefined && this.mcpCallbackSecretsByHost.has(bodyHostId);
          const allowLegacyShared =
            this.mcpCallbackSecret !== undefined &&
            (!perHostConfigured || this.mcpCallbackLegacyFallback);
          let secretForRequest: string | undefined;
          if (registeredHostId) {
            secretForRequest = this.mcpCallbackSecretsByHost.get(bodyHostId);
          } else if (allowLegacyShared) {
            secretForRequest = this.mcpCallbackSecret;
          } else {
            secretForRequest = undefined;
          }

          if (!secretForRequest) {
            console.warn(
              `[gateway/mcp-callback] rejecting unregistered MCP callback hostId=${formatHostIdForLog(bodyHostId)}: ` +
                'per-host secrets configured; legacy shared-secret fallback disabled',
            );
          }

          if (
            !secretForRequest ||
            !verifyMcpHostSignature(
              rawBuffer,
              req.headers['x-neeko-mcp-timestamp'],
              req.headers['x-neeko-mcp-signature'],
              secretForRequest,
              { maxSkewMs: this.mcpCallbackMaxSkewMs },
            )
          ) {
            sendJson(res, 401, { error: 'Invalid MCP host webhook signature' });
            return;
          }

          const parsed = RemoteTaskEventSchema.safeParse(json);
          if (!parsed.success) {
            sendJson(res, 400, { error: 'Invalid RemoteTaskEvent payload' });
            return;
          }
          if (
            parsed.data.hostId !== bodyHostId ||
            (headerHostId !== undefined && headerHostId !== parsed.data.hostId)
          ) {
            sendJson(res, 401, { error: 'Invalid MCP host webhook signature' });
            return;
          }

          trace.getActiveSpan()?.setAttribute('neeko.host_id', parsed.data.hostId);

          const event: InboxEvent = InboxEventSchema.parse({
            id: `mcp_evt_${parsed.data.eventId}`,
            source: 'mcp_host',
            idempotencyKey: `mcp_event:${parsed.data.hostId}:${parsed.data.eventId}`,
            timestamp: parsed.data.timestamp,
            trustLevel: 'untrusted',
            payload: parsed.data,
            ...(parsed.data.traceparent
              ? { traceparent: parsed.data.traceparent }
              : {}),
          });
          const result = await this.brainTransport.enqueueEvent(event);
          sendJson(res, 202, { accepted: true, ...result });
          return;
        }

        const webhookSecretConfigured =
          source === 'github' ? Boolean(this.githubWebhookSecret) : Boolean(this.emailWebhookSecret);
        if (!webhookSecretConfigured && this.ownerAuth.isProduction) {
          sendJson(res, 503, {
            error: `Webhook source "${source}" is disabled: signing secret is not configured`,
          });
          return;
        }
        const { rawBuffer, json: rawBody } = await readRawAndJsonBody(req);
        if (
          source === 'github' &&
          this.githubWebhookSecret &&
          !verifyGitHubSignature256(rawBuffer, req.headers['x-hub-signature-256'], this.githubWebhookSecret)
        ) {
          sendJson(res, 401, { error: 'Invalid GitHub webhook signature' });
          return;
        }
        if (
          source === 'email' &&
          this.emailWebhookSecret &&
          !verifyEmailWebhookSecret(req.headers, this.emailWebhookSecret)
        ) {
          sendJson(res, 401, { error: 'Invalid email webhook secret' });
          return;
        }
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

      if (this.onExtraRoute && (await this.onExtraRoute(req, res, url))) {
        return;
      }

      const mediaArtifact =
        /^\/api\/artifacts\/media\/(job_\d+_[a-f0-9]{8})\/([a-zA-Z0-9._-]+\.(?:mp4|webm|png|jpg|jpeg|webp))$/.exec(
          url.pathname,
        );
      if (method === 'GET' && mediaArtifact) {
        const sig = url.searchParams.get('sig');
        const authorized =
          this.ownerAuth.isRequestAuthenticated(req) ||
          this.ownerAuth.verifySignedArtifactToken(url.pathname, sig);
        if (!authorized) {
          sendJson(res, 401, { error: 'Authentication required' });
          return;
        }
        const jobId = mediaArtifact[1]!;
        const fileName = mediaArtifact[2]!;
        const media = await this.brainTransport.openMediaArtifactStream?.(jobId, fileName);
        if (!media) {
          res.writeHead(404).end();
          return;
        }
        const headers: Record<string, string> = {
          'content-type': media.contentType,
          'content-disposition': `inline; filename="${fileName}"`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, no-store',
        };
        if (media.contentLength !== undefined) {
          headers['content-length'] = String(media.contentLength);
        }
        res.writeHead(200, headers);
        const nodeStream = Readable.fromWeb(media.stream as unknown as NodeReadableStream);
        nodeStream.on('error', () => {
          if (!res.writableEnded) {
            res.end();
          }
        });
        res.once('close', () => {
          nodeStream.destroy();
        });
        nodeStream.pipe(res);
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        if (!this.ownerAuth.isRequestAuthenticated(req)) {
          sendJson(res, 401, { error: 'Authentication required' });
          return;
        }
        if (
          (method === 'POST' ||
            method === 'PUT' ||
            method === 'PATCH' ||
            method === 'DELETE') &&
          !this.ownerAuth.verifyCsrfForCookieWrite(req)
        ) {
          sendJson(res, 403, { error: 'CSRF validation failed' });
          return;
        }
      }

      const artifact = /^\/api\/artifacts\/(job_\d+_[a-f0-9]{8})\/(changes\.patch|verification\.json)$/.exec(url.pathname);
      if (method === 'GET' && artifact) {
        const bytes = await this.brainTransport.downloadArtifact?.(artifact[1]!, artifact[2]!);
        if (!bytes) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename="${artifact[2]}"`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, no-store',
          'content-length': bytes.length,
        }).end(bytes);
        return;
      }

      if (method === 'GET' && url.pathname === '/api/snapshot') {
        const snapshot = await this.brainTransport.getSnapshot();
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'GET' && url.pathname === '/api/room/desk-brief') {
        if (!this.brainTransport.getDeskBrief) {
          sendJson(res, 501, { error: 'Desk brief endpoint is not supported by transport' });
          return;
        }
        const brief = await this.brainTransport.getDeskBrief();
        sendJson(res, 200, brief);
        return;
      }

      if (
        await tryHandleSelfAwarenessRoute({
          req,
          res,
          url,
          ownerAuth: this.ownerAuth,
          brainTransport: this.brainTransport,
        })
      ) {
        return;
      }

      if (method === 'GET' && url.pathname === '/api/models') {
        if (!this.brainTransport.getModels) {
          sendJson(res, 501, { error: 'Model selection endpoint is not supported by transport' });
          return;
        }
        const state = await this.brainTransport.getModels();
        sendJson(res, 200, state);
        return;
      }

      if (method === 'POST' && url.pathname === '/api/models') {
        if (!this.brainTransport.setPreferredModel) {
          sendJson(res, 501, { error: 'Model selection endpoint is not supported by transport' });
          return;
        }
        const parsed = SetLlmModelRequestSchema.parse(await readJsonBody(req));
        const state = await this.brainTransport.setPreferredModel(parsed.model);
        sendJson(res, 200, state);
        return;
      }

      if (method === 'POST' && url.pathname === '/api/events/simulate') {
        if (!this.ownerAuth.debugRoutesEnabled) {
          sendJson(res, 403, { error: 'Debug/simulate routes are disabled in production' });
          return;
        }
        const body = await readJsonBody(req);
        const simReq = SimulateEventRequestSchema.parse(body);
        const result = await this.brainTransport.simulate(simReq);
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/api/debug/emotion') {
        if (!this.ownerAuth.debugRoutesEnabled) {
          sendJson(res, 403, { error: 'Debug routes are disabled in production' });
          return;
        }
        const body = await readJsonBody(req);
        const parsed = DebugEmotionSchema.parse(body);
        const result = await this.brainTransport.debugEmotion(parsed);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && url.pathname === '/api/debug/dreaming') {
        if (!this.ownerAuth.debugRoutesEnabled) {
          sendJson(res, 403, { error: 'Debug routes are disabled in production' });
          return;
        }
        await readJsonBody(req);
        const result = await this.brainTransport.debugDreaming();
        sendJson(res, 202, result);
        return;
      }

      if (this.clientDistDir) {
        const served = await tryServeStaticAsset(req, res, this.clientDistDir, url.pathname);
        if (served) return;
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      if (err instanceof EmailRateLimitError) {
        sendJson(res, 429, { error: err.message });
        return;
      }
      if (err instanceof BrainCooldownError) {
        sendJson(res, 503, {
          error: err.message,
          cooldownUntil: err.cooldownUntil,
          retryAfterSeconds: err.retryAfterSeconds,
        });
        return;
      }
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof InvalidJsonBodyError || err instanceof z.ZodError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      if (err instanceof BrainHttpError && err.status >= 400 && err.status < 500) {
        const safeMessage = err.message.trim().length > 0 ? err.message : 'Brain request failed';
        sendJson(res, err.status, { error: safeMessage });
        return;
      }
      sendJson(res, 502, {
        error: this.ownerAuth.isProduction
          ? 'Bad Gateway'
          : err instanceof Error
            ? err.message
            : 'Bad Gateway',
      });
    }
  }

  private hasConfiguredMcpCallbackSecret(): boolean {
    if (this.mcpCallbackSecret && this.mcpCallbackSecret.trim().length > 0) {
      return true;
    }
    for (const secret of this.mcpCallbackSecretsByHost.values()) {
      if (secret.trim().length > 0) {
        return true;
      }
    }
    return false;
  }
}
