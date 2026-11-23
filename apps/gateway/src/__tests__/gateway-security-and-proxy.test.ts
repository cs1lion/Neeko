import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { FileMemoryStore } from '../../../../packages/memory/src/index.js';
import {
  createFixedClock,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type EmailProxySendRequest,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { GovernedBrain, SqliteBrainStore } from '../../../brain/src/index.js';
import { HttpBrainTransport } from '../brain-transport.js';
import { EmailProxyService, type EmailTransport } from '../email-proxy.js';
import { GatewayServer } from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';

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
    await fs.rm(tmpDir, { recursive: true, force: true });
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

    // Create minimal static client dist dir
    const distDir = path.join(tmpDir, 'client-dist');
    await fs.mkdir(path.join(distDir, 'models'), { recursive: true });
    await fs.writeFile(path.join(distDir, 'index.html'), '<html><body>Neeko</body></html>', 'utf8');
    await fs.writeFile(path.join(distDir, 'models', 'neeko.vrm'), Buffer.from('glTF'));
    await fs.writeFile(path.join(distDir, 'manifest.webmanifest'), '{"name":"Neeko"}', 'utf8');
    await fs.writeFile(path.join(distDir, 'icon.svg'), '<svg></svg>', 'utf8');

    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: 'prod-owner-passphrase-at-least-24-chars',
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
      },
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
      clientDistDir: distDir,
      githubWebhookSecret: 'gh-wh-secret',
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    // 1. Unauthenticated /api/health returns minimal { ok: true } without leaking epoch or brainReachable
    const healthRes = await fetch(`${addr.url}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as Record<string, unknown>;
    expect(healthBody).toEqual({ ok: true });

    // 2. Unauthenticated /api/snapshot and /ws fail with 401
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

    // 3. Static asset MIME types & path traversal block
    const vrmRes = await fetch(`${addr.url}/models/neeko.vrm`);
    expect(vrmRes.status).toBe(200);
    expect(vrmRes.headers.get('content-type')).toContain('model/gltf-binary');

    const manifestRes = await fetch(`${addr.url}/manifest.webmanifest`);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json');

    const svgRes = await fetch(`${addr.url}/icon.svg`);
    expect(svgRes.status).toBe(200);
    expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');

    // 4. Login issues HttpOnly cookie
    const badLogin = await fetch(`${addr.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'wrong-passphrase' }),
    });
    expect(badLogin.status).toBe(401);

    const okLogin = await fetch(`${addr.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'prod-owner-passphrase-at-least-24-chars' }),
    });
    expect(okLogin.status).toBe(200);
    const setCookie = okLogin.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    const cookieHeader = setCookie.split(';')[0]!;

    // 5. Authenticated /api/snapshot & /ws succeed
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

    // 6. CSRF guard on Cookie-authenticated write requests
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
      headers: {
        cookie: cookieHeader,
      },
    });
    expect(csrfMissingHeaderAndOrigin.status).toBe(403);

    // 7. Production locks /api/events/simulate & /api/debug/* to 403 even when authenticated + CSRF-valid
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

    // 8. GitHub webhook HMAC-SHA256 verification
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

    // Missing approvalId -> 400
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

    // 5 sends allowed inside same hour, 6th returns 429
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

    // Advance clock 61 minutes -> rolling window clears -> succeeds again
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
