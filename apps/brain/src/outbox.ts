import crypto from 'node:crypto';
import type { FileMemoryStore } from '@neeko/memory';
import {
  systemClock,
  type ActiveCallInvite,
  type BrainDeltaEvent,
  type Clock,
  type EmotionMomentType,
  type OutboxChannel,
  type OutboxMessage,
  type OutboxPriority,
} from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';
import { getLocalDateParts } from './cron.js';

export interface OutboxDispatcherOptions {
  readonly brainStore: BrainStore;
  readonly memoryStore: FileMemoryStore;
  readonly clock?: Clock;
  readonly timezone?: string;
  readonly dedupWindowMinutes?: number;
  readonly callRingTimeoutMs?: number;
  readonly callCooldownMs?: number;
}

export interface DispatchOutboxInput {
  readonly channel: OutboxChannel;
  readonly priority: OutboxPriority;
  readonly content: string;
  readonly topicKey: string;
  readonly dedupKey?: string;
  readonly suggestedMoment?: EmotionMomentType | null;
  readonly allowQuietHoursBypass?: boolean;
  readonly metadata?: Record<string, unknown>;
}

export interface IssueCallInviteInput {
  readonly reason: string;
  readonly content: string;
  readonly priority: OutboxPriority;
  readonly suggestedMoment?: EmotionMomentType | null;
  readonly bypassCooldown?: boolean;
}

export const CALL_COOLDOWN_STATE_KEY = 'call_cooldown_until' as const;

export class OutboxDispatcher {
  private readonly brainStore: BrainStore;
  private readonly memoryStore: FileMemoryStore;
  private readonly clock: Clock;
  private readonly timezone: string;
  private readonly dedupWindowMinutes: number;
  private readonly callRingTimeoutMs: number;
  private readonly callCooldownMs: number;

  constructor(options: OutboxDispatcherOptions) {
    this.brainStore = options.brainStore;
    this.memoryStore = options.memoryStore;
    this.clock = options.clock ?? systemClock;
    this.timezone = options.timezone ?? 'Asia/Shanghai';
    this.dedupWindowMinutes = options.dedupWindowMinutes ?? 10;
    this.callRingTimeoutMs = options.callRingTimeoutMs ?? 30_000;
    this.callCooldownMs = options.callCooldownMs ?? 30 * 60_000;
  }

  public isQuietHours(): boolean {
    const { hour } = getLocalDateParts(this.clock.now(), this.timezone);
    return hour >= 0 && hour < 7;
  }

  public async dispatch(input: DispatchOutboxInput): Promise<OutboxMessage | null> {
    const nowIso = this.clock.nowIso();
    const sinceIso = new Date(this.clock.nowMs() - this.dedupWindowMinutes * 60_000).toISOString();
    const dedupKey = input.dedupKey ?? input.topicKey;

    const dupInDb = this.brainStore.hasRecentOutboxDedup(dedupKey, sinceIso);
    const dupInMemory = await this.memoryStore.hasRecentDuplicateMessage(
      input.topicKey,
      input.content,
      this.dedupWindowMinutes,
    );

    if (dupInDb || dupInMemory) {
      const throttledMsg: OutboxMessage = {
        id: `out_${crypto.randomUUID()}`,
        channel: input.channel,
        priority: input.priority,
        content: input.content,
        suggestedMoment: input.suggestedMoment ?? null,
        createdAt: nowIso,
        metadata: { throttled: true },
      };
      this.brainStore.enqueueOutbox(throttledMsg, dedupKey, 'throttled');
      return null;
    }

    let finalChannel: OutboxChannel = input.channel;
    const quiet = this.isQuietHours();
    const quietBypass =
      input.allowQuietHoursBypass === true ||
      input.priority === 'urgent' ||
      input.suggestedMoment === 'late_night_coding';

    if (quiet && !quietBypass && (input.priority === 'low' || input.priority === 'normal')) {
      finalChannel = 'silent_log';
    }

    const message: OutboxMessage = {
      id: `out_${crypto.randomUUID()}`,
      channel: finalChannel,
      priority: input.priority,
      content: input.content,
      suggestedMoment: input.suggestedMoment ?? null,
      createdAt: nowIso,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };

    this.brainStore.enqueueOutbox(message, dedupKey, 'dispatched');
    await this.memoryStore.recordPastMessage({
      id: message.id,
      channel: finalChannel,
      topicKey: input.topicKey,
      content: input.content,
    });

    return message;
  }

  public static eventMessageId(eventId: string): string {
    const digest = crypto.createHash('sha256').update(eventId).digest('hex');
    return `out_evt_${digest.slice(0, 32)}`;
  }

  /**
   * Persist an event-keyed outbox message exactly once. Unlike `dispatch`, the
   * dedup boundary is the persistent outbox primary key derived from `eventId`
   * — no time window and no memory-store duplicate check — so crash recovery
   * and repeated emits map to a single row. `dispatched` only means the row was
   * persisted in the local outbox (NOT Gateway receipt or user visibility).
   */
  public async dispatchOnceByEventId(input: {
    readonly eventId: string;
    readonly content: string;
    readonly topicKey: string;
    readonly priority?: OutboxPriority;
    readonly metadata?: Record<string, unknown>;
  }): Promise<{ readonly message: OutboxMessage; readonly duplicate: boolean }> {
    const nowIso = this.clock.nowIso();
    const message: OutboxMessage = {
      id: OutboxDispatcher.eventMessageId(input.eventId),
      channel: 'im',
      priority: input.priority ?? 'high',
      content: input.content,
      suggestedMoment: null,
      createdAt: nowIso,
      metadata: { ...(input.metadata ?? {}), eventId: input.eventId },
    };
    const dedupKey = `event:${input.eventId}`;
    try {
      this.brainStore.enqueueOutbox(message, dedupKey, 'dispatched');
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed: outbox_messages\.id/i.test(text)) {
        return { message, duplicate: true };
      }
      throw err;
    }
    try {
      await this.memoryStore.recordPastMessage({
        id: message.id,
        channel: message.channel,
        topicKey: input.topicKey,
        content: input.content,
      });
    } catch (err) {
      // Outbox row is already durably persisted; memory-store bookkeeping is
      // best-effort and must not turn a persisted event into a failure.
      console.warn(
        `[brain] outbox event ${input.eventId} memory record failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return { message, duplicate: false };
  }

  public async issueCallInvite(input: IssueCallInviteInput): Promise<{
    readonly invite: ActiveCallInvite | null;
    readonly outboxMessage: OutboxMessage | null;
    readonly suppressedReason?: 'cooldown' | 'already_ringing';
  }> {
    const nowMs = this.clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();

    const existing = this.brainStore.getActiveCallInvite();
    if (existing && Date.parse(existing.expiresAt) > nowMs && !input.bypassCooldown) {
      return { invite: null, outboxMessage: null, suppressedReason: 'already_ringing' };
    }

    const cooldownUntil = this.brainStore.getSystemState<string>(CALL_COOLDOWN_STATE_KEY);
    if (!input.bypassCooldown && cooldownUntil && Date.parse(cooldownUntil) > nowMs) {
      return { invite: null, outboxMessage: null, suppressedReason: 'cooldown' };
    }

    const expiresAt = new Date(nowMs + this.callRingTimeoutMs).toISOString();
    const invite: ActiveCallInvite = {
      callId: `call_${crypto.randomUUID()}`,
      reason: input.reason,
      content: input.content,
      priority: input.priority,
      suggestedMoment: input.suggestedMoment ?? null,
      createdAt: nowIso,
      expiresAt,
    };

    this.brainStore.setActiveCallInvite(invite);

    const outboxMessage: OutboxMessage = {
      id: `out_${crypto.randomUUID()}`,
      channel: 'call_invite',
      priority: input.priority,
      content: input.content,
      suggestedMoment: input.suggestedMoment ?? null,
      createdAt: nowIso,
      metadata: {
        callId: invite.callId,
        expiresAt: invite.expiresAt,
      },
    };
    this.brainStore.enqueueOutbox(outboxMessage, `call:${invite.callId}`, 'dispatched');

    return { invite, outboxMessage };
  }

  public setCallCooldown(): void {
    const until = new Date(this.clock.nowMs() + this.callCooldownMs).toISOString();
    this.brainStore.setSystemState(CALL_COOLDOWN_STATE_KEY, until);
  }

  public sweepExpiredCallInvite(): BrainDeltaEvent | null {
    const active = this.brainStore.getActiveCallInvite();
    if (!active) return null;

    const nowMs = this.clock.nowMs();
    if (Date.parse(active.expiresAt) > nowMs) {
      return null;
    }

    this.brainStore.setActiveCallInvite(null);
    this.setCallCooldown();
    return {
      kind: 'call.resolved',
      callId: active.callId,
      outcome: 'missed',
      timestamp: new Date(nowMs).toISOString(),
    };
  }
}
