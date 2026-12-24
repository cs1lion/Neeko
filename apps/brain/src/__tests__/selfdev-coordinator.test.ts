import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { removeTreeRobust } from '@neeko/memory';
import {
  createFixedClock,
  REMOTE_TASK_JOB_NOT_FOUND,
  type ProjectionEvent,
  type RemoteTask,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import {
  McpSelfDevExecutionPort,
  type SelfDevControlPlanePort,
} from '../self-evo-adapters.js';
import {
  RemoteTaskCoordinator,
  type McpActionCaller,
} from '../remote-task-coordinator.js';
import { UnifiedProjectionBus } from '../projection-bus.js';
import { SessionMonitor, type SessionMilestoneEvent } from '../session-monitor.js';
import { SplitBrainStore } from '../split-brain-store.js';

const NOW = '2026-12-18T00:00:00.000Z';

interface HostJob {
  status: RemoteTask['status'];
  summary: string;
  artifactRefs: RemoteTask['artifactRefs'];
  errorMessage?: string;
  approvalId?: string;
  workspaceDir?: string;
  worktreeBranch?: string;
}

class SelfDevControlPlaneDouble implements SelfDevControlPlanePort {
  public readonly jobs = new Map<string, HostJob>();
  public readonly submitCalls: Array<{
    toolName: string;
    args: Record<string, unknown>;
  }> = [];
  public readonly statusCalls: Array<Record<string, unknown>> = [];
  public readonly approveCalls: Array<Record<string, unknown>> = [];
  public readonly cancelCalls: Array<Record<string, unknown>> = [];
  public worktreeReady = true;
  public cancelFailure: string | null = null;
  private sequence = 0;

  public async invokeControlTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; text: string; structured: Record<string, unknown> }> {
    if (toolName === 'tasks.submit') {
      this.submitCalls.push({ toolName, args });
      this.sequence += 1;
      const jobId = `job_selfdev_${this.sequence}`;
      const rawArguments = args['arguments'];
      const isSelfDev =
        typeof rawArguments === 'object' &&
        rawArguments !== null &&
        (rawArguments as Record<string, unknown>)['role'] === 'self_dev';
      this.jobs.set(jobId, {
        status: 'running',
        summary: 'workspace ready',
        artifactRefs: [],
        ...(isSelfDev && this.worktreeReady
          ? {
              workspaceDir: `/workspace/${jobId}`,
              worktreeBranch: `neeko-evo/${jobId}`,
            }
          : {}),
      });
      return this.json({
        jobId,
        requestId: String(args['requestId']),
        status: 'queued',
        acceptedAt: NOW,
      });
    }

    if (toolName === 'tasks.status') {
      this.statusCalls.push(args);
      const jobId = String(args['jobId']);
      const job = this.jobs.get(jobId);
      if (!job) {
        return this.json({
          jobId,
          status: 'failed',
          summary: '',
          artifactRefs: [],
          errorMessage: REMOTE_TASK_JOB_NOT_FOUND,
          updatedAt: NOW,
        });
      }
      return this.json({
        jobId,
        status: job.status,
        summary: job.summary,
        artifactRefs: job.artifactRefs,
        ...(job.errorMessage !== undefined ? { errorMessage: job.errorMessage } : {}),
        ...(job.approvalId !== undefined ? { approvalId: job.approvalId } : {}),
        ...(job.workspaceDir !== undefined ? { workspaceDir: job.workspaceDir } : {}),
        ...(job.worktreeBranch !== undefined ? { worktreeBranch: job.worktreeBranch } : {}),
        updatedAt: NOW,
      });
    }

    if (toolName === 'tasks.approve') {
      this.approveCalls.push(args);
      const jobId = String(args['jobId']);
      const job = this.jobs.get(jobId);
      if (!job) throw new Error(`unknown job ${jobId}`);
      if (args['decision'] === 'approved') {
        job.status = 'running';
        job.summary = 'approval accepted';
        delete job.approvalId;
      } else {
        job.status = 'cancelled';
      }
      return this.json({ jobId, accepted: true, status: job.status });
    }

    if (toolName === 'tasks.cancel') {
      this.cancelCalls.push(args);
      if (this.cancelFailure) {
        return { isError: true, text: this.cancelFailure, structured: {} };
      }
      const jobId = String(args['jobId']);
      const job = this.jobs.get(jobId);
      if (job) job.status = 'cancelled';
      return this.json({ jobId, accepted: true, status: 'cancelled' });
    }

    return {
      isError: true,
      text: `unexpected control tool ${toolName}`,
      structured: {},
    };
  }

  public setJob(jobId: string, patch: Partial<HostJob>): void {
    const current = this.jobs.get(jobId);
    if (!current) throw new Error(`unknown job ${jobId}`);
    Object.assign(current, patch);
  }

  private json(value: Record<string, unknown>) {
    return { isError: false, text: JSON.stringify(value), structured: value };
  }
}

interface Harness {
  readonly brainDbPath: string;
  readonly clock: ReturnType<typeof createFixedClock>;
  readonly store: SplitBrainStore;
  readonly host: SelfDevControlPlaneDouble;
  readonly coordinator: RemoteTaskCoordinator;
  readonly projectionBus: UnifiedProjectionBus;
  readonly milestones: SessionMilestoneEvent[];
  readonly monitor: SessionMonitor;
}

const harnesses: Harness[] = [];
const dataRoots: string[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    harness.monitor.dispose();
    harness.store.close();
  }
  for (const dataRoot of dataRoots.splice(0)) {
    await removeTreeRobust(dataRoot);
  }
});

async function setupHarness(): Promise<Harness> {
  const dataRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-selfdev-coordinator-'));
  dataRoots.push(dataRoot);
  const clock = createFixedClock(NOW);
  const store = new SplitBrainStore({
    dataRoot,
    clock,
    autoMigrateFromBrain: false,
  });
  store.init();
  acquireTestLease(store);
  const host = new SelfDevControlPlaneDouble();
  const projectionBus = new UnifiedProjectionBus();
  const milestones: SessionMilestoneEvent[] = [];
  const coordinator = new RemoteTaskCoordinator({
    brainStore: store,
    mcpPlugin: host satisfies McpActionCaller,
    clock,
    hostId: 'neeko-pc',
    stalePollAfterMs: 1_000,
    projectionBus,
  });
  const monitor = new SessionMonitor({
    brainStore: store,
    mcpCaller: host,
    projectionBus,
    clock,
    pollIntervalMs: 60_000,
    onMilestone: (milestone) => {
      milestones.push(milestone);
    },
  });
  const harness: Harness = {
    brainDbPath: store.getPaths().brainDbPath,
    clock,
    store,
    host,
    coordinator,
    projectionBus,
    milestones,
    monitor,
  };
  harnesses.push(harness);
  return harness;
}

function startRequest(runId: string) {
  return {
    runId,
    branchName: `neeko-evo/${runId}`,
    mode: 'self_dev' as const,
    workspaceMode: 'git_worktree' as const,
    targetPaths: ['apps/brain/src/self-evo-adapters.ts'],
    summary: 'Verify the coordinator integration',
    budgetUsdMicros: 2_500_000,
  };
}

async function startSelfDev(
  harness: Harness,
  runId: string,
): Promise<{ jobId: string; worktreePath: string; branchName?: string }> {
  const options = {
    controlPlane: harness.host,
    coordinator: harness.coordinator,
    ttlMs: 120_000,
    pollIntervalMs: 50,
  };
  const port = new McpSelfDevExecutionPort(options);
  return port.startSelfDev(startRequest(runId));
}

function readRawRow(
  dbPath: string,
  sql: string,
  ...params: string[]
): Record<string, unknown> {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare(sql).get(...params) as Record<string, unknown> | undefined;
    if (!row) throw new Error(`expected raw row for: ${sql}`);
    return row;
  } finally {
    db.close();
  }
}

function recoveredTask(jobId: string, requestId: string, nowIso: string): RemoteTask {
  return {
    jobId,
    requestId,
    hostId: 'neeko-pc',
    toolName: 'coding.run_task',
    domain: 'coding',
    status: 'running',
    summary: '',
    artifactRefs: [],
    createdAt: nowIso,
    updatedAt: nowIso,
    expiresAt: new Date(Date.parse(nowIso) + 60 * 60_000).toISOString(),
  };
}

describe('B5 Self-Dev coordinator integration', () => {
  it('persists the same self_dev job/request in remote_tasks and agent_sessions with full budget/arguments', async () => {
    const harness = await setupHarness();
    const result = await startSelfDev(harness, 'run_persist');

    expect(result).toEqual({
      jobId: 'job_selfdev_1',
      worktreePath: '/workspace/job_selfdev_1',
      branchName: 'neeko-evo/job_selfdev_1',
    });
    expect(harness.host.submitCalls).toHaveLength(1);
    expect(harness.host.submitCalls[0]?.args).toMatchObject({
      requestId: 'self_dev:run_persist',
      toolName: 'coding.run_task',
      domain: 'coding',
      ttlMs: 120_000,
      arguments: {
        role: 'self_dev',
        workspaceMode: 'git_worktree',
        budgetUsd: 2.5,
        targetPaths: ['apps/brain/src/self-evo-adapters.ts'],
      },
    });
    const prompt = String(
      (harness.host.submitCalls[0]?.args['arguments'] as Record<string, unknown>)['prompt'],
    );
    expect(prompt).toContain('Verify the coordinator integration');

    const task = harness.store.getRemoteTaskByRequestId('self_dev:run_persist');
    expect(task).toMatchObject({
      jobId: result.jobId,
      requestId: 'self_dev:run_persist',
      domain: 'coding',
    });
    if (!task) throw new Error('self_dev submit did not persist a remote_task');

    const session = harness.store.getAgentSessionByJobId(result.jobId);
    expect(session).toMatchObject({
      jobId: result.jobId,
      requestId: 'self_dev:run_persist',
      mode: 'self_dev',
      budgetUsdMicros: 2_500_000,
      worktreePath: null,
    });

    expect(
      readRawRow(
        harness.brainDbPath,
        'SELECT job_id, request_id, host_id, domain FROM remote_tasks WHERE job_id = ?',
        result.jobId,
      ),
    ).toMatchObject({
      job_id: result.jobId,
      request_id: 'self_dev:run_persist',
      host_id: 'neeko-pc',
      domain: 'coding',
    });
    expect(
      readRawRow(
        harness.brainDbPath,
        'SELECT session_id, job_id, request_id, mode, budget_usd_micros FROM agent_sessions WHERE job_id = ?',
        result.jobId,
      ),
    ).toMatchObject({
      session_id: `sess_${result.jobId}`,
      job_id: result.jobId,
      request_id: 'self_dev:run_persist',
      mode: 'self_dev',
      budget_usd_micros: 2_500_000,
    });

    const coding = await harness.coordinator.submitTask({
      requestId: 'req_plain_coding',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { budgetUsd: 1.25 },
    });
    expect(harness.store.getAgentSessionByJobId(coding.jobId)).toMatchObject({
      jobId: coding.jobId,
      requestId: 'req_plain_coding',
      mode: 'coding',
      budgetUsdMicros: 1_250_000,
    });
  });

  it('keeps browser/general modes and conservatively restores self_dev mode from the requestId prefix', async () => {
    const harness = await setupHarness();

    const roleOnly = await harness.coordinator.submitTask({
      requestId: 'req_selfdev_role_only',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { role: 'self_dev', budgetUsd: 3 },
    });
    expect(harness.store.getAgentSessionByJobId(roleOnly.jobId)).toMatchObject({
      requestId: 'req_selfdev_role_only',
      mode: 'self_dev',
      budgetUsdMicros: 3_000_000,
    });

    for (const entry of [
      { domain: 'browser', toolName: 'browser.run_task', mode: 'browser' },
      { domain: 'general', toolName: 'general.answer', mode: 'research' },
    ] as const) {
      const submitted = await harness.coordinator.submitTask({
        requestId: `req_mode_${entry.domain}`,
        toolName: entry.toolName,
        domain: entry.domain,
      });
      expect(harness.store.getAgentSessionByJobId(submitted.jobId)?.mode).toBe(entry.mode);
    }

    const browserWithReservedPrefix = await harness.coordinator.submitTask({
      requestId: 'self_dev:model-controlled-browser',
      toolName: 'browser.run_task',
      domain: 'browser',
      arguments: { steps: [{ action: 'snapshot' }] },
    });
    expect(
      harness.store.getAgentSessionByJobId(browserWithReservedPrefix.jobId)?.mode,
    ).toBe('browser');

    harness.store.createRemoteTaskIdempotent(
      recoveredTask(
        'job_selfdev_recovered',
        'self_dev:run_recovered',
        harness.clock.nowIso(),
      ),
    );
    expect(
      harness.store.getAgentSessionByJobId('job_selfdev_recovered'),
    ).toBeNull();

    await harness.coordinator.reconcileActiveTasks();

    expect(harness.store.getAgentSessionByJobId('job_selfdev_recovered')).toMatchObject({
      jobId: 'job_selfdev_recovered',
      requestId: 'self_dev:run_recovered',
      mode: 'self_dev',
    });
  });

  it('cancels and settles the submitted job when startup worktree polling times out', async () => {
    const harness = await setupHarness();
    harness.host.worktreeReady = false;
    const port = new McpSelfDevExecutionPort({
      controlPlane: harness.host,
      coordinator: harness.coordinator,
      ttlMs: 120_000,
      startTimeoutMs: 1_000,
      pollIntervalMs: 50,
      now: () => harness.clock.nowMs(),
      sleep: async () => {
        harness.clock.advanceMs(2_000);
      },
    });

    await expect(port.startSelfDev(startRequest('run_startup_timeout'))).rejects.toThrow(
      'self_dev_worktree_timeout',
    );

    const task = harness.store.getRemoteTaskByRequestId('self_dev:run_startup_timeout');
    expect(task).toMatchObject({ status: 'cancelled' });
    expect(harness.host.cancelCalls).toHaveLength(1);
    expect(harness.host.cancelCalls[0]).toMatchObject({
      jobId: task?.jobId,
      reason: 'self_dev_startup_failed:self_dev_worktree_timeout',
    });
    expect(harness.store.listActiveRemoteTasks()).toHaveLength(0);

    await harness.monitor.pollOnce();
    expect(harness.store.getAgentSessionByJobId(task!.jobId)).toMatchObject({
      status: 'cancelled',
      endedAt: expect.any(String),
    });
    expect(harness.monitor.isRunning()).toBe(false);
  });

  it('preserves the original startup error and active task when cleanup cancel fails', async () => {
    const harness = await setupHarness();
    harness.host.worktreeReady = false;
    harness.host.cancelFailure = 'host unavailable';
    const port = new McpSelfDevExecutionPort({
      controlPlane: harness.host,
      coordinator: harness.coordinator,
      ttlMs: 120_000,
      startTimeoutMs: 1_000,
      pollIntervalMs: 50,
      now: () => harness.clock.nowMs(),
      sleep: async () => {
        harness.clock.advanceMs(2_000);
      },
    });

    await expect(port.startSelfDev(startRequest('run_cancel_fails'))).rejects.toThrow(
      'self_dev_worktree_timeout',
    );

    const task = harness.store.getRemoteTaskByRequestId('self_dev:run_cancel_fails');
    expect(task?.status).not.toBe('cancelled');
    expect(harness.store.getAgentSessionByJobId(task!.jobId)?.endedAt).toBeNull();
    expect(harness.store.listActiveRemoteTasks().some((item) => item.jobId === task?.jobId)).toBe(
      true,
    );
  });

  it('binds need_approval to the same job, projects waiting_approval, and forwards the host approval id', async () => {
    const harness = await setupHarness();
    const { jobId } = await startSelfDev(harness, 'run_approval');
    harness.host.setJob(jobId, {
      status: 'waiting_approval',
      summary: 'self_dev needs push approval',
      approvalId: 'host_approval_42',
    });

    const callback = await harness.coordinator.handleTaskEvent({
      eventId: 'evt_selfdev_need_approval',
      jobId,
      requestId: 'self_dev:run_approval',
      hostId: 'neeko-pc',
      timestamp: harness.clock.nowIso(),
      kind: 'need_approval',
      approvalId: 'host_approval_42',
      actionType: 'git.push',
      target: 'cs1lion/Neeko@self-dev',
      summary: 'self_dev needs push approval',
      riskLevel: 'high',
    });
    expect(callback.applied).toBe(true);

    const task = harness.store.getRemoteTask(jobId);
    const approvals = harness.store.listPendingApprovals();
    expect(approvals).toHaveLength(1);
    const approval = approvals[0]!;
    expect(approval.taskProgressId).toBe(jobId);
    expect(task).toMatchObject({ status: 'waiting_approval', approvalId: approval.id });
    expect(approval.actionInvocation.arguments).toMatchObject({
      jobId,
      remoteApprovalId: 'host_approval_42',
    });

    const projections: ProjectionEvent[] = [];
    harness.projectionBus.subscribe((event) => projections.push(event));

    const poll = await harness.monitor.pollOnce();
    expect(poll.polled).toBe(1);
    expect(harness.store.getAgentSessionByJobId(jobId)).toMatchObject({
      jobId,
      mode: 'self_dev',
      status: 'waiting_approval',
      summary: 'self_dev needs push approval',
      worktreePath: `/workspace/${jobId}`,
      approvalId: 'host_approval_42',
    });
    expect(harness.milestones).toHaveLength(1);
    expect(harness.milestones[0]?.kind).toBe('waiting_approval');
    expect(harness.milestones[0]?.projectionEvent?.kind).toBe('session.waiting_approval');
    expect(projections.map((event) => event.kind)).toContain('session.waiting_approval');

    const forwarded = await harness.coordinator.forwardApprovalDecision(approval, 'approved');
    expect(forwarded.forwarded).toBe(true);
    expect(harness.host.approveCalls).toHaveLength(1);
    expect(harness.host.approveCalls[0]).toMatchObject({
      jobId,
      approvalId: 'host_approval_42',
      decision: 'approved',
    });
    expect(harness.store.getRemoteTask(jobId)).toMatchObject({
      status: 'running',
      approvalId: null,
    });
  });

  it('recovers a lost completed callback through reconcile and then settles the same session via SessionMonitor', async () => {
    const harness = await setupHarness();
    const { jobId } = await startSelfDev(harness, 'run_lost_callback');

    harness.host.setJob(jobId, { status: 'running', summary: 'running tests' });
    const runningPoll = await harness.monitor.pollOnce();
    expect(runningPoll.updated).toBe(1);
    expect(harness.store.getAgentSessionByJobId(jobId)?.status).toBe('running');

    harness.host.setJob(jobId, { status: 'completed', summary: 'self_dev finished' });
    harness.clock.advanceMs(2_000);

    const reconciled = await harness.coordinator.reconcileActiveTasks();
    expect(reconciled.reconciled).toBe(1);
    expect(harness.store.getRemoteTask(jobId)).toMatchObject({
      status: 'completed',
      summary: 'self_dev finished',
    });

    const terminalPoll = await harness.monitor.pollOnce();
    expect(terminalPoll.polled).toBe(1);
    const session = harness.store.getAgentSessionByJobId(jobId);
    expect(session).toMatchObject({
      jobId,
      requestId: 'self_dev:run_lost_callback',
      mode: 'self_dev',
      status: 'completed',
      summary: 'self_dev finished',
    });
    expect(session?.endedAt).not.toBeNull();
    expect(harness.milestones.map((milestone) => milestone.kind)).toContain('completed');
  });
});
