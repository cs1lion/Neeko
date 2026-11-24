import crypto from 'node:crypto';
import {
  systemClock,
  type Clock,
  type GatewayPatrolScope,
  type InboxEvent,
} from '@neeko/protocol';
import type { BrainTransport } from './brain-transport.js';

export const MIN_PATROL_INTERVAL_MINUTES = 45 as const;

export interface GatewayPatrolSchedulerOptions {
  readonly brainTransport: BrainTransport;
  readonly clock?: Clock;
  readonly timezone?: string;
  readonly intervalMinutes?: number;
  readonly scopes?: readonly GatewayPatrolScope[];
  readonly dreamingHour?: number;
  readonly tickPeriodMs?: number;
}

export function getLocalClockParts(date: Date, timezone: string): {
  readonly dateStr: string;
  readonly hour: number;
} {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  let year = '1970';
  let month = '01';
  let day = '01';
  let hour = 0;
  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    else if (p.type === 'month') month = p.value;
    else if (p.type === 'day') day = p.value;
    else if (p.type === 'hour') hour = Number(p.value) % 24;
  }
  return { dateStr: `${year}-${month}-${day}`, hour };
}

/**
 * Anti-max-run-cooldown pulse scheduler:
 * - Clamps daytime patrol interval >= 45m (default 60m) during 07:00-23:59
 * - Completely halts routine patrols during 00:00-06:59, triggering ONLY 1 Dreaming pulse at 04:00
 * So InstaBox always gets >= 30m idle time to enter zero-cooldown auto-pause.
 */
export class GatewayPatrolScheduler {
  public readonly effectiveIntervalMinutes: number;
  private readonly brainTransport: BrainTransport;
  private readonly clock: Clock;
  private readonly timezone: string;
  private readonly scopes: readonly GatewayPatrolScope[];
  private readonly dreamingHour: number;
  private readonly tickPeriodMs: number;

  private lastPatrolMs: number | null = null;
  private lastDreamingDate: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: GatewayPatrolSchedulerOptions) {
    this.brainTransport = options.brainTransport;
    this.clock = options.clock ?? systemClock;
    this.timezone = options.timezone ?? 'Asia/Shanghai';
    this.effectiveIntervalMinutes = Math.max(
      MIN_PATROL_INTERVAL_MINUTES,
      Math.floor(options.intervalMinutes ?? 60),
    );
    this.scopes =
      options.scopes && options.scopes.length > 0
        ? options.scopes
        : ['github', 'email', 'website'];
    this.dreamingHour = options.dreamingHour ?? 4;
    this.tickPeriodMs = options.tickPeriodMs ?? 60_000;
  }

  public start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.evaluateOnce().catch(() => {});
    }, this.tickPeriodMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  public async evaluateOnce(): Promise<'patrol' | 'dreaming' | 'idle'> {
    const now = this.clock.now();
    const nowMs = this.clock.nowMs();
    const nowIso = this.clock.nowIso();
    const { dateStr, hour } = getLocalClockParts(now, this.timezone);

    // Quiet window: 00:00-06:59 -> NEVER trigger routine patrols; only 1 Dreaming pulse at dreamingHour
    if (hour < 7) {
      if (hour === this.dreamingHour && this.lastDreamingDate !== dateStr) {
        this.lastDreamingDate = dateStr;
        const dreamEvent: InboxEvent = {
          id: `evt_sched_dream_${crypto.randomUUID()}`,
          source: 'timer',
          idempotencyKey: `sched_dream:${dateStr}`,
          timestamp: nowIso,
          trustLevel: 'trusted',
          payload: { kind: 'nightly_dreaming' },
        };
        await this.brainTransport.enqueueEvent(dreamEvent);
        return 'dreaming';
      }
      return 'idle';
    }

    const intervalMs = this.effectiveIntervalMinutes * 60_000;
    if (this.lastPatrolMs !== null && nowMs - this.lastPatrolMs < intervalMs) {
      return 'idle';
    }

    this.lastPatrolMs = nowMs;
    const bucket = Math.floor(nowMs / intervalMs);
    const patrolEvent: InboxEvent = {
      id: `evt_patrol_${crypto.randomUUID()}`,
      source: 'timer',
      idempotencyKey: `patrol:${dateStr}:${bucket}`,
      timestamp: nowIso,
      trustLevel: 'trusted',
      payload: {
        kind: 'gateway_patrol',
        scopes: [...this.scopes],
      },
    };
    await this.brainTransport.enqueueEvent(patrolEvent);
    return 'patrol';
  }
}
