import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { createFixedClock, type BrainDeltaEvent } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  GovernedBrain,
  PROACTIVE_MESSAGE_ACTION_NAME,
  SqliteBrainStore,
} from '../index.js';

describe('self-awareness proactive candidate DeferredApproval gate', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-proactive-approval-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  function buildBrain(iso: string) {
    const clock = createFixedClock(iso);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'proactive-gate',
      timezone: 'Asia/Shanghai',
    });
    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((evts) => {
      deltas.push(...evts);
    });
    return { brain, brainStore, clock, deltas };
  }

  const proactiveOutboxMessages = (deltas: BrainDeltaEvent[]) =>
    deltas.filter(
      (d): d is Extract<BrainDeltaEvent, { kind: 'outbox.message' }> =>
        d.kind === 'outbox.message' && d.message.metadata?.proactive === true,
    );

  it('holds an admitted candidate behind a pending approval and sends nothing externally before approval', async () => {
    // 2026-11-22 06:00Z = 14:00 Asia/Shanghai (awake, gate allowed)
    const { brain, brainStore, deltas } = buildBrain('2026-11-22T06:00:00.000Z');
    await brain.start();

    const result = await brain.recordProactiveCandidate({
      id: 'idea_pending_1',
      origin: 'curiosity',
      text: '想问问主人阁楼新抽屉要不要先截个图看看',
      provenanceEpisodeIds: ['ep_1'],
    });

    // A committed candidate sits inside its own cooldown, so the post-commit
    // gate status reports `allowed: false`; admission is reflected by the idea
    // being recorded and a pending approval card existing.
    expect(result.approval).not.toBeNull();
    expect(result.quotaConsumed).toBe(true);

    const pending = brainStore.listProactiveApprovals();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.actionType).toBe(PROACTIVE_MESSAGE_ACTION_NAME);
    expect(pending[0]?.status).toBe('pending');
    expect(pending[0]?.summary).toBe('想问问主人阁楼新抽屉要不要先截个图看看');
    expect(pending[0]?.actionInvocation.arguments).toMatchObject({
      ideaId: 'idea_pending_1',
      provenanceEpisodeIds: ['ep_1'],
    });

    const view = await brain.getSelfAwarenessView();
    expect(view.proactiveApprovals).toHaveLength(1);
    expect(view.proactiveApprovals[0]?.status).toBe('pending');
    expect(view.proactiveApprovals[0]?.provenanceEpisodeIds).toEqual(['ep_1']);

    // Nothing external was released before the owner approved.
    expect(proactiveOutboxMessages(deltas)).toHaveLength(0);

    await brain.stop();
  });

  it('does not release the frozen message when the owner rejects the approval', async () => {
    const { brain, brainStore, clock, deltas } = buildBrain('2026-11-22T06:00:00.000Z');
    await brain.start();

    const result = await brain.recordProactiveCandidate({
      id: 'idea_reject_1',
      origin: 'reflection',
      text: '提醒主人今天该整理 Charakuru 素材了',
      provenanceEpisodeIds: ['ep_2'],
    });
    const approvalId = result.approval?.id;
    expect(approvalId).toBeDefined();

    deltas.length = 0;
    await brain.enqueueEvent({
      id: 'evt_reject_proactive',
      source: 'approval_decision',
      idempotencyKey: 'proactive:reject:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId, decision: 'rejected' },
    });
    await brain.flush();

    expect(brainStore.getApproval(approvalId!)?.status).toBe('rejected');
    expect(proactiveOutboxMessages(deltas)).toHaveLength(0);

    await brain.stop();
  });

  it('releases the frozen message-class nudge into the outbox only after approval', async () => {
    const { brain, brainStore, clock, deltas } = buildBrain('2026-11-22T06:00:00.000Z');
    await brain.start();

    const result = await brain.recordProactiveCandidate({
      id: 'idea_approve_1',
      origin: 'curiosity',
      text: '想请主人看看今天新做的表情组合',
      provenanceEpisodeIds: ['ep_3', 'ep_4'],
      topicKey: 'proactive:idea_approve_1',
    });
    const approvalId = result.approval?.id;
    expect(approvalId).toBeDefined();

    deltas.length = 0;
    await brain.enqueueEvent({
      id: 'evt_approve_proactive',
      source: 'approval_decision',
      idempotencyKey: 'proactive:approve:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId, decision: 'approved' },
    });
    await brain.flush();

    expect(brainStore.getApproval(approvalId!)?.status).toBe('executed');

    const released = proactiveOutboxMessages(deltas);
    expect(released).toHaveLength(1);
    expect(released[0]?.message.content).toBe('想请主人看看今天新做的表情组合');
    expect(released[0]?.message.metadata).toMatchObject({
      proactive: true,
      provenanceEpisodeIds: ['ep_3', 'ep_4'],
      approvalId,
    });

    await brain.stop();
  });

  it('writes nothing and creates no approval card when the engine gate denies the candidate', async () => {
    // 2026-11-21 19:30Z = 03:30 Asia/Shanghai (quiet hours 00:00–07:00)
    const { brain, brainStore } = buildBrain('2026-11-21T19:30:00.000Z');
    await brain.start();

    const result = await brain.recordProactiveCandidate({
      id: 'idea_quiet_1',
      origin: 'curiosity',
      text: '静默时段不该打扰主人',
    });

    expect(result.gate.allowed).toBe(false);
    expect(result.approval).toBeNull();
    expect(result.quotaConsumed).toBe(false);
    expect(brainStore.listProactiveApprovals()).toHaveLength(0);

    await brain.stop();
  });

  it('reuses the prior approval card for a duplicate idea id without consuming a second quota', async () => {
    const { brain, brainStore } = buildBrain('2026-11-22T06:00:00.000Z');
    await brain.start();

    const first = await brain.recordProactiveCandidate({
      id: 'idea_dup_1',
      origin: 'curiosity',
      text: '同一个念头再提一次',
    });
    expect(first.approval).not.toBeNull();

    const second = await brain.recordProactiveCandidate({
      id: 'idea_dup_1',
      origin: 'curiosity',
      text: '同一个念头再提一次',
    });

    expect(second.approval?.id).toBe(first.approval?.id);
    expect(second.quotaConsumed).toBe(false);
    expect(brainStore.listProactiveApprovals()).toHaveLength(1);

    await brain.stop();
  });
});
