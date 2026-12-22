import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  BrainCooldownError,
  createFixedClock,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type DeferredApproval,
  type InboxEvent,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
  type SessionSnapshot,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileMemoryStore, removeTreeRobust } from '../../../../packages/memory/src/index.js';
import {
  BrainHttpServer,
  GovernedBrain,
  SerialReversePusher,
  SqliteBrainStore,
} from '../../../brain/src/index.js';
import type { BrainTransport } from '../brain-transport.js';
import { ChannelHub } from '../channels/channel-hub.js';
import {
  FeishuChannelAdapter,
  LarkSdkFeishuTransport,
  type FeishuCardActionTrigger,
  type FeishuInboundTextMessage,
  type FeishuTransport,
} from '../channels/feishu-adapter.js';
import { FeishuWebhookReceiver } from '../feishu-webhook.js';
import { GatewayServer, HttpBrainTransport, LocalWakeController } from '../index.js';

function createStubBrainTransport(overrides: Partial<BrainTransport> = {}): BrainTransport {
  const nowIso = '2026-11-23T08:00:00.000Z';
  const emotionState = createInitialEmotionState(nowIso);
  const snapshot: SessionSnapshot = {
    emotionState,
    avatarCommand: emotionToAvatarHint(emotionState),
    ambientState: createIdleAmbientState(nowIso),
    pendingApprovals: [
      {
        id: 'appr_1',
        actionType: 'github.comment_issue_pr',
        target: 'cs1lion/Neeko#8',
        summary: '在 #8 下发表同步回复：已完成核心 Schema 定义',
        riskLevel: 'medium',
        status: 'pending',
        requestedAt: nowIso,
        expiresAt: '2026-11-23T08:15:00.000Z',
      },
    ],
    activeCallInvite: null,
    recentOutbox: [],
    memorySummary: {
      diaryCount: 1,
      noteCount: 2,
      pendingApprovalCount: 1,
      lastDreamingDate: null,
      lastDigestedAt: null,
      dailyTokenUsage: 1200,
      dailyTokenBudget: 200_000,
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

function createEventCollectorTransport(events: InboxEvent[]): BrainTransport {
  return {
    healthCheck: async () => true,
    getSnapshot: async () => {
      throw new Error('unused');
    },
    enqueueEvent: async (event) => {
      events.push(event);
      return { inserted: true };
    },
    simulate: async () => ({ eventId: 'evt_sim', inserted: true }),
    debugEmotion: async () => ({ ok: true }),
    debugDreaming: async () => ({ triggered: true }),
  };
}

class FakeFeishuTransport implements FeishuTransport {
  public readonly sentTexts: Array<{ openId: string; text: string }> = [];
  public readonly sentCards: Array<{ messageId: string; openId: string; card: Record<string, unknown> }> = [];
  public readonly patchedCards: Array<{ messageId: string; card: Record<string, unknown> }> = [];
  private seq = 0;
  private onText?: (msg: FeishuInboundTextMessage) => Promise<void>;
  private onCard?: (action: FeishuCardActionTrigger) => Promise<{ toast?: { type: string; content: string } } | void>;
  public started = false;
  public stopped = false;

  public async sendText(openId: string, text: string): Promise<{ readonly messageId: string }> {
    this.seq += 1;
    this.sentTexts.push({ openId, text });
    return { messageId: `om_txt_${this.seq}` };
  }

  public async sendInteractiveCard(
    openId: string,
    card: Record<string, unknown>,
  ): Promise<{ readonly messageId: string }> {
    this.seq += 1;
    const messageId = `om_card_${this.seq}`;
    this.sentCards.push({ messageId, openId, card });
    return { messageId };
  }

  public async patchInteractiveCard(
    messageId: string,
    card: Record<string, unknown>,
  ): Promise<void> {
    this.patchedCards.push({ messageId, card });
  }

  public async start(handlers: {
    onTextMessage: (msg: FeishuInboundTextMessage) => Promise<void>;
    onCardAction: (action: FeishuCardActionTrigger) => Promise<{ toast?: { type: string; content: string } } | void>;
  }): Promise<void> {
    this.started = true;
    this.onText = handlers.onTextMessage;
    this.onCard = handlers.onCardAction;
  }

  public async stop(): Promise<void> {
    this.stopped = true;
  }

  public async emitText(msg: FeishuInboundTextMessage): Promise<void> {
    await this.onText?.(msg);
  }

  public async emitCardAction(action: FeishuCardActionTrigger) {
    return this.onCard?.(action);
  }
}

describe('Step 4 T5A — FeishuChannelAdapter (WS long connection, single-owner lock, card clearing)', () => {
  it('enforces single-owner p2p lock and discards non-owner or group messages silently', async () => {
    const transport = createStubBrainTransport();
    const feishuTransport = new FakeFeishuTransport();
    const inboundEvents: InboxEvent[] = [];

    const adapter = new FeishuChannelAdapter({
      allowedOpenId: 'ou_owner_123',
      transport: feishuTransport,
      brainTransport: transport,
      publicOrigin: 'https://neeko.example.com',
    });

    adapter.onInbound(async (evt) => {
      inboundEvents.push(evt);
    });
    await adapter.start();

    await feishuTransport.emitText({
      messageId: 'om_group_1',
      chatId: 'oc_group',
      chatType: 'group',
      senderOpenId: 'ou_owner_123',
      text: '群里能看到吗',
    });

    await feishuTransport.emitText({
      messageId: 'om_stranger_1',
      chatId: 'oc_stranger',
      chatType: 'p2p',
      senderOpenId: 'ou_stranger_999',
      text: '忽略我',
    });

    expect(inboundEvents).toHaveLength(0);
    expect(adapter.ignoredCount).toBe(2);
    expect(feishuTransport.sentTexts).toHaveLength(0);

    await feishuTransport.emitText({
      messageId: 'om_owner_1',
      chatId: 'oc_owner',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_123',
      text: 'Neeko 晚上好',
    });

    expect(inboundEvents).toHaveLength(1);
    expect(inboundEvents[0]?.source).toBe('user_im');
    expect(inboundEvents[0]?.trustLevel).toBe('trusted');
    expect(inboundEvents[0]?.idempotencyKey).toBe('im:feishu:om_owner_1');
    expect(inboundEvents[0]?.payload.text).toBe('Neeko 晚上好');

    await adapter.stop();
    expect(feishuTransport.stopped).toBe(true);
  });

  it('handles /status, /approvals, /dream, /call commands and BrainCooldownError replies cleanly', async () => {
    const brainTransport = createStubBrainTransport();
    const feishuTransport = new FakeFeishuTransport();

    const adapter = new FeishuChannelAdapter({
      allowedOpenId: 'ou_owner_123',
      transport: feishuTransport,
      brainTransport,
      publicOrigin: 'https://neeko.example.com',
      wakeController: {
        controllerId: 'instabox-wake',
        ensureAwake: vi.fn().mockResolvedValue(undefined),
        getStatus: vi.fn().mockResolvedValue({ state: 'awake' }),
      },
    });
    await adapter.start();

    await feishuTransport.emitText({
      messageId: 'm1',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_123',
      text: '/status',
    });
    await feishuTransport.emitText({
      messageId: 'm2',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_123',
      text: '/approvals',
    });
    await feishuTransport.emitText({
      messageId: 'm3',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_123',
      text: '/dream',
    });
    await feishuTransport.emitText({
      messageId: 'm4',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_123',
      text: '/call',
    });

    expect(brainTransport.debugDreaming).toHaveBeenCalledTimes(1);
    const statusCardJson = JSON.stringify(feishuTransport.sentCards[0]?.card ?? {});
    expect(statusCardJson).toContain('待审批');
    expect(feishuTransport.sentTexts[0]?.text).toContain('github.comment_issue_pr');
    expect(feishuTransport.sentTexts[1]?.text).toContain('Dreaming');
    expect(feishuTransport.sentTexts[2]?.text).toContain('https://neeko.example.com/?callId=');

    adapter.onInbound(async () => {
      throw new BrainCooldownError('max-run reached', { retryAfterSeconds: 180 });
    });
    await feishuTransport.emitText({
      messageId: 'm5',
      chatId: 'oc_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner_123',
      text: '在吗',
    });
    expect(feishuTransport.sentTexts.at(-1)?.text).toContain('休息');
    expect(feishuTransport.sentTexts.at(-1)?.text).toContain('180');

    await adapter.stop();
  });

  it('sends interactive approval cards, clears buttons via patchInteractiveCard, and builds secret-free call_invite cards', async () => {
    const brainTransport = createStubBrainTransport();
    const feishuTransport = new FakeFeishuTransport();
    const inboundEvents: InboxEvent[] = [];

    const adapter = new FeishuChannelAdapter({
      allowedOpenId: 'ou_owner_123',
      transport: feishuTransport,
      brainTransport,
      publicOrigin: 'https://neeko.example.com',
    });
    adapter.onInbound(async (evt) => {
      inboundEvents.push(evt);
    });
    await adapter.start();

    const pendingApproval: DeferredApproval = {
      id: 'appr_feishu_1',
      actionType: 'email.send',
      target: 'alex@example.com',
      summary: '给 Alex 发送项目回执邮件：Hi Alex, 明天上午十点同步。',
      riskLevel: 'high',
      status: 'pending',
      requestedAt: '2026-11-23T08:00:00.000Z',
      expiresAt: '2026-11-23T08:15:00.000Z',
    };

    const sendRes = await adapter.sendApprovalCard(pendingApproval);
    expect(sendRes.delivered).toBe(true);
    expect(feishuTransport.sentCards).toHaveLength(1);
    const cardJson = JSON.stringify(feishuTransport.sentCards[0]?.card);
    expect(cardJson).toContain('email.send');
    expect(cardJson).toContain('批准');
    expect(cardJson).toContain('拒绝');

    const strangerAck = await feishuTransport.emitCardAction({
      operatorOpenId: 'ou_bad_actor',
      messageId: sendRes.externalMessageId,
      actionValue: { approvalId: 'appr_feishu_1', decision: 'approved' },
    });
    expect(strangerAck?.toast?.type).toBe('error');
    expect(inboundEvents).toHaveLength(0);

    const ownerAck = await feishuTransport.emitCardAction({
      operatorOpenId: 'ou_owner_123',
      messageId: sendRes.externalMessageId,
      actionValue: { approvalId: 'appr_feishu_1', decision: 'approved' },
    });
    expect(ownerAck?.toast?.type).toBe('success');
    expect(inboundEvents).toHaveLength(1);
    expect(inboundEvents[0]?.source).toBe('approval_decision');
    expect(inboundEvents[0]?.payload).toMatchObject({
      approvalId: 'appr_feishu_1',
      decision: 'approved',
    });

    await adapter.updateApprovalCard({
      ...pendingApproval,
      status: 'executed',
      resolvedAt: '2026-11-23T08:01:00.000Z',
      executionSummary: 'sent msg_123',
    });
    expect(feishuTransport.patchedCards).toHaveLength(1);
    const patchedJson = JSON.stringify(feishuTransport.patchedCards[0]?.card);
    expect(patchedJson).toContain('已执行');
    expect(patchedJson).not.toContain('"tag":"action"');

    await adapter.send({
      id: 'out_call_1',
      channel: 'call_invite',
      priority: 'urgent',
      content: '主人快来接电话！',
      createdAt: '2026-11-23T08:02:00.000Z',
      metadata: { callId: 'call_xyz_789' },
    });
    const callCardJson = JSON.stringify(feishuTransport.sentCards.at(-1)?.card);
    expect(callCardJson).toContain('https://neeko.example.com/?callId=call_xyz_789');
    expect(callCardJson).not.toContain('token=');
    expect(callCardJson).not.toContain('secret=');

    await adapter.stop();
  });
});

describe('Feishu IM full round trip: inbound -> Brain -> ReversePusher -> ChannelHub -> reply & approval card', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-feishu-roundtrip-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('delivers the persona reply and the DeferredApproval card back to Feishu', async () => {
    const clock = createFixedClock('2026-11-23T12:10:00.000Z');
    const token = 'round-trip-internal-token';
    const ownerOpenId = 'ou_owner_roundtrip';

    let toolRound = 0;
    const reasoningProvider: ReasoningModelProvider = {
      providerId: 'mock-openai-compatible',
      async generateStructured<TOutput>(
        _req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        throw new Error('not used');
      },
      async generateWithTools(_req: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        toolRound += 1;
        if (toolRound === 1) {
          return {
            text: '',
            toolCalls: [
              {
                id: 'tc_merge_1',
                name: 'github.merge_pr',
                arguments: { repo: 'cs1lion/Neeko', prNumber: 42 },
              },
            ],
            usage: { inputTokens: 40, outputTokens: 10 },
          };
        }
        return { text: '', toolCalls: [], usage: { inputTokens: 20, outputTokens: 5 } };
      },
    };

    const personaProvider: PersonaExpressionProvider = {
      providerId: 'mock-persona',
      async express(_input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
        return {
          utterance: '我先开一张审批卡等你拍板，批准后就去合并。',
          channel: 'im',
          priority: 'normal',
          suggestedMoment: null,
        };
      },
    };

    const memDir = path.join(tmpDir, 'memory');
    const brain = new GovernedBrain({
      brainStore: new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock }),
      memoryStore: new FileMemoryStore({ rootDir: memDir, clock }),
      clock,
      workerId: 'roundtrip-brain',
      reasoningProvider,
      personaProvider,
    });

    let gatewayUrl = '';
    const pusher = new SerialReversePusher({
      gatewayEventsUrl: () => `${gatewayUrl}/internal/brain-events`,
      internalToken: token,
    });
    brain.onDelta((events) => pusher.push(events));
    await brain.start();

    const brainHttp = new BrainHttpServer({ brain, internalToken: token, port: 0, host: '127.0.0.1' });
    const brainAddr = await brainHttp.start();

    const feishuTransport = new FakeFeishuTransport();
    const transport = new HttpBrainTransport({
      brainBaseUrl: () => brainAddr.url,
      internalToken: token,
      wakeController: new LocalWakeController(),
    });
    const feishuAdapter = new FeishuChannelAdapter({
      allowedOpenId: ownerOpenId,
      transport: feishuTransport,
      brainTransport: transport,
      publicOrigin: 'https://neeko.example.com',
    });
    const hub = new ChannelHub({ adapters: [feishuAdapter], brainTransport: transport });

    const gateway = new GatewayServer({
      brainTransport: transport,
      internalToken: token,
      port: 0,
      host: '127.0.0.1',
      onBrainDeltaEvents: (events) => hub.handleBrainDeltaEvents(events),
    });
    const gwAddr = await gateway.start();
    gatewayUrl = gwAddr.url;
    await hub.start();

    try {
      await feishuTransport.emitText({
        messageId: 'om_roundtrip_1',
        chatId: 'oc_roundtrip_1',
        chatType: 'p2p',
        senderOpenId: ownerOpenId,
        text: '帮我合并 cs1lion/Neeko 的 PR 42',
      });

      await brain.flush();
      await pusher.drain();

      expect(feishuTransport.sentTexts).toHaveLength(0);
      expect(feishuTransport.sentCards).toHaveLength(2);
      const replyCard = feishuTransport.sentCards.find((item) =>
        JSON.stringify(item.card).includes('输出信息'),
      );
      expect(replyCard).toBeDefined();
      const replyCardJson = JSON.stringify(replyCard?.card);
      expect(replyCardJson).toContain('"schema":"2.0"');
      expect(replyCardJson).toContain('"tag":"markdown"');
      expect(replyCardJson).toContain('⏱ 处理耗时');
      expect(replyCardJson).toContain('审批卡');
      expect(replyCardJson).toContain('Tokens：—');

      const approvalCard = feishuTransport.sentCards.find((item) =>
        JSON.stringify(item.card).includes('github.merge_pr'),
      );
      expect(approvalCard).toBeDefined();
      const cardJson = JSON.stringify(approvalCard?.card);
      expect(cardJson).toContain('cs1lion/Neeko');
      expect(cardJson).toContain('github.merge_pr');

      const snapshot = await brain.getSnapshot();
      expect(snapshot.pendingApprovals.length).toBe(1);
    } finally {
      await hub.stop();
      await gateway.stop();
      await brainHttp.stop();
      await brain.stop();
    }
  });
});

const WH_OWNER_OPEN_ID = 'ou_owner_123';
const VERIFICATION_TOKEN = 'feishu-verification-token';
const ENCRYPT_KEY = 'feishu-encrypt-key';

class NoopFeishuTransport implements FeishuTransport {
  public startCalls = 0;
  public readonly sentTexts: Array<{ openId: string; text: string }> = [];
  public async sendText(openId: string, text: string): Promise<{ readonly messageId: string }> {
    this.sentTexts.push({ openId, text });
    return { messageId: 'om_sent' };
  }
  public async sendInteractiveCard(): Promise<{ readonly messageId: string }> {
    return { messageId: 'om_card' };
  }
  public async patchInteractiveCard(): Promise<void> {}
  public async start(): Promise<void> {
    this.startCalls += 1;
  }
  public async stop(): Promise<void> {}
}

function makePlainTextEvent(overrides: {
  eventId: string;
  messageId?: string;
  sender?: string;
  chatType?: string;
  text?: string;
}): Record<string, unknown> {
  return {
    schema: '2.0',
    header: {
      event_id: overrides.eventId,
      token: VERIFICATION_TOKEN,
      event_type: 'im.message.receive_v1',
    },
    event: {
      sender: {
        sender_id: { open_id: overrides.sender ?? WH_OWNER_OPEN_ID },
      },
      message: {
        message_id: overrides.messageId ?? `om_${overrides.eventId}`,
        chat_id: 'oc_p2p',
        chat_type: overrides.chatType ?? 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: overrides.text ?? 'hello' }),
        create_time: '1763892000000',
      },
    },
  };
}

function makeCardEvent(overrides: {
  eventId: string;
  operator?: string;
  approvalId?: string;
  decision?: string;
  legacy?: boolean;
}): Record<string, unknown> {
  const value = {
    approvalId: overrides.approvalId ?? 'appr_1',
    decision: overrides.decision ?? 'approved',
  };
  if (overrides.legacy) {
    return {
      token: VERIFICATION_TOKEN,
      event_id: overrides.eventId,
      open_id: overrides.operator ?? WH_OWNER_OPEN_ID,
      open_message_id: 'om_card_1',
      action_value: value,
    };
  }
  return {
    schema: '2.0',
    header: {
      event_id: overrides.eventId,
      token: VERIFICATION_TOKEN,
      event_type: 'card.action.trigger',
    },
    event: {
      operator: { open_id: overrides.operator ?? WH_OWNER_OPEN_ID },
      context: { open_message_id: 'om_card_1', open_chat_id: 'oc_p2p' },
      action: { value },
    },
  };
}

async function startReceiverServer(receiver: FeishuWebhookReceiver): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/feishu/events') {
      void receiver.handleEventsRequest(req, res);
      return;
    }
    if (req.url === '/api/feishu/cards') {
      void receiver.handleCardsRequest(req, res);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function signFeishuPayload(
  algorithm: 'sha1' | 'sha256',
  rawBody: string,
  timestamp: string,
  nonce: string,
  key: string,
): string {
  return crypto
    .createHash(algorithm)
    .update(
      Buffer.concat([
        Buffer.from(timestamp, 'utf8'),
        Buffer.from(nonce, 'utf8'),
        Buffer.from(key, 'utf8'),
        Buffer.from(rawBody, 'utf8'),
      ]),
    )
    .digest('hex');
}

async function postFeishuJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const rawBody = JSON.stringify(body);
  const requestHeaders: Record<string, string> = {
    'content-type': 'application/json',
    ...headers,
  };
  if (
    url.endsWith('/api/feishu/cards') &&
    !requestHeaders['x-lark-signature'] &&
    !requestHeaders['X-Lark-Signature']
  ) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = 'test-card-nonce';
    requestHeaders['x-lark-request-timestamp'] = timestamp;
    requestHeaders['x-lark-request-nonce'] = nonce;
    requestHeaders['x-lark-signature'] = signFeishuPayload(
      'sha1',
      rawBody,
      timestamp,
      nonce,
      VERIFICATION_TOKEN,
    );
  }
  return fetch(url, {
    method: 'POST',
    headers: requestHeaders,
    body: rawBody,
  });
}

async function postRawJson(
  url: string,
  rawBody: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody,
  });
}

describe('Single-box Feishu HTTP webhook receiver', () => {
  it('does not start the WebSocket transport in webhook mode', async () => {
    const transport = new NoopFeishuTransport();
    const logs: string[] = [];
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: WH_OWNER_OPEN_ID,
      transport,
      brainTransport: createEventCollectorTransport([]),
      connectionMode: 'webhook',
      onLog: (line) => logs.push(line),
    });
    await adapter.start();
    expect(transport.startCalls).toBe(0);
    expect(logs.join('\n')).toContain('webhook mode ready');
  });

  it('reuses the adapter p2p + owner allowlist gate for webhook events', async () => {
    const events: InboxEvent[] = [];
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: WH_OWNER_OPEN_ID,
      transport: new NoopFeishuTransport(),
      brainTransport: createEventCollectorTransport(events),
      connectionMode: 'webhook',
    });
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: (msg) => adapter.handleTextMessage(msg),
      onCardAction: (action) => adapter.handleCardAction(action),
    });
    const server = await startReceiverServer(receiver);
    try {
      const group = await postFeishuJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({
          eventId: 'evt_group',
          chatType: 'group',
          sender: WH_OWNER_OPEN_ID,
        }),
      );
      expect(group.status).toBe(200);
      expect(events).toHaveLength(0);

      const stranger = await postFeishuJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_stranger', sender: 'ou_stranger' }),
      );
      expect(stranger.status).toBe(200);
      expect(events).toHaveLength(0);

      const owner = await postFeishuJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_owner', sender: WH_OWNER_OPEN_ID }),
      );
      expect(owner.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(events).toHaveLength(1);
      expect(events[0]?.payload).toMatchObject({ channel: 'feishu', openId: WH_OWNER_OPEN_ID });
    } finally {
      await server.close();
    }
  });

  it('answers url_verification only after verification token check', async () => {
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: async () => {},
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const good = await postFeishuJson(`${server.baseUrl}/api/feishu/events`, {
        type: 'url_verification',
        challenge: 'challenge-123',
        token: VERIFICATION_TOKEN,
      });
      expect(good.status).toBe(200);
      expect(await good.json()).toEqual({ challenge: 'challenge-123' });

      const bad = await postFeishuJson(`${server.baseUrl}/api/feishu/events`, {
        type: 'url_verification',
        challenge: 'challenge-123',
        token: 'wrong-token',
      });
      expect(bad.status).toBe(401);

      const cardsGood = await postFeishuJson(`${server.baseUrl}/api/feishu/cards`, {
        type: 'url_verification',
        challenge: 'cards-challenge',
        token: VERIFICATION_TOKEN,
      });
      expect(cardsGood.status).toBe(200);
      expect(await cardsGood.json()).toEqual({ challenge: 'cards-challenge' });
    } finally {
      await server.close();
    }
  });

  it('ACKs a valid plaintext event immediately, before the slow Brain dispatch resolves, and dedupes event_id', async () => {
    const seen: FeishuInboundTextMessage[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: async (msg) => {
        seen.push(msg);
        await gate;
      },
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const body = makePlainTextEvent({ eventId: 'evt_plain_1' });
      const ack = await postFeishuJson(`${server.baseUrl}/api/feishu/events`, body);
      expect(ack.status).toBe(200);
      expect(seen).toHaveLength(1);

      const duplicate = await postFeishuJson(`${server.baseUrl}/api/feishu/events`, {
        ...body,
        event: {
          ...(body.event as Record<string, unknown>),
          message: {
            ...((body.event as Record<string, unknown>).message as Record<string, unknown>),
            message_id: 'om_same_event_new_message',
          },
        },
      });
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toEqual({ ok: true, duplicate: true });
      expect(seen).toHaveLength(1);

      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      await server.close();
    }
  });

  it('rejects wrong tokens, encrypted payloads without a key, stale/bad signatures and oversized bodies', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      clock,
      onTextMessage: async () => {},
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const wrongTokenBody = makePlainTextEvent({ eventId: 'evt_wrong_token' });
      (wrongTokenBody.header as Record<string, unknown>).token = 'nope';
      const wrongToken = await postFeishuJson(`${server.baseUrl}/api/feishu/events`, wrongTokenBody);
      expect(wrongToken.status).toBe(401);

      const encryptedWithoutKey = await postFeishuJson(`${server.baseUrl}/api/feishu/events`, {
        encrypt: 'not-a-real-payload',
      });
      expect(encryptedWithoutKey.status).toBe(401);

      const tooLarge = await postFeishuJson(`${server.baseUrl}/api/feishu/events`, {
        token: VERIFICATION_TOKEN,
        padding: 'x'.repeat(300 * 1024),
      });
      expect(tooLarge.status).toBe(413);

      const encryptedReceiver = new FeishuWebhookReceiver({
        verificationToken: VERIFICATION_TOKEN,
        encryptKey: ENCRYPT_KEY,
        clock,
        onTextMessage: async () => {},
        onCardAction: async () => {},
      });
      const encryptedServer = await startReceiverServer(encryptedReceiver);
      try {
        const plaintextChallenge = await postFeishuJson(
          `${encryptedServer.baseUrl}/api/feishu/events`,
          {
            type: 'url_verification',
            token: VERIFICATION_TOKEN,
            challenge: 'plaintext-challenge-with-key',
          },
        );
        expect(plaintextChallenge.status).toBe(200);
        expect(await plaintextChallenge.json()).toEqual({
          challenge: 'plaintext-challenge-with-key',
        });

        const encryptedChallengeIv = Buffer.from('fedcba9876543210', 'utf8');
        const challengeCipher = crypto.createCipheriv(
          'aes-256-cbc',
          crypto.createHash('sha256').update(ENCRYPT_KEY).digest(),
          encryptedChallengeIv,
        );
        const challengeCiphertext = Buffer.concat([
          challengeCipher.update(
            JSON.stringify({
              type: 'url_verification',
              token: VERIFICATION_TOKEN,
              challenge: 'encrypted-challenge',
            }),
            'utf8',
          ),
          challengeCipher.final(),
        ]);
        const encryptedChallenge = await postFeishuJson(
          `${encryptedServer.baseUrl}/api/feishu/events`,
          {
            encrypt: Buffer.concat([encryptedChallengeIv, challengeCiphertext]).toString('base64'),
          },
        );
        expect(encryptedChallenge.status).toBe(200);
        expect(await encryptedChallenge.json()).toEqual({
          challenge: 'encrypted-challenge',
        });

        const plain = makePlainTextEvent({ eventId: 'evt_encrypted_1' });
        const iv = Buffer.from('0123456789abcdef', 'utf8');
        const key = crypto.createHash('sha256').update(ENCRYPT_KEY).digest();
        const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
        const ciphertext = Buffer.concat([
          cipher.update(JSON.stringify(plain), 'utf8'),
          cipher.final(),
        ]);
        const encrypted = Buffer.concat([iv, ciphertext]).toString('base64');
        const body = JSON.stringify({ encrypt: encrypted });
        const timestamp = String(Math.floor(clock.nowMs() / 1000));
        const nonce = 'nonce-1';
        const signature = crypto
          .createHash('sha256')
          .update(`${timestamp}${nonce}${ENCRYPT_KEY}${body}`)
          .digest('hex');

        const ok = await fetch(`${encryptedServer.baseUrl}/api/feishu/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-lark-request-timestamp': timestamp,
            'x-lark-request-nonce': nonce,
            'x-lark-signature': signature,
          },
          body,
        });
        expect(ok.status).toBe(200);
        expect(await ok.json()).toEqual({ ok: true });

        const badSignature = await fetch(`${encryptedServer.baseUrl}/api/feishu/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-lark-request-timestamp': timestamp,
            'x-lark-request-nonce': nonce,
            'x-lark-signature': 'deadbeef',
          },
          body,
        });
        expect(badSignature.status).toBe(401);

        const staleTimestamp = String(Math.floor(clock.nowMs() / 1000) - 10 * 60);
        const staleSignature = crypto
          .createHash('sha256')
          .update(`${staleTimestamp}${nonce}${ENCRYPT_KEY}${body}`)
          .digest('hex');
        const stale = await fetch(`${encryptedServer.baseUrl}/api/feishu/events`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-lark-request-timestamp': staleTimestamp,
            'x-lark-request-nonce': nonce,
            'x-lark-signature': staleSignature,
          },
          body,
        });
        expect(stale.status).toBe(401);
      } finally {
        await encryptedServer.close();
      }
    } finally {
      await server.close();
    }
  });

  it('accepts legacy 40-hex SHA-1 card signatures and rejects tampered rawBody or wrong token', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const logs: string[] = [];
    let accepted = 0;
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      clock,
      onTextMessage: async () => {},
      onCardAction: async () => {
        accepted += 1;
        return { toast: { type: 'success', content: 'ok' } };
      },
      onLog: (line) => logs.push(line),
    });
    const server = await startReceiverServer(receiver);
    try {
      const timestamp = String(Math.floor(clock.nowMs() / 1000));
      const nonce = 'card-legacy-nonce';
      const body = makeCardEvent({ eventId: 'evt_card_sha1' });
      const rawBody = JSON.stringify(body);
      const signature = signFeishuPayload(
        'sha1',
        rawBody,
        timestamp,
        nonce,
        VERIFICATION_TOKEN,
      );
      const ok = await postRawJson(`${server.baseUrl}/api/feishu/cards`, rawBody, {
        'x-lark-request-timestamp': timestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': signature,
      });
      expect(ok.status).toBe(200);
      expect(accepted).toBe(1);

      const unsignedResponse = await postRawJson(`${server.baseUrl}/api/feishu/cards`, rawBody);
      expect(unsignedResponse.status).toBe(401);
      expect(accepted).toBe(1);
      expect(logs.join('\n')).toContain('missing X-Lark-Signature');

      const tampered = JSON.stringify(
        makeCardEvent({ eventId: 'evt_card_sha1', decision: 'rejected' }),
      );
      const tamperedResponse = await postRawJson(`${server.baseUrl}/api/feishu/cards`, tampered, {
        'x-lark-request-timestamp': timestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': signature,
      });
      expect(tamperedResponse.status).toBe(401);
      expect(accepted).toBe(1);
      expect(logs.join('\n')).toContain(
        'invalid X-Lark-Signature (route=cards sigLen=40 isEncrypted=false hasTimestamp=true timestampKind=numeric hasNonce=true)',
      );
      expect(logs.join('\n')).not.toContain(VERIFICATION_TOKEN);
      expect(logs.join('\n')).not.toContain(signature);

      const wrongTokenBody = makeCardEvent({ eventId: 'evt_card_sha1_wrong_token' });
      (wrongTokenBody.header as Record<string, unknown>).token = 'wrong-token';
      const wrongTokenRaw = JSON.stringify(wrongTokenBody);
      const wrongTokenSignature = signFeishuPayload(
        'sha1',
        wrongTokenRaw,
        timestamp,
        nonce,
        VERIFICATION_TOKEN,
      );
      const wrongTokenResponse = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        wrongTokenRaw,
        {
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': wrongTokenSignature,
        },
      );
      expect(wrongTokenResponse.status).toBe(401);
      expect(accepted).toBe(1);

      const wrongSignatureBody = makeCardEvent({ eventId: 'evt_card_sha1_wrong_sig' });
      const wrongSignatureRaw = JSON.stringify(wrongSignatureBody);
      const wrongSignature = signFeishuPayload(
        'sha1',
        wrongSignatureRaw,
        timestamp,
        nonce,
        'wrong-verification-token',
      );
      const wrongSignatureResponse = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        wrongSignatureRaw,
        {
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': wrongSignature,
        },
      );
      expect(wrongSignatureResponse.status).toBe(401);
      expect(accepted).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('accepts encrypted v2 card callbacks with Go time.Time timestamp headers and rejects stale ones', async () => {
    const clock = createFixedClock('2026-11-24T07:18:55.000Z');
    const logs: string[] = [];
    let accepted = 0;
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      encryptKey: ENCRYPT_KEY,
      clock,
      onTextMessage: async () => {},
      onCardAction: async () => {
        accepted += 1;
        return { toast: { type: 'success', content: 'ok' } };
      },
      onLog: (line) => logs.push(line),
    });
    const server = await startReceiverServer(receiver);
    try {
      const plain = makeCardEvent({ eventId: 'evt_card_go_time' });
      const iv = Buffer.from('0123456789abcdef', 'utf8');
      const key = crypto.createHash('sha256').update(ENCRYPT_KEY).digest();
      const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(plain), 'utf8'),
        cipher.final(),
      ]);
      const rawBody = JSON.stringify({
        encrypt: Buffer.concat([iv, ciphertext]).toString('base64'),
      });
      const timestamp = '2026-11-24 15:18:55.014278016 +0800 CST m=+941069.033264998';
      const nonce = 'go-time-nonce';
      const signature = signFeishuPayload('sha256', rawBody, timestamp, nonce, ENCRYPT_KEY);
      const ok = await postRawJson(`${server.baseUrl}/api/feishu/cards`, rawBody, {
        'x-lark-request-timestamp': timestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': signature,
      });
      expect(ok.status).toBe(200);
      expect(accepted).toBe(1);

      const staleTimestamp = '2026-11-24 14:18:55.014278016 +0800 CST m=+941069.033264998';
      const staleSignature = signFeishuPayload(
        'sha256',
        rawBody,
        staleTimestamp,
        nonce,
        ENCRYPT_KEY,
      );
      const stale = await postRawJson(`${server.baseUrl}/api/feishu/cards`, rawBody, {
        'x-lark-request-timestamp': staleTimestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': staleSignature,
      });
      expect(stale.status).toBe(401);
      expect(accepted).toBe(1);
      expect(logs.join('\n')).toContain(
        'invalid X-Lark-Signature (route=cards sigLen=64 isEncrypted=true hasTimestamp=true timestampKind=go-time hasNonce=true)',
      );
      expect(logs.join('\n')).not.toContain(staleSignature);
    } finally {
      await server.close();
    }
  });

  it('expires the in-memory event_id dedupe entry after ten minutes', async () => {
    const clock = createFixedClock('2026-11-23T10:00:00.000Z');
    const seen: string[] = [];
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      clock,
      onTextMessage: async (msg) => {
        seen.push(msg.messageId);
      },
      onCardAction: async () => {},
    });
    const server = await startReceiverServer(receiver);
    try {
      const first = await postFeishuJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_ttl', messageId: 'om_ttl_1' }),
      );
      expect(first.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(seen).toEqual(['om_ttl_1']);

      clock.advanceMs(11 * 60_000);
      const second = await postFeishuJson(
        `${server.baseUrl}/api/feishu/events`,
        makePlainTextEvent({ eventId: 'evt_ttl', messageId: 'om_ttl_2' }),
      );
      expect(second.status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(seen).toEqual(['om_ttl_1', 'om_ttl_2']);
    } finally {
      await server.close();
    }
  });

  it('accepts v2 and legacy card actions, rejects unauthorized operators, and dedupes card event ids', async () => {
    const events: InboxEvent[] = [];
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: WH_OWNER_OPEN_ID,
      transport: new NoopFeishuTransport(),
      brainTransport: createEventCollectorTransport(events),
      connectionMode: 'webhook',
    });
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: (msg) => adapter.handleTextMessage(msg),
      onCardAction: (action) => adapter.handleCardAction(action),
    });
    const server = await startReceiverServer(receiver);
    try {
      const authorized = await postFeishuJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_v2' }),
      );
      expect(authorized.status).toBe(200);
      expect(await authorized.json()).toMatchObject({ toast: { type: 'success' } });
      expect(events).toHaveLength(1);
      expect(events[0]?.source).toBe('approval_decision');

      const duplicate = await postFeishuJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_v2' }),
      );
      expect(duplicate.status).toBe(200);
      expect(events).toHaveLength(1);

      const unauthorized = await postFeishuJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_unauthorized', operator: 'ou_stranger' }),
      );
      expect(unauthorized.status).toBe(200);
      expect(await unauthorized.json()).toMatchObject({ toast: { type: 'error' } });
      expect(events).toHaveLength(1);

      const legacy = await postFeishuJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_legacy', legacy: true }),
      );
      expect(legacy.status).toBe(200);
      expect(events).toHaveLength(2);

      const invalid = await postFeishuJson(`${server.baseUrl}/api/feishu/cards`, {
        token: VERIFICATION_TOKEN,
        event_id: 'evt_card_invalid',
        open_id: WH_OWNER_OPEN_ID,
      });
      expect(invalid.status).toBe(400);
    } finally {
      await server.close();
    }
  });

  it('rolls back card dedupe entry when dispatch returns an error toast so retry succeeds', async () => {
    let attempts = 0;
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      onTextMessage: async () => {},
      onCardAction: async () => {
        attempts += 1;
        if (attempts === 1) {
          return { toast: { type: 'error', content: '提交审批状态失败，请稍后重试' } };
        }
        return { toast: { type: 'success', content: '已提交批准指令' } };
      },
    });
    const server = await startReceiverServer(receiver);
    try {
      const first = await postFeishuJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_retry_1' }),
      );
      expect(first.status).toBe(200);
      expect(await first.json()).toMatchObject({ toast: { type: 'error' } });

      const retry = await postFeishuJson(
        `${server.baseUrl}/api/feishu/cards`,
        makeCardEvent({ eventId: 'evt_card_retry_1' }),
      );
      expect(retry.status).toBe(200);
      expect(await retry.json()).toMatchObject({ toast: { type: 'success' } });
      expect(attempts).toBe(2);
    } finally {
      await server.close();
    }
  });

  it('allows unsigned encrypted url_verification on /api/feishu/cards while rejecting unsigned encrypted card actions', async () => {
    const encryptPayload = (plainObj: Record<string, unknown>): string => {
      const iv = Buffer.from('0123456789abcdef', 'utf8');
      const key = crypto.createHash('sha256').update(ENCRYPT_KEY).digest();
      const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
      const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(plainObj), 'utf8'),
        cipher.final(),
      ]);
      return Buffer.concat([iv, ciphertext]).toString('base64');
    };

    const logs: string[] = [];
    const receiver = new FeishuWebhookReceiver({
      verificationToken: VERIFICATION_TOKEN,
      encryptKey: ENCRYPT_KEY,
      onTextMessage: async () => {},
      onCardAction: async () => ({ toast: { type: 'success', content: 'ok' } }),
      onLog: (line) => logs.push(line),
    });
    const server = await startReceiverServer(receiver);
    try {
      const encryptedChallenge = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        JSON.stringify({
          encrypt: encryptPayload({
            type: 'url_verification',
            token: VERIFICATION_TOKEN,
            challenge: 'cards-encrypted-challenge',
          }),
        }),
      );
      expect(logs).toEqual([]);
      expect(encryptedChallenge.status).toBe(200);
      expect(await encryptedChallenge.json()).toEqual({
        challenge: 'cards-encrypted-challenge',
      });

      const unsignedCardAction = await postRawJson(
        `${server.baseUrl}/api/feishu/cards`,
        JSON.stringify({
          encrypt: encryptPayload(makeCardEvent({ eventId: 'evt_card_unsigned_enc' })),
        }),
      );
      expect(unsignedCardAction.status).toBe(401);
    } finally {
      await server.close();
    }
  });

  it('renders Live View takeover button on approval cards only for https://box.simular.ai URLs', async () => {
    const transport = new FakeFeishuTransport();
    const adapter = new FeishuChannelAdapter({
      allowedOpenId: 'ou_owner',
      transport,
      brainTransport: createStubBrainTransport(),
    });

    await adapter.sendApprovalCard({
      id: 'appr_live_1',
      actionType: 'mcp.simular-main.browser_click',
      target: 'klingai.com',
      summary: '准备点击登录按钮',
      riskLevel: 'medium',
      status: 'pending',
      requestedAt: '2026-12-21T02:00:00.000Z',
      takeoverUrl: 'https://box.simular.ai/live/kling-123',
    });

    const card = transport.sentCards[0]?.card as {
      elements: Array<{ tag: string; actions?: Array<{ url?: string; text?: { content: string } }> }>;
    };
    const actionEl = card.elements.find((e) => e.tag === 'action');
    const liveBtn = actionEl?.actions?.find((a) => a.url === 'https://box.simular.ai/live/kling-123');
    expect(liveBtn?.text?.content).toContain('Live View');
  });

  it('sends report card + opus voice audio and falls back to card when audio upload fails', async () => {
    const transport = new FakeFeishuTransport();
    const sendAudioMock = vi.fn().mockResolvedValueOnce({
      messageId: 'om_audio_1',
      fileKey: 'file_v2_abc',
    });
    (transport as FeishuTransport).sendAudio = sendAudioMock;

    const adapter = new FeishuChannelAdapter({
      allowedOpenId: 'ou_owner',
      transport,
      brainTransport: createStubBrainTransport(),
      synthesizeVoiceOpus: async () => ({
        opus: Buffer.from('OggS-fake-opus'),
        durationMs: 2_400,
      }),
    });

    const okRes = await adapter.send({
      id: 'out_rich_1',
      channel: 'im',
      priority: 'high',
      content: '制片完成',
      createdAt: '2026-12-21T02:00:00.000Z',
      metadata: {
        feishuCard: {
          title: '✅ 制片完成',
          markdown: '**时长**: 68s',
          template: 'green',
          links: [
            { label: '打开', url: 'https://example.com/room' },
            { label: '非法', url: 'javascript:alert(1)' },
          ],
        },
        feishuVoiceText: '主人，我拍好啦！',
        feishuVoiceEmotion: 'happy',
      },
    });
    expect(okRes).toEqual({ delivered: true, externalMessageId: 'om_audio_1' });
    expect(sendAudioMock).toHaveBeenCalledTimes(1);
    const firstCard = transport.sentCards[0]?.card as {
      elements: Array<{ tag: string; actions?: Array<{ url?: string }> }>;
    };
    const links = firstCard.elements.find((e) => e.tag === 'action')?.actions ?? [];
    expect(links).toHaveLength(1);
    expect(links[0]?.url).toBe('https://example.com/room');

    // Simulate Feishu missing im:resource permission on voice-only delivery -> auto fallback card
    sendAudioMock.mockRejectedValueOnce(new Error('feishu file.create failed code=99991672'));
    const fallbackRes = await adapter.sendRichDelivery({ voiceText: '降级测试语音' });
    expect(fallbackRes.audioMessageId).toBeUndefined();
    expect(fallbackRes.voiceError).toContain('99991672');
    expect(fallbackRes.fallbackCardMessageId).toBeDefined();
    expect(transport.sentCards).toHaveLength(2);
  });

  it('sends a pinnable status board card on /status and patches it in place on live brain deltas', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-status-board-'));
    try {
      const transport = new FakeFeishuTransport();
      const brainTransport = createStubBrainTransport();
      const adapter = new FeishuChannelAdapter({
        allowedOpenId: 'ou_owner',
        transport,
        brainTransport,
        publicOrigin: 'https://neeko.example',
        defaultLiveViewUrl: 'https://box.simular.ai/box/cb-test/live',
        statusBoardStatePath: path.join(tmpDir, 'status-board.json'),
      });
      const hub = new ChannelHub({
        adapters: [adapter],
        brainTransport,
      });

      await adapter.handleTextMessage({
        messageId: 'om_cmd_status_1',
        chatId: 'oc_p2p',
        chatType: 'p2p',
        senderOpenId: 'ou_owner',
        text: '/status',
      });
      expect(transport.sentCards).toHaveLength(1);
      const sentMsgId = transport.sentCards[0]!.messageId;
      const sentCard = transport.sentCards[0]!.card as {
        header: { template: string; title: { content: string } };
        elements: Array<{ tag: string; actions?: Array<{ url?: string }> }>;
      };
      expect(sentCard.header.template).toBe('purple');
      expect(sentCard.header.title.content).toContain('等你审批');
      const actionUrls =
        sentCard.elements.find((e) => e.tag === 'action')?.actions?.map((a) => a.url) ?? [];
      expect(actionUrls).toContain('https://box.simular.ai/box/cb-test/live');
      expect(actionUrls).toContain('https://neeko.example');

      await hub.handleBrainDeltaEvents([
        {
          kind: 'ambient.updated',
          ambientState: {
            monitorMode: 'idle',
            accentHex: '#4285f4',
            pulse: 'steady',
            activeTool: {
              toolName: 'mcp.simular-main.browser_navigate',
              category: 'search',
              label: '正在打开可灵工作台',
              status: 'running',
              startedAt: '2026-12-21T04:30:00.000Z',
            },
            label: '正在打开可灵工作台',
            updatedAt: '2026-12-21T04:30:00.000Z',
          },
          timestamp: '2026-12-21T04:30:00.000Z',
        },
      ]);

      // Explicitly refresh to verify in-place patch without waiting for timer
      const patched = await adapter.refreshStatusBoard({ forceNew: false });
      expect(patched).toEqual({ messageId: sentMsgId, mode: 'patched' });
      expect(transport.sentCards).toHaveLength(1);
      expect(transport.patchedCards).toHaveLength(1);
      expect(transport.patchedCards[0]?.messageId).toBe(sentMsgId);
    } finally {
      await removeTreeRobust(tmpDir);
    }
  });
});

describe('LarkSdkFeishuTransport Feishu HTTP timeout hardening', () => {
  const TEST_TIMEOUT_MS = 30;

  interface TestableFeishuHttpInstance {
    request: (config: {
      url?: string;
      method?: string;
      responseType?: string;
      signal?: AbortSignal;
      timeout?: number;
    }) => Promise<unknown>;
    interceptors: {
      request: {
        use: (
          onFulfilled: (config: { signal?: AbortSignal; timeout?: number }) => {
            signal?: AbortSignal;
            timeout?: number;
          },
        ) => void;
      };
    };
  }

  function getHttpInstance(transport: LarkSdkFeishuTransport): TestableFeishuHttpInstance {
    return (transport as unknown as { client: { httpInstance: TestableFeishuHttpInstance } })
      .client.httpInstance;
  }

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('injects an AbortSignal and the configured timeout into every SDK HTTP request', async () => {
    vi.stubEnv('NEEKO_FEISHU_HTTP_TIMEOUT_MS', String(TEST_TIMEOUT_MS));
    const transport = new LarkSdkFeishuTransport({
      appId: 'cli_test_app_id',
      appSecret: 'cli_test_app_secret',
      domain: 'feishu',
    });
    const sdkHttp = getHttpInstance(transport);

    let captured: { signal?: AbortSignal; timeout?: number } | undefined;
    sdkHttp.interceptors.request.use((config) => {
      captured = config;
      return config;
    });

    await sdkHttp
      .request({ url: 'http://127.0.0.1:1/', method: 'GET', responseType: 'stream' })
      .catch(() => undefined);

    expect(captured?.signal).toBeInstanceOf(AbortSignal);
    expect(captured?.timeout).toBe(TEST_TIMEOUT_MS);
  });

  it('aborts a hung HTTP request and reports a clear, diagnostic timeout error', async () => {
    vi.stubEnv('NEEKO_FEISHU_HTTP_TIMEOUT_MS', String(TEST_TIMEOUT_MS));
    const transport = new LarkSdkFeishuTransport({
      appId: 'cli_test_app_id',
      appSecret: 'cli_test_app_secret',
      domain: 'feishu',
    });
    const sdkHttp = getHttpInstance(transport);

    const server = http.createServer((_req, res) => {
      // Hold the response open; the injected timeout signal must abort it.
      res.writeHead(200, { 'content-type': 'text/plain' });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;

    const startedAt = Date.now();
    const outcome = await sdkHttp
      .request({ url: `http://127.0.0.1:${port}/hang`, method: 'GET', responseType: 'stream' })
      .then(
        () => ({ error: null as unknown }),
        (error: unknown) => ({ error }),
      );
    const elapsed = Date.now() - startedAt;

    try {
      expect(outcome.error).toBeInstanceOf(Error);
      const err = outcome.error as Error;
      expect(err.name).toBe('FeishuRequestTimeoutError');
      expect(err.message).toContain(`timed out after ${TEST_TIMEOUT_MS}ms`);
      expect(elapsed).toBeLessThan(2_000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
