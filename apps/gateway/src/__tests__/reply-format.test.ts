import { describe, expect, it } from 'vitest';
import type { OutboxMessage } from '@neeko/protocol';
import type { BrainTransport } from '../brain-transport.js';
import {
  buildReplyCard,
  FeishuChannelAdapter,
  formatReplyDuration,
  formatReplyMarkdown,
  type FeishuReplyStats,
  type FeishuTransport,
} from '../channels/feishu-adapter.js';

class FakeTransport implements FeishuTransport {
  public readonly sentTexts: Array<{ openId: string; text: string }> = [];
  public readonly sentCards: Array<{ openId: string; card: Record<string, unknown> }> = [];
  public cardAttempts = 0;
  public failNextCard = false;
  private seq = 0;

  public async sendText(openId: string, text: string): Promise<{ readonly messageId: string }> {
    this.seq += 1;
    this.sentTexts.push({ openId, text });
    return { messageId: `om_text_${this.seq}` };
  }

  public async sendInteractiveCard(
    openId: string,
    card: Record<string, unknown>,
  ): Promise<{ readonly messageId: string }> {
    this.cardAttempts += 1;
    if (this.failNextCard) {
      this.failNextCard = false;
      throw new Error('card rejected by feishu');
    }
    this.seq += 1;
    this.sentCards.push({ openId, card });
    return { messageId: `om_card_${this.seq}` };
  }

  public async patchInteractiveCard(): Promise<void> {
    // unused
  }

  public async start(): Promise<void> {
    // unused
  }

  public async stop(): Promise<void> {
    // unused
  }
}

function createSampleStats(overrides: Partial<FeishuReplyStats> = {}): FeishuReplyStats {
  return {
    processingMs: 3_400,
    endToEndMs: 4_200,
    queueMs: 800,
    turnId: 'f3a9c2d1',
    models: [
      {
        model: 'gemini-3.8-flash',
        calls: 2,
        inputTokens: 12_345,
        outputTokens: 678,
        cachedInputTokens: 9_000,
      },
    ],
    inputTokens: 12_345,
    outputTokens: 678,
    cachedInputTokens: 9_000,
    tools: [{ name: 'web.search', status: 'ok', durationMs: 412 }],
    memory: {
      engine: 'fast_clock',
      hits: 2,
      evidence: 3,
      confidence: 0.78,
      latencyMs: 2,
      matchedNotes: 0,
      interactionMode: 'companion',
    },
    state: {
      moodCue: '心情平稳偏暖、挺放松；对主人很亲近依恋',
      valence: 0.32,
      arousal: 0.45,
      affection: 0.78,
      recentTurns: 8,
      pendingApprovals: 0,
    },
    today: {
      usedTokens: 238_450,
      budgetTokens: 2_000_000,
    },
    ...overrides,
  };
}

function createReplyMessage(metadata: Record<string, unknown>): OutboxMessage {
  return {
    id: 'out_reply_card_1',
    channel: 'im',
    priority: 'normal',
    content: '已经查好啦，主人。\n\n- **要点一**：这是正文 Markdown\n- **要点二**：正文应保持原样',
    createdAt: '2026-12-21T04:00:00.000Z',
    metadata,
  };
}

function createAdapter(transport: FakeTransport): FeishuChannelAdapter {
  return new FeishuChannelAdapter({
    allowedOpenId: 'ou_owner',
    transport,
    brainTransport: {} as BrainTransport,
  });
}

describe('Feishu reply markdown formatting', () => {
  it('renders the agreed card markdown format', () => {
    const markdown = formatReplyMarkdown(
      '已经查好啦，主人。\n\n- **要点一**：这是正文 Markdown\n- **要点二**：正文应保持原样',
      createSampleStats(),
    );
    expect(markdown).toBe(
      [
        '⏱ 处理耗时 **3.4 秒**',
        '',
        '已经查好啦，主人。',
        '',
        '- **要点一**：这是正文 Markdown',
        '- **要点二**：正文应保持原样',
        '',
        '---',
        '> 🧾 **输出信息**',
        '> 🧠 模型：`gemini-3.8-flash` ×2 · 输入 12,345 / 输出 678 / 缓存 9,000 / 合计 13,023 tokens',
        '> 🛠️ 工具：`web.search` ✓ 412ms',
        '> 🧩 记忆：MindMem 命中 2 条 · 证据 3 条 · 置信度 0.78 · 2ms · companion',
        '> 🫧 状态：心情 平稳偏暖、挺放松；对主人很亲近依恋（+0.32 / 0.45 / 0.78）· 上下文 8 条 · 审批 0 项',
        '> 📊 今日：238,450 / 2,000,000 tokens（12%）· 端到端 4.2 秒（排队/唤醒 0.8 秒）· 回合 `f3a9c2d1`',
      ].join('\n'),
    );
  });

  it('applies the duration rules for sub-second, seconds and minutes', () => {
    expect(formatReplyDuration(0)).toBe('0.00 秒');
    expect(formatReplyDuration(420)).toBe('0.42 秒');
    expect(formatReplyDuration(3_400)).toBe('3.4 秒');
    expect(formatReplyDuration(59_960)).toBe('1 分 00 秒');
    expect(formatReplyDuration(65_000)).toBe('1 分 05 秒');
    expect(formatReplyDuration(123_400)).toBe('2 分 03 秒');
  });

  it('omits optional lines and shows Tokens dash when there is no LLM data', () => {
    const markdown = formatReplyMarkdown('简化版回复', {
      processingMs: 420,
      turnId: 'abc',
      models: [],
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      tools: [],
      state: {
        moodCue: '平静自然',
        valence: -0.2,
        arousal: 0.2,
        affection: 0.3,
        recentTurns: 1,
        pendingApprovals: 1,
      },
      today: { usedTokens: 12, budgetTokens: 0 },
    });
    expect(markdown).toBe(
      [
        '⏱ 处理耗时 **0.42 秒**',
        '',
        '简化版回复',
        '',
        '---',
        '> 🧾 **输出信息**',
        '> 🧠 Tokens：—',
        '> 🫧 状态：心情 平静自然（-0.20 / 0.20 / 0.30）· 上下文 1 条 · 审批 1 项',
        '> 📊 今日：12 tokens · 回合 `abc`',
      ].join('\n'),
    );
    expect(markdown).not.toContain('工具：');
    expect(markdown).not.toContain('记忆：');
    expect(markdown).not.toContain('端到端');
  });

  it('joins multiple models with slash, omits zero cache, caps tools at 3 and renders statuses', () => {
    const markdown = formatReplyMarkdown('正文', {
      processingMs: 1_200,
      turnId: 'f00dbabe',
      models: [
        {
          model: 'model-a',
          calls: 2,
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 0,
        },
        {
          model: 'model-b',
          calls: 1,
          inputTokens: 50,
          outputTokens: 5,
          cachedInputTokens: 0,
        },
      ],
      inputTokens: 150,
      outputTokens: 25,
      cachedInputTokens: 0,
      tools: [
        { name: 't1', status: 'ok', durationMs: 5 },
        { name: 't2', status: 'error' },
        { name: 't3', status: 'pending_approval' },
        { name: 't4', status: 'ok', durationMs: 9 },
      ],
      state: {
        moodCue: '心情平静自然',
        valence: 0,
        arousal: 0.5,
        affection: 0.5,
        recentTurns: 2,
        pendingApprovals: 1,
      },
      today: { usedTokens: 100, budgetTokens: 1_000 },
    });
    expect(markdown).toContain(
      '> 🧠 模型：`model-a` ×2 / `model-b` ×1 · 输入 150 / 输出 25 / 合计 175 tokens',
    );
    expect(markdown).not.toContain('缓存');
    expect(markdown).toContain(
      '> 🛠️ 工具：`t1` ✓ 5ms · `t2` ✗ · `t3` ⏳待审批',
    );
    expect(markdown).not.toContain('`t4`');
  });

  it('builds a Feishu Card JSON 2.0 with exactly one markdown element', () => {
    expect(buildReplyCard('**hello**')).toEqual({
      schema: '2.0',
      config: { wide_screen_mode: true },
      body: {
        elements: [{ tag: 'markdown', content: '**hello**' }],
      },
    });
  });
});

describe('FeishuChannelAdapter reply card delivery', () => {
  it('sends an interactive card instead of plain text when replyStats is present', async () => {
    const transport = new FakeTransport();
    const adapter = createAdapter(transport);
    const message = createReplyMessage({ replyStats: createSampleStats() });

    const res = await adapter.send(message);

    expect(res).toEqual({ delivered: true, externalMessageId: 'om_card_1' });
    expect(transport.sentTexts).toHaveLength(0);
    expect(transport.sentCards).toHaveLength(1);
    const card = transport.sentCards[0]!.card as {
      schema: string;
      config: Record<string, unknown>;
      body: { elements: Array<{ tag: string; content: string }> };
    };
    expect(card.schema).toBe('2.0');
    expect(card.config).toEqual({ wide_screen_mode: true });
    expect(card.body.elements).toHaveLength(1);
    expect(card.body.elements[0]?.tag).toBe('markdown');
    expect(card.body.elements[0]?.content).toContain('⏱ 处理耗时 **3.4 秒**');
    expect(card.body.elements[0]?.content).toContain('**要点一**');
    expect(card.body.elements[0]?.content).toContain('> 🧾 **输出信息**');
  });

  it('falls back to sendText with the original body when reply card send fails', async () => {
    const transport = new FakeTransport();
    transport.failNextCard = true;
    const adapter = createAdapter(transport);
    const message = createReplyMessage({ replyStats: createSampleStats() });

    const res = await adapter.send(message);

    expect(res).toEqual({ delivered: true, externalMessageId: 'om_text_1' });
    expect(transport.cardAttempts).toBe(1);
    expect(transport.sentCards).toHaveLength(0);
    expect(transport.sentTexts).toEqual([
      { openId: 'ou_owner', text: message.content },
    ]);
  });

  it('ignores malformed replyStats and keeps the plain text path', async () => {
    const transport = new FakeTransport();
    const adapter = createAdapter(transport);
    const message = createReplyMessage({ replyStats: { processingMs: 'bad' } });

    const res = await adapter.send(message);

    expect(res).toEqual({ delivered: true, externalMessageId: 'om_text_1' });
    expect(transport.cardAttempts).toBe(0);
    expect(transport.sentTexts).toEqual([
      { openId: 'ou_owner', text: message.content },
    ]);
  });

  it('drops malformed tool/memory entries while keeping a valid reply card', async () => {
    const transport = new FakeTransport();
    const adapter = createAdapter(transport);
    const base = createSampleStats();
    const message = createReplyMessage({
      replyStats: {
        ...base,
        tools: [
          { name: 'bad-status', status: 'oops' },
          { name: 'bad-duration', status: 'ok', durationMs: -5 },
        ],
        memory: { hits: 0, evidence: 0, matchedNotes: 0, confidence: 0.9 },
      },
    });

    const res = await adapter.send(message);

    expect(res.delivered).toBe(true);
    expect(transport.sentCards).toHaveLength(1);
    const content = (
      transport.sentCards[0]!.card as {
        body: { elements: Array<{ content: string }> };
      }
    ).body.elements[0]!.content;
    expect(content).not.toContain('bad-status');
    expect(content).toContain('`bad-duration` ✓');
    expect(content).not.toContain('bad-duration` ✓ -');
    expect(content).not.toContain('记忆：');
  });
});