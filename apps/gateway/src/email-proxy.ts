import {
  EmailProxyListRequestSchema,
  EmailProxyReadRequestSchema,
  EmailProxySendRequestSchema,
  systemClock,
  type Clock,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type EmailProxyListRequest,
  type EmailProxySendRequest,
} from '@neeko/protocol';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';

export class EmailRateLimitError extends Error {
  public readonly status = 429 as const;
  constructor(limit: number) {
    super(`Email send hourly rate limit exceeded (max ${limit}/hour)`);
    this.name = 'EmailRateLimitError';
  }
}

export interface EmailTransport {
  listMessages(req: EmailProxyListRequest): Promise<EmailMessageSummary[]>;
  readMessage(uid: number): Promise<EmailMessageDetail | null>;
  sendMessage(req: EmailProxySendRequest): Promise<{ readonly messageId: string }>;
}

export interface ImapSmtpConfig {
  readonly imapHost: string;
  readonly imapPort: number;
  readonly imapSecure?: boolean;
  readonly imapUser: string;
  readonly imapPass: string;
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly smtpSecure?: boolean;
  readonly smtpUser: string;
  readonly smtpPass: string;
  readonly smtpFrom?: string;
  readonly vipSenders?: readonly string[];
  readonly vipKeywords?: readonly string[];
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractPlainTextFromRfc822(rawSource: string): string {
  const splitIdx = rawSource.search(/\r?\n\r?\n/);
  const body = splitIdx === -1 ? rawSource : rawSource.slice(splitIdx + 2);
  const looksHtml = /<(html|body|div|p|br|table)[\s>]/i.test(body);
  const cleaned = looksHtml ? stripHtmlTags(body) : body.replace(/\r\n/g, '\n').trim();
  return cleaned;
}

function toIsoDate(value: Date | string | undefined): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? new Date().toISOString() : value.toISOString();
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
  }
  return new Date().toISOString();
}

export class ImapSmtpEmailTransport implements EmailTransport {
  private readonly cfg: ImapSmtpConfig;
  private readonly vipSendersLower: readonly string[];
  private readonly vipKeywordsLower: readonly string[];

  constructor(cfg: ImapSmtpConfig) {
    this.cfg = cfg;
    this.vipSendersLower = (cfg.vipSenders ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
    this.vipKeywordsLower = (cfg.vipKeywords ?? ['urgent', 'ci', 'alert', '发票', '面试', '账单'])
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
  }

  private isVipEmail(from: string, subject: string): boolean {
    const f = from.toLowerCase();
    const s = subject.toLowerCase();
    if (this.vipSendersLower.some((vip) => f.includes(vip))) return true;
    if (this.vipKeywordsLower.some((kw) => s.includes(kw))) return true;
    return false;
  }

  private createImapClient(): ImapFlow {
    return new ImapFlow({
      host: this.cfg.imapHost,
      port: this.cfg.imapPort,
      secure: this.cfg.imapSecure ?? this.cfg.imapPort === 993,
      auth: {
        user: this.cfg.imapUser,
        pass: this.cfg.imapPass,
      },
      logger: false,
    });
  }

  public async listMessages(req: EmailProxyListRequest): Promise<EmailMessageSummary[]> {
    const client = this.createImapClient();
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const searchCriteria = req.unreadOnly ? { seen: false } : { all: true };
        const uids = await client.search(searchCriteria, { uid: true });
        const list = Array.isArray(uids) ? uids : [];
        const slice = list.slice(-req.limit).reverse();
        if (slice.length === 0) return [];

        const results: EmailMessageSummary[] = [];
        for await (const msg of client.fetch(slice, {
          uid: true,
          envelope: true,
          flags: true,
          source: { maxLength: 8192 },
        }, { uid: true })) {
          const from = msg.envelope?.from?.[0]?.address ?? 'unknown@unknown';
          const to = (msg.envelope?.to ?? [])
            .map((a) => a.address)
            .filter((a): a is string => Boolean(a));
          const subject = msg.envelope?.subject ?? '(no subject)';
          const rawStr = msg.source ? msg.source.toString('utf8') : '';
          const snippet = extractPlainTextFromRfc822(rawStr).slice(0, 500);
          if (
            req.query &&
            !`${from} ${subject} ${snippet}`.toLowerCase().includes(req.query.toLowerCase())
          ) {
            continue;
          }
          results.push({
            uid: msg.uid,
            messageId: msg.envelope?.messageId || `uid:${msg.uid}`,
            from,
            to,
            subject,
            date: toIsoDate(msg.envelope?.date),
            snippet,
            unread: !msg.flags?.has('\\Seen'),
            isVip: this.isVipEmail(from, subject),
          });
        }
        return results;
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => {});
    }
  }

  public async readMessage(uid: number): Promise<EmailMessageDetail | null> {
    const client = this.createImapClient();
    await client.connect();
    try {
      const lock = await client.getMailboxLock('INBOX');
      try {
        for await (const msg of client.fetch([uid], {
          uid: true,
          envelope: true,
          flags: true,
          source: { maxLength: 32_768 },
        }, { uid: true })) {
          const from = msg.envelope?.from?.[0]?.address ?? 'unknown@unknown';
          const to = (msg.envelope?.to ?? [])
            .map((a) => a.address)
            .filter((a): a is string => Boolean(a));
          const subject = msg.envelope?.subject ?? '(no subject)';
          const rawStr = msg.source ? msg.source.toString('utf8') : '';
          const textBody = extractPlainTextFromRfc822(rawStr).slice(0, 8192);
          return {
            uid: msg.uid,
            messageId: msg.envelope?.messageId || `uid:${msg.uid}`,
            from,
            to,
            subject,
            date: toIsoDate(msg.envelope?.date),
            snippet: textBody.slice(0, 500),
            unread: !msg.flags?.has('\\Seen'),
            isVip: this.isVipEmail(from, subject),
            textBody,
          };
        }
        return null;
      } finally {
        lock.release();
      }
    } finally {
      await client.logout().catch(() => {});
    }
  }

  public async sendMessage(req: EmailProxySendRequest): Promise<{ readonly messageId: string }> {
    const transporter = nodemailer.createTransport({
      host: this.cfg.smtpHost,
      port: this.cfg.smtpPort,
      secure: this.cfg.smtpSecure ?? this.cfg.smtpPort === 465,
      auth: {
        user: this.cfg.smtpUser,
        pass: this.cfg.smtpPass,
      },
    });

    const info = await transporter.sendMail({
      from: this.cfg.smtpFrom ?? this.cfg.smtpUser,
      to: req.to.join(', '),
      subject: req.subject,
      text: req.body,
      ...(req.inReplyTo ? { inReplyTo: req.inReplyTo, references: req.inReplyTo } : {}),
    });

    return {
      messageId: info.messageId || `msg_${Date.now()}`,
    };
  }
}

export interface EmailProxyServiceOptions {
  readonly transport: EmailTransport;
  readonly clock?: Clock;
  readonly hourlySendLimit?: number;
}

export class EmailProxyService {
  private readonly transport: EmailTransport;
  private readonly clock: Clock;
  private readonly hourlySendLimit: number;
  private readonly sentReservations: Array<{ readonly ts: number }> = [];

  constructor(options: EmailProxyServiceOptions) {
    this.transport = options.transport;
    this.clock = options.clock ?? systemClock;
    this.hourlySendLimit = Math.max(1, options.hourlySendLimit ?? 5);
  }

  public async list(rawBody: unknown): Promise<{ messages: EmailMessageSummary[] }> {
    const req = EmailProxyListRequestSchema.parse(rawBody);
    const messages = await this.transport.listMessages(req);
    return { messages };
  }

  public async read(rawBody: unknown): Promise<{ message: EmailMessageDetail | null }> {
    const req = EmailProxyReadRequestSchema.parse(rawBody);
    const message = await this.transport.readMessage(req.uid);
    return { message: message ?? null };
  }

  public async send(rawBody: unknown): Promise<{ sent: boolean; messageId: string }> {
    const req = EmailProxySendRequestSchema.parse(rawBody);
    const now = this.clock.nowMs();
    const oneHourAgo = now - 60 * 60_000;

    while (this.sentReservations.length > 0 && this.sentReservations[0]!.ts < oneHourAgo) {
      this.sentReservations.shift();
    }

    if (this.sentReservations.length >= this.hourlySendLimit) {
      throw new EmailRateLimitError(this.hourlySendLimit);
    }

    // Reserve slot synchronously before awaiting SMTP I/O to block concurrent bypass.
    const reservation = { ts: now };
    this.sentReservations.push(reservation);
    try {
      const res = await this.transport.sendMessage(req);
      return { sent: true, messageId: res.messageId };
    } catch (err) {
      const idx = this.sentReservations.indexOf(reservation);
      if (idx !== -1) {
        this.sentReservations.splice(idx, 1);
      }
      throw err;
    }
  }
}
