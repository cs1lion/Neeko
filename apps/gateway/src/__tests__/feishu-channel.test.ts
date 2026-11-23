import {
  BrainCooldownError,
  createIdleAmbientState,
  createInitialEmotionState,
  emotionToAvatarHint,
  type DeferredApproval,
  type InboxEvent,
  type SessionSnapshot,
} from '@neeko/protocol';
import { describe, expect, it, vi } from 'vitest';
import type { BrainTransport } from '../brain-transport.js';
import {
  FeishuChannelAdapter,
  type FeishuCardActionTrigger,
  type FeishuInboundTextMessage,
  type FeishuTransport,
} from '../channels/feishu-adapter.js';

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

    // Group message from owner must be discarded
    await feishuTransport.emitText({
      messageId: 'om_group_1',
      chatId: 'oc_group',
      chatType: 'group',
      senderOpenId: 'ou_owner_123',
      text: '群里能看到吗',
    });

    // Private message from stranger must be discarded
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

    // Owner p2p message passes through as trusted InboxEvent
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
    expect(feishuTransport.sentTexts[0]?.text).toContain('待审批');
    expect(feishuTransport.sentTexts[1]?.text).toContain('github.comment_issue_pr');
    expect(feishuTransport.sentTexts[2]?.text).toContain('Dreaming');
    expect(feishuTransport.sentTexts[3]?.text).toContain('https://neeko.example.com/?callId=');

    // BrainCooldownError on inbound normal chat triggers friendly notice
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

    // Stranger button click rejected
    const strangerAck = await feishuTransport.emitCardAction({
      operatorOpenId: 'ou_bad_actor',
      messageId: sendRes.externalMessageId,
      actionValue: { approvalId: 'appr_feishu_1', decision: 'approved' },
    });
    expect(strangerAck?.toast?.type).toBe('error');
    expect(inboundEvents).toHaveLength(0);

    // Owner button click emits approval_decision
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

    // Updating card strips interactive action buttons cleanly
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

    // Call invite renders card with clean ?callId= link (no token/secret params)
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
