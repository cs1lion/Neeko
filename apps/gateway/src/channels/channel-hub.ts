import crypto from 'node:crypto';
import type {
  BrainDeltaEvent,
  ChannelAdapter,
  DeferredApproval,
  InboxEvent,
  OutboxMessage,
} from '@neeko/protocol';
import type { BrainTransport } from '../brain-transport.js';

export interface LifecycleChannelAdapter extends ChannelAdapter {
  start?(): Promise<void>;
  stop?(): Promise<void>;
  /** Optional lightweight hook notified when live brain state shifts (throttled in-place UI cards). */
  onLiveStateChanged?(): void;
}

export interface ChannelHubOptions {
  readonly adapters: readonly LifecycleChannelAdapter[];
  readonly brainTransport: BrainTransport;
  readonly publicOrigin?: string;
  /** Human-readable delivery log sink (no message bodies or secrets). */
  readonly onLog?: (line: string) => void;
}

export class ChannelHub {
  private readonly adapters: readonly LifecycleChannelAdapter[];
  private readonly brainTransport: BrainTransport;
  private readonly publicOrigin?: string;
  private readonly onLog?: (line: string) => void;

  private readonly unsubscribers: Array<() => void> = [];
  private readonly sentPendingApprovalIds = new Set<string>();
  private readonly seenApprovalStates = new Map<string, DeferredApproval['status']>();
  private readonly sentCallInviteIds = new Set<string>();

  constructor(options: ChannelHubOptions) {
    this.adapters = options.adapters;
    this.brainTransport = options.brainTransport;
    this.publicOrigin = options.publicOrigin;
    this.onLog = options.onLog;
  }

  private log(line: string): void {
    this.onLog?.(line);
  }

  public async start(): Promise<void> {
    for (const adapter of this.adapters) {
      if (adapter.onInbound) {
        const unsub = adapter.onInbound(async (event: InboxEvent) => {
          await this.brainTransport.enqueueEvent(event);
        });
        this.unsubscribers.push(unsub);
      }
    }
    for (const adapter of this.adapters) {
      await adapter.start?.();
    }
  }

  public async stop(): Promise<void> {
    while (this.unsubscribers.length > 0) {
      const unsub = this.unsubscribers.pop();
      unsub?.();
    }
    await Promise.all(this.adapters.map((adapter) => adapter.stop?.() ?? Promise.resolve()));
  }

  public async handleBrainDeltaEvents(events: readonly BrainDeltaEvent[]): Promise<void> {
    let shouldNotifyLiveState = false;
    for (const delta of events) {
      if (delta.kind === 'outbox.message') {
        shouldNotifyLiveState = true;
        if (delta.message.channel === 'call_invite') {
          const callId =
            typeof delta.message.metadata?.callId === 'string' &&
            delta.message.metadata.callId.length > 0
              ? delta.message.metadata.callId
              : delta.message.id;
          if (!this.trackCallInviteId(callId)) continue;
        }
        await this.deliverOutboxMessage(delta.message);
        continue;
      }

      if (delta.kind === 'approval.updated') {
        shouldNotifyLiveState = true;
        await this.syncApprovalAcrossChannels(delta.approval);
        continue;
      }

      if (delta.kind === 'ambient.updated' || delta.kind === 'memory.updated') {
        shouldNotifyLiveState = true;
        continue;
      }

      if (delta.kind === 'call.invited') {
        shouldNotifyLiveState = true;
        if (!this.trackCallInviteId(delta.invite.callId)) continue;
        const inviteMsg: OutboxMessage = {
          id: `call_msg_${crypto.randomUUID()}`,
          channel: 'call_invite',
          priority: delta.invite.priority,
          content: delta.invite.content,
          suggestedMoment: delta.invite.suggestedMoment,
          createdAt: delta.invite.createdAt,
          metadata: {
            callId: delta.invite.callId,
            reason: delta.invite.reason,
            publicOrigin: this.publicOrigin,
          },
        };
        await this.deliverOutboxMessage(inviteMsg);
      }
    }

    if (shouldNotifyLiveState) {
      for (const adapter of this.adapters) {
        try {
          adapter.onLiveStateChanged?.();
        } catch (err) {
          this.log(
            `live state notify threw in ${adapter.channelId}: ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  private trackCallInviteId(callId: string): boolean {
    if (this.sentCallInviteIds.has(callId)) return false;
    this.sentCallInviteIds.add(callId);
    if (this.sentCallInviteIds.size > 500) {
      const oldest = this.sentCallInviteIds.values().next().value;
      if (oldest) this.sentCallInviteIds.delete(oldest);
    }
    return true;
  }

  private async deliverOutboxMessage(message: OutboxMessage): Promise<void> {
    if (message.metadata?.roomOnly === true) {
      this.log(`outbox ${message.id} flagged roomOnly=true (skipped external IM delivery)`);
      return;
    }
    if (message.channel === 'silent_log') {
      this.log(`outbox ${message.id} channel=silent_log skipped (not deliverable to IM)`);
      return;
    }
    const targets = this.adapters.filter((a) =>
      a.supportedChannels.includes(message.channel),
    );
    if (targets.length === 0) {
      this.log(
        `outbox ${message.id} channel=${message.channel} has no enabled adapter (dropped)`,
      );
      return;
    }

    const delivered = await Promise.all(
      targets.map(async (adapter) => {
        try {
          const result = await adapter.send(message);
          if (result.delivered) {
            this.log(
              `outbox ${message.id} delivered via ${adapter.channelId}` +
                (result.externalMessageId ? ` (messageId=${result.externalMessageId})` : ''),
            );
            return true;
          }
          this.log(
            `outbox ${message.id} NOT delivered via ${adapter.channelId}: ` +
              `${result.error ?? 'unknown error'}`,
          );
          return false;
        } catch (err) {
          this.log(
            `outbox ${message.id} delivery threw in ${adapter.channelId}: ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
          return false;
        }
      }),
    );

    if (!delivered.some(Boolean)) {
      this.log(`outbox ${message.id} dropped: no channel delivered it`);
    }
  }

  private async syncApprovalAcrossChannels(approval: DeferredApproval): Promise<void> {
    const prevStatus = this.seenApprovalStates.get(approval.id);
    if (prevStatus === approval.status) return;
    this.seenApprovalStates.set(approval.id, approval.status);
    if (this.seenApprovalStates.size > 500) {
      const oldest = this.seenApprovalStates.keys().next().value;
      if (oldest !== undefined) this.seenApprovalStates.delete(oldest);
    }

    if (approval.status === 'pending') {
      if (this.sentPendingApprovalIds.has(approval.id)) return;
      this.sentPendingApprovalIds.add(approval.id);
      if (this.sentPendingApprovalIds.size > 500) {
        const oldest = this.sentPendingApprovalIds.values().next().value;
        if (oldest) this.sentPendingApprovalIds.delete(oldest);
      }
      for (const adapter of this.adapters) {
        if (!adapter.sendApprovalCard) continue;
        try {
          const result = await adapter.sendApprovalCard(approval);
          if (result.delivered) {
            this.log(
              `approval ${approval.id} card sent via ${adapter.channelId}` +
                (result.externalMessageId ? ` (messageId=${result.externalMessageId})` : ''),
            );
          } else {
            this.log(
              `approval ${approval.id} card NOT sent via ${adapter.channelId}: ` +
                `${result.error ?? 'unknown error'}`,
            );
          }
        } catch (err) {
          this.log(
            `approval ${approval.id} card threw in ${adapter.channelId}: ` +
              `${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      return;
    }

    for (const adapter of this.adapters) {
      if (!adapter.updateApprovalCard) continue;
      try {
        const result = await adapter.updateApprovalCard(approval);
        if (!result.delivered) {
          this.log(
            `approval ${approval.id} card update NOT applied via ${adapter.channelId}: ` +
              `${result.error ?? 'unknown error'}`,
          );
        }
      } catch (err) {
        this.log(
          `approval ${approval.id} card update threw in ${adapter.channelId}: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
}
