import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust, type LlmAdapter } from '@neeko/memory';
import {
  createFixedClock,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import {
  NeekoMemoryAdapter,
  createBrainMemoryAdapter,
  createBrainMemoryEngine,
} from '../memory-adapter.js';

describe('M3 brain thin memory-adapter bridge', () => {
  const tmpDirs: string[] = [];
  const stores: SqliteBrainStore[] = [];

  afterEach(async () => {
    for (const store of stores.splice(0)) {
      try {
        store.close();
      } catch {
        // ignore
      }
    }
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('runs the 6-method engine over BrainStore with Neeko lexicon, W02 live delta, working self bias & memory.updated', async () => {
    const clock = createFixedClock('2026-12-18T20:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    acquireTestLease(brainStore);
    stores.push(brainStore);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-adapter-'));
    tmpDirs.push(tmpDir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();

    const events: string[] = [];
    const adapter = new NeekoMemoryAdapter({
      brainStore,
      memoryStore,
      clock,
      traceSink: { onMemoryUpdated: (e) => events.push(e.kind) },
    });
    expect(createBrainMemoryEngine({ brainStore, clock })).toBeDefined();
    expect(createBrainMemoryAdapter({ brainStore, clock }).engine).toBeDefined();

    brainStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '喜欢冰美式',
      items: [
        {
          text: '喜欢冰美式',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: [],
          updatedAt: clock.nowIso(),
        },
      ],
      triggerCues: ['冰美式'],
    });

    const ep = adapter.engine.ingestEpisode({
      id: 'ep_adapter_barley',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '戒咖啡改喝热大麦茶了',
      content: '最近胃不舒服，戒咖啡改喝热大麦茶了',
      origin: 'owner_trusted',
      createdAt: clock.nowIso(),
    });
    expect(ep.id).toBe('ep_adapter_barley');

    const delta = adapter.engine.applyLiveDelta({
      userText: '最近胃不舒服，戒咖啡改喝热大麦茶了',
      episodeId: ep.id,
      turnIndex: 1,
    });
    expect(delta.preferenceUpdated).toBe(true);
    expect(events).toContain('memory.updated');
    const slot = brainStore
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.preference_life')!;
    expect(slot.items.some((i) => i.text.includes('冰美式') && i.superseded === true)).toBe(true);
    expect(slot.items.some((i) => i.text.includes('大麦茶') && i.superseded !== true)).toBe(true);
    expect(slot.triggerCues).toContain('喝点什么');

    const recall = await adapter.engine.recall({
      userText: '好困啊，帮我想点提神的喝点什么',
      strategy: 'fast_only',
    });
    expect(recall.guidance?.explicitMemories.some((m) => m.slotKey === 'user.preference_life')).toBe(
      true,
    );

    const bundle = adapter.engine.compileWorkingSelf({});
    expect(bundle.somaticBias.voiceSoftnessBias).toBeGreaterThanOrEqual(-1);
    expect(bundle.somaticBias.voiceSoftnessBias).toBeLessThanOrEqual(1);
    expect(bundle.prefixSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('uses BrainStore upsert to apply real evidenceSessionCount promotion (no MAX deadlock)', async () => {
    const clock = createFixedClock('2026-12-06T04:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    acquireTestLease(brainStore);
    stores.push(brainStore);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-adapter-dream-'));
    tmpDirs.push(tmpDir);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();

    brainStore.appendEpisode({
      id: 'ep_b1',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '压力大时想安静',
      content: '压力大时只想有人安静陪着。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-05T10:00:00.000Z',
    });
    const makeLlm = (epId: string): LlmAdapter => ({
      providerId: 'mock-adapter-dream',
      async generateStructured<TOutput>(
        req: ReasoningStructuredRequest<TOutput>,
      ): Promise<ReasoningStructuredResponse<TOutput>> {
        return {
          data: req.outputSchema.parse({
            diaryTitle: '夜间',
            diaryHighlights: ['记录'],
            reflection: '观察',
            noteUpdates: [],
            slotUpdates: [
              {
                slotKey: 'user.support_pattern',
                summaryText: '压力大时只想安静陪伴',
                items: [
                  {
                    text: '压力大时只想安静陪伴',
                    epistemicKind: 'observation',
                    confidence: 0.9,
                    episodeIds: [epId],
                  },
                ],
                epistemicKind: 'observation',
                confidence: 0.9,
                triggerCues: ['压力大', '安静'],
                provenanceEpisodeIds: [epId],
              },
            ],
          }),
        };
      },
    });

    const engine1 = createBrainMemoryEngine({
      brainStore,
      memoryStore,
      clock,
      llmAdapter: makeLlm('ep_b1'),
    });
    await engine1.consolidate({ diaryDate: '2026-12-06' });
    const firstSlot = brainStore
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.support_pattern')!;
    expect(firstSlot.epistemicKind).toBe('hypothesis');
    expect(firstSlot.evidenceSessionCount).toBe(1);

    // Direct explicit count overwrite is honored (MAX deadlock fixed).
    const lowered = brainStore.upsertMentalStateSlot({
      slotKey: 'user.support_pattern',
      summaryText: firstSlot.summaryText,
      items: firstSlot.items,
      epistemicKind: firstSlot.epistemicKind,
      confidence: firstSlot.confidence,
      evidenceSessionCount: 1,
      updatedAt: clock.nowIso(),
    });
    expect(lowered.evidenceSessionCount).toBe(1);

    clock.setNow('2026-12-07T04:00:00.000Z');
    brainStore.appendEpisode({
      id: 'ep_b2',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '又一次压力大想安静',
      content: '压力大时真的只想安静陪伴。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-07T03:00:00.000Z',
    });
    const engine2 = createBrainMemoryEngine({
      brainStore,
      memoryStore,
      clock,
      llmAdapter: makeLlm('ep_b2'),
    });
    await engine2.consolidate({ diaryDate: '2026-12-07' });
    const promoted = brainStore
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'user.support_pattern')!;
    expect(promoted.evidenceSessionCount).toBe(2);
    expect(promoted.epistemicKind).toBe('observation');
  });
});
