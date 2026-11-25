import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore } from '../../../../packages/memory/src/index.js';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { GovernedBrain, SqliteBrainStore } from '../../../brain/src/index.js';
import type { BrainTransport } from '../brain-transport.js';
import { GatewayServer } from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';
import { TelegramChannelAdapter } from '../channels/telegram-adapter.js';

const PROD_TOKEN = 'prod-owner-passphrase-at-least-24-chars';

function createStubTransport(): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('snapshot not stubbed');
    },
    enqueueEvent: async () => ({ inserted: true }),
    simulate: async () => ({ eventId: 'evt_stub', inserted: true }),
    debugEmotion: async () => ({ ok: true }),
    debugDreaming: async () => ({ ok: true }),
  };
}

function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('Step 4 hardening — webhook fail-closed, WS origin, login rate-limit keys', () => {
  let tmpDir: string;
  const cleanups: Array<() => Promise<void>> = [];
  let brain: GovernedBrain | null = null;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-hardening-'));
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
    if (brain) {
      await brain.stop();
      brain = null;
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('rejects Telegram webhook requests when no webhook secret is configured', async () => {
    const adapter = new TelegramChannelAdapter({
      botToken: '123:bot-token',
      allowedUserId: '998877',
      mode: 'webhook',
      brainTransport: createStubTransport(),
      fetchFn: (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch,
    });

    const server = http.createServer((req, res) => {
      void adapter.handleWebhookRequest(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections?.();
          server.close(() => resolve());
        }),
    );

    const addr = server.address() as { port: number };
    const res = await postJson(`http://127.0.0.1:${addr.port}/webhook`, {
      update_id: 1,
      message: {
        chat: { id: 998877, type: 'private' },
        from: { id: 998877 },
        text: 'approve everything',
        message_id: 7,
      },
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('TELEGRAM_WEBHOOK_SECRET');
  });

  it('fails closed in production for unsigned GitHub/Email webhooks and rejects website webhooks entirely', async () => {
    const ownerAuth = new OwnerAuthManager({ nodeEnv: 'production', ownerAccessToken: PROD_TOKEN });
    const gateway = new GatewayServer({
      brainTransport: createStubTransport(),
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    expect(
      (await postJson(`${addr.url}/api/webhooks/github`, { action: 'opened' })).status,
    ).toBe(503);
    expect(
      (await postJson(`${addr.url}/api/webhooks/email`, { subject: 'hello' })).status,
    ).toBe(503);
    expect(
      (await postJson(`${addr.url}/api/webhooks/website`, { url: 'https://x.test' })).status,
    ).toBe(403);
    expect(
      (await postJson(`${addr.url}/api/webhooks/room_interaction`, { summary: 'spoofed' })).status,
    ).toBe(403);
  });

  it('rejects cross-origin WebSocket upgrades while allowing same-origin upgrades', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brain = new GovernedBrain({ brainStore, memoryStore, clock });
    await brain.start();

    const ownerAuth = new OwnerAuthManager({ nodeEnv: 'production', ownerAccessToken: PROD_TOKEN });
    const gateway = new GatewayServer({
      brainTransport: {
        ...createStubTransport(),
        getSnapshot: () => brain!.getSnapshot(),
      },
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    const loginRes = await postJson(`${addr.url}/api/auth/login`, { token: PROD_TOKEN });
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;

    const crossOrigin = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${addr.wsUrl}/ws`, {
        headers: { Cookie: cookie, Origin: 'https://evil.attacker.example' },
      });
      ws.on('error', () => {});
      ws.on('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.on('open', () => {
        ws.terminate();
        reject(new Error('cross-origin WS must not open'));
      });
    });
    expect(crossOrigin).toBe(403);

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${addr.wsUrl}/ws`, {
        headers: { Cookie: cookie, Origin: `http://127.0.0.1:${addr.port}` },
      });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error('same-origin WS snapshot timeout'));
      }, 2500);
      ws.on('message', () => {
        clearTimeout(timer);
        ws.terminate();
        resolve();
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  });

  it('keys login rate limiting on the proxy-appended (rightmost) X-Forwarded-For hop', async () => {
    const ownerAuth = new OwnerAuthManager({ nodeEnv: 'production', ownerAccessToken: PROD_TOKEN });
    const gateway = new GatewayServer({
      brainTransport: createStubTransport(),
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    // Vary only the attacker-controlled leftmost hop; the trusted rightmost hop stays the same.
    for (let i = 0; i < 10; i += 1) {
      const res = await postJson(
        `${addr.url}/api/auth/login`,
        { token: 'wrong-token' },
        { 'x-forwarded-for': `198.51.100.${i}, 203.0.113.7` },
      );
      expect(res.status).toBe(401);
    }
    const limited = await postJson(
      `${addr.url}/api/auth/login`,
      { token: 'wrong-token' },
      { 'x-forwarded-for': '198.51.100.99, 203.0.113.7' },
    );
    expect(limited.status).toBe(429);

    // A different trusted client key is not affected by the first client's failures.
    const otherClient = await postJson(
      `${addr.url}/api/auth/login`,
      { token: 'wrong-token' },
      { 'x-forwarded-for': '198.51.100.1, 203.0.113.8' },
    );
    expect(otherClient.status).toBe(401);
  });

  it('survives malformed percent-encoded Cookie on /ws upgrade without crashing the server', async () => {
    const ownerAuth = new OwnerAuthManager({ nodeEnv: 'production', ownerAccessToken: PROD_TOKEN });
    const gateway = new GatewayServer({
      brainTransport: createStubTransport(),
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    const wsStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${addr.wsUrl}/ws`, {
        headers: { Cookie: 'neeko_session=%ZZ%invalid' },
      });
      ws.on('error', () => {});
      ws.on('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      ws.on('open', () => {
        ws.terminate();
        reject(new Error('malformed cookie WS must not open'));
      });
    });
    expect(wsStatus).toBe(401);

    // Server must remain alive and healthy after malformed upgrade attempt.
    const healthRes = await fetch(`${addr.url}/api/health`);
    expect(healthRes.status).toBe(200);
  });
});
