import { BrainCooldownError, createFixedClock, type InboxEvent } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { CronPatrolService } from '../cron-patrol.js';
import { GatewayServer } from '../gateway-server.js';
import { GatewayPatrolScheduler } from '../patrol-scheduler.js';
import { InstaBoxWakeController } from '../wake-controller.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function createStubBrainTransport(events: InboxEvent[]): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('unused');
    },
    enqueueEvent: async (event) => {
      events.push(event);
      return { inserted: true };
    },
    simulate: async () => ({ eventId: 'evt_sim', inserted: true }),
    debugEmotion: async () => ({ ok: true }),
    debugDreaming: async () => ({ triggered: true }),
  };
}

describe('Single-box external cron patrol', () => {
  it('silences 00:00–07:00 Beijing time, fires nightly dreaming at 04:00, and patrols otherwise', async () => {
    const events: InboxEvent[] = [];
    const clock = createFixedClock('2026-11-23T19:00:00.000Z');
    const service = new CronPatrolService({
      brainTransport: createStubBrainTransport(events),
      clock,
      timezone: 'Asia/Shanghai',
    });

    const quiet = await service.handle();
    expect(quiet).toMatchObject({ ok: true, action: 'skipped', reason: 'quiet_hours' });
    expect(events).toHaveLength(0);

    clock.setNow('2026-11-23T20:00:00.000Z');
    const dream = await service.handle();
    expect(dream).toMatchObject({ ok: true, action: 'dreaming', idempotencyKey: 'cron_dream:2026-11-24' });
    expect(events[0]?.payload.kind).toBe('nightly_dreaming');
    expect(events[0]?.source).toBe('timer');

    clock.setNow('2026-11-23T21:00:00.000Z');
    const quietAgain = await service.handle();
    expect(quietAgain).toMatchObject({ action: 'skipped', reason: 'quiet_hours' });
    expect(events).toHaveLength(1);

    clock.setNow('2026-11-24T01:00:00.000Z');
    const patrol = await service.handle();
    expect(patrol).toMatchObject({ action: 'patrol', idempotencyKey: 'cron_patrol:2026-11-24:9' });
    expect(events[1]?.payload.kind).toBe('gateway_patrol');
    expect(events[1]?.payload).toMatchObject({ scopes: ['github', 'email', 'website'] });
  });

  it('allows force to override the quiet window with a distinct idempotency key', async () => {
    const events: InboxEvent[] = [];
    const clock = createFixedClock('2026-11-23T19:30:00.000Z');
    const service = new CronPatrolService({
      brainTransport: createStubBrainTransport(events),
      clock,
      timezone: 'Asia/Shanghai',
    });

    const forced = await service.handle({ force: true });
    expect(forced).toMatchObject({ action: 'patrol' });
    expect(forced.idempotencyKey).toContain('cron_patrol_force:2026-11-24:3:');
    expect(events).toHaveLength(1);
    expect(events[0]?.payload.kind).toBe('gateway_patrol');
  });

  it('protects POST /internal/cron-patrol with timing-safe Bearer auth and validates force', async () => {
    const calls: unknown[] = [];
    const gateway = new GatewayServer({
      brainTransport: createStubBrainTransport([]),
      internalToken: 'internal-token-123',
      port: 0,
      onCronPatrol: (request) => {
        calls.push(request);
        return request.force
          ? { ok: true, action: 'patrol' as const }
          : { ok: true, action: 'skipped' as const, reason: 'quiet_hours' as const };
      },
    });
    const addr = await gateway.start();
    cleanups.push(() => gateway.stop());

    const noAuth = await fetch(`${addr.url}/internal/cron-patrol`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ force: true }),
    });
    expect(noAuth.status).toBe(401);

    const wrongAuth = await fetch(`${addr.url}/internal/cron-patrol`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer wrong-token',
      },
      body: JSON.stringify({ force: true }),
    });
    expect(wrongAuth.status).toBe(401);

    const good = await fetch(`${addr.url}/internal/cron-patrol`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer internal-token-123',
      },
      body: JSON.stringify({ force: true }),
    });
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ ok: true, action: 'patrol' });
    expect(calls).toHaveLength(1);

    const invalid = await fetch(`${addr.url}/internal/cron-patrol`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer internal-token-123',
      },
      body: JSON.stringify({ force: 'yes' }),
    });
    expect(invalid.status).toBe(400);

    const unconfigured = new GatewayServer({
      brainTransport: createStubBrainTransport([]),
      internalToken: 'internal-token-123',
      port: 0,
    });
    const unconfiguredAddr = await unconfigured.start();
    cleanups.push(() => unconfigured.stop());
    const noCallback = await fetch(`${unconfiguredAddr.url}/internal/cron-patrol`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer internal-token-123',
      },
      body: JSON.stringify({}),
    });
    expect(noCallback.status).toBe(503);
  });
});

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

    await Promise.all([controller.ensureAwake(), controller.ensureAwake(), controller.ensureAwake()]);
    expect(wakeCalls).toBe(1);

    const healthBefore = healthCalls;
    clock.advanceMs(5_000);
    await controller.ensureAwake();
    expect(healthCalls).toBe(healthBefore);

    clock.advanceMs(20_000);
    phase = 'cooldown';
    await expect(controller.ensureAwake()).rejects.toBeInstanceOf(BrainCooldownError);

    const status = await controller.getStatus();
    expect(status.state).toBe('cooldown');
    expect(status.retryAfterSeconds).toBeGreaterThan(0);

    const wakeBeforeCooldownRetry = wakeCalls;
    await expect(controller.ensureAwake()).rejects.toBeInstanceOf(BrainCooldownError);
    expect(wakeCalls).toBe(wakeBeforeCooldownRetry);
  });

  it('clamps patrol interval >= 45m (default 60m), silences 00:00-07:00 except 04:00 Dreaming', async () => {
    const enqueued: InboxEvent[] = [];
    const mockTransport = createStubBrainTransport(enqueued);

    const clock = createFixedClock('2026-11-22T23:50:00.000Z');
    const scheduler = new GatewayPatrolScheduler({
      brainTransport: mockTransport,
      clock,
      timezone: 'Asia/Shanghai',
      intervalMinutes: 15,
      scopes: ['github', 'email', 'website'],
    });
    expect(scheduler.effectiveIntervalMinutes).toBe(45);

    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.payload.kind).toBe('gateway_patrol');

    clock.advanceMs(30 * 60_000);
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(1);

    clock.advanceMs(20 * 60_000);
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(2);

    clock.setNow('2026-11-23T18:00:00.000Z');
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(2);

    clock.setNow('2026-11-23T20:00:00.000Z');
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(3);
    expect(enqueued[2]?.payload.kind).toBe('nightly_dreaming');

    clock.setNow('2026-11-23T20:15:00.000Z');
    await scheduler.evaluateOnce();
    expect(enqueued).toHaveLength(3);
  });
});
