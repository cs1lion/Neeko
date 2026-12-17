import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createFixedClock, type FixedClock, type RemoteTask } from '@neeko/protocol';
import { SqliteBrainStore } from '../brain-store.js';

describe('SqliteBrainStore remote_tasks (Migration v3)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupStore(startIso = '2026-11-28T00:00:00.000Z') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neeko-brain-store-'));
    tempDirs.push(dir);
    const clock: FixedClock = createFixedClock(startIso);
    const store = new SqliteBrainStore({ dbPath: path.join(dir, 'brain.sqlite'), clock });
    store.init();
    return { store, clock };
  }

  it('creates remote tasks idempotently by requestId and guards terminal transitions', () => {
    const { store, clock } = setupStore();

    const baseTask: RemoteTask = {
      jobId: 'job_101',
      requestId: 'req_101',
      hostId: 'mcp-host-1',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'queued',
      summary: '',
      artifactRefs: [],
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
      expiresAt: '2026-11-28T01:00:00.000Z',
    };

    const first = store.createRemoteTaskIdempotent(baseTask);
    expect(first.created).toBe(true);
    expect(first.task.jobId).toBe('job_101');

    // 同 requestId 重试应返回原记录
    const dup = store.createRemoteTaskIdempotent({ ...baseTask, jobId: 'job_999' });
    expect(dup.created).toBe(false);
    expect(dup.task.jobId).toBe('job_101');
    expect(store.getRemoteTaskByRequestId('req_101')?.jobId).toBe('job_101');

    // 正常状态迁移
    clock.advanceMs(10_000);
    const toRunning = store.transitionRemoteTaskStatus('job_101', 'running', {
      summary: '正在运行测试',
    });
    expect(toRunning.applied).toBe(true);
    expect(toRunning.task?.status).toBe('running');
    expect(toRunning.task?.summary).toBe('正在运行测试');

    clock.advanceMs(20_000);
    const toDone = store.transitionRemoteTaskStatus('job_101', 'completed', {
      summary: 'PR 已创建',
      artifactRefs: [
        { kind: 'pr', label: 'PR #28', uri: 'https://github.com/cs1lion/Neeko/pull/28' },
      ],
    });
    expect(toDone.applied).toBe(true);
    expect(toDone.task?.artifactRefs).toHaveLength(1);
    expect(store.getRemoteTask('job_101')?.status).toBe('completed');

    // 乱序迟到的 progress 不得覆盖 completed 终态
    const lateProgress = store.transitionRemoteTaskStatus('job_101', 'running', {
      summary: '迟到的进度',
    });
    expect(lateProgress.applied).toBe(false);
    expect(lateProgress.task?.status).toBe('completed');
    expect(lateProgress.task?.summary).toBe('PR 已创建');
    expect(store.listActiveRemoteTasks()).toHaveLength(0);

    // 未知 jobId 返回 applied: false / task: null
    const missing = store.transitionRemoteTaskStatus('job_missing', 'running');
    expect(missing.applied).toBe(false);
    expect(missing.task).toBeNull();

    store.close();
  });

  it('lists active tasks and expires stale tasks past expiresAt', () => {
    const { store, clock } = setupStore('2026-11-28T00:00:00.000Z');

    store.createRemoteTaskIdempotent({
      jobId: 'job_stale',
      requestId: 'req_stale',
      hostId: 'mcp-host-1',
      toolName: 'browser.run_task',
      domain: 'browser',
      status: 'running',
      summary: '等待页面加载',
      artifactRefs: [],
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
      expiresAt: '2026-11-28T00:05:00.000Z',
    });

    // 未过期的活跃任务仍在列表中
    expect(store.listActiveRemoteTasks()).toHaveLength(1);
    expect(store.expireStaleRemoteTasks()).toHaveLength(0);

    clock.advanceMs(6 * 60 * 1000);
    const expired = store.expireStaleRemoteTasks();
    expect(expired).toHaveLength(1);
    expect(expired[0]?.status).toBe('failed');
    expect(expired[0]?.errorMessage).toBe('Remote task expired without completion');
    expect(store.listActiveRemoteTasks()).toHaveLength(0);

    // 幂等：重复巡检不再产生新的过期任务
    expect(store.expireStaleRemoteTasks()).toHaveLength(0);

    store.close();
  });

  it('atomically creates remote_tasks + agent_sessions and transitions waiting_approval in single transactions', () => {
    const { store } = setupStore('2026-11-28T00:00:00.000Z');

    const rollbackTask: RemoteTask = {
      jobId: 'job_rb',
      requestId: 'req_rb',
      hostId: 'mcp-host-1',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'queued',
      summary: '',
      artifactRefs: [],
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
      expiresAt: '2026-11-28T01:00:00.000Z',
    };
    expect(() =>
      store.createRemoteTaskWithSession(rollbackTask, () => {
        throw new Error('simulated session crash');
      }),
    ).toThrow('simulated session crash');
    // Transaction rolled back: no orphan remote_tasks row left behind
    expect(store.getRemoteTask('job_rb')).toBeNull();

    const okTask: RemoteTask = { ...rollbackTask, jobId: 'job_atomic', requestId: 'req_atomic' };
    const created = store.createRemoteTaskWithSession(okTask, (persisted) => ({
      sessionId: `sess_${persisted.jobId}`,
      jobId: persisted.jobId,
      requestId: persisted.requestId,
      hostId: persisted.hostId,
      mode: 'coding',
      status: persisted.status,
      title: persisted.toolName,
      summary: persisted.summary,
      worktreePath: null,
      approvalId: null,
      costUsdMicros: 0,
      budgetUsdMicros: null,
      inputTokens: 0,
      outputTokens: 0,
      artifactRefs: [],
      errorMessage: null,
      createdAt: persisted.createdAt,
      updatedAt: persisted.updatedAt,
      endedAt: null,
    }));
    expect(created.created).toBe(true);
    expect(created.sessionCreated).toBe(true);
    expect(store.getAgentSessionByJobId('job_atomic')?.sessionId).toBe('sess_job_atomic');

    const approvalResult = store.transitionRemoteTaskToWaitingApproval('job_atomic', '需要主人审批', {
      id: 'appr_atomic_1',
      actionType: 'mcp_host.approve',
      target: 'coding.run_task',
      summary: '需要主人审批',
      riskLevel: 'high',
      status: 'pending',
      requestedAt: '2026-11-28T00:01:00.000Z',
      expiresAt: '2026-11-29T00:01:00.000Z',
      actionInvocation: { actionName: 'mcp_host.approve', arguments: { jobId: 'job_atomic' } },
      taskProgressId: 'job_atomic',
      sourceEventId: 'evt_1',
    });
    expect(approvalResult.applied).toBe(true);
    expect(approvalResult.task?.status).toBe('waiting_approval');
    expect(approvalResult.task?.approvalId).toBe('appr_atomic_1');
    expect(store.getApproval('appr_atomic_1')?.status).toBe('pending');

    // Duplicate waiting_approval must be rejected without inserting a second approval
    const dupApproval = store.transitionRemoteTaskToWaitingApproval('job_atomic', '重复审批', {
      id: 'appr_atomic_2',
      actionType: 'mcp_host.approve',
      target: 'coding.run_task',
      summary: '重复审批',
      riskLevel: 'high',
      status: 'pending',
      requestedAt: '2026-11-28T00:02:00.000Z',
      expiresAt: '2026-11-29T00:02:00.000Z',
      actionInvocation: { actionName: 'mcp_host.approve', arguments: { jobId: 'job_atomic' } },
      taskProgressId: 'job_atomic',
      sourceEventId: 'evt_2',
    });
    expect(dupApproval.applied).toBe(false);
    expect(store.getApproval('appr_atomic_2')).toBeNull();

    store.close();
  });
});
