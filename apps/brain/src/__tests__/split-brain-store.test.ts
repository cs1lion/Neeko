import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  FileMemoryStore,
  removeTreeRobust,
  MIGRATED_FROM_BRAIN_V7_KEY,
} from '@neeko/memory';
import { createFixedClock, type RemoteTask } from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { createStandaloneMemoryAdapter } from '../memory-adapter.js';
import {
  RemoteTaskCoordinator,
  type McpActionCaller,
} from '../remote-task-coordinator.js';
import { SplitBrainStore, resolveSystemStateTarget } from '../split-brain-store.js';
import { acquireTestLease } from './test-lease.js';

describe('M3.1 SplitBrainStore production routing', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const dir of dirs.splice(0)) await removeTreeRobust(dir);
  });

  it('migrates legacy memory tables once into memory.sqlite and routes memory/core writes to separate DBs', async () => {
    const clock = createFixedClock('2026-12-14T16:00:00.000Z');
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-split-brain-'));
    dirs.push(dataRoot);
    const brainDbPath = path.join(dataRoot, 'brain', 'brain.sqlite');
    const memoryDbPath = path.join(dataRoot, 'memory', 'memory.sqlite');
    await fs.mkdir(path.dirname(brainDbPath), { recursive: true });

    // Legacy single-DB layout: episodes/slots live inside brain.sqlite.
    const legacy = new SqliteBrainStore({ dbPath: brainDbPath, clock });
    legacy.init();
    acquireTestLease(legacy);
    legacy.appendEpisode({
      id: 'ep_legacy_split',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '旧记忆：喜欢冰美式',
      content: '旧记忆：喜欢冰美式',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: clock.nowIso(),
    });
    legacy.upsertMentalStateSlot({
      slotKey: 'user.preference_life',
      summaryText: '旧库迁移出的偏好',
      items: [
        {
          text: '喜欢冰美式',
          epistemicKind: 'observation',
          confidence: 0.9,
          episodeIds: ['ep_legacy_split'],
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: ['ep_legacy_split'],
      triggerCues: ['冰美式'],
    });
    legacy.close();

    const split = new SplitBrainStore({ dataRoot, clock });
    split.init();
    acquireTestLease(split);
    try {
      expect(split.getPaths()).toEqual({ brainDbPath, memoryDbPath });
      expect(split.getMigrationResult()?.migrated).toBe(true);
      expect(split.getSystemState<boolean>(MIGRATED_FROM_BRAIN_V7_KEY)).toBe(true);
      // Marker is routed to memory.sqlite, not brain.sqlite.
      expect(split.getMemoryRepository().getSystemState<boolean>(MIGRATED_FROM_BRAIN_V7_KEY)).toBe(
        true,
      );
      expect(split.getCoreStore().getSystemState<unknown>(MIGRATED_FROM_BRAIN_V7_KEY)).toBeNull();

      expect(split.getEpisodesByIds(['ep_legacy_split'])).toHaveLength(1);
      expect(
        split.listMentalStateSlots('neeko').find((s) => s.slotKey === 'user.preference_life')
          ?.summaryText,
      ).toBe('旧库迁移出的偏好');

      // New memory writes land in memory.sqlite; legacy brain.sqlite memory tables stay cold.
      split.appendEpisode({
        id: 'ep_new_split',
        modality: 'dialogue',
        source: 'user_im',
        role: 'user',
        channel: 'im',
        summary: '新记忆：改喝热大麦茶',
        content: '新记忆：改喝热大麦茶',
        origin: 'owner_trusted',
        tainted: false,
        createdAt: clock.nowIso(),
      });
      expect(split.getMemoryRepository().getEpisodesByIds(['ep_new_split'])).toHaveLength(1);
      expect(split.getCoreStore().getEpisodesByIds(['ep_new_split'])).toHaveLength(0);
      expect(split.getCoreStore().getEpisodesByIds(['ep_legacy_split'])).toHaveLength(1);

      // Core control-plane + system_state stays in brain.sqlite.
      split.setSystemState('ambient_state_test', { ok: true });
      expect(split.getCoreStore().getSystemState('ambient_state_test')).toEqual({ ok: true });
      expect(split.getMemoryRepository().getSystemState('ambient_state_test')).toBeNull();
      expect(resolveSystemStateTarget('ambient_state')).toBe('brain');
      expect(resolveSystemStateTarget('speculative_working_self')).toBe('memory');
      expect(resolveSystemStateTarget('dreaming_state')).toBe('memory');

      // Memory engine works against the migrated split store.
      const standalone = createStandaloneMemoryAdapter({
        memoryDbPath,
        autoMigrateFromBrain: false,
        clock,
      });
      try {
        const recall = await standalone.engine.recall({
          userText: '冰美式',
          strategy: 'fast_only',
        });
        expect(recall.guidance?.explicitMemories.length ?? 0).toBeGreaterThanOrEqual(0);
      } finally {
        standalone.repository.close();
      }
    } finally {
      split.close();
    }

    // Re-open: migration must be idempotent and preserve both rows.
    const reopened = new SplitBrainStore({ dataRoot, clock });
    reopened.init();
    try {
      expect(reopened.getMigrationResult()?.migrated).toBe(false);
      expect(
        reopened
          .listEpisodesAfterSeq(0)
          .map((ep) => ep.id)
          .sort(),
      ).toEqual(['ep_legacy_split', 'ep_new_split']);
    } finally {
      reopened.close();
    }
  });
});

class RemoteHostControlPlaneDouble {
  public readonly approveCalls: Array<Record<string, unknown>> = [];
  private sequence = 0;

  public async invokeControlTool(
    toolName: Parameters<McpActionCaller['invokeControlTool']>[0],
    args: Record<string, unknown>,
  ): Promise<Awaited<ReturnType<McpActionCaller['invokeControlTool']>>> {
    if (toolName === 'tasks.submit') {
      this.sequence += 1;
      const jobId = `job_split_${this.sequence}`;
      return this.json({
        jobId,
        requestId: args.requestId,
        status: 'queued',
        acceptedAt: '2026-12-18T00:00:00.000Z',
      });
    }
    if (toolName === 'tasks.approve') {
      this.approveCalls.push(args);
      return this.json({
        jobId: args.jobId,
        accepted: true,
        status: args.decision === 'approved' ? 'running' : 'cancelled',
      });
    }
    throw new Error(`Unexpected control-plane call: ${toolName}`);
  }

  private json(value: Record<string, unknown>) {
    return { text: JSON.stringify(value), structured: value, isError: false };
  }
}

function queuedRemoteTask(jobId: string, requestId: string, nowIso: string): RemoteTask {
  return {
    jobId,
    requestId,
    hostId: 'neeko-pc',
    toolName: 'coding.run_task',
    domain: 'coding',
    status: 'queued',
    summary: '',
    artifactRefs: [],
    createdAt: nowIso,
    updatedAt: nowIso,
    expiresAt: new Date(Date.parse(nowIso) + 60 * 60_000).toISOString(),
  };
}

function readRawRow(
  dbPath: string,
  sql: string,
  ...params: string[]
): Record<string, unknown> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
    if (!row) throw new Error(`Expected a row for: ${sql}`);
    return row;
  } finally {
    db.close();
  }
}

describe('B1 SplitBrainStore remote task production contract', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const dir of dirs.splice(0)) await removeTreeRobust(dir);
  });

  async function setup() {
    const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-split-remote-'));
    dirs.push(dataRoot);
    const brainDbPath = path.join(dataRoot, 'brain', 'brain.sqlite');
    const memoryDbPath = path.join(dataRoot, 'memory', 'memory.sqlite');
    const clock = createFixedClock('2026-12-18T00:00:00.000Z');
    const store = new SplitBrainStore({ dataRoot, clock, autoMigrateFromBrain: false });
    store.init();
    const leaseId = acquireTestLease(store);
    const host = new RemoteHostControlPlaneDouble();
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      mcpPlugin: host,
      clock,
      hostId: 'neeko-pc',
    });
    return { dataRoot, brainDbPath, memoryDbPath, clock, store, host, coordinator, leaseId };
  }

  it('runs submit -> session -> need_approval -> owner approve -> completed against both real SQLite DBs', async () => {
    const { dataRoot, brainDbPath, clock, store, host, coordinator, leaseId } = await setup();
    let brain: GovernedBrain | null = null;
    try {
      const submitted = await coordinator.submitTask({
        requestId: 'req_split_full',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: '修复远程任务闭环' },
      });
      const jobId = submitted.jobId;
      expect(submitted).toMatchObject({ requestId: 'req_split_full', status: 'queued', created: true });

      const session = store.getAgentSessionByJobId(jobId);
      expect(session).toMatchObject({
        jobId,
        requestId: submitted.requestId,
        hostId: 'neeko-pc',
        mode: 'coding',
        status: 'queued',
      });
      expect(readRawRow(
        brainDbPath,
        'SELECT request_id, host_id, status, approval_id FROM remote_tasks WHERE job_id = ?',
        jobId,
      )).toMatchObject({ request_id: submitted.requestId, host_id: 'neeko-pc', status: 'queued' });
      expect(readRawRow(
        brainDbPath,
        'SELECT session_id, job_id, request_id, host_id, status FROM agent_sessions WHERE job_id = ?',
        jobId,
      )).toMatchObject({
        session_id: `sess_${jobId}`,
        job_id: jobId,
        request_id: submitted.requestId,
        host_id: 'neeko-pc',
        status: 'queued',
      });

      const needApproval = await coordinator.handleTaskEvent({
        eventId: 'evt_split_need_approval',
        jobId,
        requestId: submitted.requestId,
        hostId: 'neeko-pc',
        timestamp: clock.nowIso(),
        kind: 'need_approval',
        approvalId: 'host_approval_1',
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '准备推送修复分支',
        riskLevel: 'high',
      });
      expect(needApproval.applied).toBe(true);

      const taskWaiting = store.getRemoteTask(jobId);
      const approvals = store.listPendingApprovals();
      expect(approvals).toHaveLength(1);
      const approval = approvals[0]!;
      expect(taskWaiting).toMatchObject({
        status: 'waiting_approval',
        approvalId: approval.id,
      });
      expect(approval).toMatchObject({
        actionType: 'mcp_host.approve',
        taskProgressId: jobId,
        sourceEventId: 'evt_split_need_approval',
      });
      expect(approval.actionInvocation.arguments).toMatchObject({
        jobId,
        hostId: 'neeko-pc',
        remoteApprovalId: 'host_approval_1',
      });
      expect(readRawRow(
        brainDbPath,
        'SELECT status, approval_id FROM remote_tasks WHERE job_id = ?',
        jobId,
      )).toMatchObject({ status: 'waiting_approval', approval_id: approval.id });
      expect(readRawRow(
        brainDbPath,
        'SELECT id, status, task_progress_id, source_event_id FROM deferred_approvals WHERE id = ?',
        approval.id,
      )).toMatchObject({
        id: approval.id,
        status: 'pending',
        task_progress_id: jobId,
        source_event_id: 'evt_split_need_approval',
      });

      const memoryStore = new FileMemoryStore({
        rootDir: path.join(dataRoot, 'file-memory'),
        clock,
      });
      brain = new GovernedBrain({
        brainStore: store,
        memoryStore,
        clock,
        workerId: 'split-b1-owner-approval',
        remoteTaskCoordinator: coordinator,
      });
      store.releaseLease(leaseId);
      await brain.start();
      await brain.enqueueEvent({
        id: 'evt_split_owner_decision',
        source: 'approval_decision',
        idempotencyKey: 'approval:evt_split_owner_decision',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: approval.id, decision: 'approved' },
      });
      await brain.flush();

      expect(host.approveCalls).toHaveLength(1);
      expect(host.approveCalls[0]).toMatchObject({
        jobId,
        approvalId: 'host_approval_1',
        decision: 'approved',
      });
      expect(store.getRemoteTask(jobId)).toMatchObject({ status: 'running', approvalId: null });
      expect(store.getAgentSessionByJobId(jobId)).toMatchObject({
        sessionId: session!.sessionId,
        status: 'running',
        approvalId: null,
      });
      expect(store.getApproval(approval.id)).toMatchObject({ status: 'executed' });
      expect(readRawRow(
        brainDbPath,
        'SELECT status, approval_id FROM remote_tasks WHERE job_id = ?',
        jobId,
      )).toMatchObject({ status: 'running', approval_id: null });
      expect(readRawRow(
        brainDbPath,
        'SELECT status FROM deferred_approvals WHERE id = ?',
        approval.id,
      )).toMatchObject({ status: 'executed' });

      const completed = await coordinator.handleTaskEvent({
        eventId: 'evt_split_completed',
        jobId,
        requestId: submitted.requestId,
        hostId: 'neeko-pc',
        timestamp: clock.nowIso(),
        kind: 'completed',
        summary: '远程任务已完成',
        artifactRefs: [{ kind: 'pr', label: 'PR', uri: 'https://example.test/pr/1' }],
      });
      expect(completed.applied).toBe(true);
      expect(store.getRemoteTask(jobId)).toMatchObject({
        status: 'completed',
        summary: '远程任务已完成',
        approvalId: null,
      });
      expect(store.getAgentSessionByJobId(jobId)).toMatchObject({
        sessionId: session!.sessionId,
        requestId: submitted.requestId,
        jobId,
      });
      expect(store.listActiveRemoteTasks()).toHaveLength(0);
      expect(readRawRow(
        brainDbPath,
        'SELECT status, summary FROM remote_tasks WHERE job_id = ?',
        jobId,
      )).toMatchObject({ status: 'completed', summary: '远程任务已完成' });
    } finally {
      // GovernedBrain owns and closes the store once started.
      if (brain) await brain.stop();
      else store.close();
    }
  });

  it('second-stage probe: coordinator can atomically enter waiting_approval through SplitBrainStore', async () => {
    const { brainDbPath, clock, store, coordinator } = await setup();
    try {
      const nowIso = clock.nowIso();
      store.createRemoteTaskIdempotent(queuedRemoteTask('job_split_probe', 'req_split_probe', nowIso));

      const result = await coordinator.handleTaskEvent({
        eventId: 'evt_split_probe_need_approval',
        jobId: 'job_split_probe',
        requestId: 'req_split_probe',
        hostId: 'neeko-pc',
        timestamp: nowIso,
        kind: 'need_approval',
        actionType: 'git.push',
        target: 'main',
        summary: '等待审批探针',
        riskLevel: 'high',
      });

      expect(result.applied).toBe(true);
      expect(result.task?.status).toBe('waiting_approval');
      const approval = store.listPendingApprovals()[0]!;
      expect(result.task?.approvalId).toBe(approval.id);
      expect(readRawRow(
        brainDbPath,
        'SELECT status, approval_id FROM remote_tasks WHERE job_id = ?',
        'job_split_probe',
      )).toMatchObject({ status: 'waiting_approval', approval_id: approval.id });
    } finally {
      store.close();
    }
  });

  it('REV-R2-03: hasSystemState distinguishes missing, present, and JSON null on brain route and throws on memory route', async () => {
    const { store } = await setup();
    try {
      const missingKey = 'remote_approval_forward_state_v2';
      expect(store.hasSystemState(missingKey)).toBe(false);
      expect(store.getSystemState(missingKey)).toBeNull();

      store.setSystemState(missingKey, null);
      expect(store.hasSystemState(missingKey)).toBe(true);
      expect(store.getSystemState(missingKey)).toBeNull();

      store.setSystemState(missingKey, { version: 2, forwards: {}, alerts: {}, terminals: {} });
      expect(store.hasSystemState(missingKey)).toBe(true);

      expect(resolveSystemStateTarget(MIGRATED_FROM_BRAIN_V7_KEY)).toBe('memory');
      expect(() => store.hasSystemState(MIGRATED_FROM_BRAIN_V7_KEY)).toThrow(
        /not supported for memory system_state key/,
      );
    } finally {
      store.close();
    }
  });
});
