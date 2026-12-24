import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboxEvent } from '@neeko/protocol';
import {
  GatewayServer,
  parseMcpCallbackSecretsByHost,
} from '../gateway-server.js';
import { OwnerAuthManager } from '../owner-auth.js';

const SECRET_A = 'worker-a-per-host-hmac-secret-2026';
const SECRET_B = 'worker-b-per-host-hmac-secret-2026';
const SHARED_SECRET = 'legacy-shared-hmac-secret-2026';

function sign(timestamp: string, body: string, secret: string): string {
  return `sha256=${crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')}`;
}

function postWebhook(
  baseUrl: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${baseUrl}/api/webhooks/mcp_host`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

function makeEvent(hostId: string, eventId: string): Record<string, unknown> {
  return {
    eventId,
    jobId: `job_${hostId}_1`,
    requestId: `req_${hostId}_1`,
    hostId,
    timestamp: '2026-12-20T12:00:00.000Z',
    kind: 'completed',
    summary: `Finished on ${hostId}`,
    artifactRefs: [],
  };
}

describe('parseMcpCallbackSecretsByHost (NEEKO_MCP_CALLBACK_SECRETS_JSON)', () => {
  it('parses valid hostId -> secret map and returns empty map when unset', () => {
    expect(parseMcpCallbackSecretsByHost(undefined).size).toBe(0);
    expect(parseMcpCallbackSecretsByHost('   ').size).toBe(0);

    const parsed = parseMcpCallbackSecretsByHost(
      JSON.stringify({ 'worker-a': SECRET_A, 'worker-b': SECRET_B }),
    );
    expect(parsed.get('worker-a')).toBe(SECRET_A);
    expect(parsed.get('worker-b')).toBe(SECRET_B);
    expect(parsed.size).toBe(2);
  });

  it('fails closed on invalid JSON, non-object roots, or empty/whitespace secrets without echoing secrets', () => {
    expect(() => parseMcpCallbackSecretsByHost('{not-json')).toThrow(/valid JSON object/i);
    expect(() => parseMcpCallbackSecretsByHost('["worker-a"]')).toThrow(/JSON object/i);
    expect(() =>
      parseMcpCallbackSecretsByHost(JSON.stringify({ 'worker-a': '   ' })),
    ).toThrow(/non-empty string/i);
    expect(() =>
      parseMcpCallbackSecretsByHost(JSON.stringify({ '': SECRET_A })),
    ).toThrow(/non-empty/i);
  });
});

describe('POST /api/webhooks/mcp_host — Multi-Host Per-Host HMAC Isolation (Slice M-1)', () => {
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

  async function startGateway(options: {
    mcpCallbackSecret?: string;
    mcpCallbackSecretsByHost?: ReadonlyMap<string, string>;
    mcpCallbackLegacyFallback?: boolean;
  }): Promise<string> {
    const ownerAuth = new OwnerAuthManager({
      nodeEnv: 'development',
      ownerAccessToken: 'owner-token-at-least-24-chars-long',
    });
    const gateway = new GatewayServer({
      brainTransport: stubTransport(),
      internalToken: 'internal-token-123',
      port: 0,
      ownerAuth,
      mcpCallbackSecret: options.mcpCallbackSecret,
      mcpCallbackSecretsByHost: options.mcpCallbackSecretsByHost,
      mcpCallbackLegacyFallback: options.mcpCallbackLegacyFallback,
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
      await cleanups.pop()?.();
    }
  });

  it('accepts valid per-host signed webhooks for worker-a and worker-b', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecretsByHost: new Map([
        ['worker-a', SECRET_A],
        ['worker-b', SECRET_B],
      ]),
    });
    const ts = String(Date.now());

    const bodyA = JSON.stringify(makeEvent('worker-a', 'evt_a_1'));
    const resA = await postWebhook(baseUrl, bodyA, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyA, SECRET_A),
      'x-neeko-mcp-host-id': 'worker-a',
    });
    expect(resA.status).toBe(202);

    const bodyB = JSON.stringify(makeEvent('worker-b', 'evt_b_1'));
    const resB = await postWebhook(baseUrl, bodyB, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyB, SECRET_B),
    });
    expect(resB.status).toBe(202);

    expect(enqueued).toHaveLength(2);
    expect(enqueued[0]?.idempotencyKey).toBe('mcp_event:worker-a:evt_a_1');
    expect(enqueued[0]?.trustLevel).toBe('untrusted');
    expect(enqueued[1]?.idempotencyKey).toBe('mcp_event:worker-b:evt_b_1');
  });

  it('rejects host A key forging host B hostId with 401 (strict per-host isolation)', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecretsByHost: new Map([
        ['worker-a', SECRET_A],
        ['worker-b', SECRET_B],
      ]),
    });
    const ts = String(Date.now());
    const forgedBody = JSON.stringify(makeEvent('worker-b', 'evt_forged_1'));

    const res = await postWebhook(baseUrl, forgedBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, forgedBody, SECRET_A),
    });
    expect(res.status).toBe(401);
    expect(enqueued).toHaveLength(0);
  });

  it('AUD-26: fail closed for unregistered hostId when per-host map is configured (no silent legacy shared-secret fallback)', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecret: SHARED_SECRET,
      mcpCallbackSecretsByHost: new Map([
        ['worker-a', SECRET_A],
        ['worker-b', SECRET_B],
      ]),
    });
    const ts = String(Date.now());

    // Registered hosts still pass with their own per-host secret
    const bodyA = JSON.stringify(makeEvent('worker-a', 'evt_reg_a'));
    const okA = await postWebhook(baseUrl, bodyA, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyA, SECRET_A),
    });
    expect(okA.status).toBe(202);

    const bodyB = JSON.stringify(makeEvent('worker-b', 'evt_reg_b'));
    const okB = await postWebhook(baseUrl, bodyB, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyB, SECRET_B),
    });
    expect(okB.status).toBe(202);

    // Signing a registered host with the shared legacy secret MUST fail 401
    const forgedShared = await postWebhook(baseUrl, bodyB, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyB, SHARED_SECRET),
    });
    expect(forgedShared.status).toBe(401);

    // Unregistered hostId signed with the valid legacy shared secret MUST fail 401
    const unknownBody = JSON.stringify(makeEvent('neeko-pc', 'evt_unknown_legacy'));
    const unknownLegacy = await postWebhook(baseUrl, unknownBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, unknownBody, SHARED_SECRET),
    });
    expect(unknownLegacy.status).toBe(401);

    // Whitespace-smuggled hostId claiming worker-b with shared secret MUST fail 401
    const smuggledBody = JSON.stringify(makeEvent(' worker-b ', 'evt_smuggle'));
    const smuggled = await postWebhook(baseUrl, smuggledBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, smuggledBody, SHARED_SECRET),
    });
    expect(smuggled.status).toBe(401);

    // Payload without a hostId, signed with the shared legacy secret, MUST fail 401
    const noHostEvent = { ...makeEvent('worker-a', 'evt_no_host') };
    delete noHostEvent.hostId;
    const noHostBody = JSON.stringify(noHostEvent);
    const noHost = await postWebhook(baseUrl, noHostBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, noHostBody, SHARED_SECRET),
    });
    expect(noHost.status).toBe(401);

    expect(enqueued).toHaveLength(2);
  });

  it('explicit legacy fallback opt-in restores shared-secret verification for unregistered hosts in per-host mode', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecret: SHARED_SECRET,
      mcpCallbackSecretsByHost: new Map([
        ['worker-a', SECRET_A],
        ['worker-b', SECRET_B],
      ]),
      mcpCallbackLegacyFallback: true,
    });
    const ts = String(Date.now());

    // Registered hosts stay isolated: worker-b cannot be signed with the shared secret
    const bodyB = JSON.stringify(makeEvent('worker-b', 'evt_fallback_b'));
    const forgedShared = await postWebhook(baseUrl, bodyB, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyB, SHARED_SECRET),
    });
    expect(forgedShared.status).toBe(401);

    // Unregistered legacy host succeeds with the shared secret when fallback is opted in
    const legacyBody = JSON.stringify(makeEvent('neeko-pc', 'evt_legacy_fallback'));
    const legacyOk = await postWebhook(baseUrl, legacyBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, legacyBody, SHARED_SECRET),
    });
    expect(legacyOk.status).toBe(202);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.idempotencyKey).toBe('mcp_event:neeko-pc:evt_legacy_fallback');
  });

  it('legacy-only mode (no per-host map) keeps shared-secret verification for any hostId', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecret: SHARED_SECRET,
      mcpCallbackSecretsByHost: new Map(),
    });
    const ts = String(Date.now());

    const legacyBody = JSON.stringify(makeEvent('neeko-pc', 'evt_legacy_only'));
    const legacyOk = await postWebhook(baseUrl, legacyBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, legacyBody, SHARED_SECRET),
    });
    expect(legacyOk.status).toBe(202);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.idempotencyKey).toBe('mcp_event:neeko-pc:evt_legacy_only');
  });

  it('AUD-26b: truncates and sanitizes untrusted hostId in rejection logs', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecretsByHost: new Map([['worker-a', SECRET_A]]),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const ts = String(Date.now());
      const longHostId = `attacker-${'A'.repeat(300)}\nforged=1`;
      const body = JSON.stringify(makeEvent(longHostId, 'evt_long_hostid'));
      const res = await postWebhook(baseUrl, body, {
        'x-neeko-mcp-timestamp': ts,
        'x-neeko-mcp-signature': sign(ts, body, SECRET_A),
      });
      expect(res.status).toBe(401);
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = String(warn.mock.calls[0]?.[0] ?? '');
      expect(logged).toContain('hostId=attacker-');
      expect(logged).not.toContain('A'.repeat(100));
      expect(logged).toContain('…(len=');
      expect(logged).not.toContain('\nforged=1');

      warn.mockClear();
      const controlBody = JSON.stringify(makeEvent('bad\nhost\tname', 'evt_ctrl_hostid'));
      const controlRes = await postWebhook(baseUrl, controlBody, {
        'x-neeko-mcp-timestamp': ts,
        'x-neeko-mcp-signature': sign(ts, controlBody, SECRET_A),
      });
      expect(controlRes.status).toBe(401);
      const controlLogged = String(warn.mock.calls[0]?.[0] ?? '');
      expect(controlLogged).toContain('hostId=bad\\x0ahost\\x09name');
      expect(controlLogged).not.toContain('\n');

      warn.mockClear();
      const noHostEvent = { ...makeEvent('worker-a', 'evt_missing_hostid') };
      delete noHostEvent.hostId;
      const noHostBody = JSON.stringify(noHostEvent);
      const noHostRes = await postWebhook(baseUrl, noHostBody, {
        'x-neeko-mcp-timestamp': ts,
        'x-neeko-mcp-signature': sign(ts, noHostBody, SECRET_A),
      });
      expect(noHostRes.status).toBe(401);
      const missingLogged = String(warn.mock.calls[0]?.[0] ?? '');
      expect(missingLogged).toContain('hostId=missing');
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects x-neeko-mcp-host-id header mismatch and empty header with 401', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecretsByHost: new Map([
        ['worker-a', SECRET_A],
        ['worker-b', SECRET_B],
      ]),
    });
    const ts = String(Date.now());
    const bodyB = JSON.stringify(makeEvent('worker-b', 'evt_mismatch_1'));

    // Even signed with valid SECRET_B, mismatched header x-neeko-mcp-host-id=worker-a MUST return 401
    const mismatch = await postWebhook(baseUrl, bodyB, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyB, SECRET_B),
      'x-neeko-mcp-host-id': 'worker-a',
    });
    expect(mismatch.status).toBe(401);

    // Explicit blank header MUST return 401
    const blankHeader = await postWebhook(baseUrl, bodyB, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, bodyB, SECRET_B),
      'x-neeko-mcp-host-id': '   ',
    });
    expect(blankHeader.status).toBe(401);

    // Unknown hostId when no shared secret is configured MUST return 401
    const unknownBody = JSON.stringify(makeEvent('worker-unknown', 'evt_unk_1'));
    const unknown = await postWebhook(baseUrl, unknownBody, {
      'x-neeko-mcp-timestamp': ts,
      'x-neeko-mcp-signature': sign(ts, unknownBody, SECRET_A),
    });
    expect(unknown.status).toBe(401);

    expect(enqueued).toHaveLength(0);
  });

  it('returns 503 when neither shared nor per-host secrets are configured', async () => {
    const baseUrl = await startGateway({
      mcpCallbackSecretsByHost: new Map(),
    });
    const body = JSON.stringify(makeEvent('worker-a', 'evt_no_sec'));
    const res = await postWebhook(baseUrl, body);
    expect(res.status).toBe(503);
  });
});
