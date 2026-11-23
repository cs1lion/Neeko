import { BrainCooldownError, createFixedClock, type InboxEvent } from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { GatewayPatrolScheduler } from '../patrol-scheduler.js';
import { InstaBoxWakeController } from '../wake-controller.js';

describe('Step 4 T4 — InstaBoxWakeController & Anti-Cooldown GatewayPatrolScheduler', () => {
  it('deduplicates concurrent wakes, caches short active window, and surfaces 409 machine_cooldown as BrainCooldownError', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    let healthCalls = 0;
    let wakeCalls = 0;
    let phase: 'waking' | 'awake' | 'cooldown' = 'waking';

    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/internal/health')) {
        healthCalls += 1;
        if (phase === 'awake') {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return new Response('Offline', { status: 503 });
      }
      if (url.endsWith('/v1/machines/m_neeko/wake')) {
        wakeCalls += 1;
        if (phase === 'cooldown') {
          return new Response(
            JSON.stringify({
              error: {
                code: 'machine_cooldown',
                message: 'Machine is in max-run cooldown',
                retryAfterSeconds: 600,
              },
            }),
            { status: 409, headers: { 'retry-after': '600' } },
          );
        }
        phase = 'awake';
        return new Response(JSON.stringify({ state: 'running' }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const controller = new InstaBoxWakeController({
      machineId: 'm_neeko',
      apiKey: 'ibk_test',
      brainBaseUrl: 'https://4101-m-neeko.instabox.sh',
      internalToken: 'internal-tok',
      clock,
      fetchFn: mockFetch,
      activeWindowMs: 15_000,
    });

    // Concurrent calls merge into single wake flight
    await Promise.all([controller.ensureAwake(), controller.ensureAwake(), controller.ensureAwake()]);
    expect(wakeCalls).toBe(1);

    // Within 15s active window, ensureAwake short-circuits without hitting health or wake
    const healthBefore = healthCalls;
    clock.advanceMs(5_000);
    await controller.ensureAwake();
    expect(healthCalls).toBe(healthBefore);

    // Move past active window & simulate 409 machine_cooldown
    clock.advanceMs(20_000);
    phase = 'cooldown';
    await expect(controller.ensureAwake()).rejects.toBeInstanceOf(BrainCooldownError);

    const status = await controller.getStatus();
    expect(status.state).toBe('cooldown');
    expect(status.retryAfterSeconds).toBeGreaterThan(0);

    // During cached cooldown window, ensureAwake fails fast without spamming InstaBox API
    const wakeBeforeCooldownRetry = wakeCalls;
    await expect(controller.ensureAwake()).rejects.toBeInstanceOf(BrainCooldownError);
    expect(wakeCalls).toBe(wakeBeforeCooldownRetry);
  });

  it('clamps patrol interval >= 45m (default 60m), silences 00:00-07:00 except 04:00 Dreaming', async () => {
    const enqueued: InboxEvent[] = [];
    const mockTransport: BrainTransport = {
      healthCheck: async () => true,
      getSnapshot: async () => {
        throw new Error('unused');
      },
      enqueueEvent: async (evt) => {
        enqueued.push(evt);
        return { inserted: true };
      },
      simulate: async () => ({ eventId: 'e1', inserted: true }),
      debugEmotion: async () => ({}),
      debugDreaming: async () => ({}),
    };

    // Start at 23:50 UTC -> 07:50 Asia/Shanghai
    const clock = createFixedClock('2026-11-22T23:50:00.000Z');
    const scheduler = new GatewayPatrolScheduler({
      brainTransport: mockTransport,
      clock,
      timezone: 'Asia/Shanghai',
      intervalMinutes: 15, // MUST be clamped up to >= 45m!
      scopes: ['github', 'email', 'website'],
    });
    expect(scheduler.effectiveIntervalMinutes).toBe(45);

    // 07:50 CST -> triggers 1 daytime patrol
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.payload.kind).toBe('gateway_patrol');

    // 30 minutes later (08:20 CST) -> NOT due yet because interval was clamped to 45m
    clock.advanceMs(30 * 60_000);
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(1);

    // 20 minutes later (08:40 CST, 50m elapsed) -> triggers 2nd daytime patrol
    clock.advanceMs(20 * 60_000);
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(2);

    // Jump to 02:00 CST next night (18:00 UTC) -> quiet hours: NO routine patrol
    clock.setNow('2026-11-23T18:00:00.000Z');
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(2);

    // Jump to 04:00 CST (20:00 UTC) -> triggers 1 Dreaming pulse only
    clock.setNow('2026-11-23T20:00:00.000Z');
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(3);
    expect(enqueued[2]?.payload.kind).toBe('nightly_dreaming');

    // Still 04:15 CST -> idempotent, does NOT trigger second Dreaming on same day
    clock.setNow('2026-11-23T20:15:00.000Z');
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(3);
  });
});
