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
}

export interface ChannelHubOptions {
  readonly adapters: readonly LifecycleChannelAdapter[];
  readonly brainTransport: BrainTransport;
  readonly publicOrigin?: string;
}

export class ChannelHub {
  private readonly adapters: readonly LifecycleChannelAdapter[];
  private readonly brainTransport: BrainTransport;
  private readonly publicOrigin?: string;

  private readonly unsubscribers: Array<() => void> = [];
  private readonly sentPendingApprovalIds = new Set<string>();
  private readonly seenApprovalStates = new Map<string, DeferredApproval['status']>();
  private readonly sentCallInviteIds = new Set<string>();

  constructor(options: ChannelHubOptions) {
    this.adapters = options.adapters;
    this.brainTransport = options.brainTransport;
    this.publicOrigin = options.publicOrigin;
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
    for (const delta of events) {
      if (delta.kind === 'outbox.message') {
        await this.deliverOutboxMessage(delta.message);
        continue;
      }

      if (delta.kind === 'approval.updated') {
        await this.syncApprovalAcrossChannels(delta.approval);
        continue;
      }

      if (delta.kind === 'call.invited') {
        if (this.sentCallInviteIds.has(delta.invite.callId)) continue;
        this.sentCallInviteIds.add(delta.invite.callId);
        if (this.sentCallInviteIds.size > 500) {
          const oldest = this.sentCallInviteIds.values().next().value;
          if (oldest) this.sentCallInviteIds.delete(oldest);
        }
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
  }

  private async deliverOutboxMessage(message: OutboxMessage): Promise<void> {
    if (message.channel === 'silent_log') return;
    const targets = this.adapters.filter((a) =>
      a.supportedChannels.includes(message.channel),
    );
    await Promise.allSettled(targets.map((adapter) => adapter.send(message)));
  }

  private async syncApprovalAcrossChannels(approval: DeferredApproval): Promise<void> {
    const prevStatus = this.seenApprovalStates.get(approval.id);
    if (prevStatus === approval.status) return;
    this.seenApprovalStates.set(approval.id, approval.status);

    if (approval.status === 'pending') {
      if (this.sentPendingApprovalIds.has(approval.id)) return;
      this.sentPendingApprovalIds.add(approval.id);
      if (this.sentPendingApprovalIds.size > 500) {
        const oldest = this.sentPendingApprovalIds.values().next().value;
        if (oldest) this.sentPendingApprovalIds.delete(oldest);
      }
      await Promise.allSettled(
        this.adapters.map((adapter) => adapter.sendApprovalCard?.(approval) ?? Promise.resolve()),
      );
      return;
    }

    await Promise.allSettled(
      this.adapters.map((adapter) => adapter.updateApprovalCard?.(approval) ?? Promise.resolve()),
    );
  }
}
