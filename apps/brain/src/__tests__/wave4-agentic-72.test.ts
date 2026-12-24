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
  type ReasoningToolRequest,
  type ReasoningToolResponse,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import {
  buildCanonicalApprovalKey,
  GovernedBrain,
  isPureGreetingWithoutToolIntent,
} from '../governed-brain.js';

describe('Wave 4.1 (#72): 0ms greeting Tool-Brain skip & single-turn approval deduplication', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-wave4-72-'));
  });

  afterEach(async () => {
    for (const brain of brainsToStop.splice(0)) {
      await brain.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  it('matches pure greetings/acks without false-positiving tool-intent messages', () => {
    for (const greet of ['早安', '早安！', '在吗', '晚安呀~', '你好 Neeko', '嗯嗯', '好的', 'hi', 'good morning']) {
      expect(isPureGreetingWithoutToolIntent(greet)).toBe(true);
    }
    for (const nonGreet of [
      '早安，帮我看下 PR #12',
      '好的，帮我发邮件给 Alice',
      '在吗，查一下上海天气',
      'ok check https://example.com',
    ]) {
      expect(isPureGreetingWithoutToolIntent(nonGreet)).toBe(false);
    }
  });

  it('skips Stage A Tool Brain on pure greetings while preserving MindReasoner + Stage B memory awareness', async () => {
    const clock = createFixedClock('2026-12-06T08:30:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-greet'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);

    const slot = brainStore.upsertMentalStateSlot({
      characterId: 'neeko',
      slotKey: 'relationship.open_loop',
      epistemicKind: 'observation',
      modeAffinity: 'companion',
      summaryText: '主人昨晚说今天要早起写完发布脚本',
      items: [
        {
          text: '早起写发布脚本',
          epistemicKind: 'observation',
          confidence: 0.9,
          resolved: false,
          episodeIds: [],
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: [],
      confidence: 0.9,
      updatedAt: clock.nowIso(),
    });

    let mindReasonerCalls = 0;
    let toolBrainCalls = 0;
    const capturedPersonaInputs: PersonaExpressionInput[] = [];

    const spyReasoning: ReasoningModelProvider = {
      providerId: 'spy-reasoning-72',
      async generateStructured<TOutput>() {
        mindReasonerCalls += 1;
        return {
          data: {
            thinking: '自然提起昨晚的约定，但别说教。',
            interactionMode: 'companion',
            selectedSlots: [{ id: slot.id, c: [0], discretion: 'explicit_mention' }],
            ftsHints: [],
          } as TOutput,
        };
      },
      async generateWithTools(): Promise<ReasoningToolResponse> {
        toolBrainCalls += 1;
        return { text: 'should not run on greeting', toolCalls: [] };
      },
    };

    const spyPersona: PersonaExpressionProvider = {
      providerId: 'spy-persona-72',
      async express(input: PersonaExpressionInput): Promise<PersonaExpressionOutput> {
        capturedPersonaInputs.push(input);
        return {
          utterance: '早呀！昨晚不是说今天要赶发布脚本嘛，睡够了没？',
          channel: 'im',
          priority: 'normal',
        };
      },
    };

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: spyReasoning,
      personaProvider: spyPersona,
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    brainsToStop.push(brain);

    await brain.enqueueEvent({
      id: 'evt_greet_1',
      source: 'user_im',
      idempotencyKey: 'greet:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '早安' },
    });
    await brain.flush();

    expect(toolBrainCalls).toBe(0);
    expect(mindReasonerCalls).toBe(1);
    expect(capturedPersonaInputs).toHaveLength(1);
    expect(capturedPersonaInputs[0]?.mindGuidance?.explicitMemories[0]?.slotKey).toBe(
      'relationship.open_loop',
    );

    // Greeting with explicit tool intent MUST still invoke Stage A Tool Brain
    await brain.enqueueEvent({
      id: 'evt_greet_tool',
      source: 'user_im',
      idempotencyKey: 'greet:tool',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '早安，帮我看下 PR #12' },
    });
    await brain.flush();

    expect(toolBrainCalls).toBe(1);
  });

  it('deduplicates identical approval proposals within a single turn regardless of key order', async () => {
    const keyA = buildCanonicalApprovalKey('github.merge_pr', {
      repo: 'cs1lion/Neeko',
      prNumber: 7,
    });
    const keyB = buildCanonicalApprovalKey('github.merge_pr', {
      prNumber: 7,
      repo: 'cs1lion/Neeko',
    });
    const keyC = buildCanonicalApprovalKey('github.merge_pr', {
      repo: 'cs1lion/Neeko',
      prNumber: 8,
    });
    expect(keyA).toBe(keyB);
    expect(keyA).not.toBe(keyC);

    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-dedup'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });

    const observedToolReplies: string[] = [];
    let step = 0;

    const repeatApprovalReasoning: ReasoningModelProvider = {
      providerId: 'repeat-approval-reasoning',
      async generateStructured<TOutput>() {
        return { data: {} as TOutput };
      },
      async generateWithTools(req: ReasoningToolRequest): Promise<ReasoningToolResponse> {
        for (const msg of req.messages) {
          if (msg.role === 'tool' && !observedToolReplies.includes(msg.content)) {
            observedToolReplies.push(msg.content);
          }
        }
        step += 1;
        if (step === 1) {
          return {
            text: 'First merge proposal.',
            toolCalls: [
              {
                id: 'tc_1',
                name: 'github.merge_pr',
                arguments: { repo: 'cs1lion/Neeko', prNumber: 7 },
              },
              {
                id: 'tc_2',
                name: 'github.merge_pr',
                arguments: { prNumber: 7, repo: 'cs1lion/Neeko' },
              },
            ],
          };
        }
        if (step === 2) {
          return {
            text: 'Retrying same approval on next loop turn.',
            toolCalls: [
              {
                id: 'tc_3',
                name: 'github.merge_pr',
                arguments: { repo: 'cs1lion/Neeko', prNumber: 7 },
              },
              {
                id: 'tc_4',
                name: 'github.merge_pr',
                arguments: { repo: 'cs1lion/Neeko', prNumber: 8 },
              },
            ],
          };
        }
        return { text: 'Done proposing.', toolCalls: [] };
      },
    };

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      reasoningProvider: repeatApprovalReasoning,
    });
    await brain.start();
    brainsToStop.push(brain);

    const approvalDeltas: string[] = [];
    brain.onDelta((batch) => {
      for (const delta of batch) {
        if (delta.kind === 'approval.updated') {
          approvalDeltas.push(delta.approval.id);
        }
      }
    });

    await brain.enqueueEvent({
      id: 'evt_dedup_1',
      source: 'user_im',
      idempotencyKey: 'dedup:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '合并 PR #7 和 PR #8' },
    });
    await brain.flush();

    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(2);
    expect(approvalDeltas).toHaveLength(2);
    expect(
      observedToolReplies.some((raw) => {
        const parsed = JSON.parse(raw) as { deduplicated?: boolean };
        return parsed.deduplicated === true;
      }),
    ).toBe(true);
  });
});
