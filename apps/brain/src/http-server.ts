import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import {
  EmotionMomentTypeSchema,
  InboxEventSchema,
  SimulateEventRequestSchema,
} from '@neeko/protocol';
import { z } from 'zod';
import type { GovernedBrain } from './governed-brain.js';
import {
  InvalidJsonBodyError,
  PayloadTooLargeError,
  readJsonBody,
  sendJson,
  verifyInternalToken,
} from './http-utils.js';

export interface BrainHttpServerOptions {
  readonly brain: GovernedBrain;
  readonly internalToken: string;
  readonly host?: string;
  readonly port?: number;
  readonly onShutdown?: () => Promise<void> | void;
}

const DebugEmotionBodySchema = z.object({
  action: z.enum(['trigger_moment', 'fast_forward_decay', 'reset']),
  momentType: EmotionMomentTypeSchema.optional(),
});

export class BrainHttpServer {
  private readonly brain: GovernedBrain;
  private readonly internalToken: string;
  private readonly host: string;
  private readonly port: number;
  private readonly onShutdown?: () => Promise<void> | void;
  private server: http.Server | null = null;

  constructor(options: BrainHttpServerOptions) {
    this.brain = options.brain;
    this.internalToken = options.internalToken;
    this.host = options.host ?? '127.0.0.1';
    this.port = options.port ?? 4101;
    this.onShutdown = options.onShutdown;
  }

  public async start(): Promise<{ host: string; port: number; url: string }> {
    if (this.server) {
      const addr = this.server.address() as AddressInfo;
      return { host: this.host, port: addr.port, url: `http://${this.host}:${addr.port}` };
    }

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server = server;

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
    };
  }

  public async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    srv.closeIdleConnections?.();
    srv.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const method = req.method ?? 'GET';

      if (!verifyInternalToken(req.headers['x-neeko-internal-token'], this.internalToken)) {
        sendJson(res, 401, { error: 'Unauthorized internal request' });
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/health') {
        const health = await this.brain.getHealthStatus();
        sendJson(res, 200, health);
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/snapshot') {
        const snapshot = await this.brain.getSnapshot();
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/desk-brief') {
        const brief = await this.brain.getDeskBrief();
        sendJson(res, 200, brief);
        return;
      }

      if (method === 'GET' && url.pathname === '/internal/voice/context') {
        const ctx = await this.brain.getVoiceContext();
        sendJson(res, 200, ctx);
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/inbox') {
        const body = await readJsonBody(req);
        const event = InboxEventSchema.parse(body);
        const result = await this.brain.enqueueEvent(event, { scheduleFlush: true });
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (
        method === 'POST' &&
        url.pathname.startsWith('/internal/inbox/') &&
        url.pathname.endsWith('/cancel')
      ) {
        const rawId = url.pathname.slice('/internal/inbox/'.length, -'/cancel'.length);
        const eventId = decodeURIComponent(rawId).trim();
        if (!eventId || eventId.includes('/')) {
          sendJson(res, 400, { error: 'Invalid inbox event id' });
          return;
        }
        const result = this.brain.cancelEvent(eventId);
        sendJson(res, 200, { ok: true, eventId, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/simulate') {
        const body = await readJsonBody(req);
        const simReq = SimulateEventRequestSchema.parse(body);
        const result = await this.brain.simulateScenario(simReq, { scheduleFlush: true });
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/debug/emotion') {
        const body = await readJsonBody(req);
        const parsed = DebugEmotionBodySchema.parse(body);
        const result = await this.brain.applyEmotionDebug(parsed);
        sendJson(res, 200, result);
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/debug/dreaming') {
        await readJsonBody(req);
        const result = await this.brain.simulateScenario(
          { scenario: 'nightly_dreaming' },
          { scheduleFlush: true },
        );
        sendJson(res, 202, { accepted: true, ...result });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/tick') {
        await this.brain.tick();
        await this.brain.flush();
        sendJson(res, 200, { ok: true, id: crypto.randomUUID() });
        return;
      }

      if (method === 'POST' && url.pathname === '/internal/shutdown') {
        sendJson(res, 202, { ok: true, shuttingDown: true });
        if (this.onShutdown) {
          queueMicrotask(() => {
            void this.onShutdown?.();
          });
        }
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
      sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
    }
  }
}
