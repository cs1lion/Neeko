import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type EmailProxySendRequest,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { FileMemoryStore, removeTreeRobust } from '../../../../packages/memory/src/index.js';
import { GovernedBrain, SqliteBrainStore } from '../../../brain/src/index.js';
import { HttpBrainTransport, type BrainTransport } from '../brain-transport.js';
import { TelegramChannelAdapter } from '../channels/telegram-adapter.js';
import { EmailProxyService, type EmailTransport } from '../email-proxy.js';
import { GatewayServer } from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';
import { tryServeStaticAsset } from '../static-assets.js';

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
    await removeTreeRobust(tmpDir);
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

  it('keys login rate limiting on the proxy-appended (rightmost) X-Forwarded-For hop when trustProxy is enabled', async () => {
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: PROD_TOKEN,
      trustProxy: true,
    });
    const gateway = new GatewayServer({
      brainTransport: createStubTransport(),
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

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

    const healthRes = await fetch(`${addr.url}/api/health`);
    expect(healthRes.status).toBe(200);
  });
});

describe('Step 4 T4 — Gateway Public Auth/CSRF, Static 3D Hosting, Email Proxy & Webhooks', () => {
  let tmpDir: string;
  const cleanups: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-gw-sec-'));
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
    await removeTreeRobust(tmpDir);
  });

  it('fails closed in production when NEEKO_OWNER_ACCESS_TOKEN is missing or too short', () => {
    expect(
      () =>
        new OwnerAuthManager({
          nodeEnv: 'production',
          ownerAccessToken: '',
        }),
    ).toThrow(/NEEKO_OWNER_ACCESS_TOKEN/);

    expect(
      () =>
        new OwnerAuthManager({
          nodeEnv: 'production',
          ownerAccessToken: 'short-token',
        }),
    ).toThrow(/NEEKO_OWNER_ACCESS_TOKEN/);

    const ok = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: 'super-secure-owner-passphrase-2026',
    });
    expect(ok.authRequired).toBe(true);
    expect(ok.debugRoutesEnabled).toBe(false);
  });

  it('gates /api/* and /ws with HttpOnly Cookie, enforces CSRF on writes, hides /api/health details, locks debug routes, and serves static MIME types', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    const brain = new GovernedBrain({ brainStore, memoryStore, clock });
    await brain.start();
    cleanups.push(() => brain.stop());

    const distDir = path.join(tmpDir, 'client-dist');
    await fs.mkdir(path.join(distDir, 'models'), { recursive: true });
    await fs.writeFile(path.join(distDir, 'index.html'), '<html><body>Neeko</body></html>', 'utf8');
    await fs.writeFile(path.join(distDir, 'models', 'neeko.vrm'), Buffer.from('glTF'));
    await fs.writeFile(path.join(distDir, 'manifest.webmanifest'), '{"name":"Neeko"}', 'utf8');
    await fs.writeFile(path.join(distDir, 'icon.svg'), '<svg></svg>', 'utf8');

    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: PROD_TOKEN,
      clock,
    });

    const gateway = new GatewayServer({
      brainTransport: {
        healthCheck: async () => true,
        getSnapshot: () => brain.getSnapshot(),
        enqueueEvent: (evt) => brain.enqueueEvent(evt, { scheduleFlush: true }),
        simulate: (req) => brain.simulateScenario(req, { scheduleFlush: true }),
        debugEmotion: (p) => brain.applyEmotionDebug(p),
        debugDreaming: () => brain.simulateScenario({ scenario: 'nightly_dreaming' }, { scheduleFlush: true }),
        postSelfAwarenessReply: async (q) => ({
          reply: q,
          citedEpisodeIds: [],
          lowConfidence: false,
          matchedTopic: 'mood',
        }),
      },
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
      clientDistDir: distDir,
      githubWebhookSecret: 'gh-wh-secret',
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    const healthRes = await fetch(`${addr.url}/api/health`);
    expect(healthRes.status).toBe(200);
    expect((await healthRes.json()) as Record<string, unknown>).toEqual({ ok: true });

    const unauthSnap = await fetch(`${addr.url}/api/snapshot`);
    expect(unauthSnap.status).toBe(401);

    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${addr.wsUrl}/ws`);
        ws.on('error', () => {});
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error('WS timeout'));
        }, 2500);
        ws.on('unexpected-response', (req, res) => {
          clearTimeout(timer);
          res.resume();
          req.destroy();
          if (res.statusCode === 401) resolve();
          else reject(new Error(`Expected 401 got ${res.statusCode}`));
        });
        ws.on('open', () => {
          clearTimeout(timer);
          ws.terminate();
          reject(new Error('Should not open without cookie'));
        });
      }),
    ).resolves.toBeUndefined();

    const vrmRes = await fetch(`${addr.url}/models/neeko.vrm`);
    expect(vrmRes.status).toBe(200);
    expect(vrmRes.headers.get('content-type')).toContain('model/gltf-binary');

    const manifestRes = await fetch(`${addr.url}/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');

    const svgRes = await fetch(`${addr.url}/icon.svg`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');

    const badLogin = await fetch(`${addr.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-passphrase' }),
    });
    expect(badLogin.status).toBe(401);

    const okLogin = await fetch(`${addr.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: PROD_TOKEN }),
    });
    expect(okLogin.status).toBe(200);
    const setCookie = okLogin.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    const cookieHeader = setCookie.split(';')[0]!;

    const authSnap = await fetch(`${addr.url}/api/snapshot`, {
      headers: { cookie: cookieHeader },
    });
    expect(authSnap.status).toBe(200);

    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${addr.wsUrl}/ws`, { headers: { cookie: cookieHeader } });
        const timer = setTimeout(() => {
          ws.terminate();
          reject(new Error('WS snapshot timeout'));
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
      }),
    ).resolves.toBeUndefined();

    const csrfCrossOrigin = await fetch(`${addr.url}/api/auth/logout`, {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        origin: 'https://evil.attacker.example',
        'x-neeko-client': '1',
      },
    });
    expect(csrfCrossOrigin.status).toBe(403);

    const csrfMissingHeaderAndOrigin = await fetch(`${addr.url}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: cookieHeader },
    });
    expect(csrfMissingHeaderAndOrigin.status).toBe(403);

    const simLocked = await fetch(`${addr.url}/api/events/simulate`, {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        'x-neeko-client': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ scenario: 'proactive_call' }),
    });
    expect(simLocked.status).toBe(403);

    const emptyReply = await fetch(`${addr.url}/api/room/self-awareness/reply`, {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        'x-neeko-client': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ question: '   ' }),
    });
    expect(emptyReply.status).toBe(400);

    const tooLongReply = await fetch(`${addr.url}/api/room/self-awareness/reply`, {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        'x-neeko-client': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ question: 'a'.repeat(501) }),
    });
    expect(tooLongReply.status).toBe(400);

    const okReply = await fetch(`${addr.url}/api/room/self-awareness/reply`, {
      method: 'POST',
      headers: {
        cookie: cookieHeader,
        'x-neeko-client': '1',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ question: '你是谁？' }),
    });
    expect(okReply.status).toBe(200);

    const whPayload = JSON.stringify({ action: 'opened', repository: { full_name: 'cs1lion/Neeko' } });
    const badWh = await fetch(`${addr.url}/api/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' },
      body: whPayload,
    });
    expect(badWh.status).toBe(401);

    const goodSig =
      'sha256=' + crypto.createHmac('sha256', 'gh-wh-secret').update(whPayload).digest('hex');
    const okWh = await fetch(`${addr.url}/api/webhooks/github`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': goodSig },
      body: whPayload,
    });
    expect(okWh.status).toBe(202);
  });

  it('enforces Email Proxy approvalId, <=3 recipients, no attachments, and 5/hour rate limit with Clock recovery', async () => {
    const clock = createFixedClock('2026-11-23T12:00:00.000Z');
    const sentRequests: EmailProxySendRequest[] = [];

    const mockEmailTransport: EmailTransport = {
      async listMessages(): Promise<EmailMessageSummary[]> {
        return [
          {
            uid: 1,
            messageId: '<m1@ex.com>',
            from: 'boss@vip.dev',
            to: ['owner@me.com'],
            subject: 'Review',
            date: clock.nowIso(),
            snippet: 'Hello world',
            unread: true,
            isVip: true,
          },
        ];
      },
      async readMessage(uid: number): Promise<EmailMessageDetail | null> {
        if (uid !== 1) return null;
        return {
          uid: 1,
          messageId: '<m1@ex.com>',
          from: 'boss@vip.dev',
          to: ['owner@me.com'],
          subject: 'Review',
          date: clock.nowIso(),
          snippet: 'Hello world',
          unread: true,
          isVip: true,
          textBody: 'Plain text content',
        };
      },
      async sendMessage(req: EmailProxySendRequest): Promise<{ messageId: string }> {
        sentRequests.push(req);
        return { messageId: `<sent-${sentRequests.length}@me.com>` };
      },
    };

    const emailProxy = new EmailProxyService({
      transport: mockEmailTransport,
      clock,
      hourlySendLimit: 5,
    });

    const gateway = new GatewayServer({
      brainTransport: new HttpBrainTransport({
        brainBaseUrl: 'http://127.0.0.1:1',
        internalToken: 'tok-internal',
      }),
      internalToken: 'tok-internal',
      port: 0,
      emailProxy,
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    const missingAppr = await fetch(`${addr.url}/internal/proxy/email/send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': 'tok-internal',
      },
      body: JSON.stringify({
        to: ['a@ex.com'],
        subject: 'Hi',
        body: 'Test',
      }),
    });
    expect(missingAppr.status).toBe(400);

    for (let i = 1; i <= 5; i += 1) {
      const res = await fetch(`${addr.url}/internal/proxy/email/send`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-neeko-internal-token': 'tok-internal',
        },
        body: JSON.stringify({
          approvalId: `appr_${i}`,
          to: ['a@ex.com'],
          subject: `Hi ${i}`,
          body: 'Test',
        }),
      });
      expect(res.status).toBe(200);
    }
    expect(sentRequests).toHaveLength(5);

    const sixth = await fetch(`${addr.url}/internal/proxy/email/send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': 'tok-internal',
      },
      body: JSON.stringify({
        approvalId: 'appr_6',
        to: ['a@ex.com'],
        subject: 'Hi 6',
        body: 'Test',
      }),
    });
    expect(sixth.status).toBe(429);

    clock.advanceMs(61 * 60_000);
    const afterWait = await fetch(`${addr.url}/internal/proxy/email/send`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-neeko-internal-token': 'tok-internal',
      },
      body: JSON.stringify({
        approvalId: 'appr_7',
        to: ['a@ex.com'],
        subject: 'Hi 7',
        body: 'Test',
      }),
    });
    expect(afterWait.status).toBe(200);
  });
});

describe('Step 5B / T3 — Gateway static asset MIME, ETag/304 & tiered Cache-Control', () => {
  let distDir: string;
  let server: http.Server | null = null;

  beforeEach(async () => {
    distDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-static-cache-'));
    await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'models'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'animations'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'worklets'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'audio', 'fillers'), { recursive: true });

    await fs.writeFile(path.join(distDir, 'index.html'), '<html><body>Neeko</body></html>', 'utf8');
    await fs.writeFile(path.join(distDir, 'assets', 'app-1234.js'), 'console.log(1);', 'utf8');
    await fs.writeFile(path.join(distDir, 'models', 'neeko.vrm'), Buffer.from('glTFbinaryvrm'));
    await fs.writeFile(path.join(distDir, 'animations', 'idle.vrma'), Buffer.from('glTFbinaryvrma'));
    await fs.writeFile(path.join(distDir, 'worklets', 'voice-capture-processor.js'), 'registerProcessor("x",class{});', 'utf8');
    await fs.writeFile(
      path.join(distDir, 'audio', 'fillers', 'confirm_01.pcm'),
      Buffer.from([0, 0, 1, 0, 2, 0]),
    );
    await fs.writeFile(
      path.join(distDir, 'audio', 'fillers', 'manifest.json'),
      JSON.stringify([{ id: 'confirm_01' }]),
      'utf8',
    );
  });

  afterEach(async () => {
    if (server) {
      const srv = server;
      server = null;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    await removeTreeRobust(distDir);
  });

  async function startStaticServer(): Promise<string> {
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      void tryServeStaticAsset(req, res, distDir, url.pathname).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end('Not found');
        }
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as { port: number };
    return `http://127.0.0.1:${addr.port}`;
  }

  it('serves .vrma/.vrm with model/gltf-binary, ETag, stale-while-revalidate & 304 Not Modified', async () => {
    const baseUrl = await startStaticServer();

    const vrmaRes = await fetch(`${baseUrl}/animations/idle.vrma`);
    expect(vrmaRes.status).toBe(200);
    expect(vrmaRes.headers.get('content-type')).toBe('model/gltf-binary');
    expect(vrmaRes.headers.get('cache-control')).toBe('public, max-age=300, stale-while-revalidate=604800');
    const etag = vrmaRes.headers.get('etag');
    expect(etag).toBeTruthy();

    const cachedRes = await fetch(`${baseUrl}/animations/idle.vrma`, {
      headers: { 'if-none-match': etag! },
    });
    expect(cachedRes.status).toBe(304);
    expect(await cachedRes.text()).toBe('');

    const assetRes = await fetch(`${baseUrl}/assets/app-1234.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    const headRes = await fetch(`${baseUrl}/models/neeko.vrm`, { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('model/gltf-binary');
    expect(headRes.headers.get('content-length')).toBe(String(Buffer.from('glTFbinaryvrm').byteLength));
    expect(await headRes.text()).toBe('');

    const htmlRes = await fetch(`${baseUrl}/index.html`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('cache-control')).toBe('no-cache');

    const workletRes = await fetch(`${baseUrl}/worklets/voice-capture-processor.js`);
    expect(workletRes.status).toBe(200);
    expect(workletRes.headers.get('cache-control')).toBe('no-cache');

    const pcmRes = await fetch(`${baseUrl}/audio/fillers/confirm_01.pcm`);
    expect(pcmRes.status).toBe(200);
    expect(pcmRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(pcmRes.headers.get('cache-control')).toBe('public, max-age=604800');

    const pcmHead = await fetch(`${baseUrl}/audio/fillers/confirm_01.pcm`, { method: 'HEAD' });
    expect(pcmHead.status).toBe(200);
    expect(pcmHead.headers.get('cache-control')).toBe('public, max-age=604800');
    expect(await pcmHead.text()).toBe('');

    const manifestRes = await fetch(`${baseUrl}/audio/fillers/manifest.json`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(manifestRes.headers.get('cache-control')).toBe('public, max-age=300');
  });
});
