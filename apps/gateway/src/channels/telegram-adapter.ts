import crypto from 'node:crypto';
import type http from 'node:http';
import {
  BrainCooldownError,
  type ApprovalDecision,
  type BrainWakeController,
  type ChannelAdapter,
  type ChannelDeliveryResult,
  type DeferredApproval,
  type InboxEvent,
  type OutboxChannel,
  type OutboxMessage,
} from '@neeko/protocol';
import type { BrainTransport } from '../brain-transport.js';
import { InvalidJsonBodyError, PayloadTooLargeError, readJsonBody, sendJson } from '../http-utils.js';
import { createProxyAwareFetch } from '../proxy-fetch.js';
import {
  buildCallDeepLink,
  formatBrainCooldownMessage,
  handleSlashCommand,
  parseSlashCommand,
} from './slash-commands.js';

function sha256(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export interface TelegramChannelAdapterOptions {
  readonly botToken: string;
  readonly allowedUserId: string;
  readonly brainTransport: BrainTransport;
  readonly wakeController?: BrainWakeController;
  readonly publicOrigin?: string;
  readonly webhookSecret?: string;
  readonly mode?: 'polling' | 'webhook';
  readonly apiBaseUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly pollTimeoutSeconds?: number;
  readonly onAuditIgnore?: (info: {
    readonly reason: 'non_private_chat' | 'unauthorized_user_id';
    readonly senderId: string;
  }) => void;
}

export class TelegramChannelAdapter implements ChannelAdapter {
  public readonly channelId = 'telegram' as const;
  public readonly supportedChannels: readonly OutboxChannel[] = ['im', 'call_invite'];

  public ignoredCount = 0;

  /** Delivery mode, exposed for startup diagnostics only. */
  public get deliveryMode(): 'polling' | 'webhook' {
    return this.mode;
  }

  private readonly botToken: string;
  private readonly allowedUserId: string;
  private readonly brainTransport: BrainTransport;
  private readonly wakeController?: BrainWakeController;
  private readonly publicOrigin?: string;
  private readonly webhookSecret?: string;
  private readonly mode: 'polling' | 'webhook';
  private readonly apiBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly pollTimeoutSeconds: number;
  private readonly onAuditIgnore?: TelegramChannelAdapterOptions['onAuditIgnore'];

  private readonly inboundHandlers = new Set<(event: InboxEvent) => Promise<void> | void>();
  private readonly approvalMessageIds = new Map<string, number>();
  private readonly seenUpdateIds = new Set<number>();

  private running = false;
  private pollOffset = 0;
  private pollAbort: AbortController | null = null;
  private pollLoopPromise: Promise<void> | null = null;

  constructor(options: TelegramChannelAdapterOptions) {
    this.botToken = options.botToken.trim();
    this.allowedUserId = options.allowedUserId.trim();
    this.brainTransport = options.brainTransport;
    this.wakeController = options.wakeController;
    this.publicOrigin = options.publicOrigin;
    this.webhookSecret = options.webhookSecret?.trim() || undefined;
    this.mode = options.mode ?? 'webhook';
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '');
    this.fetchFn = options.fetchFn ?? createProxyAwareFetch(process.env);
    this.pollTimeoutSeconds = options.pollTimeoutSeconds ?? 25;
    this.onAuditIgnore = options.onAuditIgnore;
  }

  public onInbound(handler: (event: InboxEvent) => Promise<void> | void): () => void {
    this.inboundHandlers.add(handler);
    return () => {
      this.inboundHandlers.delete(handler);
    };
  }

  public async start(): Promise<void> {
    if (this.mode !== 'polling' || this.running) return;
    this.running = true;
    this.pollAbort = new AbortController();
    this.pollLoopPromise = this.runPollingLoop();
  }

  public async stop(): Promise<void> {
    this.running = false;
    this.pollAbort?.abort();
    this.pollAbort = null;
    if (this.pollLoopPromise) {
      await this.pollLoopPromise.catch(() => {});
      this.pollLoopPromise = null;
    }
  }

  private async runPollingLoop(): Promise<void> {
    while (this.running && this.pollAbort && !this.pollAbort.signal.aborted) {
      try {
        const res = await this.callBotApi(
          'getUpdates',
          {
            offset: this.pollOffset,
            timeout: this.pollTimeoutSeconds,
            allowed_updates: ['message', 'callback_query'],
          },
          this.pollAbort.signal,
        );
        const result = Array.isArray(res?.result) ? res.result : [];
        for (const item of result) {
          const update = asRecord(item);
          if (!update) continue;
          const uid = typeof update.update_id === 'number' ? update.update_id : undefined;
          if (uid !== undefined && uid >= this.pollOffset) {
            this.pollOffset = uid + 1;
          }
          await this.processUpdate(update);
        }
      } catch (err) {
        if (!this.running || (err instanceof Error && err.name === 'AbortError')) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  public async handleWebhookRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (!this.webhookSecret) {
      // Fail closed: without the secret, any caller could forge owner messages and
      // approval callback queries (Telegram `from.id` is attacker-controlled JSON).
      sendJson(res, 503, {
        error: 'Telegram webhook mode requires TELEGRAM_WEBHOOK_SECRET',
      });
      return;
    }

    const header = req.headers['x-telegram-bot-api-secret-token'];
    const candidate = typeof header === 'string' ? header : '';
    if (
      !candidate ||
      !crypto.timingSafeEqual(sha256(candidate), sha256(this.webhookSecret))
    ) {
      sendJson(res, 403, { error: 'Forbidden: invalid Telegram webhook secret' });
      return;
    }

    try {
      const body = await readJsonBody(req);
      const update = asRecord(body);
      if (update) {
        await this.processUpdate(update);
      }
      sendJson(res, 200, { ok: true });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof InvalidJsonBodyError) {
        sendJson(res, 400, { error: err.message });
        return;
      }
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : 'Telegram webhook failed',
      });
    }
  }

  public async send(message: OutboxMessage): Promise<ChannelDeliveryResult> {
    if (message.channel === 'call_invite') {
      const rawCallId =
        typeof message.metadata?.callId === 'string' && message.metadata.callId.length > 0
          ? message.metadata.callId
          : message.id;
      const callUrl = buildCallDeepLink(this.publicOrigin, rawCallId);
      const res = await this.callBotApi('sendMessage', {
        chat_id: this.allowedUserId,
        text: `📞 Neeko 来电邀请\n\n${message.content}\n\n打开 3D 房间接听：\n${callUrl}`,
        reply_markup: {
          inline_keyboard: [[{ text: '✨ 打开 3D 房间接听', url: callUrl }]],
        },
      });
      const msgId = extractTelegramMessageId(res?.result);
      return { delivered: true, externalMessageId: msgId ? String(msgId) : undefined };
    }

    if (message.channel !== 'im') {
      return { delivered: false, error: `Unsupported outbox channel: ${message.channel}` };
    }

    const res = await this.callBotApi('sendMessage', {
      chat_id: this.allowedUserId,
      text: message.content,
    });
    const msgId = extractTelegramMessageId(res?.result);
    return { delivered: true, externalMessageId: msgId ? String(msgId) : undefined };
  }

  public async sendApprovalCard(approval: DeferredApproval): Promise<ChannelDeliveryResult> {
    const text = [
      `🔐 待审批 [${approval.riskLevel.toUpperCase()}] ${approval.actionType}`,
      `目标: ${approval.target}`,
      `说明: ${approval.summary}`,
    ].join('\n');

    const res = await this.callBotApi('sendMessage', {
      chat_id: this.allowedUserId,
      text,
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ 批准执行', callback_data: `appr:a:${approval.id}` },
            { text: '❌ 拒绝', callback_data: `appr:r:${approval.id}` },
          ],
        ],
      },
    });
    const msgId = extractTelegramMessageId(res?.result);
    if (msgId !== null) {
      this.approvalMessageIds.set(approval.id, msgId);
      if (this.approvalMessageIds.size > 500) {
        const oldest = this.approvalMessageIds.keys().next().value;
        if (oldest !== undefined) this.approvalMessageIds.delete(oldest);
      }
    }
    return { delivered: true, externalMessageId: msgId ? String(msgId) : undefined };
  }

  public async updateApprovalCard(approval: DeferredApproval): Promise<ChannelDeliveryResult> {
    const msgId = this.approvalMessageIds.get(approval.id);
    if (msgId === undefined) {
      return { delivered: false, error: 'No Telegram approval card recorded for this ID' };
    }
    const statusLabel = formatTerminalApprovalStatus(approval);
    const lines = [
      `${statusLabel} · ${approval.actionType}`,
      `目标: ${approval.target}`,
      `说明: ${approval.summary}`,
    ];
    if (approval.executionSummary) {
      lines.push(`结果: ${approval.executionSummary}`);
    }
    if (approval.executionError) {
      lines.push(`错误: ${approval.executionError}`);
    }

    await this.callBotApi('editMessageText', {
      chat_id: this.allowedUserId,
      message_id: msgId,
      text: lines.join('\n'),
      reply_markup: { inline_keyboard: [] },
    });
    return { delivered: true, externalMessageId: String(msgId) };
  }

  private async processUpdate(update: Record<string, unknown>): Promise<void> {
    const updateId = typeof update.update_id === 'number' ? update.update_id : undefined;
    if (updateId !== undefined) {
      if (this.seenUpdateIds.has(updateId)) return;
      this.seenUpdateIds.add(updateId);
      if (this.seenUpdateIds.size > 500) {
        const oldest = this.seenUpdateIds.values().next().value;
        if (oldest !== undefined) this.seenUpdateIds.delete(oldest);
      }
    }

    const msg = asRecord(update.message);
    if (msg) {
      await this.handleInboundMessage(msg);
      return;
    }

    const callback = asRecord(update.callback_query);
    if (callback) {
      await this.handleCallbackQuery(callback);
    }
  }

  private async handleInboundMessage(msg: Record<string, unknown>): Promise<void> {
    const chat = asRecord(msg.chat);
    const from = asRecord(msg.from);
    const chatType = typeof chat?.type === 'string' ? chat.type : '';
    const senderId = from?.id !== undefined ? String(from.id) : '';
    const text = typeof msg.text === 'string' ? msg.text.trim() : '';

    if (chatType !== 'private') {
      this.ignoredCount += 1;
      this.onAuditIgnore?.({ reason: 'non_private_chat', senderId });
      return;
    }
    if (senderId !== this.allowedUserId) {
      this.ignoredCount += 1;
      this.onAuditIgnore?.({ reason: 'unauthorized_user_id', senderId });
      return;
    }
    if (!text) return;

    const slashCmd = parseSlashCommand(text);
    if (slashCmd) {
      const reply = await handleSlashCommand(slashCmd, {
        brainTransport: this.brainTransport,
        wakeController: this.wakeController,
        publicOrigin: this.publicOrigin,
      });
      await this.callBotApi('sendMessage', {
        chat_id: this.allowedUserId,
        text: reply,
      });
      return;
    }

    const messageId = msg.message_id !== undefined ? String(msg.message_id) : crypto.randomUUID();
    const event: InboxEvent = {
      id: `evt_tg_${crypto.randomUUID()}`,
      source: 'user_im',
      idempotencyKey: `im:telegram:${messageId}`,
      timestamp: new Date().toISOString(),
      trustLevel: 'trusted',
      payload: {
        channel: 'telegram',
        userId: senderId,
        chatId: chat?.id !== undefined ? String(chat.id) : senderId,
        messageId,
        text,
      },
    };

    try {
      await this.dispatchInboundEvent(event);
    } catch (err) {
      if (err instanceof BrainCooldownError) {
        await this.callBotApi('sendMessage', {
          chat_id: this.allowedUserId,
          text: formatBrainCooldownMessage(err),
        });
        return;
      }
      throw err;
    }
  }

  private async handleCallbackQuery(callback: Record<string, unknown>): Promise<void> {
    const from = asRecord(callback.from);
    const senderId = from?.id !== undefined ? String(from.id) : '';
    const callbackId = typeof callback.id === 'string' ? callback.id : '';
    const data = typeof callback.data === 'string' ? callback.data : '';

    if (senderId !== this.allowedUserId) {
      this.ignoredCount += 1;
      this.onAuditIgnore?.({ reason: 'unauthorized_user_id', senderId });
      if (callbackId) {
        await this.callBotApi('answerCallbackQuery', {
          callback_query_id: callbackId,
          text: '未授权的操作者',
          show_alert: true,
        }).catch(() => {});
      }
      return;
    }

    if (!data.startsWith('appr:')) return;
    const parts = data.split(':');
    const code = parts[1];
    const approvalId = parts.slice(2).join(':');
    const decision: ApprovalDecision | null =
      code === 'a' ? 'approved' : code === 'r' ? 'rejected' : null;
    if (!decision || !approvalId) return;

    const event: InboxEvent = {
      id: `evt_tg_appr_${crypto.randomUUID()}`,
      source: 'approval_decision',
      idempotencyKey: `appr_decide:${approvalId}:telegram:${callbackId || crypto.randomUUID()}`,
      timestamp: new Date().toISOString(),
      trustLevel: 'trusted',
      payload: {
        approvalId,
        decision,
        clientRequestId: `tg_${crypto.randomUUID()}`,
      },
    };

    try {
      await this.dispatchInboundEvent(event);
      if (callbackId) {
        await this.callBotApi('answerCallbackQuery', {
          callback_query_id: callbackId,
          text: decision === 'approved' ? '已提交批准指令' : '已提交拒绝指令',
        }).catch(() => {});
      }
    } catch (err) {
      if (err instanceof BrainCooldownError && callbackId) {
        await this.callBotApi('answerCallbackQuery', {
          callback_query_id: callbackId,
          text: formatBrainCooldownMessage(err),
          show_alert: true,
        }).catch(() => {});
      }
    }
  }

  private async dispatchInboundEvent(event: InboxEvent): Promise<void> {
    if (this.inboundHandlers.size === 0) {
      await this.brainTransport.enqueueEvent(event);
      return;
    }
    for (const handler of this.inboundHandlers) {
      await handler(event);
    }
  }

  private redactBotToken(message: string): string {
    return message.replace(/\/bot[^/\s]+/g, '/bot<redacted>');
  }

  private async callBotApi(
    method: string,
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    let res: Response;
    try {
      res = await this.fetchFn(
        `${this.apiBaseUrl}/bot${this.botToken}/${method}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal,
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(this.redactBotToken(msg));
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        this.redactBotToken(`Telegram Bot API ${method} failed (${res.status}): ${text}`),
      );
    }
    return asRecord(await res.json());
  }
}

function extractTelegramMessageId(result: unknown): number | null {
  const rec = asRecord(result);
  return typeof rec?.message_id === 'number' ? rec.message_id : null;
}

function formatTerminalApprovalStatus(approval: DeferredApproval): string {
  switch (approval.status) {
    case 'executing':
      return '✅ 已批准（执行中）';
    case 'executed':
      return '✅ 已执行';
    case 'rejected':
      return '❌ 已拒绝';
    case 'expired':
      return '⌛ 已超时失效';
    case 'failed':
      return '❌ 执行失败';
    case 'pending':
    default:
      return '⏳ 待审批';
  }
}
