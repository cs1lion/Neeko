import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixedClock, type RemoteTaskEvent } from '@neeko/protocol';
import { verifyMcpHostSignature } from '../../../gateway/src/webhook-verify.js';
import { CallbackClient } from '../callback-client.js';

const SECRET = 'shared-callback-secret-1234567890';

function progressEvent(over: Partial<RemoteTaskEvent> = {}): RemoteTaskEvent {
  return {
    eventId: 'evt_cb_1',
    jobId: 'job_1',
    requestId: 'req_1',
    hostId: 'neeko-pc',
    timestamp: '2026-11-28T00:05:00.000Z',
    kind: 'progress',
    summary: 'building...',
    artifactRefs: [],
    ...over,
  } as RemoteTaskEvent;
}

describe('CallbackClient (HMAC wire format + retry policy)', () => {
  const clock = createFixedClock('2026-11-28T00:05:00.000Z');

  it('produces bodies whose signature passes the real Gateway verifyMcpHostSignature', async () => {
    let seenRaw = '';
    let seenTs = '';
    let seenSig = '';
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      seenRaw = String(init?.body ?? '');
      const headers = new Headers(init?.headers);
      seenTs = headers.get('x-neeko-mcp-timestamp') ?? '';
      seenSig = headers.get('x-neeko-mcp-signature') ?? '';
      return new Response('{}', { status: 202 });
    }) as unknown as typeof fetch;

    const client = new CallbackClient({ secret: SECRET, clock, fetchFn });
    const result = await client.send('https://gateway.test/api/webhooks/mcp_host', progressEvent());

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(1);
    // Byte-level compatibility with apps/gateway webhook-verify.ts:
    expect(
      verifyMcpHostSignature(Buffer.from(seenRaw), seenTs, seenSig, SECRET, {
        nowMs: clock.nowMs(),
        maxSkewMs: 300_000,
      }),
    ).toBe(true);
    // Wrong secret must NOT verify (guards against accidental passthrough).
    expect(
      verifyMcpHostSignature(Buffer.from(seenRaw), seenTs, seenSig, 'wrong-secret', {
        nowMs: clock.nowMs(),
      }),
    ).toBe(false);
  });

  it('retries 5xx with backoff and succeeds on the second attempt', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      if (calls === 1) return new Response('upstream down', { status: 502 });
      return new Response('{}', { status: 202 });
    }) as unknown as typeof fetch;

    const client = new CallbackClient({
      secret: SECRET,
      clock,
      fetchFn,
      backoffBaseMs: 500,
      backoffFactors: [500, 1_500, 3_000],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    const result = await client.send('https://gateway.test/api/webhooks/mcp_host', progressEvent());

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(2);
    expect(sleeps).toEqual([500]);
  });

  it('retries network errors (fetch rejection) with backoff, re-signing each attempt', async () => {
    const sleeps: number[] = [];
    const seenTs: string[] = [];
    const seenSig: string[] = [];
    let calls = 0;
    const retryClock = createFixedClock('2026-11-28T00:05:00.000Z');
    const fetchFn = (async (_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      const headers = new Headers(init?.headers);
      seenTs.push(headers.get('x-neeko-mcp-timestamp') ?? '');
      seenSig.push(headers.get('x-neeko-mcp-signature') ?? '');
      if (calls <= 2) {
        throw new TypeError('fetch failed: connect ECONNREFUSED 127.0.0.1:4101');
      }
      return new Response('{}', { status: 202 });
    }) as unknown as typeof fetch;

    const client = new CallbackClient({
      secret: SECRET,
      clock: retryClock,
      fetchFn,
      maxAttempts: 4,
      backoffFactors: [500, 1_500, 3_000],
      sleep: async (ms) => {
        sleeps.push(ms);
        retryClock.advanceMs(ms);
      },
    });
    const result = await client.send('https://gateway.test/api/webhooks/mcp_host', progressEvent());

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(3);
    expect(result.status).toBe(202);
    expect(calls).toBe(3);
    expect(sleeps).toEqual([500, 1_500]);
    expect(seenTs).toHaveLength(3);
    expect(new Set(seenTs).size).toBe(3);
    for (let i = 0; i < 3; i += 1) {
      expect(
        verifyMcpHostSignature(
          Buffer.from(JSON.stringify(progressEvent())),
          seenTs[i] ?? '',
          seenSig[i] ?? '',
          SECRET,
          { nowMs: retryClock.nowMs(), maxSkewMs: 5 * 60_000 },
        ),
      ).toBe(true);
    }
  });

  it('exhausts attempts on persistent network errors without throwing', async () => {
    const sleeps: number[] = [];
    const logs: string[] = [];
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      throw new TypeError('fetch failed: socket hang up');
    }) as unknown as typeof fetch;
    const client = new CallbackClient({
      secret: SECRET,
      clock,
      fetchFn,
      maxAttempts: 3,
      backoffFactors: [500, 1_500, 3_000],
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      onLog: (line) => logs.push(line),
    });
    const result = await client.send('https://gateway.test/api/webhooks/mcp_host', progressEvent());

    expect(result.delivered).toBe(false);
    expect(result.attempts).toBe(3);
    expect(result.status).toBeNull();
    expect(result.error).toContain('socket hang up');
    expect(calls).toBe(3);
    expect(sleeps).toEqual([500, 1_500]);
    expect(logs.some((l) => l.includes('delivery failed after 3 attempts'))).toBe(true);
  });

  it('re-signs a fresh timestamp on retry after the skew window (AUD-27)', async () => {
    const skewMs = 5 * 60_000;
    const retryClock = createFixedClock('2026-11-28T00:05:00.000Z');
    const seenTs: string[] = [];
    const seenSig: string[] = [];
    const seenRaw: string[] = [];
    let calls = 0;
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      const headers = new Headers(init?.headers);
      seenRaw.push(String(init?.body ?? ''));
      seenTs.push(headers.get('x-neeko-mcp-timestamp') ?? '');
      seenSig.push(headers.get('x-neeko-mcp-signature') ?? '');
      if (calls === 1) return new Response('upstream down', { status: 500 });
      return new Response('{}', { status: 202 });
    }) as unknown as typeof fetch;

    const client = new CallbackClient({
      secret: SECRET,
      clock: retryClock,
      fetchFn,
      backoffFactors: [500, 1_500, 3_000],
      sleep: async () => {
        // Advance past the 5-minute skew window before the second attempt.
        retryClock.advanceMs(skewMs + 60_000);
      },
    });
    const result = await client.send('https://gateway.test/api/webhooks/mcp_host', progressEvent());

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(2);
    expect(calls).toBe(2);
    // Body is byte-identical between attempts; timestamp advances per attempt.
    const raw0 = seenRaw[0] ?? '';
    const raw1 = seenRaw[1] ?? '';
    const ts0 = seenTs[0] ?? '';
    const ts1 = seenTs[1] ?? '';
    const sig0 = seenSig[0] ?? '';
    const sig1 = seenSig[1] ?? '';
    expect(raw1).toBe(raw0);
    expect(ts1).not.toBe(ts0);
    expect(Number(ts1)).toBe(retryClock.nowMs());
    // Second attempt's signature matches the fresh timestamp and verifies.
    expect(
      verifyMcpHostSignature(Buffer.from(raw1), ts1, sig1, SECRET, {
        nowMs: retryClock.nowMs(),
        maxSkewMs: skewMs,
      }),
    ).toBe(true);
    // The stale first-attempt signature must NOT verify against the later time.
    expect(
      verifyMcpHostSignature(Buffer.from(raw1), ts0, sig0, SECRET, {
        nowMs: retryClock.nowMs(),
        maxSkewMs: skewMs,
      }),
    ).toBe(false);
  });

  it('never retries 4xx and reports the rejection', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response('{"error":"Invalid MCP host webhook signature"}', { status: 401 });
    }) as unknown as typeof fetch;

    const client = new CallbackClient({
      secret: SECRET,
      clock,
      fetchFn,
      sleep: async () => undefined,
    });
    const result = await client.send('https://gateway.test/api/webhooks/mcp_host', progressEvent());

    expect(result.delivered).toBe(false);
    expect(result.status).toBe(401);
    expect(calls).toBe(1);
  });

  it('exhausts attempts on persistent 5xx without throwing, logging a reconcile hint', async () => {
    const logs: string[] = [];
    const fetchFn = (async () => new Response('boom', { status: 500 })) as unknown as typeof fetch;
    const client = new CallbackClient({
      secret: SECRET,
      clock,
      fetchFn,
      maxAttempts: 3,
      backoffFactors: [500, 1_500, 3_000],
      sleep: async () => undefined,
      onLog: (line) => logs.push(line),
    });
    const result = await client.send('https://gateway.test/api/webhooks/mcp_host', progressEvent());

    expect(result.delivered).toBe(false);
    expect(result.attempts).toBe(3);
    expect(logs.some((l) => l.includes('polling'))).toBe(true);
  });

  it('locally rejects malformed events without any network call', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}', { status: 202 }));
    const client = new CallbackClient({
      secret: SECRET,
      clock,
      fetchFn: fetchSpy as unknown as typeof fetch,
    });
    const result = await client.send(
      'https://gateway.test/api/webhooks/mcp_host',
      { kind: 'completed' } as unknown as RemoteTaskEvent, // missing required fields
    );

    expect(result.delivered).toBe(false);
    expect(result.error).toMatch(/invalid_event/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
