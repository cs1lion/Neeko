import type {
  ChannelAdapter,
  ChannelDeliveryResult,
  OutboxChannel,
  OutboxMessage,
} from '@neeko/protocol';
import { createProxyAwareFetch } from '../proxy-fetch.js';
import { buildCallDeepLink } from './slash-commands.js';

export interface BarkChannelAdapterOptions {
  readonly pushUrl: string;
  readonly publicOrigin?: string;
  readonly group?: string;
  readonly fetchFn?: typeof fetch;
}

export class BarkChannelAdapter implements ChannelAdapter {
  public readonly channelId = 'bark' as const;
  public readonly supportedChannels: readonly OutboxChannel[] = ['im', 'call_invite'];

  private readonly pushUrl: string;
  private readonly publicOrigin?: string;
  private readonly group: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: BarkChannelAdapterOptions) {
    this.pushUrl = options.pushUrl.replace(/\/+$/, '');
    this.publicOrigin = options.publicOrigin;
    this.group = options.group?.trim() || 'Neeko';
    this.fetchFn = options.fetchFn ?? createProxyAwareFetch(process.env);
  }

  public async send(message: OutboxMessage): Promise<ChannelDeliveryResult> {
    if (message.channel === 'silent_log') {
      return { delivered: false };
    }
    if (message.channel === 'im' && message.priority !== 'urgent') {
      return { delivered: false };
    }

    const isCall = message.channel === 'call_invite';
    const rawCallId =
      typeof message.metadata?.callId === 'string' && message.metadata.callId.length > 0
        ? message.metadata.callId
        : message.id;

    const payload: Record<string, unknown> = {
      title: isCall ? 'Neeko 来电提醒' : 'Neeko 紧急提示',
      body: message.content,
      group: this.group,
      level: isCall || message.priority === 'urgent' ? 'timeSensitive' : 'active',
    };

    if (isCall) {
      payload.url = buildCallDeepLink(this.publicOrigin, rawCallId);
      payload.call = '1';
    }

    const res = await this.fetchFn(this.pushUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      return { delivered: false, error: `Bark HTTP ${res.status}` };
    }
    return { delivered: true };
  }
}
