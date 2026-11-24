import crypto from 'node:crypto';
import {
  systemClock,
  type Clock,
  type GatewayPatrolScope,
  type InboxEvent,
} from '@neeko/protocol';
import type { BrainTransport } from './brain-transport.js';
import { getLocalClockParts } from './patrol-scheduler.js';

export interface CronPatrolServiceOptions {
  readonly brainTransport: BrainTransport;
  readonly clock?: Clock;
  readonly timezone?: string;
  readonly scopes?: readonly GatewayPatrolScope[];
}

export interface CronPatrolRequest {
  readonly force?: boolean;
}

export interface CronPatrolResult {
  readonly ok: true;
  readonly action: 'patrol' | 'dreaming' | 'skipped';
  readonly reason?: 'quiet_hours';
  readonly idempotencyKey?: string;
  readonly inserted?: boolean;
}

export class CronPatrolService {
  private readonly brainTransport: BrainTransport;
  private readonly clock: Clock;
  private readonly timezone: string;
  private readonly scopes: readonly GatewayPatrolScope[];

  constructor(options: CronPatrolServiceOptions) {
    this.brainTransport = options.brainTransport;
    this.clock = options.clock ?? systemClock;
    this.timezone = options.timezone ?? 'Asia/Shanghai';
    this.scopes =
      options.scopes && options.scopes.length > 0
        ? options.scopes
        : ['github', 'email', 'website'];
  }

  public async handle(request: CronPatrolRequest = {}): Promise<CronPatrolResult> {
    const force = request.force === true;
    const now = this.clock.now();
    const nowIso = this.clock.nowIso();
    const { dateStr, hour } = getLocalClockParts(now, this.timezone);

    // GitHub Actions calls hourly. Quiet hours stay silent unless explicitly forced.
    if (!force && hour < 7) {
      if (hour !== 4) {
        return { ok: true, action: 'skipped', reason: 'quiet_hours' };
      }

      const idempotencyKey = `cron_dream:${dateStr}`;
      const event: InboxEvent = {
        id: `evt_cron_dream_${crypto.randomUUID()}`,
        source: 'timer',
        idempotencyKey,
        timestamp: nowIso,
        trustLevel: 'trusted',
        payload: { kind: 'nightly_dreaming' },
      };
      const result = await this.brainTransport.enqueueEvent(event);
      return {
        ok: true,
        action: 'dreaming',
        idempotencyKey,
        inserted: result.inserted,
      };
    }

    const idempotencyKey = force
      ? `cron_patrol_force:${dateStr}:${hour}:${this.clock.nowMs()}`
      : `cron_patrol:${dateStr}:${hour}`;
    const event: InboxEvent = {
      id: `evt_cron_patrol_${crypto.randomUUID()}`,
      source: 'timer',
      idempotencyKey,
      timestamp: nowIso,
      trustLevel: 'trusted',
      payload: {
        kind: 'gateway_patrol',
        scopes: [...this.scopes],
      },
    };
    const result = await this.brainTransport.enqueueEvent(event);
    return {
      ok: true,
      action: 'patrol',
      idempotencyKey,
      inserted: result.inserted,
    };
  }
}
