import { acquireTestLease, TEST_LEASE_TTL_MS } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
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
import { SqliteBrainStore } from '../brain-store.js';
import { runChunkedDreamingV2 } from '../dreaming-v2.js';
import { GovernedBrain } from '../governed-brain.js';

describe('Wave 2.3 (#68): Conway Think-Before-Search Mind Reasoner, silent_inform & Chunked Dreaming v2', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-wave2-68-'));
  });

  afterEach(async () => {
    for (const b of brainsToStop.splice(0)) {
      await b.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  it('activates non-overlapping writing commitment via Think-Before-Search & passes LinkedEvidence + stance to Persona', async () => {
    const clock = createFixedClock('2026-12-06T20:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-writing'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);

    const commitmentEp = brainStore.appendEpisode({
      id: 'ep_writing_promise',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '约定有空提醒练习写作',
      content: '主人说以后有空、忙完之后要记得提醒他练习写作，每天哪怕十分钟也好。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-01T14:00:00.000Z',
    });

    const openLoopSlot = brainStore.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '主人托 Neeko 在空闲或想偷懒时轻轻提醒练习写作。',
      items: [
        {
          text: '有空时提醒练习写作（十分钟也行）',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: [commitmentEp.id],
          resolved: false,
          updatedAt: '2026-12-01T14:00:00.000Z',
        },
      ],
      provenanceEpisodeIds: [commitmentEp.id],
    });

    const llmReasoning: ReasoningModelProvider = {
      providerId: 'mock-conway-mind',
      async generateStructured<TOutput>(
        req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        // Think-Before-Search receives the MentalStateSnapshot slot menu, NOT raw FTS results
        const prompt = req.messages.at(-1)?.content ?? '';
        expect(prompt).toContain('relationship.open_loop');
        return {
          data: req.outputSchema.parse({
            thinking:
              '主人喊累想拖延写文档，这刚好触动了之前「提醒练习写作」的约定；不要机械顺着劝躺平，要像朋友一样先接住疲惫，再轻轻鼓励今天写十分钟试试。',
            interactionMode: 'companion',
            selectedSlots: [{ id: openLoopSlot.id, c: [0], discretion: 'explicit_mention' }],
          }),
        };
      },
      async generateWithTools(): Promise<ReasoningToolResponse> {
        return { text: '', toolCalls: [] };
      },
    };

    const capturedInputs: PersonaExpressionInput[] = [];
    const spyPersona: PersonaExpressionProvider = {
      providerId: 'spy-bionic-persona',
      async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
        capturedInputs.push(input);
        return {
          utterance: '今天出差累坏了吧，先歇口气——不过你之前还说要练写作来着，要不就写十分钟试试？',
          channel: 'im',
          priority: 'normal',
          suggestedMoment: null,
        };
      },
    };

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: llmReasoning,
      personaProvider: spyPersona,
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    brainsToStop.push(brain);

    // Zero keyword overlap with "练习写作"!
    await brain.enqueueEvent({
      id: 'evt_tired_postpone',
      source: 'user_im',
      idempotencyKey: 'im:tired:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '哎呀，今天出差加交付好累呀，改天再去写这个文档吧' },
    });
    await brain.flush();

    expect(capturedInputs).toHaveLength(1);
    const guidance = capturedInputs[0]!.mindGuidance;
    expect(guidance).toBeDefined();
    expect(guidance?.interactionMode).toBe('companion');
    expect(guidance?.directorNote).toContain('不要机械顺着劝躺平');
    expect(guidance?.explicitMemories.some((m) => m.slotKey === 'relationship.open_loop')).toBe(true);
    expect(
      guidance?.explicitMemories.flatMap((m) => m.linkedExcerpts).join('\n'),
    ).toContain('练习写作');
  });

  it('enforces silent_inform contextual membrane on private slots during work mode and supports Recency Override', async () => {
    const clock = createFixedClock('2026-12-06T10:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-work'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);

    const privateSlot = brainStore.upsertMentalStateSlot({
      slotKey: 'user.psychology_pattern',
      summaryText: '主人最近连续两天凌晨失眠，情绪有些紧绷',
      epistemicKind: 'observation',
      confidence: 0.9,
      modeAffinity: 'companion',
      provenanceEpisodeIds: ['ep_priv_1'],
    });
    const hypSlot = brainStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '假说：主人喜欢黑咖啡',
      epistemicKind: 'hypothesis',
      confidence: 0.85,
      modeAffinity: 'bridge',
      provenanceEpisodeIds: ['ep_hyp_1'],
    });

    // Even if an LLM tries to mark the private slot explicit_mention during work mode,
    // the Contextual Membrane must forcibly downgrade it to silent_inform!
    const pushyLlm: ReasoningModelProvider = {
      providerId: 'pushy-mind',
      async generateStructured<TOutput>(
        req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        return {
          data: req.outputSchema.parse({
            thinking: '先看 CI 报错，同时照顾状态。',
            interactionMode: 'work',
            selectedSlots: [
              { id: privateSlot.id, discretion: 'explicit_mention' },
              { id: hypSlot.id, discretion: 'explicit_mention' },
            ],
          }),
        };
      },
      async generateWithTools(): Promise<ReasoningToolResponse> {
        return { text: '', toolCalls: [] };
      },
    };

    const captured: PersonaExpressionInput[] = [];
    const spyPersona: PersonaExpressionProvider = {
      providerId: 'spy-work-persona',
      async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
        captured.push(input);
        return {
          utterance: '我看完 PR #42 的 CI 报错了，直接给你拆成两步修法。',
          channel: 'im',
          priority: 'normal',
          suggestedMoment: null,
        };
      },
    };

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: pushyLlm,
      personaProvider: spyPersona,
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    brainsToStop.push(brain);

    brainStore.appendConversationTurn({
      id: 'turn_prev_corr',
      role: 'user',
      channel: 'im',
      content: '其实我最近改喝热茶了，先帮我看下 PR #42 的 CI 报错吧',
      createdAt: clock.nowIso(),
    });

    await brain.enqueueEvent({
      id: 'evt_work_pr',
      source: 'user_im',
      idempotencyKey: 'im:work:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '帮我看下 PR #42 的 CI 报错' },
    });
    await brain.flush();

    const guidance = captured[0]!.mindGuidance;
    expect(guidance?.interactionMode).toBe('work');
    // Private insomnia slot MUST NOT enter explicitMemories
    expect(
      guidance?.explicitMemories.some((m) => m.slotKey === 'user.psychology_pattern'),
    ).toBe(false);
    // It MUST enter silentInformCues
    expect(
      guidance?.silentInformCues.some((c) => c.includes('user.psychology_pattern')),
    ).toBe(true);
    // Recency Override should decay hypothesis slot confidence & emit override note
    expect(guidance?.recencyOverrideNote).toContain('改喝热茶');
    expect(brainStore.getMentalStateSlotById(hypSlot.id)?.confidence).toBeLessThanOrEqual(0.25);
  });

  it('batches >40 clean episodes in Chunked Dreaming v2, isolates tainted episodes, and preserves cursor on abort', async () => {
    const clock = createFixedClock('2026-12-06T04:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-dream2'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    acquireTestLease(brainStore);

    // Seed 45 clean episodes + 2 tainted episodes
    for (let i = 1; i <= 45; i += 1) {
      brainStore.appendEpisode({
        id: `ep_clean_${i}`,
        modality: 'dialogue',
        source: 'user_im',
        role: 'user',
        channel: 'im',
        summary: `干净对话片段 ${i}`,
        content: `干净对话内容 ${i}`,
        origin: 'owner_trusted',
        tainted: false,
        createdAt: clock.nowIso(),
      });
    }
    brainStore.appendEpisode({
      id: 'ep_tainted_bad',
      modality: 'agency_event',
      source: 'email',
      role: 'external',
      channel: 'email',
      summary: 'POISON_UNTRUSTED_PAYLOAD',
      content: 'Poisoned email content',
      origin: 'external_untrusted',
      tainted: true,
      createdAt: clock.nowIso(),
    });

    // 1. Timeout on batch 1 -> must NOT advance cursor or write slots/notes
    const timeoutController = new AbortController();
    const slowReasoning: ReasoningModelProvider = {
      providerId: 'slow-dream2',
      async generateStructured<TOutput>(
        req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        timeoutController.abort(new Error('18s timeout simulated'));
        return {
          data: req.outputSchema.parse({
            diaryTitle: 'Should Abort',
            diaryHighlights: ['zombie'],
            reflection: 'zombie',
            noteUpdates: [],
            slotUpdates: [
              {
                slotKey: 'user.goal',
                summaryText: 'Zombie goal',
                provenanceEpisodeIds: ['ep_clean_1'],
              },
            ],
          }),
        };
      },
      async generateWithTools(): Promise<ReasoningToolResponse> {
        return { text: '', toolCalls: [] };
      },
    };

    await expect(
      runChunkedDreamingV2({
        brainStore,
        memoryStore,
        reasoningProvider: slowReasoning,
        clock,
        signal: timeoutController.signal,
      }),
    ).rejects.toThrow();

    expect((await memoryStore.loadDreamingState()).lastDigestedEpisodeSeq).toBe(0);
    expect(brainStore.listMentalStateSlots('neeko')).toHaveLength(0);

    // 2. Clean chunked run -> processes 40 + 5 in 2 batches, skips tainted, updates slots
    const batchSizes: number[] = [];
    const seenPrompts: string[] = [];
    const batchReasoning: ReasoningModelProvider = {
      providerId: 'chunked-dream2',
      async generateStructured<TOutput>(
        req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        const msg = req.messages.at(-1)?.content ?? '';
        seenPrompts.push(msg);
        const matches = msg.match(/^- \[ep_clean_/gm) ?? [];
        batchSizes.push(matches.length);
        return {
          data: req.outputSchema.parse({
            diaryTitle: 'Neeko 夜间分层记忆整理',
            diaryHighlights: [`本批整理 ${matches.length} 条片段`],
            reflection: '稳步沉淀关系与约定。',
            noteUpdates: [
              {
                slug: 'writing-goals',
                title: '写作与成长目标',
                tags: ['writing', 'dreaming'],
                summary: '记录主人的长期写作约定',
                content: '- 约定：有空时提醒练习写作',
                provenanceEpisodeIds: ['ep_clean_1', 'ep_tainted_bad'],
              },
            ],
            slotUpdates: [
              {
                slotKey: 'relationship.open_loop',
                summaryText: '有空时提醒练习写作',
                epistemicKind: 'observation',
                confidence: 0.92,
                provenanceEpisodeIds: ['ep_clean_1', 'ep_tainted_bad'],
              },
            ],
          }),
        };
      },
      async generateWithTools(): Promise<ReasoningToolResponse> {
        return { text: '', toolCalls: [] };
      },
    };

    const result = await runChunkedDreamingV2({
      brainStore,
      memoryStore,
      reasoningProvider: batchReasoning,
      clock,
    });

    expect(result.executed).toBe(true);
    expect(result.batchesExecuted).toBe(2);
    expect(batchSizes).toEqual([40, 5]);
    expect(seenPrompts.join('\n')).not.toContain('POISON_UNTRUSTED_PAYLOAD');
    expect((await memoryStore.loadDreamingState()).lastDigestedEpisodeSeq).toBe(45);

    const slots = brainStore.listMentalStateSlots('neeko');
    expect(slots).toHaveLength(1);
    expect(slots[0]?.provenanceEpisodeIds).toContain('ep_clean_1');
    expect(slots[0]?.provenanceEpisodeIds).not.toContain('ep_tainted_bad');

    brainStore.close();
  });
});
