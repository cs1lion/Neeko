import { acquireTestLease, TEST_LEASE_TTL_MS } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  createIdleAmbientState,
  type ActionPlugin,
  type PersonaExpressionProvider,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';

describe('Slice 1 Cognitive Closure (AV-1/2 canonical foley, todos->open_loop, getVoiceContext)', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-slice1-brain-'));
  });

  afterEach(async () => {
    for (const b of brainsToStop.splice(0)) {
      await b.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  it('syncs voice_call_summary todos into relationship.open_loop MindMem slot and refreshes somaticPriming', async () => {
    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);
    brainStore.setAmbientState({
      ...createIdleAmbientState(clock.nowIso()),
      monitorMode: 'approval_pending',
      label: '待审批动作',
    });

    const registry: ActionPlugin = {
      pluginId: 'test-15-actions',
      name: 'Test 15 Actions',
      description: 'Tests >12 tools summary without truncation',
      actions: Array.from({ length: 15 }, (_, idx) => ({
        name: `custom.action_${idx + 1}`,
        description: `Action ${idx + 1}`,
        inputSchema: { type: 'object' },
        requiresApproval: false,
      })),
      execute: async () => ({
        success: true,
        fact: {
          factId: 'fact_1',
          source: 'system',
          category: 'custom',
          summary: 'done',
          severity: 'info',
          details: {},
          untrusted: false,
          injectionSuspected: false,
          timestamp: clock.nowIso(),
        },
      }),
    };

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      actionRegistry: registry,
      clock,
    });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    brainsToStop.push(brain);

    await brain.enqueueEvent({
      id: 'evt_voice_summary_todos',
      source: 'voice_call_summary',
      idempotencyKey: 'voice_summary:call_openloop_1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: {
        callSessionId: 'call_openloop_1',
        startedAt: '2026-12-06T11:55:00.000Z',
        endedAt: '2026-12-06T12:00:00.000Z',
        endReason: 'user_hangup',
        durationSec: 300,
        validTurnCount: 4,
        transcriptHighlights: ['主人: 明天上午记得提醒我提交周报'],
        summaryText: '聊了周报准备情况，主人希望明天提醒提交周报。',
        todos: [{ label: '提醒主人提交周报', fireAtIso: '2026-12-07T01:00:00.000Z' }],
        visionObserved: false,
      },
    });
    await brain.flush();

    const openLoopSlot = brainStore
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'relationship.open_loop');
    expect(openLoopSlot).toBeDefined();
    expect(openLoopSlot!.items.some((item) => item.text === '提醒主人提交周报' && !item.resolved)).toBe(true);
    expect(openLoopSlot!.provenanceEpisodeIds).toContain('ep_voice_call_openloop_1');

    const voiceCtx = await brain.getVoiceContext();
    expect(voiceCtx.availableToolsSummary).toContain('custom.action_15');
    expect(voiceCtx.ambientState?.monitorMode).toBe('approval_pending');
    expect(voiceCtx.somaticPriming?.foleyCueHint).toBe('sigh_warm');
    expect(voiceCtx.anticipatoryCards?.some((c) => c.evidenceSummary.includes('提交周报'))).toBe(true);
  });

  it('never drops direct user_im replies into silent_log even if persona chooses silent_log', async () => {
    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-im'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();

    const silentPersona: PersonaExpressionProvider = {
      providerId: 'test-silent-persona',
      express: async () => ({
        utterance: '今天上海多云，21度左右，出门带件薄外套就好。',
        channel: 'silent_log',
        priority: 'normal',
        suggestedMoment: null,
      }),
    };

    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      personaProvider: silentPersona,
      clock,
    });
    await brain.start();
    brainsToStop.push(brain);

    const emitted: Array<{ kind: string; channel?: string }> = [];
    brain.onDelta((events) => {
      for (const ev of events) {
        if (ev.kind === 'outbox.message') {
          emitted.push({ kind: ev.kind, channel: ev.message.channel });
        }
      }
    });

    await brain.enqueueEvent({
      id: 'evt_im_no_silent_log',
      source: 'user_im',
      idempotencyKey: 'im:no_silent_log',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '今天上海天气如何？', channelId: 'im' },
    });
    await brain.flush();

    expect(emitted).toEqual([{ kind: 'outbox.message', channel: 'im' }]);
  });
});
