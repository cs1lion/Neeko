import http from 'node:http';
import {
  BrainCooldownError,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type BrainDeltaEvent,
  type DeferredApproval,
  type InboxEvent,
  type SessionSnapshot,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import { BarkChannelAdapter } from '../channels/bark-adapter.js';
import { ChannelHub } from '../channels/channel-hub.js';
import {
  FeishuChannelAdapter,
  type FeishuCardActionTrigger,
  type FeishuInboundTextMessage,
  type FeishuTransport,
} from '../channels/feishu-adapter.js';
import { TelegramChannelAdapter } from '../channels/telegram-adapter.js';

function createStubBrainTransport(overrides: Partial<BrainTransport> = {}): BrainTransport {
  const nowIso = '2026-11-23T09:00:00.000Z';
  const emotionState = createInitialEmotionState(nowIso);
  const snapshot: SessionSnapshot = {
    emotionState,
    avatarCommand: emotionToAvatarHint(emotionState),
    ambientState: createIdleAmbientState(nowIso),
    pendingApprovals: [],
    activeCallInvite: null,
    recentOutbox: [],
    memorySummary: {
      diaryCount: 0,
      noteCount: 0,
      pendingApprovalCount: 0,
      lastDreamingDate: null,
      lastDigestedAt: null,
    },
  };
  return {
    healthCheck: vi.fn().mockResolvedValue(true),
    getSnapshot: vi.fn().mockResolvedValue(snapshot),
    enqueueEvent: vi.fn().mockResolvedValue({ inserted: true }),
    simulate: vi.fn().mockResolvedValue({ eventId: 'evt_sim', inserted: true }),
    debugEmotion: vi.fn().mockResolvedValue({ ok: true }),
    debugDreaming: vi.fn().mockResolvedValue({ triggered: true }),
    ...overrides,
  };
}

class MemoryFeishuTransport implements FeishuTransport {
  public readonly sentTexts: string[] = [];
  public readonly sentCards: Array<{ messageId: string; card: Record<string, unknown> }> = [];
  public readonly patchedCards: Array<{ messageId: string; card: Record<string, unknown> }> = [];
  private seq = 0;
  private onText?: (msg: FeishuInboundTextMessage) => Promise<void>;
  private onCard?: (action: FeishuCardActionTrigger) => Promise<{ toast?: { type: string; content: string } } | void>;

  public async sendText(_openId: string, text: string) {
    this.seq += 1;
    this.sentTexts.push(text);
    return { messageId: `om_txt_${this.seq}` };
  }
  public async sendInteractiveCard(_openId: string, card: Record<string, unknown>) {
    this.seq += 1;
    const messageId = `om_card_${this.seq}`;
    this.sentCards.push({ messageId, card });
    return { messageId };
  }
  public async patchInteractiveCard(messageId: string, card: Record<string, unknown>) {
    this.patchedCards.push({ messageId, card });
  }
  public async start(handlers: {
    onTextMessage: (msg: FeishuInboundTextMessage) => Promise<void>;
    onCardAction: (action: FeishuCardActionTrigger) => Promise<{ toast?: { type: string; content: string } } | void>;
  }) {
    this.onText = handlers.onTextMessage;
    this.onCard = handlers.onCardAction;
  }
  public async stop() {}
  public async emitText(msg: FeishuInboundTextMessage) {
    await this.onText?.(msg);
  }
  public async emitCard(action: FeishuCardActionTrigger) {
    return this.onCard?.(action);
  }
}

describe('Step 4 T5B — Telegram, Bark, and Multi-Channel ChannelHub', () => {
  it('enforces Telegram owner lock, verifies webhook secret (403 on bad secret), and cancels long-polling cleanly', async () => {
    const brainTransport = createStubBrainTransport();
    const apiCalls: Array<{ method: string; body: Record<string, unknown> }> = [];

    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      const method = urlStr.split('/').pop() ?? '';
      if (method === 'getUpdates') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      apiCalls.push({ method, body: parsedBody });
      return new Response(
        JSON.stringify({
          ok: true,
          result: { message_id: 777 + apiCalls.length },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const adapter = new TelegramChannelAdapter({
      botToken: '123:test-bot-token',
      allowedUserId: '998877',
      webhookSecret: 'tg-webhook-secret-xyz',
      brainTransport,
      publicOrigin: 'https://neeko.example.com',
      fetchFn: fetchMock as unknown as typeof fetch,
      mode: 'polling',
    });

    const inbound: InboxEvent[] = [];
    adapter.onInbound(async (evt) => {
      inbound.push(evt);
    });

    await adapter.start();

    // Verify webhook endpoint directly with HTTP server for realistic secret validation
    const server = http.createServer((req, res) => {
      void adapter.handleWebhookRequest(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      // Missing/wrong secret returns 403
      const badRes = await fetch(`${base}/webhook`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'wrong' },
        body: JSON.stringify({ update_id: 1 }),
      });
      expect(badRes.status).toBe(403);

      // Stranger private message ignored silently
      const strangerRes = await fetch(`${base}/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'tg-webhook-secret-xyz',
        },
        body: JSON.stringify({
          update_id: 2,
          message: {
            message_id: 10,
            chat: { id: 11111, type: 'private' },
            from: { id: 11111 },
            text: 'hi stranger',
          },
        }),
      });
      expect(strangerRes.status).toBe(200);
      expect(adapter.ignoredCount).toBe(1);
      expect(inbound).toHaveLength(0);

      // Owner private message forwarded
      const ownerRes = await fetch(`${base}/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'tg-webhook-secret-xyz',
        },
        body: JSON.stringify({
          update_id: 3,
          message: {
            message_id: 11,
            chat: { id: 998877, type: 'private' },
            from: { id: 998877 },
            text: '早安 Neeko',
          },
        }),
      });
      expect(ownerRes.status).toBe(200);
      expect(inbound).toHaveLength(1);
      expect(inbound[0]?.source).toBe('user_im');
      expect(inbound[0]?.payload.channel).toBe('telegram');

      // Cooldown error replies cleanly via sendMessage
      adapter.onInbound(async () => {
        throw new BrainCooldownError('cooldown', { retryAfterSeconds: 90 });
      });
      await fetch(`${base}/webhook`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-telegram-bot-api-secret-token': 'tg-webhook-secret-xyz',
        },
        body: JSON.stringify({
          update_id: 4,
          message: {
            message_id: 12,
            chat: { id: 998877, type: 'private' },
            from: { id: 998877 },
            text: '在干嘛',
          },
        }),
      });
      expect(apiCalls.some((c) => c.method === 'sendMessage' && String(c.body.text).includes('90'))).toBe(
        true,
      );
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    const t0 = Date.now();
    await adapter.stop();
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('pushes only call_invite and urgent notifications to Bark without URL secrets', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const bark = new BarkChannelAdapter({
      pushUrl: 'https://api.day.app/my-device-key',
      publicOrigin: 'https://neeko.example.com',
      group: 'Neeko',
      fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ code: 200 }), { status: 200 });
      }) as typeof fetch,
    });

    // Normal IM message is skipped by Bark
    const skipped = await bark.send({
      id: 'out_norm',
      channel: 'im',
      priority: 'normal',
      content: '普通聊天消息',
      createdAt: '2026-11-23T09:00:00.000Z',
    });
    expect(skipped.delivered).toBe(false);
    expect(calls).toHaveLength(0);

    // Urgent IM and call_invite are delivered
    const urgent = await bark.send({
      id: 'out_urgent',
      channel: 'im',
      priority: 'urgent',
      content: 'GitHub CI 挂掉了！',
      createdAt: '2026-11-23T09:01:00.000Z',
    });
    expect(urgent.delivered).toBe(true);

    const invite = await bark.send({
      id: 'out_call',
      channel: 'call_invite',
      priority: 'urgent',
      content: '主人接电话啦',
      createdAt: '2026-11-23T09:02:00.000Z',
      metadata: { callId: 'call_bark_1' },
    });
    expect(invite.delivered).toBe(true);
    expect(calls).toHaveLength(2);
    expect(String(calls[1]?.body.url)).toBe('https://neeko.example.com/?callId=call_bark_1');
    expect(String(calls[1]?.body.url)).not.toContain('token=');
  });

  it('syncs approval cards and clears interactive buttons across BOTH Feishu and Telegram simultaneously via ChannelHub', async () => {
    const brainTransport = createStubBrainTransport();
    const feishuTransport = new MemoryFeishuTransport();
    const feishu = new FeishuChannelAdapter({
      allowedOpenId: 'ou_owner',
      transport: feishuTransport,
      brainTransport,
      publicOrigin: 'https://neeko.example.com',
    });

    const tgCalls: Array<{ method: string; body: Record<string, unknown> }> = [];
    const telegram = new TelegramChannelAdapter({
      botToken: '123:tg',
      allowedUserId: '998877',
      brainTransport,
      publicOrigin: 'https://neeko.example.com',
      mode: 'webhook',
      fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
        const method = String(url).split('/').pop() ?? '';
        const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        tgCalls.push({ method, body });
        return new Response(
          JSON.stringify({ ok: true, result: { message_id: 500 + tgCalls.length } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const bark = new BarkChannelAdapter({
      pushUrl: 'https://api.day.app/key',
      publicOrigin: 'https://neeko.example.com',
      fetchFn: (async () => new Response(JSON.stringify({ code: 200 }), { status: 200 })) as typeof fetch,
    });

    const hub = new ChannelHub({
      adapters: [feishu, telegram, bark],
      brainTransport,
      publicOrigin: 'https://neeko.example.com',
    });
    await hub.start();

    const pendingApproval: DeferredApproval = {
      id: 'appr_sync_1',
      actionType: 'email.send',
      target: 'boss@example.com',
      summary: '发送今日构建报告',
      riskLevel: 'high',
      status: 'pending',
      requestedAt: '2026-11-23T09:00:00.000Z',
    };

    const deltas: BrainDeltaEvent[] = [
      {
        kind: 'approval.updated',
        approval: pendingApproval,
        timestamp: '2026-11-23T09:00:00.000Z',
      },
    ];
    await hub.handleBrainDeltaEvents(deltas);

    // Both Feishu & Telegram sent approval cards with interactive buttons
    expect(feishuTransport.sentCards).toHaveLength(1);
    const tgSend = tgCalls.find((c) => c.method === 'sendMessage');
    expect(tgSend).toBeDefined();
    expect(JSON.stringify(tgSend?.body.reply_markup)).toContain('appr_sync_1');

    // Now resolved from 3D room (or either channel) -> BOTH cards cleared simultaneously
    await hub.handleBrainDeltaEvents([
      {
        kind: 'approval.updated',
        approval: {
          ...pendingApproval,
          status: 'executed',
          resolvedAt: '2026-11-23T09:01:00.000Z',
          executionSummary: 'sent ok',
        },
        timestamp: '2026-11-23T09:01:00.000Z',
      },
    ]);

    expect(feishuTransport.patchedCards).toHaveLength(1);
    expect(JSON.stringify(feishuTransport.patchedCards[0]?.card)).not.toContain('"tag":"action"');

    const tgEdit = tgCalls.find((c) => c.method === 'editMessageText');
    expect(tgEdit).toBeDefined();
    expect(tgEdit?.body.reply_markup).toEqual({ inline_keyboard: [] });
    expect(String(tgEdit?.body.text)).toContain('已执行');

    await hub.stop();
  });
});
