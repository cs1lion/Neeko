import crypto from 'node:crypto';
import * as lark from '@larksuiteoapi/node-sdk';
import {
  ApprovalDecisionSchema,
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
import {
  buildCallDeepLink,
  formatBrainCooldownMessage,
  handleSlashCommand,
  parseSlashCommand,
} from './slash-commands.js';

export interface FeishuInboundTextMessage {
  readonly messageId: string;
  readonly chatId: string;
  readonly chatType: string;
  readonly senderOpenId: string;
  readonly text: string;
  readonly createTimeMs?: number;
}

export interface FeishuCardActionTrigger {
  readonly operatorOpenId: string;
  readonly messageId?: string;
  readonly chatId?: string;
  readonly actionValue: Record<string, unknown>;
}

export interface FeishuCardActionResponse {
  readonly toast?: {
    readonly type: 'info' | 'success' | 'warning' | 'error';
    readonly content: string;
  };
}

export interface FeishuTransport {
  sendText(openId: string, text: string): Promise<{ readonly messageId: string }>;
  sendInteractiveCard(
    openId: string,
    card: Record<string, unknown>,
  ): Promise<{ readonly messageId: string }>;
  patchInteractiveCard(
    messageId: string,
    card: Record<string, unknown>,
  ): Promise<void>;
  start(handlers: {
    onTextMessage: (msg: FeishuInboundTextMessage) => Promise<void>;
    onCardAction: (
      action: FeishuCardActionTrigger,
    ) => Promise<FeishuCardActionResponse | void>;
  }): Promise<void>;
  stop(): Promise<void>;
}

export interface LarkSdkFeishuTransportOptions {
  readonly appId: string;
  readonly appSecret: string;
  readonly domain?: 'feishu' | 'lark';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function extractFeishuTextContent(rawContent: string): string {
  try {
    const parsed = JSON.parse(rawContent) as unknown;
    const rec = asRecord(parsed);
    if (rec && typeof rec.text === 'string') {
      return rec.text;
    }
  } catch {
    // Fallback to raw content if not JSON
  }
  return rawContent;
}

function extractString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Normalizes both Feishu event v2 (`header` + `event`) and the older flat
 * webhook shape into the same transport-neutral text message.
 */
export function parseFeishuTextEvent(payload: unknown): FeishuInboundTextMessage | null {
  const root = asRecord(payload);
  if (!root) return null;
  const event = asRecord(root.event) ?? root;
  const message = asRecord(event.message);
  const sender = asRecord(event.sender);
  if (!message) return null;
  const messageType = extractString(message.message_type);
  if (messageType && messageType !== 'text') return null;

  const senderOpenId =
    extractString(asRecord(sender?.sender_id)?.open_id) ??
    extractString(sender?.open_id) ??
    extractString(root.open_id) ??
    '';
  const rawContent = typeof message.content === 'string' ? message.content : '';
  const text = extractFeishuTextContent(rawContent).trim();
  if (!text) return null;

  const messageId = extractString(message.message_id) ?? '';
  const chatId = extractString(message.chat_id) ?? '';
  const chatType = extractString(message.chat_type) ?? '';
  if (!messageId || !chatId || !chatType) return null;

  const createTimeRaw = Number(message.create_time);
  return {
    messageId,
    chatId,
    chatType,
    senderOpenId,
    text,
    createTimeMs: Number.isFinite(createTimeRaw) ? createTimeRaw : undefined,
  };
}

/**
 * Accepts the v2 card action event and the legacy flat action callback.
 */
export function parseFeishuCardActionEvent(
  payload: unknown,
): FeishuCardActionTrigger | null {
  const root = asRecord(payload);
  if (!root) return null;
  const event = asRecord(root.event) ?? root;
  const operator = asRecord(event.operator) ?? asRecord(root.operator);
  const context = asRecord(event.context) ?? asRecord(root.context);
  const action = asRecord(event.action) ?? asRecord(root.action);
  const actionValue =
    asRecord(action?.value) ??
    asRecord(root.action_value) ??
    asRecord(root.actionValue) ??
    {};
  const operatorOpenId =
    extractString(operator?.open_id) ??
    extractString(operator?.openId) ??
    extractString(root.open_id) ??
    extractString(root.operator_open_id) ??
    '';
  const messageId =
    extractString(context?.open_message_id) ??
    extractString(event.open_message_id) ??
    extractString(root.open_message_id) ??
    extractString(root.message_id);
  const chatId =
    extractString(context?.open_chat_id) ??
    extractString(event.open_chat_id) ??
    extractString(root.open_chat_id);
  if (!operatorOpenId || Object.keys(actionValue).length === 0) return null;
  return { operatorOpenId, messageId, chatId, actionValue };
}

function assertFeishuResponse(operation: string, res: unknown): void {
  if (typeof res !== 'object' || res === null) return;
  const rec = res as { code?: unknown; msg?: unknown };
  if (typeof rec.code === 'number' && rec.code !== 0) {
    const msg = typeof rec.msg === 'string' ? rec.msg : 'unknown error';
    throw new Error(`feishu ${operation} failed code=${rec.code} msg=${msg}`);
  }
}

export class LarkSdkFeishuTransport implements FeishuTransport {
  private readonly client: lark.Client;
  private readonly appId: string;
  private readonly appSecret: string;
  private readonly domain: lark.Domain;
  private wsClient: lark.WSClient | null = null;

  constructor(options: LarkSdkFeishuTransportOptions) {
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.domain = options.domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu;
    this.client = new lark.Client({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.domain,
      loggerLevel: lark.LoggerLevel.warn,
    });
  }

  public async sendText(
    openId: string,
    text: string,
  ): Promise<{ readonly messageId: string }> {
    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: 'open_id' },
      data: {
        receive_id: openId,
        msg_type: 'text',
        content: JSON.stringify({ text }),
      },
    });
    assertFeishuResponse('sendText', res);
    return { messageId: res.data?.message_id ?? `om_${crypto.randomUUID()}` };
  }

  public async sendInteractiveCard(
    openId: string,
    card: Record<string, unknown>,
  ): Promise<{ readonly messageId: string }> {
    const res = await this.client.im.v1.message.create({
      params: { receive_id_type: 'open_id' },
      data: {
        receive_id: openId,
        msg_type: 'interactive',
        content: JSON.stringify(card),
      },
    });
    assertFeishuResponse('sendInteractiveCard', res);
    return { messageId: res.data?.message_id ?? `om_${crypto.randomUUID()}` };
  }

  public async patchInteractiveCard(
    messageId: string,
    card: Record<string, unknown>,
  ): Promise<void> {
    const res = await this.client.im.v1.message.patch({
      path: { message_id: messageId },
      data: {
        content: JSON.stringify(card),
      },
    });
    assertFeishuResponse('patchInteractiveCard', res);
  }

  public async start(handlers: {
    onTextMessage: (msg: FeishuInboundTextMessage) => Promise<void>;
    onCardAction: (
      action: FeishuCardActionTrigger,
    ) => Promise<FeishuCardActionResponse | void>;
  }): Promise<void> {
    if (this.wsClient) return;

    const dispatcher = new lark.EventDispatcher({
      loggerLevel: lark.LoggerLevel.warn,
    }).register({
      'im.message.receive_v1': async (data) => {
        const senderOpenId = data.sender.sender_id?.open_id ?? '';
        if (data.message.message_type !== 'text') {
          console.log(
            `[gateway][feishu] inbound ignored (message_type=${data.message.message_type}, sender=${senderOpenId})`,
          );
          return;
        }
        const text = extractFeishuTextContent(data.message.content).trim();
        if (!text) {
          console.log(`[gateway][feishu] inbound ignored (empty text, sender=${senderOpenId})`);
          return;
        }
        const createTimeMs = Number(data.message.create_time);
        await handlers.onTextMessage({
          messageId: data.message.message_id,
          chatId: data.message.chat_id,
          chatType: data.message.chat_type,
          senderOpenId,
          text,
          createTimeMs: Number.isFinite(createTimeMs) ? createTimeMs : undefined,
        });
      },
      'card.action.trigger': async (rawEvent: unknown) => {
        const evt = asRecord(rawEvent);
        const operator = asRecord(evt?.operator);
        const context = asRecord(evt?.context);
        const action = asRecord(evt?.action);
        const actionValue = asRecord(action?.value) ?? {};
        const operatorOpenId =
          typeof operator?.open_id === 'string' ? operator.open_id : '';
        const messageId =
          typeof context?.open_message_id === 'string'
            ? context.open_message_id
            : typeof evt?.open_message_id === 'string'
              ? evt.open_message_id
              : undefined;
        const chatId =
          typeof context?.open_chat_id === 'string'
            ? context.open_chat_id
            : typeof evt?.open_chat_id === 'string'
              ? evt.open_chat_id
              : undefined;

        return handlers.onCardAction({
          operatorOpenId,
          messageId,
          chatId,
          actionValue,
        });
      },
    });

    const wsClient = new lark.WSClient({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.domain,
      loggerLevel: lark.LoggerLevel.warn,
    });
    this.wsClient = wsClient;
    await wsClient.start({ eventDispatcher: dispatcher });
  }

  public async stop(): Promise<void> {
    if (this.wsClient) {
      this.wsClient.close({ force: true });
      this.wsClient = null;
    }
  }
}

function riskToCardTemplate(riskLevel: DeferredApproval['riskLevel']): string {
  switch (riskLevel) {
    case 'critical':
    case 'high':
      return 'red';
    case 'medium':
      return 'orange';
    case 'low':
    default:
      return 'blue';
  }
}

function terminalStatusInfo(approval: DeferredApproval): {
  readonly label: string;
  readonly template: string;
} {
  switch (approval.status) {
    case 'executing':
      return { label: '✅ 已批准（执行中）', template: 'green' };
    case 'executed':
      return { label: '✅ 已执行', template: 'green' };
    case 'rejected':
      return { label: '❌ 已拒绝', template: 'grey' };
    case 'expired':
      return { label: '⌛ 已超时失效', template: 'grey' };
    case 'failed':
      return { label: '❌ 执行失败', template: 'red' };
    case 'pending':
    default:
      return { label: '⏳ 待主人审批', template: riskToCardTemplate(approval.riskLevel) };
  }
}

export interface FeishuChannelAdapterOptions {
  readonly allowedOpenId: string;
  readonly transport: FeishuTransport;
  readonly brainTransport: BrainTransport;
  readonly wakeController?: BrainWakeController;
  readonly publicOrigin?: string;
  /** Defaults to `ws` so local development keeps the existing long connection. */
  readonly connectionMode?: 'ws' | 'webhook';
  readonly onAuditIgnore?: (info: {
    readonly reason: 'non_p2p' | 'unauthorized_open_id';
    readonly senderOpenId: string;
    readonly chatType?: string;
  }) => void;
  /** Human-readable flow log sink (already prefixed by the caller). */
  readonly onLog?: (line: string) => void;
}

export class FeishuChannelAdapter implements ChannelAdapter {
  public readonly channelId = 'feishu' as const;
  public readonly supportedChannels: readonly OutboxChannel[] = ['im', 'call_invite'];

  public ignoredCount = 0;

  private readonly allowedOpenId: string;
  private readonly transport: FeishuTransport;
  private readonly brainTransport: BrainTransport;
  private readonly wakeController?: BrainWakeController;
  private readonly publicOrigin?: string;
  private readonly connectionMode: 'ws' | 'webhook';
  private readonly onAuditIgnore?: FeishuChannelAdapterOptions['onAuditIgnore'];
  private readonly onLog?: (line: string) => void;

  private readonly inboundHandlers = new Set<(event: InboxEvent) => Promise<void> | void>();
  private readonly approvalMessageIds = new Map<string, string>();
  private readonly seenMessageIds = new Set<string>();

  constructor(options: FeishuChannelAdapterOptions) {
    this.allowedOpenId = options.allowedOpenId.trim();
    this.transport = options.transport;
    this.brainTransport = options.brainTransport;
    this.wakeController = options.wakeController;
    this.publicOrigin = options.publicOrigin;
    this.connectionMode = options.connectionMode ?? 'ws';
    this.onAuditIgnore = options.onAuditIgnore;
    this.onLog = options.onLog;
  }

  private log(line: string): void {
    this.onLog?.(line);
  }

  public async start(): Promise<void> {
    if (this.connectionMode === 'webhook') {
      this.log('webhook mode ready (HTTP routes active, owner lock active, p2p only)');
      return;
    }
    try {
      await this.transport.start({
        onTextMessage: (msg) => this.handleTextMessage(msg),
        onCardAction: (action) => this.handleCardAction(action),
      });
      this.log('websocket long-connection ready (owner lock active, p2p only)');
    } catch (err) {
      this.log(
        `websocket long-connection failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }
  }

  public async stop(): Promise<void> {
    await this.transport.stop();
  }

  public onInbound(handler: (event: InboxEvent) => Promise<void> | void): () => void {
    this.inboundHandlers.add(handler);
    return () => {
      this.inboundHandlers.delete(handler);
    };
  }

  public async send(message: OutboxMessage): Promise<ChannelDeliveryResult> {
    if (message.channel === 'call_invite') {
      const rawCallId =
        typeof message.metadata?.callId === 'string' && message.metadata.callId.length > 0
          ? message.metadata.callId
          : message.id;
      const callUrl = buildCallDeepLink(this.publicOrigin, rawCallId);
      const card = {
        config: { wide_screen_mode: true },
        header: {
          template: 'purple',
          title: { tag: 'plain_text', content: '📞 Neeko 向你发来实时通话邀请' },
        },
        elements: [
          {
            tag: 'div',
            text: {
              tag: 'lark_md',
              content: `${message.content}\n\n点击下方按钮进入 3D 房间接听：`,
            },
          },
          {
            tag: 'action',
            actions: [
              {
                tag: 'button',
                type: 'primary',
                text: { tag: 'plain_text', content: '✨ 打开 3D 房间接听' },
                url: callUrl,
              },
            ],
          },
        ],
      };
      const res = await this.transport.sendInteractiveCard(this.allowedOpenId, card);
      return { delivered: true, externalMessageId: res.messageId };
    }

    if (message.channel !== 'im') {
      return { delivered: false, error: `Unsupported outbox channel: ${message.channel}` };
    }

    try {
      const res = await this.transport.sendText(this.allowedOpenId, message.content);
      this.log(`outbox ${message.id} text sent (messageId=${res.messageId})`);
      return { delivered: true, externalMessageId: res.messageId };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.log(`outbox ${message.id} text send FAILED: ${error}`);
      return { delivered: false, error };
    }
  }

  public async sendApprovalCard(approval: DeferredApproval): Promise<ChannelDeliveryResult> {
    const card = this.buildPendingApprovalCard(approval);
    try {
      const res = await this.transport.sendInteractiveCard(this.allowedOpenId, card);
      this.recordApprovalMessageId(approval.id, res.messageId);
      this.log(`approval ${approval.id} card sent (messageId=${res.messageId})`);
      return { delivered: true, externalMessageId: res.messageId };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.log(`approval ${approval.id} card send FAILED: ${error}`);
      return { delivered: false, error };
    }
  }

  private recordApprovalMessageId(approvalId: string, messageId: string): void {
    this.approvalMessageIds.set(approvalId, messageId);
    if (this.approvalMessageIds.size > 500) {
      const oldest = this.approvalMessageIds.keys().next().value;
      if (oldest !== undefined) this.approvalMessageIds.delete(oldest);
    }
  }

  public async updateApprovalCard(approval: DeferredApproval): Promise<ChannelDeliveryResult> {
    const messageId = this.approvalMessageIds.get(approval.id);
    if (!messageId) {
      return { delivered: false, error: 'No Feishu approval card recorded for this ID' };
    }
    const card = this.buildTerminalApprovalCard(approval);
    try {
      await this.transport.patchInteractiveCard(messageId, card);
      this.log(`approval ${approval.id} card updated (messageId=${messageId})`);
      return { delivered: true, externalMessageId: messageId };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.log(`approval ${approval.id} card update FAILED: ${error}`);
      return { delivered: false, error };
    }
  }

  private buildPendingApprovalCard(approval: DeferredApproval): Record<string, unknown> {
    return {
      config: { wide_screen_mode: true },
      header: {
        template: riskToCardTemplate(approval.riskLevel),
        title: {
          tag: 'plain_text',
          content: `🔐 待审批 [${approval.riskLevel.toUpperCase()}] ${approval.actionType}`,
        },
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: [
              `**动作**: \`${approval.actionType}\``,
              `**目标**: ${approval.target}`,
              `**详情**:\n${approval.summary}`,
            ].join('\n'),
          },
        },
        {
          tag: 'action',
          actions: [
            {
              tag: 'button',
              type: 'primary',
              text: { tag: 'plain_text', content: '✅ 批准执行' },
              value: {
                approvalId: approval.id,
                decision: 'approved',
              },
            },
            {
              tag: 'button',
              type: 'danger',
              text: { tag: 'plain_text', content: '❌ 拒绝' },
              value: {
                approvalId: approval.id,
                decision: 'rejected',
              },
            },
          ],
        },
      ],
    };
  }

  private buildTerminalApprovalCard(approval: DeferredApproval): Record<string, unknown> {
    const status = terminalStatusInfo(approval);
    const lines = [
      `**状态**: ${status.label}`,
      `**动作**: \`${approval.actionType}\``,
      `**目标**: ${approval.target}`,
      `**说明**: ${approval.summary}`,
    ];
    if (approval.executionSummary) {
      lines.push(`**结果**: ${approval.executionSummary}`);
    }
    if (approval.executionError) {
      lines.push(`**错误**: ${approval.executionError}`);
    }
    if (approval.resolvedAt) {
      lines.push(`**更新时间**: ${approval.resolvedAt}`);
    }
    return {
      config: { wide_screen_mode: true },
      header: {
        template: status.template,
        title: {
          tag: 'plain_text',
          content: `${status.label} · ${approval.actionType}`,
        },
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: lines.join('\n'),
          },
        },
      ],
    };
  }

  public async handleTextMessage(msg: FeishuInboundTextMessage): Promise<void> {
    if (msg.chatType !== 'p2p') {
      this.ignoredCount += 1;
      this.log(`inbound dropped: non-p2p chat (chatType=${msg.chatType}, sender=${msg.senderOpenId})`);
      this.onAuditIgnore?.({
        reason: 'non_p2p',
        senderOpenId: msg.senderOpenId,
        chatType: msg.chatType,
      });
      return;
    }

    if (msg.senderOpenId !== this.allowedOpenId) {
      this.ignoredCount += 1;
      this.log(`inbound dropped: unauthorized open_id=${msg.senderOpenId}`);
      this.onAuditIgnore?.({
        reason: 'unauthorized_open_id',
        senderOpenId: msg.senderOpenId,
        chatType: msg.chatType,
      });
      return;
    }

    if (this.seenMessageIds.has(msg.messageId)) {
      return;
    }
    this.seenMessageIds.add(msg.messageId);
    if (this.seenMessageIds.size > 500) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest) this.seenMessageIds.delete(oldest);
    }

    this.log(`owner inbound accepted (messageId=${msg.messageId}, chars=${msg.text.length})`);

    const slashCmd = parseSlashCommand(msg.text);
    if (slashCmd) {
      const reply = await handleSlashCommand(slashCmd, {
        brainTransport: this.brainTransport,
        wakeController: this.wakeController,
        publicOrigin: this.publicOrigin,
      });
      try {
        const res = await this.transport.sendText(this.allowedOpenId, reply);
        this.log(`slash command ${slashCmd} replied (messageId=${res.messageId})`);
      } catch (err) {
        this.log(
          `slash command ${slashCmd} reply FAILED: ${err instanceof Error ? err.message : String(err)}`,
        );
        throw err;
      }
      return;
    }

    const event: InboxEvent = {
      id: `evt_feishu_${crypto.randomUUID()}`,
      source: 'user_im',
      idempotencyKey: `im:feishu:${msg.messageId}`,
      timestamp: new Date(msg.createTimeMs ?? Date.now()).toISOString(),
      trustLevel: 'trusted',
      payload: {
        channel: 'feishu',
        openId: msg.senderOpenId,
        chatId: msg.chatId,
        messageId: msg.messageId,
        text: msg.text,
      },
    };

    try {
      await this.dispatchInboundEvent(event);
      this.log(`owner message delivered to brain (eventId=${event.id})`);
    } catch (err) {
      if (err instanceof BrainCooldownError) {
        this.log(`brain cooling down, replied with retry hint (${err.retryAfterSeconds ?? '?'}s)`);
        await this.transport.sendText(
          this.allowedOpenId,
          formatBrainCooldownMessage(err),
        );
        return;
      }
      this.log(
        `brain delivery failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.seenMessageIds.delete(msg.messageId);
      throw err;
    }
  }

  public async handleCardAction(
    action: FeishuCardActionTrigger,
  ): Promise<FeishuCardActionResponse> {
    if (action.operatorOpenId !== this.allowedOpenId) {
      this.ignoredCount += 1;
      this.log(`card action dropped: unauthorized open_id=${action.operatorOpenId}`);
      this.onAuditIgnore?.({
        reason: 'unauthorized_open_id',
        senderOpenId: action.operatorOpenId,
      });
      return {
        toast: { type: 'error', content: '未授权的操作者' },
      };
    }

    const approvalId =
      typeof action.actionValue.approvalId === 'string'
        ? action.actionValue.approvalId
        : '';
    const parsedDecision = ApprovalDecisionSchema.safeParse(action.actionValue.decision);
    if (!approvalId || !parsedDecision.success) {
      return {
        toast: { type: 'warning', content: '无效的审批动作参数' },
      };
    }

    if (action.messageId && !this.approvalMessageIds.has(approvalId)) {
      this.recordApprovalMessageId(approvalId, action.messageId);
    }

    const decision: ApprovalDecision = parsedDecision.data;
    const event: InboxEvent = {
      id: `evt_feishu_appr_${crypto.randomUUID()}`,
      source: 'approval_decision',
      idempotencyKey: `appr_decide:${approvalId}:feishu:${action.messageId ?? crypto.randomUUID()}`,
      timestamp: new Date().toISOString(),
      trustLevel: 'trusted',
      payload: {
        approvalId,
        decision,
        clientRequestId: `feishu_${crypto.randomUUID()}`,
      },
    };

    try {
      await this.dispatchInboundEvent(event);
      this.log(`owner approval decision delivered to brain (approvalId=${approvalId}, decision=${decision})`);
      return {
        toast: {
          type: 'success',
          content: decision === 'approved' ? '已提交批准指令' : '已提交拒绝指令',
        },
      };
    } catch (err) {
      if (err instanceof BrainCooldownError) {
        this.log('approval decision rejected: brain cooling down');
        return {
          toast: { type: 'warning', content: formatBrainCooldownMessage(err) },
        };
      }
      this.log(
        `approval decision failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        toast: { type: 'error', content: '提交审批状态失败，请稍后重试' },
      };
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
}
