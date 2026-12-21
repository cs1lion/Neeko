import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as lark from '@larksuiteoapi/node-sdk';
import {
  ApprovalDecisionSchema,
  BrainCooldownError,
  isAllowedTakeoverUrl,
  type ApprovalDecision,
  type BrainWakeController,
  type ChannelAdapter,
  type ChannelDeliveryResult,
  type DeferredApproval,
  type InboxEvent,
  type OutboxChannel,
  type OutboxMessage,
  type SessionSnapshot,
} from '@neeko/protocol';
import type { BrainTransport } from '../brain-transport.js';
import { asRecord } from '../http-utils.js';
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

export interface FeishuCardLink {
  readonly label: string;
  readonly url: string;
}

export type FeishuReportCardTemplate =
  | 'blue'
  | 'green'
  | 'purple'
  | 'orange'
  | 'indigo'
  | 'red'
  | 'grey';

export interface FeishuReportCardInput {
  readonly title: string;
  readonly markdown: string;
  readonly template?: FeishuReportCardTemplate;
  readonly links?: readonly FeishuCardLink[];
}

export interface FeishuRichDeliveryResult {
  readonly cardMessageId?: string;
  readonly audioMessageId?: string;
  readonly audioFileKey?: string;
  readonly voiceDurationMs?: number;
  readonly voiceError?: string;
  readonly fallbackCardMessageId?: string;
}

export interface FeishuAudioPayload {
  readonly opus: Buffer;
  readonly durationMs: number;
  readonly fileName?: string;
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
  sendAudio?(
    openId: string,
    audio: FeishuAudioPayload,
  ): Promise<{ readonly messageId: string; readonly fileKey: string }>;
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

  public async sendAudio(
    openId: string,
    audio: FeishuAudioPayload,
  ): Promise<{ readonly messageId: string; readonly fileKey: string }> {
    const tmpPath = path.join(os.tmpdir(), `neeko-feishu-${crypto.randomUUID()}.opus`);
    await fs.promises.writeFile(tmpPath, audio.opus, { mode: 0o600 });
    let fileKey: string | undefined;
    try {
      const uploadRes = await this.client.im.v1.file.create({
        data: {
          file_type: 'opus',
          file_name: audio.fileName ?? 'neeko-voice.opus',
          duration: Math.max(1_000, Math.round(audio.durationMs)),
          file: fs.createReadStream(tmpPath),
        },
      });
      const rec = uploadRes as {
        code?: unknown;
        msg?: unknown;
        file_key?: unknown;
        data?: { file_key?: unknown };
      } | null;
      if (typeof rec?.code === 'number' && rec.code !== 0) {
        const msg = typeof rec.msg === 'string' ? rec.msg : 'unknown error';
        throw new Error(`feishu file.create failed code=${rec.code} msg=${msg}`);
      }
      fileKey = extractString(rec?.file_key) ?? extractString(rec?.data?.file_key);
      if (!fileKey) {
        throw new Error('feishu file.create returned no file_key');
      }
    } catch (err) {
      const maybeResp = (err as { response?: { data?: { code?: unknown; msg?: unknown } } })?.response?.data;
      if (maybeResp && typeof maybeResp.code === 'number') {
        const msg = typeof maybeResp.msg === 'string' ? maybeResp.msg : 'unknown error';
        throw new Error(`feishu file.create failed code=${maybeResp.code} msg=${msg}`);
      }
      throw err;
    } finally {
      await fs.promises.unlink(tmpPath).catch(() => undefined);
    }

    const msgRes = await this.client.im.v1.message.create({
      params: { receive_id_type: 'open_id' },
      data: {
        receive_id: openId,
        msg_type: 'audio',
        content: JSON.stringify({ file_key: fileKey }),
      },
    });
    assertFeishuResponse('sendAudio', msgRes);
    return {
      messageId: msgRes.data?.message_id ?? `om_${crypto.randomUUID()}`,
      fileKey,
    };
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

function isSafeHttpsUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > 2_048) return false;
  if (raw !== raw.trim() || /[\s\\\x00-\x1f\x7f]/.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

export function buildReportCard(input: FeishuReportCardInput): Record<string, unknown> {
  const safeLinks = (input.links ?? []).filter(
    (link) => link.label.trim().length > 0 && isSafeHttpsUrl(link.url),
  );
  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: input.markdown,
      },
    },
  ];
  if (safeLinks.length > 0) {
    elements.push({
      tag: 'action',
      actions: safeLinks.slice(0, 3).map((link) => ({
        tag: 'button',
        type: 'primary',
        text: { tag: 'plain_text', content: link.label.trim().slice(0, 60) },
        url: link.url,
      })),
    });
  }
  return {
    config: { wide_screen_mode: true },
    header: {
      template: input.template ?? 'blue',
      title: {
        tag: 'plain_text',
        content: input.title.trim().slice(0, 100),
      },
    },
    elements,
  };
}

function parseCardInputFromMetadata(raw: unknown): FeishuReportCardInput | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const title = extractString(rec.title);
  const markdown = extractString(rec.markdown);
  if (!title || !markdown) return undefined;
  const templateRaw = extractString(rec.template);
  const validTemplates = new Set<FeishuReportCardTemplate>([
    'blue',
    'green',
    'purple',
    'orange',
    'indigo',
    'red',
  ]);
  const template =
    templateRaw && validTemplates.has(templateRaw as FeishuReportCardTemplate)
      ? (templateRaw as FeishuReportCardTemplate)
      : undefined;
  const links: FeishuCardLink[] = [];
  if (Array.isArray(rec.links)) {
    for (const item of rec.links) {
      const linkRec = asRecord(item);
      const label = extractString(linkRec?.label);
      const url = extractString(linkRec?.url);
      if (label && url && isSafeHttpsUrl(url)) {
        links.push({ label, url });
      }
      if (links.length >= 3) break;
    }
  }
  return {
    title,
    markdown,
    ...(template ? { template } : {}),
    ...(links.length > 0 ? { links } : {}),
  };
}

export interface FeishuChannelAdapterOptions {
  readonly allowedOpenId: string;
  readonly transport: FeishuTransport;
  readonly brainTransport: BrainTransport;
  readonly wakeController?: BrainWakeController;
  readonly publicOrigin?: string;
  /** Optional allowlisted Simular Live View fallback URL for the pinned status board card. */
  readonly defaultLiveViewUrl?: string;
  /** Optional JSON file path persisting the pinned status board message_id across restarts. */
  readonly statusBoardStatePath?: string;
  /** Optional voice synthesis hook converting text into Ogg/Opus for Feishu audio messages. */
  readonly synthesizeVoiceOpus?: (
    text: string,
    emotion?: string,
  ) => Promise<{ readonly opus: Buffer; readonly durationMs: number }>;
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

export interface FeishuStatusBoardBuildOptions {
  readonly snapshot: SessionSnapshot;
  readonly wakeState?: string;
  readonly publicOrigin?: string;
  readonly liveViewUrl?: string;
  readonly updatedAtIso?: string;
}

function formatShanghaiTime(iso?: string): string {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return '刚刚';
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(11, 19);
  }
}

export function buildStatusBoardCard(
  options: FeishuStatusBoardBuildOptions,
): Record<string, unknown> {
  const { snapshot, wakeState, publicOrigin, liveViewUrl, updatedAtIso } = options;
  const pending = snapshot.pendingApprovals ?? [];
  const activeTool = snapshot.ambientState?.activeTool;
  const monitorMode = snapshot.ambientState?.monitorMode ?? 'idle';

  let template: FeishuReportCardTemplate = 'grey';
  let statusTitle = '⚪ 空闲待命 · Neeko 实时状态栏';
  let currentAction = snapshot.ambientState?.label || '等待主人下一步指令';

  if (pending.length > 0) {
    template = 'purple';
    statusTitle = `🟣 等你审批 (${pending.length}) · Neeko 实时状态栏`;
    const top = pending[0]!;
    currentAction = `等待批准 \`${top.actionType}\`（ID: \`${top.id.slice(0, 18)}\`）`;
  } else if (activeTool?.status === 'running') {
    template = 'blue';
    statusTitle = '🟢 干活中 · Neeko 实时状态栏';
    currentAction = activeTool.label || `正在执行 \`${activeTool.toolName}\``;
  } else if (activeTool?.status === 'failed') {
    template = 'red';
    statusTitle = '🔴 上一步异常 · Neeko 实时状态栏';
    currentAction = activeTool.label || `异常 \`${activeTool.toolName}\``;
  } else if (monitorMode === 'dreaming') {
    template = 'indigo';
    statusTitle = '🌙 记忆整理中 · Neeko 实时状态栏';
    currentAction = snapshot.ambientState?.label || '正在整理 Dreaming 记忆';
  } else if (activeTool?.status === 'completed') {
    template = 'green';
    statusTitle = '✅ 刚完成一步 · Neeko 实时状态栏';
    currentAction = activeTool.label || `已完成 \`${activeTool.toolName}\``;
  }

  const latestMsg = [...(snapshot.recentOutbox ?? [])]
    .reverse()
    .find((m) => m.channel !== 'silent_log');
  const latestPreview = latestMsg
    ? latestMsg.content.replace(/\s+/g, ' ').trim().slice(0, 90) +
      (latestMsg.content.trim().length > 90 ? '…' : '')
    : '暂无最近消息';

  const lines = [
    `**当前动作**：${currentAction}`,
    `**运行状态**：${wakeState ?? 'awake'} · 待审批 **${pending.length}** 项 · 笔记 **${snapshot.memorySummary.noteCount}** 份 · 日记 **${snapshot.memorySummary.diaryCount}** 篇`,
    `**最近汇报**：${latestPreview}`,
    `**刷新时间**：${formatShanghaiTime(updatedAtIso ?? snapshot.ambientState?.updatedAt)}（发 \`/status\` 可重发置顶）`,
  ];

  const actions: Array<Record<string, unknown>> = [];
  if (liveViewUrl && isAllowedTakeoverUrl(liveViewUrl)) {
    actions.push({
      tag: 'button',
      type: pending.length > 0 ? 'primary' : 'default',
      text: { tag: 'plain_text', content: '🖥️ 打开 Live View 云电脑' },
      url: liveViewUrl,
    });
  }
  if (publicOrigin && isSafeHttpsUrl(publicOrigin)) {
    actions.push({
      tag: 'button',
      type: 'default',
      text: { tag: 'plain_text', content: '✨ 打开 3D 房间' },
      url: publicOrigin,
    });
  }

  const elements: Array<Record<string, unknown>> = [
    {
      tag: 'div',
      text: {
        tag: 'lark_md',
        content: lines.join('\n'),
      },
    },
  ];
  if (actions.length > 0) {
    elements.push({ tag: 'action', actions });
  }

  return {
    config: { wide_screen_mode: true },
    header: {
      template,
      title: {
        tag: 'plain_text',
        content: statusTitle,
      },
    },
    elements,
  };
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
  private readonly defaultLiveViewUrl?: string;
  private readonly statusBoardStatePath?: string;
  private readonly synthesizeVoiceOpus?: FeishuChannelAdapterOptions['synthesizeVoiceOpus'];
  private readonly connectionMode: 'ws' | 'webhook';
  private readonly onAuditIgnore?: FeishuChannelAdapterOptions['onAuditIgnore'];
  private readonly onLog?: (line: string) => void;

  private readonly inboundHandlers = new Set<(event: InboxEvent) => Promise<void> | void>();
  private readonly approvalMessageIds = new Map<string, string>();
  private readonly seenMessageIds = new Set<string>();
  private statusBoardMessageId: string | null = null;
  private statusBoardLoaded = false;
  private statusBoardTimer: ReturnType<typeof setTimeout> | null = null;
  private statusBoardInFlight = false;
  private statusBoardDirty = false;

  constructor(options: FeishuChannelAdapterOptions) {
    this.allowedOpenId = options.allowedOpenId.trim();
    this.transport = options.transport;
    this.brainTransport = options.brainTransport;
    this.wakeController = options.wakeController;
    this.publicOrigin = options.publicOrigin;
    this.defaultLiveViewUrl =
      options.defaultLiveViewUrl && isAllowedTakeoverUrl(options.defaultLiveViewUrl)
        ? options.defaultLiveViewUrl
        : undefined;
    this.statusBoardStatePath = options.statusBoardStatePath;
    this.synthesizeVoiceOpus = options.synthesizeVoiceOpus;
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
    if (this.statusBoardTimer !== null) {
      clearTimeout(this.statusBoardTimer);
      this.statusBoardTimer = null;
    }
    await this.transport.stop();
  }

  private loadStatusBoardId(): string | null {
    if (this.statusBoardLoaded) return this.statusBoardMessageId;
    this.statusBoardLoaded = true;
    if (!this.statusBoardStatePath) return null;
    try {
      const raw = fs.readFileSync(this.statusBoardStatePath, 'utf8');
      const parsed = asRecord(JSON.parse(raw) as unknown);
      const id = extractString(parsed?.messageId);
      if (id) this.statusBoardMessageId = id;
    } catch {
      // Missing or unreadable file starts fresh without failing startup.
    }
    return this.statusBoardMessageId;
  }

  private persistStatusBoardId(messageId: string): void {
    this.statusBoardMessageId = messageId;
    this.statusBoardLoaded = true;
    if (!this.statusBoardStatePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statusBoardStatePath), { recursive: true });
      fs.writeFileSync(
        this.statusBoardStatePath,
        JSON.stringify({ messageId, updatedAt: new Date().toISOString() }),
        { mode: 0o600 },
      );
    } catch (err) {
      this.log(
        `status board persist FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Sends a new pinnable status board card (when `forceNew` or none exists) or
   * patches the existing card in place so mobile Feishu stays clutter-free.
   */
  public async refreshStatusBoard(
    options: { readonly forceNew?: boolean } = {},
  ): Promise<{ readonly messageId?: string; readonly mode: 'sent' | 'patched' | 'skipped' }> {
    const existingId = this.loadStatusBoardId();
    if (!options.forceNew && !existingId) {
      return { mode: 'skipped' };
    }

    const snap = await this.brainTransport.getSnapshot();
    const wakeStatus = await this.wakeController?.getStatus?.().catch(() => undefined);
    const liveViewUrl =
      snap.pendingApprovals.find((a) => a.takeoverUrl && isAllowedTakeoverUrl(a.takeoverUrl))
        ?.takeoverUrl ?? this.defaultLiveViewUrl;

    const card = buildStatusBoardCard({
      snapshot: snap,
      wakeState: wakeStatus?.state,
      publicOrigin: this.publicOrigin,
      liveViewUrl,
      updatedAtIso: new Date().toISOString(),
    });

    if (!options.forceNew && existingId) {
      try {
        await this.transport.patchInteractiveCard(existingId, card);
        this.log(`status board patched (messageId=${existingId})`);
        return { messageId: existingId, mode: 'patched' };
      } catch (err) {
        this.log(
          `status board patch FAILED: ${err instanceof Error ? err.message : String(err)}`,
        );
        return { mode: 'skipped' };
      }
    }

    const res = await this.transport.sendInteractiveCard(this.allowedOpenId, card);
    this.persistStatusBoardId(res.messageId);
    this.log(`status board sent (messageId=${res.messageId})`);
    return { messageId: res.messageId, mode: 'sent' };
  }

  /** Throttled delta hook: only patches an already-sent status board card. */
  public onLiveStateChanged(): void {
    if (!this.loadStatusBoardId()) return;
    if (this.statusBoardInFlight) {
      this.statusBoardDirty = true;
      return;
    }
    if (this.statusBoardTimer !== null) return;
    this.statusBoardTimer = setTimeout(() => {
      this.statusBoardTimer = null;
      void this.flushStatusBoardPatch();
    }, 1_500);
    this.statusBoardTimer.unref?.();
  }

  private async flushStatusBoardPatch(): Promise<void> {
    if (this.statusBoardInFlight) {
      this.statusBoardDirty = true;
      return;
    }
    this.statusBoardInFlight = true;
    try {
      await this.refreshStatusBoard({ forceNew: false });
    } catch (err) {
      this.log(
        `status board refresh FAILED: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.statusBoardInFlight = false;
      if (this.statusBoardDirty) {
        this.statusBoardDirty = false;
        this.onLiveStateChanged();
      }
    }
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

    const feishuCard = parseCardInputFromMetadata(message.metadata?.feishuCard);
    const feishuVoiceText = extractString(message.metadata?.feishuVoiceText);
    const feishuVoiceEmotion = extractString(message.metadata?.feishuVoiceEmotion);
    if (feishuCard || feishuVoiceText) {
      const rich = await this.sendRichDelivery({
        ...(feishuCard ? { card: feishuCard } : {}),
        ...(feishuVoiceText ? { voiceText: feishuVoiceText } : {}),
        ...(feishuVoiceEmotion ? { voiceEmotion: feishuVoiceEmotion } : {}),
      });
      const primaryMessageId =
        rich.audioMessageId ?? rich.cardMessageId ?? rich.fallbackCardMessageId;
      if (primaryMessageId) {
        return { delivered: true, externalMessageId: primaryMessageId };
      }
      return {
        delivered: false,
        error: rich.voiceError ?? 'Feishu rich delivery failed',
      };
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

  public async sendRichDelivery(input: {
    readonly card?: FeishuReportCardInput;
    readonly voiceText?: string;
    readonly voiceEmotion?: string;
  }): Promise<FeishuRichDeliveryResult> {
    let cardMessageId: string | undefined;
    let audioMessageId: string | undefined;
    let audioFileKey: string | undefined;
    let voiceDurationMs: number | undefined;
    let voiceError: string | undefined;
    let fallbackCardMessageId: string | undefined;

    if (input.card) {
      const res = await this.transport.sendInteractiveCard(
        this.allowedOpenId,
        buildReportCard(input.card),
      );
      cardMessageId = res.messageId;
      this.log(`report card sent (messageId=${cardMessageId})`);
    }

    const trimmedVoice = input.voiceText?.trim() ?? '';
    if (trimmedVoice.length > 0) {
      if (!this.synthesizeVoiceOpus) {
        voiceError = 'Voice synthesizer not configured (missing TTS API key)';
      } else if (!this.transport.sendAudio) {
        voiceError = 'Feishu transport does not support audio upload';
      } else {
        try {
          const synthesized = await this.synthesizeVoiceOpus(trimmedVoice, input.voiceEmotion);
          const sent = await this.transport.sendAudio(this.allowedOpenId, {
            opus: synthesized.opus,
            durationMs: synthesized.durationMs,
          });
          audioMessageId = sent.messageId;
          audioFileKey = sent.fileKey;
          voiceDurationMs = synthesized.durationMs;
          this.log(
            `voice audio sent (messageId=${audioMessageId}, durationMs=${voiceDurationMs})`,
          );
        } catch (err) {
          voiceError = (err instanceof Error ? err.message : String(err)).slice(0, 300);
          this.log(`voice audio send FAILED: ${voiceError}`);
        }
      }

      if (voiceError && !cardMessageId) {
        const fallbackCard = buildReportCard({
          title: '🎙️ Neeko 语音汇报（已降级为卡片）',
          template: 'orange',
          markdown: `${trimmedVoice}\n\n---\n_注：飞书语音条发送失败（${voiceError}），已自动转为卡片送达。_`,
        });
        const fallbackRes = await this.transport.sendInteractiveCard(
          this.allowedOpenId,
          fallbackCard,
        );
        fallbackCardMessageId = fallbackRes.messageId;
        this.log(`voice fallback card sent (messageId=${fallbackCardMessageId})`);
      }
    }

    return {
      ...(cardMessageId ? { cardMessageId } : {}),
      ...(audioMessageId ? { audioMessageId } : {}),
      ...(audioFileKey ? { audioFileKey } : {}),
      ...(voiceDurationMs !== undefined ? { voiceDurationMs } : {}),
      ...(voiceError ? { voiceError } : {}),
      ...(fallbackCardMessageId ? { fallbackCardMessageId } : {}),
    };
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
    const validTakeoverUrl =
      approval.takeoverUrl && isAllowedTakeoverUrl(approval.takeoverUrl)
        ? approval.takeoverUrl
        : undefined;
    const bodyLines = [
      `**动作**: \`${approval.actionType}\``,
      `**目标**: ${approval.target}`,
      `**详情**:\n${approval.summary}`,
    ];
    if (validTakeoverUrl) {
      bodyLines.push('**Live View 接管**: 点击下方「打开 Live View 接管」完成登录/授权后再点批准');
    }
    const actions: Array<Record<string, unknown>> = [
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
    ];
    if (validTakeoverUrl) {
      actions.push({
        tag: 'button',
        type: 'default',
        text: { tag: 'plain_text', content: '🖥️ 打开 Live View 接管' },
        url: validTakeoverUrl,
      });
    }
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
            content: bodyLines.join('\n'),
          },
        },
        {
          tag: 'action',
          actions,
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
      if (slashCmd === '/status') {
        try {
          const res = await this.refreshStatusBoard({ forceNew: true });
          this.log(`slash command /status card sent (messageId=${res.messageId ?? '?'})`);
        } catch (err) {
          this.log(
            `slash command /status card FAILED: ${err instanceof Error ? err.message : String(err)}`,
          );
          throw err;
        }
        return;
      }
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
