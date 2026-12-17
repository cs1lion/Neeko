import type {
  RoomInteractionDeliveryMode,
  RoomInteractionKind,
  RoomInteractionPayload,
  RoomPropId,
  RoomZoneId,
} from '@neeko/protocol';

export const INTERACTION_AGGREGATE_WINDOW_MS = 180_000; // 3 minutes
export const ROOM_IDLE_SILENCE_MS = 300_000; // 5 minutes

export interface AggregatorInteractionInput {
  readonly interactionKind: RoomInteractionKind;
  readonly zone: RoomZoneId;
  readonly propId?: RoomPropId;
  readonly escalationLevel: number;
  readonly summary: string;
  readonly deliveryMode: RoomInteractionDeliveryMode;
}

interface PendingBucket {
  readonly key: string;
  readonly firstSeenMs: number;
  interactionKind: RoomInteractionKind;
  zone: RoomZoneId;
  propId?: RoomPropId;
  maxEscalationLevel: number;
  count: number;
  latestSummary: string;
  deliveryMode: RoomInteractionDeliveryMode;
}

export interface RoomInteractionAggregatorOptions {
  readonly nowMs?: () => number;
}

/**
 * Aggregates high-frequency 3D loft interactions into 3-minute sliding windows
 * and goes completely silent if the owner has no interaction for >= 5 minutes
 * (protecting InstaBox 30-min auto-sleep).
 */
export class RoomInteractionAggregator {
  private readonly nowMs: () => number;
  private readonly buckets = new Map<string, PendingBucket>();
  private lastActivityMs: number;
  private seq = 0;

  constructor(options: RoomInteractionAggregatorOptions = {}) {
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.lastActivityMs = this.nowMs();
  }

  public recordActivity(timestampMs = this.nowMs()): void {
    if (timestampMs > this.lastActivityMs) {
      this.lastActivityMs = timestampMs;
    }
  }

  public isUserIdleSilent(now = this.nowMs()): boolean {
    return now - this.lastActivityMs >= ROOM_IDLE_SILENCE_MS;
  }

  public hasPending(): boolean {
    return this.buckets.size > 0;
  }

  public enqueue(input: AggregatorInteractionInput, timestampMs = this.nowMs()): void {
    this.recordActivity(timestampMs);
    const key = `${input.interactionKind}:${input.propId ?? 'none'}`;
    const existing = this.buckets.get(key);
    if (!existing) {
      this.buckets.set(key, {
        key,
        firstSeenMs: timestampMs,
        interactionKind: input.interactionKind,
        zone: input.zone,
        propId: input.propId,
        maxEscalationLevel: input.escalationLevel,
        count: 1,
        latestSummary: input.summary,
        deliveryMode: input.deliveryMode,
      });
      return;
    }

    existing.zone = input.zone;
    existing.maxEscalationLevel = Math.max(existing.maxEscalationLevel, input.escalationLevel);
    existing.count += 1;
    existing.latestSummary = input.summary;
    if (input.deliveryMode === 'reply_in_room') {
      existing.deliveryMode = 'reply_in_room';
    }
  }

  public drainReady(now = this.nowMs()): RoomInteractionPayload[] {
    if (this.isUserIdleSilent(now) || this.buckets.size === 0) {
      return [];
    }

    const ready: RoomInteractionPayload[] = [];
    for (const [key, bucket] of this.buckets.entries()) {
      const elapsed = now - bucket.firstSeenMs;
      if (bucket.deliveryMode === 'reply_in_room' || elapsed >= INTERACTION_AGGREGATE_WINDOW_MS) {
        this.buckets.delete(key);
        this.seq += 1;
        ready.push({
          clientEventId: `room_${bucket.firstSeenMs}_${this.seq}`,
          interactionKind: bucket.interactionKind,
          zone: bucket.zone,
          ...(bucket.propId ? { propId: bucket.propId } : {}),
          escalationLevel: Math.min(5, Math.max(0, bucket.maxEscalationLevel)),
          count: Math.min(100, Math.max(1, bucket.count)),
          deliveryMode: bucket.deliveryMode,
          summary: bucket.latestSummary.slice(0, 320),
        });
      }
    }
    return ready;
  }
}
