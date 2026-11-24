import crypto from 'node:crypto';
import type http from 'node:http';
import { systemClock, type Clock } from '@neeko/protocol';
import {
  parseFeishuCardActionEvent,
  parseFeishuTextEvent,
  type FeishuCardActionResponse,
  type FeishuCardActionTrigger,
  type FeishuInboundTextMessage,
} from './channels/feishu-adapter.js';
import {
  InvalidJsonBodyError,
  PayloadTooLargeError,
  readRawAndJsonBody,
  sendJson,
} from './http-utils.js';

const MAX_FEISHU_BODY_BYTES = 256 * 1024;
const SIGNATURE_WINDOW_MS = 5 * 60_000;
const DEFAULT_SEEN_TTL_MS = 10 * 60_000;
const DEFAULT_MAX_SEEN_EVENTS = 1000;

export interface FeishuWebhookReceiverOptions {
  readonly verificationToken: string;
  readonly encryptKey?: string;
  readonly onTextMessage: (msg: FeishuInboundTextMessage) => Promise<void> | void;
  readonly onCardAction: (
    action: FeishuCardActionTrigger,
  ) =>
    | Promise<FeishuCardActionResponse | void>
    | FeishuCardActionResponse
    | void;
  readonly clock?: Clock;
  readonly onLog?: (line: string) => void;
  readonly seenTtlMs?: number;
  readonly maxSeenEvents?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function headerValue(
  headers: http.IncomingHttpHeaders,
  name: string,
): string | undefined {
  const raw = headers[name];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0];
  return undefined;
}

function sha256(value: string | Buffer): Buffer {
  return crypto.createHash('sha256').update(value).digest();
}

function safeEqual(left: string, right: string): boolean {
  return crypto.timingSafeEqual(sha256(left), sha256(right));
}

function decryptFeishuPayload(encrypted: string, encryptKey: string): string {
  // Feishu encrypts as base64(iv + AES-256-CBC(SHA256(encryptKey), PKCS7(body))).
  // Encrypt Key itself is an arbitrary developer-configured string, not the AES key.
  const packed = Buffer.from(encrypted, 'base64');
  if (packed.length < 32 || packed.length % 16 !== 0) {
    throw new Error('Invalid Feishu encrypted payload length');
  }
  const iv = packed.subarray(0, 16);
  const ciphertext = packed.subarray(16);
  const key = sha256(encryptKey);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  let decrypted = decipher.update(ciphertext, undefined, 'utf8');
  decrypted += decipher.final('utf8');
  return decrypted;
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

function extractEventId(body: Record<string, unknown>): string | undefined {
  const header = asRecord(body.header);
  const event = asRecord(body.event);
  const candidates = [
    header?.event_id,
    body.event_id,
    event?.event_id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return undefined;
}

function extractToken(body: Record<string, unknown>): string {
  const header = asRecord(body.header);
  const candidates = [header?.token, body.token];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return '';
}

function resolveCardDedupeKey(
  body: Record<string, unknown>,
  action: FeishuCardActionTrigger,
): string | undefined {
  const eventId = extractEventId(body);
  if (eventId) return eventId;
  const approvalId =
    typeof action.actionValue.approvalId === 'string' ? action.actionValue.approvalId : '';
  const decision =
    typeof action.actionValue.decision === 'string' ? action.actionValue.decision : '';
  if (!action.messageId || !approvalId || !decision) return undefined;
  return `card_${action.messageId}_${approvalId}_${decision}`;
}

export class FeishuWebhookReceiver {
  private readonly verificationToken: string;
  private readonly encryptKey?: string;
  private readonly onTextMessage: FeishuWebhookReceiverOptions['onTextMessage'];
  private readonly onCardAction: FeishuWebhookReceiverOptions['onCardAction'];
  private readonly clock: Clock;
  private readonly onLog?: (line: string) => void;
  private readonly seenTtlMs: number;
  private readonly maxSeenEvents: number;
  private readonly seenEvents = new Map<string, number>();

  constructor(options: FeishuWebhookReceiverOptions) {
    this.verificationToken = options.verificationToken.trim();
    this.encryptKey = options.encryptKey?.trim() || undefined;
    this.onTextMessage = options.onTextMessage;
    this.onCardAction = options.onCardAction;
    this.clock = options.clock ?? systemClock;
    this.onLog = options.onLog;
    this.seenTtlMs = options.seenTtlMs ?? DEFAULT_SEEN_TTL_MS;
    this.maxSeenEvents = options.maxSeenEvents ?? DEFAULT_MAX_SEEN_EVENTS;
  }

  public async handleEventsRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    await this.handleRequest(req, res, 'events');
  }

  public async handleCardsRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    await this.handleRequest(req, res, 'cards');
  }

  private log(line: string): void {
    this.onLog?.(line);
  }

  private async handleRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    route: 'events' | 'cards',
  ): Promise<void> {
    if ((req.method ?? 'GET') !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    try {
      const { rawBuffer, json } = await readRawAndJsonBody(req, MAX_FEISHU_BODY_BYTES);
      const outer = asRecord(json);
      if (!outer) {
        sendJson(res, 400, { error: 'Invalid JSON payload' });
        return;
      }

      const decoded = this.decodeAndVerify(rawBuffer, outer, req.headers);
      if (!decoded) {
        sendJson(res, 401, { error: 'Unauthorized Feishu request' });
        return;
      }

      if (decoded.type === 'url_verification') {
        if (typeof decoded.challenge !== 'string' || decoded.challenge.length === 0) {
          sendJson(res, 400, { error: 'Missing challenge' });
          return;
        }
        sendJson(res, 200, { challenge: decoded.challenge });
        return;
      }

      if (route === 'events') {
        this.handleMessageEvent(decoded, res);
        return;
      }

      await this.handleCardEvent(decoded, res);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      if (err instanceof InvalidJsonBodyError) {
        sendJson(res, 400, { error: 'Invalid JSON payload' });
        return;
      }
      this.log(
        `webhook ${route} rejected: ${err instanceof Error ? err.message : String(err)}`,
      );
      sendJson(res, 401, { error: 'Unauthorized Feishu request' });
    }
  }

  private decodeAndVerify(
    rawBuffer: Buffer,
    outer: Record<string, unknown>,
    headers: http.IncomingHttpHeaders,
  ): Record<string, unknown> | null {
    let body = outer;
    if (this.encryptKey) {
      const encrypted = outer.encrypt;
      if (typeof encrypted !== 'string' || encrypted.length === 0) {
        // Feishu's one-time URL verification may arrive in plaintext even when
        // Encrypt Key is configured; allow it only for the challenge shape.
        if (outer.type !== 'url_verification' || typeof outer.challenge !== 'string') {
          this.log('webhook rejected: encrypted payload required when FEISHU_ENCRYPT_KEY is set');
          return null;
        }
      } else {
        const hasSignatureHeader = Boolean(headerValue(headers, 'x-lark-signature'));
        if (hasSignatureHeader && !this.verifySignature(rawBuffer, headers)) {
          this.log('webhook rejected: invalid X-Lark-Signature');
          return null;
        }
        const decrypted = decryptFeishuPayload(encrypted, this.encryptKey);
        const parsed = parseJsonRecord(decrypted);
        if (!parsed) return null;
        body = parsed;
        // Feishu excludes the one-time URL verification from callback signature
        // verification; all business events require a valid X-Lark-Signature.
        if (body.type !== 'url_verification' && !hasSignatureHeader) {
          this.log('webhook rejected: missing X-Lark-Signature');
          return null;
        }
      }
    } else if (typeof outer.encrypt === 'string') {
      this.log('webhook rejected: encrypted payload received without FEISHU_ENCRYPT_KEY');
      return null;
    }

    if (!this.verifyToken(body)) {
      this.log('webhook rejected: verification token mismatch');
      return null;
    }
    return body;
  }

  private verifySignature(
    rawBuffer: Buffer,
    headers: http.IncomingHttpHeaders,
  ): boolean {
    const signature = headerValue(headers, 'x-lark-signature');
    const timestamp = headerValue(headers, 'x-lark-request-timestamp');
    const nonce = headerValue(headers, 'x-lark-request-nonce');
    if (!signature || !timestamp || !nonce || !this.encryptKey) return false;
    const normalizedSignature = signature.replace(/^sha256=/i, '').toLowerCase();

    const numericTimestamp = Number(timestamp);
    const timestampMs = numericTimestamp > 1e12 ? numericTimestamp : numericTimestamp * 1000;
    if (!Number.isFinite(timestampMs)) return false;
    if (Math.abs(this.clock.nowMs() - timestampMs) > SIGNATURE_WINDOW_MS) return false;

    const expected = crypto
      .createHash('sha256')
      .update(`${timestamp}${nonce}${this.encryptKey}${rawBuffer.toString('utf8')}`)
      .digest('hex');
    return safeEqual(normalizedSignature, expected);
  }

  private verifyToken(body: Record<string, unknown>): boolean {
    if (!this.verificationToken) return false;
    const received = extractToken(body);
    return received.length > 0 && safeEqual(received, this.verificationToken);
  }

  private handleMessageEvent(body: Record<string, unknown>, res: http.ServerResponse): void {
    const msg = parseFeishuTextEvent(body);
    if (!msg) {
      sendJson(res, 200, { ok: true, ignored: true });
      return;
    }

    const eventId = extractEventId(body) ?? `msg_${msg.messageId}`;
    if (this.isDuplicate(eventId)) {
      sendJson(res, 200, { ok: true, duplicate: true });
      return;
    }

    this.log(`webhook message accepted (eventId=${eventId}, messageId=${msg.messageId})`);
    // ACK first: Feishu only gives us 3 seconds, while Brain/LLM may be cold.
    void Promise.resolve(this.onTextMessage(msg)).catch((err: unknown) => {
      this.seenEvents.delete(eventId);
      this.log(
        `webhook message dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
    sendJson(res, 200, { ok: true });
  }

  private async handleCardEvent(
    body: Record<string, unknown>,
    res: http.ServerResponse,
  ): Promise<void> {
    const action = parseFeishuCardActionEvent(body);
    if (!action) {
      sendJson(res, 400, { error: 'Invalid Feishu card action payload' });
      return;
    }

    const eventId = resolveCardDedupeKey(body, action);
    if (!eventId) {
      sendJson(res, 400, { error: 'Missing Feishu event id' });
      return;
    }
    if (this.isDuplicate(eventId)) {
      sendJson(res, 200, { toast: { type: 'info', content: '已处理' } });
      return;
    }

    this.log(`webhook card action accepted (eventId=${eventId})`);
    try {
      const ack = await this.onCardAction(action);
      if (ack && ack.toast?.type === 'error') {
        this.seenEvents.delete(eventId);
      }
      sendJson(res, 200, ack ?? { ok: true });
    } catch (err) {
      this.seenEvents.delete(eventId);
      this.log(
        `webhook card action dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      // Keep HTTP 200 so Feishu does not retry an action we already consumed.
      sendJson(res, 200, {
        toast: { type: 'error', content: '审批操作未完成，请稍后重试' },
      });
    }
  }

  private isDuplicate(eventId: string): boolean {
    const now = this.clock.nowMs();
    for (const [id, seenAt] of this.seenEvents) {
      if (now - seenAt <= this.seenTtlMs) break;
      this.seenEvents.delete(id);
    }
    if (this.seenEvents.has(eventId)) return true;
    this.seenEvents.set(eventId, now);
    while (this.seenEvents.size > this.maxSeenEvents) {
      const oldest = this.seenEvents.keys().next().value;
      if (oldest === undefined) break;
      this.seenEvents.delete(oldest);
    }
    return false;
  }
}
