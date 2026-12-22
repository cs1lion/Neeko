import { describe, expect, it } from 'vitest';
import {
  buildModelPoolConfigFromEnv,
  classifyProviderError,
  InMemoryModelPoolStore,
  ModelPool,
  nextPacificMidnightMs,
  QuotaExhaustedError,
  SqliteModelPoolStore,
  type ModelPoolConfig,
} from '../index.js';

function createClock(startMs: number) {
  let now = startMs;
  return {
    nowMs: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

const BASE_CONFIG: ModelPoolConfig = {
  credentials: {
    'google-a': { id: 'google-a', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_A' },
    'google-b': { id: 'google-b', provider: 'google', apiKeyEnv: 'NEEKO_GOOGLE_KEY_B' },
    fallback: {
      id: 'fallback',
      provider: 'openai-compatible',
      apiKeyEnv: 'NEEKO_LLM_API_KEY',
      baseUrl: 'https://api.example.com/v1',
    },
  },
  profiles: {
    'text.reason': [
      { model: 'gemini-4-hydrogen', transport: 'google-openai-compat', credentials: ['google-a', 'google-b'], supportsTools: true },
      { model: 'gemini-3.8-flash', transport: 'google-openai-compat', credentials: ['google-a', 'google-b'], supportsTools: true },
      { model: 'fallback-chat', transport: 'openai-compat', credentials: ['fallback'], supportsTools: false },
    ],
    embedding: [
      {
        model: 'gemini-embedding-2',
        transport: 'google-embedding',
        credentials: ['google-a', 'google-b'],
        crossModelCompatible: false,
      },
      {
        model: 'gemini-embedding-001',
        transport: 'google-embedding',
        credentials: ['google-a', 'google-b'],
        crossModelCompatible: false,
      },
    ],
  },
};

describe('ModelPool & Error Classifier', () => {
  it('rotates healthy keys of the highest-priority model before downgrading to an older model', () => {
    const clock = createClock(Date.parse('2026-12-20T18:00:00Z'));
    const pool = new ModelPool({ config: BASE_CONFIG, clock });

    const l1 = pool.acquire({ profile: 'text.reason' });
    expect(l1.lane.model).toBe('gemini-4-hydrogen');
    expect(l1.lane.credentialId).toBe('google-a');

    // Concurrent request should pick google-b of the SAME model (least in-flight).
    const l2 = pool.acquire({ profile: 'text.reason' });
    expect(l2.lane.model).toBe('gemini-4-hydrogen');
    expect(l2.lane.credentialId).toBe('google-b');

    l1.release({ ok: true, usage: { inputTokens: 10, outputTokens: 5 } });
    l2.release({ ok: true, usage: { inputTokens: 20, outputTokens: 8 } });

    // Exhaust google-a daily quota on gemini-4-hydrogen -> must switch to google-b on SAME model first.
    const l3 = pool.acquire({ profile: 'text.reason' });
    l3.release({
      ok: false,
      error: classifyProviderError(
        {
          httpStatus: 429,
          bodyText: JSON.stringify({
            error: {
              code: 429,
              status: 'RESOURCE_EXHAUSTED',
              message: 'Quota exceeded for GenerateRequestsPerDayPerProjectPerModel-FreeTier',
              details: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
            },
          }),
        },
        clock.nowMs(),
      ),
    });

    const l4 = pool.acquire({ profile: 'text.reason' });
    expect(l4.lane.model).toBe('gemini-4-hydrogen');
    expect(l4.lane.credentialId).toBe('google-b');
    l4.release({
      ok: false,
      error: { errorClass: 'daily_exhausted', httpStatus: 429, reason: 'daily' },
    });

    // Both keys exhausted on hydrogen -> must downgrade to gemini-3.8-flash!
    const l5 = pool.acquire({ profile: 'text.reason' });
    expect(l5.lane.model).toBe('gemini-3.8-flash');
    l5.release({ ok: true });
  });

  it('distinguishes PerDay vs PerMinute, 401/403 credential disable, 404 lane disable, and 400 non-failover', () => {
    const nowMs = Date.parse('2026-12-20T18:00:00Z');

    const perDay = classifyProviderError(
      {
        httpStatus: 429,
        bodyText: JSON.stringify({
          error: {
            status: 'RESOURCE_EXHAUSTED',
            details: [{ violations: [{ quotaId: 'GenerateRequestsPerDay' }] }],
          },
        }),
      },
      nowMs,
    );
    expect(perDay.errorClass).toBe('daily_exhausted');
    expect(perDay.retryAfterMs).toBeGreaterThanOrEqual(nextPacificMidnightMs(nowMs) - nowMs - 1000);

    const perMinute = classifyProviderError(
      {
        httpStatus: 429,
        retryAfterHeader: '12',
        bodyText: JSON.stringify({
          error: {
            status: 'RESOURCE_EXHAUSTED',
            details: [{ violations: [{ quotaId: 'GenerateRequestsPerMinute' }] }],
          },
        }),
      },
      nowMs,
    );
    expect(perMinute.errorClass).toBe('rate_limited');
    expect(perMinute.retryAfterMs).toBe(12_000);

    const badKey = classifyProviderError(
      { httpStatus: 403, bodyText: JSON.stringify({ error: { message: 'API_KEY_INVALID' } }) },
      nowMs,
    );
    expect(badKey.errorClass).toBe('credential_invalid');

    const notFound = classifyProviderError({ httpStatus: 404, bodyText: 'model not found' }, nowMs);
    expect(notFound.errorClass).toBe('model_unavailable');

    const safety = classifyProviderError({ httpStatus: 400, bodyText: 'SAFETY blocked' }, nowMs);
    expect(safety.errorClass).toBe('bad_request');
  });

  it('disables entire credential on 401/403 and only a single lane on 404', () => {
    const clock = createClock(Date.parse('2026-12-20T18:00:00Z'));
    const pool = new ModelPool({ config: BASE_CONFIG, clock });

    const a1 = pool.acquire({ profile: 'text.reason' });
    expect(a1.lane.credentialId).toBe('google-a');
    a1.release({ ok: false, error: { errorClass: 'credential_invalid', httpStatus: 401, reason: 'bad' } });

    // google-a must be skipped across ALL models!
    const snap = pool.getSnapshot();
    expect(snap.credentials.find((c) => c.id === 'google-a')?.disabled).toBe(true);
    const next = pool.acquire({ profile: 'text.reason' });
    expect(next.lane.credentialId).toBe('google-b');
    // 404 disables only google-b on hydrogen; google-b remains usable on 3.8-flash!
    next.release({ ok: false, error: { errorClass: 'model_unavailable', httpStatus: 404, reason: '404' } });

    const next2 = pool.acquire({ profile: 'text.reason' });
    expect(next2.lane.model).toBe('gemini-3.8-flash');
    expect(next2.lane.credentialId).toBe('google-b');
    next2.release({ ok: true });
  });

  it('supports single-flight half-open recovery and throws QuotaExhaustedError when all lanes blocked', () => {
    const clock = createClock(Date.parse('2026-12-20T18:00:00Z'));
    const pool = new ModelPool({ config: BASE_CONFIG, clock });

    // Exhaust all tool-capable lanes (skips fallback which has supportsTools: false).
    for (let i = 0; i < 4; i += 1) {
      const lease = pool.acquire({ profile: 'text.reason', requireTools: true });
      lease.release({
        ok: false,
        error: { errorClass: 'rate_limited', httpStatus: 429, retryAfterMs: 30_000, reason: 'rpm' },
      });
    }

    expect(() => pool.acquire({ profile: 'text.reason', requireTools: true })).toThrow(QuotaExhaustedError);

    // Advance past cooldown -> half-open probe allows one request at a time per lane.
    clock.advance(31_000);
    const p1 = pool.acquire({ profile: 'text.reason', requireTools: true });
    expect(p1.attemptProbe).toBe(true);
    const p2 = pool.acquire({ profile: 'text.reason', requireTools: true });
    expect(p2.lane.laneId).not.toBe(p1.lane.laneId);
    p1.release({ ok: true });
    p2.release({ ok: true });
    expect(pool.getSnapshot().profiles['text.reason']![0]!.state).toBe('ready');
  });

  it('persists exhausted state and usage counters across restarts via SQLite (zero keys stored)', () => {
    const clock = createClock(Date.parse('2026-12-20T18:00:00Z'));
    const store = new SqliteModelPoolStore(':memory:');
    const pool1 = new ModelPool({ config: BASE_CONFIG, store, clock });

    const lease = pool1.acquire({ profile: 'text.reason' });
    lease.release({
      ok: false,
      error: { errorClass: 'daily_exhausted', httpStatus: 429, retryAfterMs: 6 * 3_600_000, reason: 'rpd' },
      usage: { requests: 1, inputTokens: 100, outputTokens: 20 },
    });

    // Reload against the same SQLite store -> google-a hydrogen stays exhausted!
    const pool2 = new ModelPool({ config: BASE_CONFIG, store, clock });
    const next = pool2.acquire({ profile: 'text.reason' });
    expect(next.lane.model).toBe('gemini-4-hydrogen');
    expect(next.lane.credentialId).toBe('google-b');
    next.release({ ok: true });

    const snap = pool2.getSnapshot();
    const hydrogenA = snap.profiles['text.reason']!.find((l) => l.credentialId === 'google-a' && l.model === 'gemini-4-hydrogen');
    expect(hydrogenA?.state).toBe('exhausted');
    expect(hydrogenA?.inputTokensToday).toBe(100);
    expect(JSON.stringify(snap)).not.toContain('sk-');
    store.close();
  });

  it('keeps embedding pool strictly same-model across keys and auto-discovers env vars', () => {
    const pool = new ModelPool({
      config: buildModelPoolConfigFromEnv({
        NEEKO_GOOGLE_KEY_A: 'ibsec_a',
        NEEKO_GOOGLE_KEY_B: 'ibsec_b',
        NEEKO_AGNES_API_KEY: 'ibsec_agnes',
        NEEKO_OPENROUTER_API_KEY: 'ibsec_or',
        NEEKO_LLM_API_KEY: 'ibsec_llm',
        NEEKO_LLM_BASE_URL: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
        NEEKO_LLM_MODEL: 'spark-x2.6-4b',
      }),
      store: new InMemoryModelPoolStore(),
    });

    const snap = pool.getSnapshot();
    expect(snap.credentials.map((c) => c.id)).toContain('google-a');
    expect(snap.credentials.map((c) => c.id)).toContain('google-b');
    expect(snap.credentials.map((c) => c.id)).toContain('agnes-free');
    expect(snap.credentials.map((c) => c.id)).toContain('openrouter-free');
    expect(snap.credentials.map((c) => c.id)).toContain('primary-llm');
    expect(snap.profiles['text.reason']![0]!.model).toBe('gemini-4-helium');
    expect(snap.profiles['text.reason']!.some((l) => l.model === 'agnes-3.0-flash')).toBe(true);
    expect(snap.profiles['text.reason']!.some((l) => l.model === 'openrouter/free')).toBe(true);
    expect(snap.profiles['text.reason']!.at(-1)!.model).toBe('spark-x2.6-4b');
    expect(snap.profiles.decision![0]!.model).toBe('gemini-decision-2');

    // Enforce sameModelOnly for embeddings: never mix vector spaces!
    const e1 = pool.acquire({ profile: 'embedding', sameModelOnly: true });
    e1.release({ ok: false, error: { errorClass: 'daily_exhausted', reason: 'rpd' } });
    const e2 = pool.acquire({ profile: 'embedding', sameModelOnly: true });
    expect(e2.lane.model).toBe(e1.lane.model);
    e2.release({ ok: false, error: { errorClass: 'daily_exhausted', reason: 'rpd' } });
    expect(() => pool.acquire({ profile: 'embedding', sameModelOnly: true })).toThrow(QuotaExhaustedError);
  });

  it('unwraps Google OpenAI-compat top-level JSON array 429 bodies and marks daily quota exhausted', () => {
    const clock = createClock(Date.parse('2026-12-22T00:45:00Z'));
    const bodyText = JSON.stringify([
      {
        error: {
          code: 429,
          message:
            'You exceeded your current quota, please check your plan and billing details. ' +
            'For more information on this error, head to: https://aistudio.google.com/docs/rate-limits. ' +
            'To monitor your current usage, head to: https://aistudio.google.com/rate-limit. \n' +
            '* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, ' +
            'limit: 20, model: gemini-helium, description: Generate content requests per day limit exceeded on Free Tier.\n' +
            'Please retry in 7h14m59.523962473s.',
          status: 'RESOURCE_EXHAUSTED',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [
                {
                  description: 'Generate content requests per day limit exceeded on Free Tier.',
                  quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
                  quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
                  quotaValue: '20',
                },
              ],
            },
            {
              '@type': 'type.googleapis.com/google.rpc.RetryInfo',
              retryDelay: '26099s',
            },
          ],
        },
      },
    ]);

    const classified = classifyProviderError({ httpStatus: 429, bodyText }, clock.nowMs());
    expect(classified.errorClass).toBe('daily_exhausted');
    expect(classified.retryAfterMs).toBe(26_099_000);
    expect(classified.reason).toBe('GenerateRequestsPerDayPerProjectPerModel-FreeTier');

    const pool = new ModelPool({ config: BASE_CONFIG, clock });
    const l1 = pool.acquire({ profile: 'text.reason' });
    expect(l1.lane.model).toBe('gemini-4-hydrogen');
    expect(l1.lane.credentialId).toBe('google-a');
    l1.release({ ok: false, error: classified });

    const snap = pool.getSnapshot();
    const exhaustedLane = snap.profiles['text.reason']!.find(
      (l) => l.model === 'gemini-4-hydrogen' && l.credentialId === 'google-a',
    );
    expect(exhaustedLane?.state).toBe('exhausted');

    // Even after 5 minutes, the daily-exhausted lane must remain skipped (not half-open probed).
    clock.advance(5 * 60_000);
    const l2 = pool.acquire({ profile: 'text.reason' });
    expect(l2.lane.laneId).not.toBe(l1.lane.laneId);
    l2.release({ ok: true });
  });

  it('enters cooldown after 2 consecutive transient failures', () => {
    const clock = createClock(Date.parse('2026-12-20T18:00:00Z'));
    const pool = new ModelPool({ config: BASE_CONFIG, clock });

    const first = pool.acquire({ profile: 'text.reason' });
    first.release({
      ok: false,
      error: { errorClass: 'transient', httpStatus: 503, reason: 'upstream_503' },
    });
    const afterFirst = pool
      .getSnapshot()
      .profiles['text.reason']!.find((l) => l.laneId === first.lane.laneId)!;
    expect(afterFirst.state).toBe('ready');
    expect(afterFirst.consecutiveFailures).toBe(1);

    const second = pool.acquire({ profile: 'text.reason' });
    expect(second.lane.laneId).toBe(first.lane.laneId);
    second.release({
      ok: false,
      error: { errorClass: 'transient', httpStatus: 503, reason: 'upstream_503' },
    });
    const afterSecond = pool
      .getSnapshot()
      .profiles['text.reason']!.find((l) => l.laneId === first.lane.laneId)!;
    expect(afterSecond.state).toBe('cooldown');
    expect(afterSecond.consecutiveFailures).toBe(2);
  });
});
