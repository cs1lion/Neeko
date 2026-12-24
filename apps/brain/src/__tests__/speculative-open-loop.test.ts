import fs from 'node:fs/promises';
import { acquireTestLease, TEST_LEASE_TTL_MS } from './test-lease.js';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust, scheduleOpenLoopFollowUp } from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';

describe('Wave 2.4 (#75): Speculative Working Self & Open-Loop Autonomy', () => {
  let tmpDir: string;
  const brainsToStop: GovernedBrain[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-wave2-75-'));
  });

  afterEach(async () => {
    for (const b of brainsToStop.splice(0)) {
      await b.stop();
    }
    await removeTreeRobust(tmpDir);
  });

  it('compiles 3-5 anticipatoryCards + somaticPriming in getVoiceContext within <=450 tokens', async () => {
    const clock = createFixedClock('2026-12-06T12:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-spec'), clock });
    await memoryStore.init();
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);

    const epWrite = brainStore.appendEpisode({
      id: 'ep_spec_write',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '约定有空提醒练习写作',
      content: '主人说忙完记得提醒练习写作十分钟',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-05T12:00:00.000Z',
    });

    brainStore.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '有空提醒练习写作十分钟',
      items: [
        {
          text: '练习写作十分钟',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: [epWrite.id],
          resolved: false,
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: [epWrite.id],
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'user.goal',
      summaryText: '年底完成 Wave 2 仿生记忆系统上线',
      provenanceEpisodeIds: [epWrite.id],
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'relationship.emotional_residue',
      summaryText: '昨晚一起聊完之后氛围很轻松温暖',
      provenanceEpisodeIds: [epWrite.id],
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'user.somatic_trace',
      summaryText: '习惯在夜间开台灯敲代码',
      provenanceEpisodeIds: [epWrite.id],
    });

    const brain = new GovernedBrain({ brainStore, memoryStore, clock, leaseTtlMs: TEST_LEASE_TTL_MS });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    brainsToStop.push(brain);

    const ctx = await brain.getVoiceContext();
    expect(ctx.anticipatoryCards?.length).toBeGreaterThanOrEqual(3);
    expect(ctx.anticipatoryCards?.length).toBeLessThanOrEqual(5);
    expect(ctx.voiceMemoryTokensEst).toBeLessThanOrEqual(450);

    const openLoopCard = ctx.anticipatoryCards?.find((c) => c.slotKey === 'relationship.open_loop');
    expect(openLoopCard).toBeDefined();
    expect(openLoopCard?.situationCues).toContain('好累');
    expect(openLoopCard?.situationCues).toContain('改天');
    expect(ctx.somaticPriming?.topOpenLoop).toContain('练习写作');
    expect(ctx.somaticPriming?.emotionalResidue).toContain('温暖');
  });

  it('defers open_loop_followup during 00:00-07:00 CST quiet hours and fires during daytime via single-box patrol', async () => {
    // 2026-12-05T18:00:00.000Z = 2026-12-06 02:00 CST (quiet hours!)
    const clock = createFixedClock('2026-12-05T18:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-quiet'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    const brain = new GovernedBrain({
      leaseTtlMs: TEST_LEASE_TTL_MS,
      brainStore,
      memoryStore,
      clock,
      timezone: 'Asia/Shanghai',
    });
    await brain.start();
    brainsToStop.push(brain);

    scheduleOpenLoopFollowUp(brainStore, {
      openLoopId: 'ol_quiet_1',
      label: '提醒练习写作',
      fireAtIso: '2026-12-05T17:55:00.000Z',
      createdAtIso: clock.nowIso(),
    });

    await brain.enqueueEvent({
      id: 'evt_patrol_quiet',
      source: 'timer',
      idempotencyKey: 'patrol:quiet:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { kind: 'gateway_patrol', scopes: [] },
    });
    await brain.flush();

    // Must NOT emit IM outbox during 02:00 CST; must schedule deferred 07:05 CST timer
    const snapQuiet = await brain.getSnapshot();
    expect(snapQuiet.recentOutbox.filter((m) => m.channel === 'im')).toHaveLength(0);
    const deferredTimer = brainStore
      .listTimers()
      .find((t) => t.id === 'timer_openloop_ol_quiet_1_deferred');
    expect(deferredTimer?.status).toBe('pending');
    expect(deferredTimer?.kind).toBe('follow_up');
    if (deferredTimer?.kind === 'follow_up') {
      expect(deferredTimer.fireAt).toBe('2026-12-05T23:05:00.000Z'); // 07:05 CST!
    }

    // Advance past 07:05 CST -> next patrol fires the deferred open-loop follow-up to IM
    clock.setNow('2026-12-05T23:10:00.000Z'); // 07:10 CST
    await brain.enqueueEvent({
      id: 'evt_patrol_morning',
      source: 'timer',
      idempotencyKey: 'patrol:morning:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { kind: 'gateway_patrol', scopes: [] },
    });
    await brain.flush();

    const snapMorning = await brain.getSnapshot();
    expect(snapMorning.recentOutbox.some((m) => m.channel === 'im' && m.content.includes('提醒练习写作'))).toBe(
      true,
    );
  });

  it('auto-cancels pending open_loop_followup timers when resolved in IM or voice call summary', async () => {
    const clock = createFixedClock('2026-12-06T06:00:00.000Z'); // 14:00 CST
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-cancel'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    const brain = new GovernedBrain({ brainStore, memoryStore, clock, leaseTtlMs: TEST_LEASE_TTL_MS });
    await brain.start();
    brainsToStop.push(brain);

    brainStore.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '写作练习待跟进',
      items: [
        {
          text: '练习写作十分钟',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: ['ep_1'],
          resolved: false,
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: ['ep_1'],
    });

    scheduleOpenLoopFollowUp(brainStore, {
      openLoopId: 'ol_write_1',
      label: '提醒练习写作',
      fireAtIso: '2026-12-06T08:00:00.000Z',
      createdAtIso: clock.nowIso(),
    });
    scheduleOpenLoopFollowUp(brainStore, {
      openLoopId: 'ol_pr_2',
      label: '记得复盘 PR #42',
      fireAtIso: '2026-12-06T09:00:00.000Z',
      createdAtIso: clock.nowIso(),
    });

    // Resolve writing via IM
    await brain.enqueueEvent({
      id: 'evt_im_done',
      source: 'user_im',
      idempotencyKey: 'im:done:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { text: '今天已经写完练习写作啦，不用提醒了' },
    });
    await brain.flush();

    expect(brainStore.getTimer('timer_openloop_ol_write_1')?.status).toBe('cancelled');
    expect(brainStore.getTimer('timer_openloop_ol_pr_2')?.status).toBe('pending');
    const updatedSlot = brainStore
      .listMentalStateSlots('neeko')
      .find((s) => s.slotKey === 'relationship.open_loop');
    expect(updatedSlot?.items[0]?.resolved).toBe(true);

    // Resolve PR #42 via voice_call_summary
    await brain.enqueueEvent({
      id: 'evt_voice_done',
      source: 'voice_call_summary',
      idempotencyKey: 'voice:done:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: {
        callSessionId: 'call_resolve_1',
        startedAt: '2026-12-06T06:05:00.000Z',
        endedAt: '2026-12-06T06:08:00.000Z',
        endReason: 'user_hangup',
        durationSec: 180,
        validTurnCount: 2,
        transcriptHighlights: ['主人: PR #42 我刚才已经搞定了'],
        summaryText: '主人说 PR #42 已经搞定了',
        todos: [],
      },
    });
    await brain.flush();

    expect(brainStore.getTimer('timer_openloop_ol_pr_2')?.status).toBe('cancelled');
  });
});
