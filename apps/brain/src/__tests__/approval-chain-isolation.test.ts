import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { createFixedClock } from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { acquireTestLease } from './test-lease.js';

const SELF_EVO_ACTION = 'self_evo.start_dev_run';

describe('T2 · deferred_approvals isolation for self_evo.start_dev_run', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t02-isolation-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  function seedSelfEvoApproval(store: SqliteBrainStore, nowIso: string): void {
    store.createApproval({
      id: 'appr_self_evo_test_1',
      actionType: SELF_EVO_ACTION,
      target: 'evo_run_1',
      summary: 'Approve L3 self-evo run',
      riskLevel: 'high',
      status: 'pending',
      actionInvocation: {
        actionName: SELF_EVO_ACTION,
        arguments: {
          runId: 'evo_run_1',
          tier: 'L3',
          targetPaths: ['packages/protocol/src/agent-session.ts'],
          summary: 'Change schema',
        },
      },
      payload: {
        kind: 'self_evo_l3',
        runId: 'evo_run_1',
        tier: 'L3',
        argsSha256: 'a'.repeat(64),
      },
      taskProgressId: null,
      sourceEventId: null,
      requestedAt: nowIso,
    });
  }

  it('hides self_evo.start_dev_run from generic pending approvals while keeping it directly readable', async () => {
    const clock = createFixedClock('2026-12-24T10:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);
    store.createApproval({
      id: 'appr_normal_email',
      actionType: 'email.send',
      target: 'owner@example.com',
      summary: 'Normal email',
      riskLevel: 'medium',
      status: 'pending',
      actionInvocation: { actionName: 'email.send', arguments: { to: 'owner@example.com' } },
      taskProgressId: null,
      sourceEventId: null,
      requestedAt: clock.nowIso(),
    });
    seedSelfEvoApproval(store, clock.nowIso());

    const pending = store.listPendingApprovals();
    expect(pending.map((a) => a.id)).toEqual(['appr_normal_email']);
    expect(store.getApproval('appr_self_evo_test_1')?.status).toBe('pending');
    store.close();
  });

  it('fail-closes generic approval_decision approve/reject without consuming CAS or mutating the L3 approval', async () => {
    const clock = createFixedClock('2026-12-24T10:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const seedLeaseId = acquireTestLease(brainStore);
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    seedSelfEvoApproval(brainStore, clock.nowIso());
    brainStore.releaseLease(seedLeaseId);
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 't02-isolation',
    });
    await brain.start();
    try {
      const snapshot = await brain.getSnapshot();
      expect(snapshot.pendingApprovals.some((a) => a.id === 'appr_self_evo_test_1')).toBe(false);

      await brain.enqueueEvent({
        id: 'evt_t02_decide_approve',
        source: 'approval_decision',
        idempotencyKey: 't02:decide:approve',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: 'appr_self_evo_test_1', decision: 'approved' },
      });
      await brain.flush();

      const afterApprove = brainStore.getApproval('appr_self_evo_test_1');
      expect(afterApprove?.status).toBe('pending');
      expect(afterApprove?.executionError).toBeUndefined();

      await brain.enqueueEvent({
        id: 'evt_t02_decide_reject',
        source: 'approval_decision',
        idempotencyKey: 't02:decide:reject',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: 'appr_self_evo_test_1', decision: 'rejected' },
      });
      await brain.flush();

      const afterReject = brainStore.getApproval('appr_self_evo_test_1');
      expect(afterReject?.status).toBe('pending');
      expect(afterReject?.resolvedAt).toBeUndefined();
      expect(afterReject?.executionError).toBeUndefined();
      expect(brainStore.listPendingApprovals().some((a) => a.id === 'appr_self_evo_test_1')).toBe(
        false,
      );
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });
});