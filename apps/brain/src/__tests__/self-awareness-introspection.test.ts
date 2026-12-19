import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  type IntrospectionReply,
  type ReasoningModelProvider,
  type ReasoningStructuredRequest,
  type ReasoningStructuredResponse,
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';

class SpyReasoningProvider implements ReasoningModelProvider {
  public readonly providerId = 'spy-self-reasoning';
  public structuredCalls = 0;
  public toolCalls = 0;

  constructor(
    private readonly structured:
      | IntrospectionReply
      | (() => IntrospectionReply),
  ) {}

  public async generateStructured<TOutput>(
    _request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    this.structuredCalls += 1;
    const data = typeof this.structured === 'function' ? this.structured() : this.structured;
    return { data: data as TOutput };
  }

  public async generateWithTools(
    _request: ReasoningToolRequest,
  ): Promise<ReasoningToolResponse> {
    this.toolCalls += 1;
    return { text: '', toolCalls: [] };
  }
}

describe('M3 self-awareness introspection: grounded LLM with deterministic fallback', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-self-introspect-'));
  });

  afterEach(async () => {
    for (const brain of brainsToStop.splice(0)) {
      await brain.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  async function makeHarness(options: { reasoningProvider?: ReasoningModelProvider }) {
    const clock = createFixedClock('2026-12-19T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();

    brainStore.appendEpisode({
      id: 'ep_trusted',
      modality: 'dialogue',
      source: 'owner_im',
      role: 'user',
      channel: 'feishu',
      summary: '主人说喜欢喝热大麦茶',
      content: '主人说最近不爱冰美式，改成热大麦茶。',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: clock.nowIso(),
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '主人偏好热饮',
      epistemicKind: 'observation',
      confidence: 0.85,
      provenanceEpisodeIds: ['ep_trusted'],
      updatedAt: clock.nowIso(),
      items: [
        {
          text: '喜欢喝热大麦茶',
          epistemicKind: 'observation',
          confidence: 0.85,
          episodeIds: ['ep_trusted'],
          updatedAt: clock.nowIso(),
        },
      ],
    });

    const deltas: import('@neeko/protocol').BrainDeltaEvent[] = [];
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: options.reasoningProvider,
    });
    brain.onDelta((batch) => {
      deltas.push(...batch);
    });
    await brain.start();
    brainsToStop.push(brain);

    return { brain, brainStore, deltas, clock };
  }

  it('uses the grounded LLM completion when every citation is in the compiled context', async () => {
    const provider = new SpyReasoningProvider({
      reply: '我喜欢喝热大麦茶，喝着暖乎乎的。',
      citedEpisodeIds: ['ep_trusted'],
      lowConfidence: false,
      matchedTopic: 'preference',
    });
    const { brain, deltas, clock } = await makeHarness({ reasoningProvider: provider });

    await brain.enqueueEvent({
      id: 'evt_self_1',
      source: 'user_im',
      idempotencyKey: 'self:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '你喜欢什么？' },
    });
    await brain.flush();

    expect(provider.structuredCalls).toBe(1);
    // Self-state route bypasses the tool-brain search loop.
    expect(provider.toolCalls).toBe(0);

    const outbox = deltas.filter((delta) => delta.kind === 'outbox.message');
    expect(outbox).toHaveLength(1);
    const message = outbox[0];
    if (message?.kind === 'outbox.message') {
      expect(message.message.content).toBe('我喜欢喝热大麦茶，喝着暖乎乎的。');
    }
  });

  it('falls back to the deterministic reply when the LLM cites an unknown episode', async () => {
    const provider = new SpyReasoningProvider({
      reply: '我记得 ep_ghost 里说过我喜欢可乐。',
      citedEpisodeIds: ['ep_ghost'],
      lowConfidence: false,
    });
    const { brain, deltas, clock } = await makeHarness({ reasoningProvider: provider });

    await brain.enqueueEvent({
      id: 'evt_self_2',
      source: 'user_im',
      idempotencyKey: 'self:2',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '你喜欢什么？' },
    });
    await brain.flush();

    expect(provider.structuredCalls).toBe(1);
    expect(provider.toolCalls).toBe(0);

    const outbox = deltas.filter((delta) => delta.kind === 'outbox.message');
    const message = outbox[0];
    if (message?.kind === 'outbox.message') {
      // Hallucinated citation rejected; deterministic fallback keeps the grounded fact.
      expect(message.message.content).not.toContain('ep_ghost');
      expect(message.message.content).not.toContain('可乐');
      expect(message.message.content).toContain('热大麦茶');
    }
  });

  it('keeps the deterministic stub path offline without a structured LLM call', async () => {
    const { brain } = await makeHarness({});

    const reply = await brain.answerSelfStateQuestion('你喜欢什么？');
    expect(reply.reply).toContain('热大麦茶');
    expect(reply.citedEpisodeIds).toEqual(['ep_trusted']);
  });
});
