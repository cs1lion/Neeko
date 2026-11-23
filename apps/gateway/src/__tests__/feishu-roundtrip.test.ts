import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore } from '../../../../packages/memory/src/index.js';
import {
  createFixedClock,
  type PersonaExpressionInput,
  type PersonaExpressionOutput,
  type PersonaExpressionProvider,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BrainHttpServer, GovernedBrain, SerialReversePusher, SqliteBrainStore } from '../../../brain/src/index.js';
import { ChannelHub } from '../channels/channel-hub.js';
import {
  FeishuChannelAdapter,
  type FeishuCardActionTrigger,
  type FeishuInboundTextMessage,
  type FeishuTransport,
} from '../channels/feishu-adapter.js';
import { GatewayServer, HttpBrainTransport, LocalWakeController } from '../index.js';

class FakeFeishuTransport implements FeishuTransport {
  public readonly sentTexts: Array<{ openId: string; text: string }> = [];
  public readonly sentCards: Array<{ messageId: string; openId: string; card: Record<string, unknown> }> = [];
  public readonly patchedCards: Array<{ messageId: string; card: Record<string, unknown> }> = [];
  private seq = 0;
  private onText?: (msg: FeishuInboundTextMessage) => Promise<void>;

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
    onCardAction: (
      action: FeishuCardActionTrigger,
    ) => Promise<{ toast?: { type: string; content: string } } | void>;
  }): Promise<void> {
    this.onText = handlers.onTextMessage;
  }

  public async stop(): Promise<void> {}

  public async emitText(msg: FeishuInboundTextMessage): Promise<void> {
    await this.onText?.(msg);
  }
}

describe('Feishu IM full round trip: inbound -> Brain -> ReversePusher -> ChannelHub -> reply & approval card', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-feishu-roundtrip-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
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

      expect(feishuTransport.sentTexts).toHaveLength(1);
      expect(feishuTransport.sentTexts[0]?.openId).toBe(ownerOpenId);
      expect(feishuTransport.sentTexts[0]?.text).toContain('审批卡');

      expect(feishuTransport.sentCards).toHaveLength(1);
      const cardJson = JSON.stringify(feishuTransport.sentCards[0]?.card);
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
