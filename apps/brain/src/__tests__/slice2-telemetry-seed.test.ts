import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  MENTAL_SLOT_CATALOG,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
} from '@neeko/protocol';
import { initTelemetry, SPAN_NAMES } from '@neeko/telemetry';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { runChunkedDreamingV2 } from '../dreaming-v2.js';
import { resolveRepoDataDir } from '../env-file.js';
import { runImMindReasoner } from '../mind-reasoner.js';
import { seedDefaultMindMemSlotsIfEmpty } from '../mindmem-seed.js';

describe('Slice 2 Telemetry Spans & MindMem Seed / DB Unification', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-slice2-brain-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('unifies relative NEEKO_DATA_DIR from monorepo root and idempotently seeds 21 MindMem v2 slots', () => {
    expect(resolveRepoDataDir('./data/neeko', 'D:/Neeko-project')).toBe(
      path.resolve('D:/Neeko-project', 'data/neeko'),
    );
    expect(resolveRepoDataDir(undefined, 'D:/Neeko-project')).toBe(
      path.join('D:/Neeko-project', 'data'),
    );

    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    acquireTestLease(brainStore);

    const first = seedDefaultMindMemSlotsIfEmpty(brainStore, clock);
    expect(first.seeded).toBe(true);
    expect(first.slotCount).toBe(MENTAL_SLOT_CATALOG.length);
    expect(brainStore.listMentalStateSlots('neeko')).toHaveLength(21);

    const second = seedDefaultMindMemSlotsIfEmpty(brainStore, clock);
    expect(second.seeded).toBe(false);
    expect(second.slotCount).toBe(21);
  });

  it('emits neeko.memory.retrieve, neeko.memory.consolidate, and enriched mind_reasoner/dreaming gen_ai.chat spans', async () => {
    const traceDir = path.join(tmpDir, 'traces');
    const telemetry = initTelemetry({
      serviceName: 'neeko-brain',
      traceDir,
      registerGlobal: false,
    });
    const clock = createFixedClock('2026-12-06T14:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    acquireTestLease(brainStore);
    seedDefaultMindMemSlotsIfEmpty(brainStore, clock);

    brainStore.appendEpisode({
      id: 'ep_slice2_1',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '最近有点累，晚点再看代码',
      content: '主人说最近写代码有点累，改天再推进。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-06T13:55:00.000Z',
    });

    const mockProvider: ReasoningModelProvider = {
      providerId: 'mock-openai',
      generateWithTools: async () => ({ text: 'ok', toolCalls: [] }),
      generateStructured: async <T>(req: ReasoningStructuredRequest<T>) => {
        const isDream = req.systemPrompt.includes('Wiki-hygiene');
        const data = isDream
          ? {
              diaryTitle: '2026-12-06 阁楼笔记',
              diaryHighlights: ['主人今天写码有点累'],
              reflection: '提醒主人早点休息。',
              moodDelta: { valence: 0.02, arousal: -0.02, affection: 0.03 },
              noteUpdates: [],
              slotUpdates: [],
            }
          : {
              thinking: '温柔关心主人但提醒之前约定。',
              interactionMode: 'companion',
              selectedSlots: [
                {
                  id: brainStore.listMentalStateSlots('neeko').find((s) => s.slotKey === 'relationship.open_loop')!.id,
                  discretion: 'explicit_mention',
                  c: [0],
                },
              ],
              ftsHints: ['有点累'],
            };
        return {
          data: data as T,
          usage: {
            inputTokens: 120,
            outputTokens: 45,
            cachedInputTokens: 64,
          },
        };
      },
    };

    const guidance = await runImMindReasoner({
      brainStore,
      reasoningProvider: mockProvider,
      userText: '好累，改天再看吧',
      recentTurns: [],
      strategy: 'llm_preferred',
      tracer: telemetry.tracer,
    });
    expect(guidance?.explicitMemories.length).toBeGreaterThan(0);

    const dreamRes = await runChunkedDreamingV2({
      brainStore,
      memoryStore,
      reasoningProvider: mockProvider,
      clock,
      tracer: telemetry.tracer,
    });
    expect(dreamRes.executed).toBe(true);

    await telemetry.forceFlush();
    await telemetry.shutdown();

    const files = await fs.readdir(traceDir);
    const jsonlPath = path.join(traceDir, files.find((f) => f.endsWith('.jsonl'))!);
    const lines = (await fs.readFile(jsonlPath, 'utf8'))
      .trim()
      .split(/\r?\n/)
      .map((l) => JSON.parse(l) as { name: string; attributes: Record<string, unknown> });

    expect(lines.some((r) => r.name === SPAN_NAMES.MEMORY_RETRIEVE)).toBe(true);
    expect(lines.some((r) => r.name === SPAN_NAMES.MEMORY_CONSOLIDATE)).toBe(true);
    const memoryRetrieve = lines.find((r) => r.name === SPAN_NAMES.MEMORY_RETRIEVE);
    expect(memoryRetrieve?.attributes['neeko.memory.fast_confidence']).toBeTypeOf('number');
    expect(memoryRetrieve?.attributes['neeko.memory.escalated']).toBe(true);

    const mindChat = lines.find(
      (r) => r.name === SPAN_NAMES.GEN_AI_CHAT && r.attributes['neeko.brain.stage'] === 'mind_reasoner',
    );
    expect(mindChat?.attributes['gen_ai.usage.input_tokens']).toBe(120);
    expect(mindChat?.attributes['gen_ai.usage.output_tokens']).toBe(45);
    expect(mindChat?.attributes['gen_ai.usage.cache_read_input_tokens']).toBe(64);

    const dreamChat = lines.find(
      (r) => r.name === SPAN_NAMES.GEN_AI_CHAT && r.attributes['neeko.brain.stage'] === 'dreaming',
    );
    expect(dreamChat?.attributes['gen_ai.usage.cache_read_input_tokens']).toBe(64);
  });
});
