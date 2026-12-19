import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type InboxEvent } from '@neeko/protocol';
import { GatewayServer } from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';
import { verifyMcpHostSignature } from '../webhook-verify.js';

const SECRET = 'mcp-callback-secret-at-least-16-chars';

function sign(timestamp: string, body: string, secret = SECRET): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

function postRaw(url: string, body: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

describe('verifyMcpHostSignature (HMAC + anti-replay)', () => {
  const nowMs = Date.parse('2026-11-28T12:00:00.000Z');
  const body = JSON.stringify({ hello: 'world' });
  const ts = String(nowMs);

  it('accepts a valid signature inside the skew window', () => {
    expect(
      verifyMcpHostSignature(Buffer.from(body), ts, sign(ts, body), SECRET, { nowMs }),
    ).toBe(true);
  });

  it('accepts ISO-8601 timestamps', () => {
    const iso = new Date(nowMs).toISOString();
    expect(
      verifyMcpHostSignature(Buffer.from(body), iso, sign(iso, body), SECRET, { nowMs }),
    ).toBe(true);
  });

  it('rejects tampered bodies, wrong secrets and malformed headers', () => {
    expect(
      verifyMcpHostSignature(Buffer.from('{"hello":"tampered"}'), ts, sign(ts, body), SECRET, { nowMs }),
    ).toBe(false);
    expect(
      verifyMcpHostSignature(Buffer.from(body), ts, sign(ts, body), 'other-secret', { nowMs }),
    ).toBe(false);
    expect(verifyMcpHostSignature(Buffer.from(body), ts, 'sha1=abcd', SECRET, { nowMs })).toBe(false);
    expect(verifyMcpHostSignature(Buffer.from(body), undefined, sign(ts, body), SECRET, { nowMs })).toBe(false);
    expect(verifyMcpHostSignature(Buffer.from(body), ts, undefined, SECRET, { nowMs })).toBe(false);
    expect(verifyMcpHostSignature(Buffer.from(body), 'not-a-time', sign(ts, body), SECRET, { nowMs })).toBe(false);
  });

  it('rejects timestamps outside the skew window (replay defense)', () => {
    const oldTs = String(nowMs - 6 * 60_000); // 6 minutes ago, maxSkew 5min
    expect(
      verifyMcpHostSignature(Buffer.from(body), oldTs, sign(oldTs, body), SECRET, {
        nowMs,
        maxSkewMs: 300_000,
      }),
    ).toBe(false);
    const futureTs = String(nowMs + 10 * 60_000);
    expect(
      verifyMcpHostSignature(Buffer.from(body), futureTs, sign(futureTs, body), SECRET, {
        nowMs,
        maxSkewMs: 300_000,
      }),
    ).toBe(false);
  });
});

describe('POST /api/webhooks/mcp_host (Phase 3 #37)', () => {
  const cleanups: Array<() => Promise<void>> = [];
  let enqueued: InboxEvent[] = [];

  function stubTransport() {
    return {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('n/a');
      },
      enqueueEvent: async (event: InboxEvent) => {
        enqueued.push(event);
        return { inserted: true };
      },
      simulate: async () => ({ eventId: 'evt_stub', inserted: true }),
      debugEmotion: async () => ({ ok: true }),
      debugDreaming: async () => ({ ok: true }),
    };
  }

  async function startGateway(options: { mcpCallbackSecret?: string; nodeEnv?: string }) {
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: options.nodeEnv ?? 'development',
      ownerAccessToken: 'owner-token-at-least-24-chars-long',
    });
    const gateway = new GatewayServer({
      brainTransport: stubTransport(),
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
      mcpCallbackSecret: options.mcpCallbackSecret,
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());
    return addr.url;
  }

  beforeEach(() => {
    enqueued = [];
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  const completedEvent = {
    eventId: 'evt_done_1',
    jobId: 'job_42',
    requestId: 'req_42',
    hostId: 'neeko-pc',
    timestamp: '2026-11-28T12:01:00.000Z',
    kind: 'completed',
    summary: 'PR #99 created',
    artifactRefs: [{ kind: 'pr', label: 'PR #99', uri: 'https://github.com/cs1lion/Neeko/pull/99' }],
  };

  it('returns 503 when the callback secret is not configured (even in dev)', async () => {
    const baseUrl = await startGateway({});
    const res = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, JSON.stringify(completedEvent));
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('MCP callback secret not configured');
  });

  it('rejects unsigned / bad-signed requests with 401', async () => {
    const baseUrl = await startGateway({ mcpCallbackSecret: SECRET });
    const body = JSON.stringify(completedEvent);
    const ts = String(Date.now());

    const noHeaders = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, body);
    expect(noHeaders.status).toBe(401);

    const wrongSecret = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, body, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, body, 'attacker-secret'),
    });
    expect(wrongSecret.status).toBe(401);
  });

  it('rejects payloads failing RemoteTaskEventSchema with 400', async () => {
    const baseUrl = await startGateway({ mcpCallbackSecret: SECRET });
    const bad = JSON.stringify({ kind: 'completed', jobId: 'job_x' }); // missing required fields
    const ts = String(Date.now());
    const res = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, bad, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bad),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toContain('Invalid RemoteTaskEvent payload');
  });

  it('accepts signed valid events: untrusted inbox event with deterministic idempotency key', async () => {
    const baseUrl = await startGateway({ mcpCallbackSecret: SECRET });
    const body = JSON.stringify(completedEvent);
    const ts = String(Date.now());
    const res = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, body, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, body),
    });
    expect(res.status).toBe(202);

    expect(enqueued).toHaveLength(1);
    const event = enqueued[0]!;
    expect(event.source).toBe('mcp_host');
    expect(event.trustLevel).toBe('untrusted');
    expect(event.id).toBe('mcp_evt_evt_done_1');
    expect(event.idempotencyKey).toBe('mcp_event:neeko-pc:evt_done_1');
    expect(event.payload).toMatchObject({ jobId: 'job_42', kind: 'completed' });
  });

  it('preserves valid gitReceipt on HMAC-signed completed callbacks and rejects malformed receipts with 400', async () => {
    const baseUrl = await startGateway({ mcpCallbackSecret: SECRET });
    const receipt = {
      jobId: 'job_42',
      requestId: 'self_dev:evo_42',
      workspaceDir: '/workspace/wt-job_42',
      branchName: 'neeko-evo/job_42',
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
      worktreeClean: true,
      dirtyPaths: [],
      changedPaths: ['docs/CURRENT_STATE.md'],
      symlinkPaths: [],
      collectedAt: '2026-11-28T12:00:59.000Z',
    };
    const validBody = JSON.stringify({
      ...completedEvent,
      eventId: 'evt_done_receipt',
      requestId: 'self_dev:evo_42',
      gitReceipt: receipt,
    });
    const ts = String(Date.now());
    const okRes = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, validBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, validBody),
    });
    expect(okRes.status).toBe(202);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.payload).toMatchObject({
      jobId: 'job_42',
      kind: 'completed',
      gitReceipt: receipt,
    });

    const badBody = JSON.stringify({
      ...completedEvent,
      eventId: 'evt_bad_receipt',
      gitReceipt: { ...receipt, headCommit: 'not-a-sha' },
    });
    const badRes = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, badBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, badBody),
    });
    expect(badRes.status).toBe(400);
    expect(enqueued).toHaveLength(1);
  });

  it('preserves valid verificationReceipt on HMAC-signed completed callbacks and rejects malformed verification receipts with 400', async () => {
    const baseUrl = await startGateway({ mcpCallbackSecret: SECRET });
    const verificationReceipt = {
      jobId: 'job_42',
      requestId: 'self_dev:evo_42',
      workspaceDir: '/workspace/wt-job_42',
      branchName: 'neeko-evo/job_42',
      headCommit: 'b'.repeat(40),
      profile: 'L1',
      commands: [
        {
          id: 'ci_hygiene',
          command: 'node scripts/ci/check-hygiene.mjs',
          passed: true,
          exitCode: 0,
          timedOut: false,
          startedAt: '2026-11-28T12:00:50.000Z',
          endedAt: '2026-11-28T12:00:51.000Z',
          durationMs: 1000,
          outputTail: 'hygiene ok',
        },
      ],
      passedCount: 1,
      totalCount: 1,
      passed: true,
      postVerifyHeadCommit: 'b'.repeat(40),
      postVerifyWorktreeClean: true,
      collectedAt: '2026-11-28T12:00:59.000Z',
    };
    const validBody = JSON.stringify({
      ...completedEvent,
      eventId: 'evt_done_verify_receipt',
      requestId: 'self_dev:evo_42',
      verificationReceipt,
    });
    const ts = String(Date.now());
    const okRes = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, validBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, validBody),
    });
    expect(okRes.status).toBe(202);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.payload).toMatchObject({
      jobId: 'job_42',
      kind: 'completed',
      verificationReceipt,
    });

    const badBody = JSON.stringify({
      ...completedEvent,
      eventId: 'evt_bad_verify_receipt',
      verificationReceipt: { ...verificationReceipt, postVerifyHeadCommit: 'bad-sha' },
    });
    const badRes = await postRaw(`${baseUrl}/api/webhooks/mcp_host`, badBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, badBody),
    });
    expect(badRes.status).toBe(400);
    expect(enqueued).toHaveLength(1);
  });

  it('keeps github/email webhook behavior and rejects website/room_interaction as before', async () => {
    const baseUrl = await startGateway({ mcpCallbackSecret: SECRET });
    expect((await postRaw(`${baseUrl}/api/webhooks/website`, '{}')).status).toBe(403);
    expect((await postRaw(`${baseUrl}/api/webhooks/room_interaction`, '{}')).status).toBe(403);
  });
});
