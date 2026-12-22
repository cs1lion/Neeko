import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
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
  readonly videoMessageId?: string;
  readonly videoFileKey?: string;
  readonly videoError?: string;
  readonly fallbackCardMessageId?: string;
}

export interface FeishuAudioPayload {
  readonly opus: Buffer;
  readonly durationMs: number;
  readonly fileName?: string;
}

export interface FeishuVideoPayload {
  readonly filePath: string;
  readonly fileName?: string;
  readonly durationMs?: number;
}

export interface FeishuMediaMetadata {
  readonly kind: 'video';
  readonly jobId: string;
  readonly fileName: string;
  readonly sha256?: string;
  readonly byteLength?: number;
  readonly durationSec?: number;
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
  sendVideo?(
    openId: string,
    video: FeishuVideoPayload,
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

/** Default per-request Feishu HTTP timeout when the env var is unset/invalid. */
const DEFAULT_FEISHU_HTTP_TIMEOUT_MS = 20_000;

/**
 * Parses `NEEKO_FEISHU_HTTP_TIMEOUT_MS` as a positive integer; any invalid,
 * non-integer, or non-positive value falls back to 20_000ms.
 */
function readFeishuHttpTimeoutMs(): number {
  const raw = process.env.NEEKO_FEISHU_HTTP_TIMEOUT_MS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_FEISHU_HTTP_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    return DEFAULT_FEISHU_HTTP_TIMEOUT_MS;
  }
  return parsed;
}

/** Structural subset of the SDK's axios instance (no direct axios import). */
interface FeishuHttpRequestConfig {
  url?: string;
  method?: string;
  headers?: Record<string, unknown>;
  params?: unknown;
  data?: unknown;
  signal?: AbortSignal;
  timeout?: number;
}

interface FeishuHttpInterceptors {
  request: {
    use: (
      onFulfilled: (config: FeishuHttpRequestConfig) => FeishuHttpRequestConfig,
    ) => void;
  };
  response: {
    use: (
      onFulfilled: (response: unknown) => unknown,
      onRejected: (error: unknown) => unknown,
    ) => void;
  };
}

interface FeishuHttpInstance {
  interceptors: FeishuHttpInterceptors;
}

const attachedFeishuHttpInstances = new WeakSet<FeishuHttpInstance>();

/**
 * Injects an `AbortSignal.timeout(ms)` (merged with any existing signal via
 * `AbortSignal.any`) and a matching axios `timeout` into every SDK HTTP call.
 * The SDK forwards a plain axios config without `signal`/`timeout`, so the
 * injection happens through request interceptors on the shared SDK HTTP
 * instance. Abort/timeout rejections are re-labelled with a clearly diagnostic
 * message while the original axios error fields stay intact for downstream
 * classification; non-timeout errors are rethrown untouched.
 */
function attachFeishuHttpTimeout(
  httpInstance: lark.HttpInstance,
  timeoutMs: number,
): void {
  const http = httpInstance as unknown as FeishuHttpInstance;
  if (attachedFeishuHttpInstances.has(http)) return;
  attachedFeishuHttpInstances.add(http);

  http.interceptors.request.use((config) => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    config.signal = config.signal ? AbortSignal.any([config.signal, timeoutSignal]) : timeoutSignal;
    config.timeout = timeoutMs;
    return config;
  });

  http.interceptors.response.use(
    (response) => response,
    (error: unknown) => {
      const err = error as {
        code?: string;
        config?: { signal?: AbortSignal };
      };
      const aborted = err.config?.signal?.aborted === true;
      const timedOut =
        aborted || err.code === 'ECONNABORTED' || err.code === 'ERR_CANCELED';
      if (timedOut && error instanceof Error) {
        error.name = 'FeishuRequestTimeoutError';
        error.message = `Feishu HTTP request timed out after ${timeoutMs}ms`;
      }
      throw error;
    },
  );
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
  private readonly httpInstance: lark.HttpInstance;
  private wsClient: lark.WSClient | null = null;

  constructor(options: LarkSdkFeishuTransportOptions) {
    this.appId = options.appId;
    this.appSecret = options.appSecret;
    this.domain = options.domain === 'lark' ? lark.Domain.Lark : lark.Domain.Feishu;
    this.httpInstance = lark.defaultHttpInstance as unknown as lark.HttpInstance;
    attachFeishuHttpTimeout(this.httpInstance, readFeishuHttpTimeoutMs());
    this.client = new lark.Client({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.domain,
      loggerLevel: lark.LoggerLevel.warn,
      httpInstance: this.httpInstance,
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

  public async sendVideo(
    openId: string,
    video: FeishuVideoPayload,
  ): Promise<{ readonly messageId: string; readonly fileKey: string }> {
    let fileKey: string | undefined;
    try {
      const uploadRes = await this.client.im.v1.file.create({
        data: {
          file_type: 'mp4',
          file_name: video.fileName ?? 'neeko-video.mp4',
          ...(video.durationMs !== undefined && Number.isFinite(video.durationMs)
            ? { duration: Math.max(1_000, Math.round(video.durationMs)) }
            : {}),
          file: fs.createReadStream(video.filePath),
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
        throw new Error(`feishu file.create(mp4) failed code=${rec.code} msg=${msg}`);
      }
      fileKey = extractString(rec?.file_key) ?? extractString(rec?.data?.file_key);
      if (!fileKey) {
        throw new Error('feishu file.create(mp4) returned no file_key');
      }
    } catch (err) {
      const maybeResp = (err as { response?: { data?: { code?: unknown; msg?: unknown } } })?.response?.data;
      if (maybeResp && typeof maybeResp.code === 'number') {
        const msg = typeof maybeResp.msg === 'string' ? maybeResp.msg : 'unknown error';
        throw new Error(`feishu file.create(mp4) failed code=${maybeResp.code} msg=${msg}`);
      }
      throw err;
    }

    const content = JSON.stringify({ file_key: fileKey });
    try {
      const mediaRes = await this.client.im.v1.message.create({
        params: { receive_id_type: 'open_id' },
        data: {
          receive_id: openId,
          msg_type: 'media',
          content,
        },
      });
      assertFeishuResponse('sendVideo(media)', mediaRes);
      return {
        messageId: mediaRes.data?.message_id ?? `om_${crypto.randomUUID()}`,
        fileKey,
      };
    } catch {
      // Feishu `media` may reject MP4 without cover image_key; fall back to `file`.
      const fileRes = await this.client.im.v1.message.create({
        params: { receive_id_type: 'open_id' },
        data: {
          receive_id: openId,
          msg_type: 'file',
          content,
        },
      });
      assertFeishuResponse('sendVideo(file)', fileRes);
      return {
        messageId: fileRes.data?.message_id ?? `om_${crypto.randomUUID()}`,
        fileKey,
      };
    }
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
      httpInstance: this.httpInstance,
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

export interface FeishuReplyStatsModel {
  readonly model: string;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
}

export interface FeishuReplyStatsTool {
  readonly name: string;
  readonly status: 'ok' | 'error' | 'pending_approval';
  readonly durationMs?: number;
}

export interface FeishuReplyStatsMemory {
  readonly engine?: string;
  readonly latencyMs?: number;
  readonly confidence?: number;
  readonly hits: number;
  readonly evidence: number;
  readonly matchedNotes: number;
  readonly interactionMode?: string;
}

export interface FeishuReplyStats {
  readonly processingMs: number;
  readonly endToEndMs?: number;
  readonly queueMs?: number;
  readonly turnId: string;
  readonly models: readonly FeishuReplyStatsModel[];
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number;
  readonly tools: readonly FeishuReplyStatsTool[];
  readonly memory?: FeishuReplyStatsMemory;
  readonly state: {
    readonly moodCue: string;
    readonly valence: number;
    readonly arousal: number;
    readonly affection: number;
    readonly recentTurns: number;
    readonly pendingApprovals: number;
  };
  readonly today: {
    readonly usedTokens: number;
    readonly budgetTokens: number;
  };
}

function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readNonNegativeNumber(value: unknown): number | undefined {
  const num = readFiniteNumber(value);
  return num !== undefined && num >= 0 ? num : undefined;
}

function readNonNegativeInt(value: unknown): number | undefined {
  const num = readNonNegativeNumber(value);
  return num === undefined ? undefined : Math.round(num);
}

function parseReplyStatsFromMetadata(raw: unknown): FeishuReplyStats | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const processingMs = readNonNegativeNumber(rec.processingMs);
  const turnId = extractString(rec.turnId);
  const stateRec = asRecord(rec.state);
  const todayRec = asRecord(rec.today);
  if (processingMs === undefined || !turnId || !stateRec || !todayRec) return undefined;

  const moodCue = extractString(stateRec.moodCue);
  const valence = readFiniteNumber(stateRec.valence);
  const arousal = readFiniteNumber(stateRec.arousal);
  const affection = readFiniteNumber(stateRec.affection);
  const recentTurns = readNonNegativeInt(stateRec.recentTurns);
  const pendingApprovals = readNonNegativeInt(stateRec.pendingApprovals);
  if (
    !moodCue ||
    valence === undefined ||
    arousal === undefined ||
    affection === undefined ||
    recentTurns === undefined ||
    pendingApprovals === undefined
  ) {
    return undefined;
  }

  const usedTokens = readNonNegativeInt(todayRec.usedTokens);
  const budgetTokens = readNonNegativeInt(todayRec.budgetTokens);
  if (usedTokens === undefined || budgetTokens === undefined) return undefined;

  const models: FeishuReplyStatsModel[] = [];
  if (Array.isArray(rec.models)) {
    for (const item of rec.models) {
      const modelRec = asRecord(item);
      if (!modelRec) continue;
      const model = extractString(modelRec.model);
      const calls = readNonNegativeInt(modelRec.calls);
      if (!model || calls === undefined || calls <= 0) continue;
      models.push({
        model,
        calls,
        inputTokens: readNonNegativeInt(modelRec.inputTokens) ?? 0,
        outputTokens: readNonNegativeInt(modelRec.outputTokens) ?? 0,
        cachedInputTokens: readNonNegativeInt(modelRec.cachedInputTokens) ?? 0,
      });
    }
  }

  const tools: FeishuReplyStatsTool[] = [];
  if (Array.isArray(rec.tools)) {
    for (const item of rec.tools) {
      const toolRec = asRecord(item);
      if (!toolRec) continue;
      const name = extractString(toolRec.name);
      const statusRaw = extractString(toolRec.status);
      if (
        !name ||
        (statusRaw !== 'ok' && statusRaw !== 'error' && statusRaw !== 'pending_approval')
      ) {
        continue;
      }
      const durationMs = readNonNegativeNumber(toolRec.durationMs);
      tools.push({
        name,
        status: statusRaw,
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
    }
  }

  let memory: FeishuReplyStatsMemory | undefined;
  const memoryRec = asRecord(rec.memory);
  if (memoryRec) {
    const hits = readNonNegativeInt(memoryRec.hits) ?? 0;
    const evidence = readNonNegativeInt(memoryRec.evidence) ?? 0;
    const matchedNotes = readNonNegativeInt(memoryRec.matchedNotes) ?? 0;
    const confidence = readFiniteNumber(memoryRec.confidence);
    const latencyMs = readNonNegativeNumber(memoryRec.latencyMs);
    const interactionMode = extractString(memoryRec.interactionMode);
    const engine = extractString(memoryRec.engine);
    if (hits > 0 || evidence > 0 || matchedNotes > 0) {
      memory = {
        hits,
        evidence,
        matchedNotes,
        ...(confidence !== undefined ? { confidence } : {}),
        ...(latencyMs !== undefined ? { latencyMs } : {}),
        ...(interactionMode ? { interactionMode } : {}),
        ...(engine ? { engine } : {}),
      };
    }
  }

  const modelInputTotal = models.reduce((sum, item) => sum + item.inputTokens, 0);
  const modelOutputTotal = models.reduce((sum, item) => sum + item.outputTokens, 0);
  const modelCachedTotal = models.reduce((sum, item) => sum + item.cachedInputTokens, 0);
  const inputTokens = readNonNegativeInt(rec.inputTokens) ?? modelInputTotal;
  const outputTokens = readNonNegativeInt(rec.outputTokens) ?? modelOutputTotal;
  const cachedInputTokens = readNonNegativeInt(rec.cachedInputTokens) ?? modelCachedTotal;
  const endToEndMs = readNonNegativeNumber(rec.endToEndMs);
  const queueMs = readNonNegativeNumber(rec.queueMs);

  return {
    processingMs,
    ...(endToEndMs !== undefined ? { endToEndMs } : {}),
    ...(queueMs !== undefined ? { queueMs } : {}),
    turnId,
    models,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    tools,
    ...(memory ? { memory } : {}),
    state: {
      moodCue,
      valence,
      arousal,
      affection,
      recentTurns,
      pendingApprovals,
    },
    today: { usedTokens, budgetTokens },
  };
}

function sanitizeInlineText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/`/g, "'").trim();
}

function formatIntegerWithCommas(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString('en-US');
}

function joinReplySegments(parts: readonly string[]): string {
  return parts.reduce((acc, part, index) => {
    if (index === 0) return part;
    // Feishu sample style: no gap before `·` after a full-width closing paren.
    return `${acc}${acc.endsWith('）') ? '· ' : ' · '}${part}`;
  }, '');
}

function formatSummaryDuration(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  if (safe >= 60_000) {
    const totalSeconds = Math.round(safe / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`;
  }
  const roundedTenths = Math.round(safe / 100);
  if (roundedTenths >= 600) {
    return '1 分 00 秒';
  }
  return `${(roundedTenths / 10).toFixed(1)} 秒`;
}

/** Reply-duration rule: <1s two decimals, >=60s `X 分 XX 秒`. */
export function formatReplyDuration(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? ms : 0;
  if (safe < 1000) {
    return `${(safe / 1000).toFixed(2)} 秒`;
  }
  return formatSummaryDuration(safe);
}

/**
 * Renders one Feishu interactive-card markdown element: elapsed header, the
 * original reply body, then a compact quoted output-info footer.
 */
export function formatReplyMarkdown(content: string, stats: FeishuReplyStats): string {
  const body = content.trim();
  const lines: string[] = [
    `⏱ 处理耗时 **${formatReplyDuration(stats.processingMs)}**`,
    '',
    body,
    '',
    '---',
    '> 🧾 **输出信息**',
  ];

  if (stats.models.length > 0) {
    const modelLabels = stats.models.map(
      (item) => `\`${sanitizeInlineText(item.model)}\` ×${item.calls}`,
    );
    const tokenParts = [
      `输入 ${formatIntegerWithCommas(stats.inputTokens)}`,
      `输出 ${formatIntegerWithCommas(stats.outputTokens)}`,
    ];
    const cachedTotal =
      stats.cachedInputTokens ??
      stats.models.reduce((sum, item) => sum + item.cachedInputTokens, 0);
    if (cachedTotal > 0) {
      tokenParts.push(`缓存 ${formatIntegerWithCommas(cachedTotal)}`);
    }
    tokenParts.push(
      `合计 ${formatIntegerWithCommas(stats.inputTokens + stats.outputTokens)} tokens`,
    );
    lines.push(`> 🧠 模型：${modelLabels.join(' / ')} · ${tokenParts.join(' / ')}`);
  } else {
    lines.push('> 🧠 Tokens：—');
  }

  if (stats.tools.length > 0) {
    const toolLabels = stats.tools.slice(0, 3).map((tool) => {
      const status =
        tool.status === 'ok' ? '✓' : tool.status === 'error' ? '✗' : '⏳待审批';
      const duration =
        tool.durationMs !== undefined
          ? ` ${Math.max(0, Math.round(tool.durationMs))}ms`
          : '';
      return `\`${sanitizeInlineText(tool.name)}\` ${status}${duration}`;
    });
    lines.push(`> 🛠️ 工具：${toolLabels.join(' · ')}`);
  }

  if (stats.memory) {
    const memoryParts: string[] = [];
    if (stats.memory.hits > 0) {
      memoryParts.push(`MindMem 命中 ${stats.memory.hits} 条`);
    }
    if (stats.memory.matchedNotes > 0) {
      memoryParts.push(`笔记 ${stats.memory.matchedNotes} 条`);
    }
    if (stats.memory.evidence > 0) {
      memoryParts.push(`证据 ${stats.memory.evidence} 条`);
    }
    if (stats.memory.confidence !== undefined) {
      memoryParts.push(`置信度 ${stats.memory.confidence.toFixed(2)}`);
    }
    if (stats.memory.latencyMs !== undefined) {
      memoryParts.push(`${Math.max(0, Math.round(stats.memory.latencyMs))}ms`);
    }
    if (stats.memory.interactionMode) {
      memoryParts.push(sanitizeInlineText(stats.memory.interactionMode));
    }
    if (memoryParts.length > 0) {
      lines.push(`> 🧩 记忆：${memoryParts.join(' · ')}`);
    }
  }

  const moodCue = sanitizeInlineText(stats.state.moodCue).replace(/^心情\s*/, '');
  const valence =
    stats.state.valence > 0
      ? `+${stats.state.valence.toFixed(2)}`
      : stats.state.valence.toFixed(2);
  lines.push(
    `> 🫧 状态：${joinReplySegments([
      `心情 ${moodCue}（${valence} / ${stats.state.arousal.toFixed(2)} / ${stats.state.affection.toFixed(2)}）`,
      `上下文 ${stats.state.recentTurns} 条`,
      `审批 ${stats.state.pendingApprovals} 项`,
    ])}`,
  );

  const todayParts: string[] = [];
  const used = Math.max(0, Math.round(stats.today.usedTokens));
  const budget = Math.max(0, Math.round(stats.today.budgetTokens));
  const usageText =
    budget > 0
      ? `${formatIntegerWithCommas(used)} / ${formatIntegerWithCommas(budget)} tokens（${Math.round((used / budget) * 100)}%）`
      : `${formatIntegerWithCommas(used)} tokens`;
  todayParts.push(`今日：${usageText}`);
  if (stats.endToEndMs !== undefined) {
    const queueText =
      stats.queueMs !== undefined
        ? `（排队/唤醒 ${formatSummaryDuration(stats.queueMs)}）`
        : '';
    todayParts.push(`端到端 ${formatSummaryDuration(stats.endToEndMs)}${queueText}`);
  }
  todayParts.push(`回合 \`${sanitizeInlineText(stats.turnId)}\``);
  lines.push(`> 📊 ${joinReplySegments(todayParts)}`);

  return lines.join('\n');
}

export function buildReplyCard(markdown: string): Record<string, unknown> {
  return {
    schema: '2.0',
    config: { wide_screen_mode: true },
    body: {
      elements: [
        {
          tag: 'markdown',
          content: markdown,
        },
      ],
    },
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

function parseMediaFromMetadata(raw: unknown): FeishuMediaMetadata | undefined {
  const rec = asRecord(raw);
  if (!rec || rec.kind !== 'video') return undefined;
  const jobId = extractString(rec.jobId);
  const fileName = extractString(rec.fileName);
  if (
    !jobId ||
    !fileName ||
    !/^job_\d+_[a-f0-9]{8}$/.test(jobId) ||
    !/^[a-zA-Z0-9._-]+\.(?:mp4|webm|png|jpg|jpeg|webp)$/.test(fileName) ||
    fileName.includes('..')
  ) {
    return undefined;
  }
  const sha256Raw = extractString(rec.sha256);
  const sha256 = sha256Raw && /^[a-f0-9]{64}$/i.test(sha256Raw) ? sha256Raw.toLowerCase() : undefined;
  const byteLength =
    typeof rec.byteLength === 'number' && Number.isFinite(rec.byteLength) && rec.byteLength > 0
      ? Math.floor(rec.byteLength)
      : undefined;
  const durationSec =
    typeof rec.durationSec === 'number' && Number.isFinite(rec.durationSec) && rec.durationSec > 0
      ? rec.durationSec
      : undefined;
  return {
    kind: 'video',
    jobId,
    fileName,
    ...(sha256 ? { sha256 } : {}),
    ...(byteLength !== undefined ? { byteLength } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
  };
}

export interface FeishuChannelAdapterOptions {
  readonly allowedOpenId: string;
  readonly transport: FeishuTransport;
  readonly brainTransport: BrainTransport;
  readonly wakeController?: BrainWakeController;
  readonly publicOrigin?: string;
  /** Optional signer minting short-lived HTTPS URLs for media artifacts delivered to Feishu. */
  readonly signMediaArtifactUrl?: (jobId: string, fileName: string) => string | null;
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
  private readonly signMediaArtifactUrl?: FeishuChannelAdapterOptions['signMediaArtifactUrl'];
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
    this.signMediaArtifactUrl = options.signMediaArtifactUrl;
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
    const feishuMedia = parseMediaFromMetadata(message.metadata?.feishuMedia);
    if (feishuCard || feishuVoiceText || feishuMedia) {
      const rich = await this.sendRichDelivery({
        ...(feishuCard ? { card: feishuCard } : {}),
        ...(feishuVoiceText ? { voiceText: feishuVoiceText } : {}),
        ...(feishuVoiceEmotion ? { voiceEmotion: feishuVoiceEmotion } : {}),
        ...(feishuMedia ? { media: feishuMedia } : {}),
      });
      const primaryMessageId =
        rich.videoMessageId ??
        rich.audioMessageId ??
        rich.cardMessageId ??
        rich.fallbackCardMessageId;
      if (primaryMessageId) {
        return { delivered: true, externalMessageId: primaryMessageId };
      }
      return {
        delivered: false,
        error: rich.videoError ?? rich.voiceError ?? 'Feishu rich delivery failed',
      };
    }

    const replyStats = parseReplyStatsFromMetadata(message.metadata?.replyStats);
    if (replyStats) {
      try {
        const markdown = formatReplyMarkdown(message.content, replyStats);
        const res = await this.transport.sendInteractiveCard(
          this.allowedOpenId,
          buildReplyCard(markdown),
        );
        this.log(
          `outbox ${message.id} reply card sent (messageId=${res.messageId}, schema=2.0)`,
        );
        return { delivered: true, externalMessageId: res.messageId };
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        this.log(
          `outbox ${message.id} reply card send FAILED: ${error}; falling back to text`,
        );
      }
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
    readonly media?: FeishuMediaMetadata;
  }): Promise<FeishuRichDeliveryResult> {
    let cardMessageId: string | undefined;
    let audioMessageId: string | undefined;
    let audioFileKey: string | undefined;
    let voiceDurationMs: number | undefined;
    let voiceError: string | undefined;
    let videoMessageId: string | undefined;
    let videoFileKey: string | undefined;
    let videoError: string | undefined;
    let fallbackCardMessageId: string | undefined;

    let effectiveCard = input.card;
    if (input.media) {
      const signedUrl = this.signMediaArtifactUrl?.(input.media.jobId, input.media.fileName);
      if (signedUrl && isSafeHttpsUrl(signedUrl)) {
        const baseLinks = effectiveCard?.links ? [...effectiveCard.links] : [];
        if (baseLinks.length < 3) {
          baseLinks.push({ label: '打开 / 下载视频', url: signedUrl });
        }
        effectiveCard = effectiveCard
          ? { ...effectiveCard, links: baseLinks }
          : {
              title: '🎬 视频生成完成',
              template: 'green',
              markdown: `任务 \`${input.media.jobId}\` 的视频已生成，可点击下方按钮打开或下载。`,
              links: baseLinks,
            };
      }
    }

    if (effectiveCard) {
      const res = await this.transport.sendInteractiveCard(
        this.allowedOpenId,
        buildReportCard(effectiveCard),
      );
      cardMessageId = res.messageId;
      this.log(`report card sent (messageId=${cardMessageId})`);
    }

    if (input.media) {
      const maxFeishuVideoBytes = 30 * 1024 * 1024;
      if (!this.transport.sendVideo) {
        videoError = 'Feishu transport does not support video upload';
      } else if (!this.brainTransport.openMediaArtifactStream) {
        videoError = 'Brain transport does not support streaming media artifacts';
      } else if ((input.media.byteLength ?? 0) > maxFeishuVideoBytes) {
        videoError = `Video exceeds Feishu 30MB upload cap (${input.media.byteLength} bytes)`;
      } else {
        const tmpPath = path.join(os.tmpdir(), `neeko-feishu-vid-${crypto.randomUUID()}.mp4`);
        try {
          const mediaStream = await this.brainTransport.openMediaArtifactStream(
            input.media.jobId,
            input.media.fileName,
          );
          if (!mediaStream) {
            throw new Error('Media artifact not found on Brain');
          }
          const hasher = crypto.createHash('sha256');
          let written = 0;
          const ws = fs.createWriteStream(tmpPath, { mode: 0o600 });
          try {
            const readable = Readable.fromWeb(mediaStream.stream as unknown as NodeReadableStream);
            for await (const chunk of readable) {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
              written += buf.byteLength;
              if (written > maxFeishuVideoBytes) {
                throw new Error('Media stream exceeded Feishu 30MB upload cap');
              }
              hasher.update(buf);
              const ok = ws.write(buf);
              if (!ok) {
                await new Promise<void>((resolve, reject) => {
                  ws.once('drain', resolve);
                  ws.once('error', reject);
                });
              }
            }
            await new Promise<void>((resolve, reject) => {
              ws.end((err?: Error | null) => {
                if (err) reject(err);
                else resolve();
              });
            });
          } catch (streamErr) {
            ws.destroy();
            throw streamErr;
          }
          if (written < 1) {
            throw new Error('Downloaded media artifact is empty');
          }
          const actualSha = hasher.digest('hex');
          if (input.media.sha256 && actualSha !== input.media.sha256) {
            throw new Error('Media artifact SHA-256 verification failed');
          }
          const sent = await this.transport.sendVideo(this.allowedOpenId, {
            filePath: tmpPath,
            fileName: input.media.fileName,
            ...(input.media.durationSec !== undefined
              ? { durationMs: input.media.durationSec * 1_000 }
              : {}),
          });
          videoMessageId = sent.messageId;
          videoFileKey = sent.fileKey;
          this.log(`video sent (messageId=${videoMessageId}, bytes=${written})`);
        } catch (err) {
          videoError = (err instanceof Error ? err.message : String(err)).slice(0, 300);
          this.log(`video send FAILED: ${videoError}`);
        } finally {
          await fs.promises.unlink(tmpPath).catch(() => undefined);
        }
      }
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
      ...(videoMessageId ? { videoMessageId } : {}),
      ...(videoFileKey ? { videoFileKey } : {}),
      ...(videoError ? { videoError } : {}),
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
