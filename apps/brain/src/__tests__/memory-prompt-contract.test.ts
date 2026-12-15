import {
  createInitialEmotionState,
  type PersonaExpressionInput,
} from '@neeko/protocol';
import { describe, expect, it } from 'vitest';
import { buildPersonaPromptMessages } from '../openai-compatible-provider.js';

describe('M-memory prompt contract — Stage B guidance rendering', () => {
  it('renders recency override first, labels hypotheses, strips dates, and includes realization contract', () => {
    const input: PersonaExpressionInput = {
      facts: [
        {
          factId: 'f1',
          source: 'user_im',
          category: 'user_chat',
          summary: '主人说有点困',
          severity: 'info',
          details: { userMessage: '好困啊' },
          untrusted: false,
          injectionSuspected: false,
          timestamp: '2026-12-15T10:00:00.000Z',
        },
      ],
      soulExcerpt: 'SOUL',
      emotionState: createInitialEmotionState('2026-12-15T10:00:00.000Z'),
      recentMessages: [],
      nowIso: '2026-12-15T10:00:00.000Z',
      mindGuidance: {
        interactionMode: 'companion',
        directorNote: '自然接住困意，不要机械背诵。',
        tentativeIntent: '先关心疲惫，再提温热大麦茶。',
        uncertainty: 'medium',
        evidenceGaps: ['不确定现在是否还想喝咖啡'],
        recencyOverrideNote: '主人已戒咖啡，改喝热大麦茶',
        explicitMemories: [
          {
            slotKey: 'user.preference_life',
            summary: '现在改喝热大麦茶',
            linkedExcerpts: ['[2026-12-10] 最近胃不舒服，戒了冰美式，改喝热大麦茶。'],
            epistemicKind: 'observation',
            confidence: 0.95,
            provenanceEpisodeIds: ['ep_barley'],
          },
          {
            slotKey: 'user.psychology_pattern',
            summary: '压力大时可能想独处',
            linkedExcerpts: ['[2026-12-01] 压力大时可能想独处。'],
            epistemicKind: 'hypothesis',
            confidence: 0.4,
            provenanceEpisodeIds: ['ep_hyp'],
          },
        ],
        silentInformCues: ['[user.somatic_trace] 最近熬夜后容易头疼'],
        dqaExcerpts: ['[2026-12-09] 主人提到 Keychron 键盘茶轴手感很好。'],
        engine: 'llm_escalated',
        latencyMs: 1,
        confidence: 0.72,
      },
    };
    const { systemPrompt, messages } = buildPersonaPromptMessages(input);
    expect(systemPrompt).toContain('MEMORY REALIZATION CONTRACT');
    expect(systemPrompt).toContain('tentativeIntent');
    const context = messages.map((m) => m.content).join('\n');
    expect(context).toContain('最新显式纠偏（最高优先级，覆盖旧假说）：主人已戒咖啡，改喝热大麦茶');
    expect(context).toContain('试探性回应意图');
    expect(context).toContain('待确认假设（仅作推测，不要当成既成事实）');
    expect(context).toContain('焦点事实');
    expect(context).toContain('记忆不确定度：medium');
    expect(context).not.toContain('[2026-12-10]');
    expect(context).not.toContain('[2026-12-01]');
    expect(context).not.toContain('[2026-12-09]');
    expect(context.indexOf('最新显式纠偏')).toBeLessThan(
      context.indexOf('本次直接相关的已知记忆'),
    );
  });

  it('M7.0: preserves [YYYY-MM-DD] date anchor on explicit temporal/date queries', () => {
    const input: PersonaExpressionInput = {
      facts: [
        {
          factId: 'f_date',
          source: 'user_im',
          category: 'user_chat',
          summary: '我们哪天聊过 Keychron 键盘？',
          severity: 'info',
          details: { userMessage: '我们哪天聊过 Keychron 键盘？' },
          untrusted: false,
          injectionSuspected: false,
          timestamp: '2026-12-15T10:00:00.000Z',
        },
      ],
      soulExcerpt: 'SOUL',
      emotionState: createInitialEmotionState('2026-12-15T10:00:00.000Z'),
      recentMessages: [],
      nowIso: '2026-12-15T10:00:00.000Z',
      mindGuidance: {
        interactionMode: 'companion',
        directorNote: '准确回答日期。',
        explicitMemories: [],
        silentInformCues: [],
        dqaExcerpts: ['[2026-12-09] 主人提到 Keychron 键盘茶轴手感很好。'],
        engine: 'fast_clock',
        latencyMs: 1,
        confidence: 0.85,
      },
    };
    const { messages } = buildPersonaPromptMessages(input);
    const context = messages.map((m) => m.content).join('\n');
    expect(context).toContain('[2026-12-09]');
  });

  it('M7.3: prioritizes dqaExcerpts before explicitMemories as factual anchor and deduplicates identical excerpts across slots', () => {
    const input: PersonaExpressionInput = {
      facts: [
        {
          factId: 'f_anchor',
          source: 'user_im',
          category: 'user_chat',
          summary: '上次我们一起去海边看日出是哪天来着？',
          severity: 'info',
          details: { userMessage: '上次我们一起去海边看日出是哪天来着？' },
          untrusted: false,
          injectionSuspected: false,
          timestamp: '2026-12-15T10:00:00.000Z',
        },
      ],
      soulExcerpt: 'SOUL',
      emotionState: createInitialEmotionState('2026-12-15T10:00:00.000Z'),
      recentMessages: [],
      nowIso: '2026-12-15T10:00:00.000Z',
      mindGuidance: {
        interactionMode: 'companion',
        directorNote: '先严格核对原始事实。',
        explicitMemories: [
          {
            slotKey: 'user.psychology_pattern',
            summary: '情绪低落',
            linkedExcerpts: ['[2026-11-18] 昨晚跟妈妈吵了一架。'],
            epistemicKind: 'observation',
            confidence: 0.9,
          },
          {
            slotKey: 'relationship.emotional_residue',
            summary: '情绪余韵',
            linkedExcerpts: ['[2026-11-18] 昨晚跟妈妈吵了一架。'],
            epistemicKind: 'observation',
            confidence: 0.9,
          },
        ],
        silentInformCues: [],
        dqaExcerpts: ['[2026-11-15] 周末我自己去海边走了走，结果阴天啥也没看着。'],
        engine: 'fast_clock',
        latencyMs: 1,
        confidence: 0.85,
      },
    };
    const { messages } = buildPersonaPromptMessages(input);
    const context = messages.map((m) => m.content).join('\n');
    expect(context.indexOf('直接相关过往记录')).toBeLessThan(
      context.indexOf('本次直接相关的已知记忆'),
    );
    expect(context).toContain('最高事实锚点');
    const dupMatches = context.match(/昨晚跟妈妈吵了一架/g) ?? [];
    expect(dupMatches).toHaveLength(1);
  });
});
