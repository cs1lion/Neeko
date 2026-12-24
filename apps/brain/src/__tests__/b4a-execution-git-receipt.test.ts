import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  type ExecutionGitReceipt,
  type RemoteTask,
  type SelfEvoTriggerInput,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  RemoteTaskCoordinator,
  SelfEvoOrchestrator,
  SqliteBrainStore,
  type McpActionCaller,
  type SelfEvoExecutionPort,
  type SelfEvoOpenPrRequest,
  type SelfEvoPrPort,
  type SelfEvoStartDevRequest,
} from '../index.js';

const OWNER_TRIGGER: SelfEvoTriggerInput = {
  source: 'owner_instruction',
  trustLevel: 'owner_trusted',
  tainted: false,
  summary: 'B4a execution git receipt test',
};

function makeReceipt(overrides: Partial<ExecutionGitReceipt> = {}): ExecutionGitReceipt {
  return {
    jobId: 'job_evo_1',
    requestId: 'self_dev:evo_1',
    workspaceDir: '/workspace/wt-job_evo_1',
    branchName: 'neeko-evo/job_evo_1',
    baseCommit: 'a'.repeat(40),
    headCommit: 'b'.repeat(40),
    worktreeClean: true,
    dirtyPaths: [],
    changedPaths: ['docs/README.md'],
    symlinkPaths: [],
    collectedAt: '2026-12-18T16:00:00.000Z',
    ...overrides,
  };
}

describe('P0-B4a Brain execution git receipt persistence & fail-closed PR gate', () => {
  let tmpDir: string;
  let dbPath: string;
  let clock: ReturnType<typeof createFixedClock>;
  let store: SqliteBrainStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-b4a-brain-'));
    dbPath = path.join(tmpDir, 'brain.sqlite');
    clock = createFixedClock('2026-12-18T16:00:00.000Z');
    store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    acquireTestLease(store);
  });

  afterEach(async () => {
    store.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function seedCompletedRemoteTask(params: {
    jobId: string;
    requestId: string;
    status?: RemoteTask['status'];
    gitReceipt?: ExecutionGitReceipt | null;
  }): void {
    const nowIso = clock.nowIso();
    store.createRemoteTaskIdempotent({
      jobId: params.jobId,
      requestId: params.requestId,
      hostId: 'neeko-pc',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'queued',
      summary: '',
      artifactRefs: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: '2026-12-19T16:00:00.000Z',
    });
    const nextStatus = params.status ?? 'completed';
    if (nextStatus !== 'queued') {
      const autoVerification =
        nextStatus === 'completed' && params.gitReceipt
          ? {
              jobId: params.gitReceipt.jobId,
              ...(params.gitReceipt.requestId ? { requestId: params.gitReceipt.requestId } : {}),
              workspaceDir: params.gitReceipt.workspaceDir,
              branchName: params.gitReceipt.branchName,
              headCommit: params.gitReceipt.headCommit,
              profile: 'L3' as const,
              commands: (
                ['ci_hygiene', 'typecheck', 'lint_arch', 'eval_unit', 'verify_closure'] as const
              ).map((id) => ({
                id,
                command: `verify:${id}`,
                passed: true,
                exitCode: 0,
                timedOut: false,
                startedAt: nowIso,
                endedAt: nowIso,
                durationMs: 100,
                outputTail: 'ok',
              })),
              passedCount: 5,
              totalCount: 5,
              passed: true,
              postVerifyHeadCommit: params.gitReceipt.headCommit,
              postVerifyWorktreeClean: true,
              collectedAt: nowIso,
            }
          : undefined;
      store.transitionRemoteTaskStatus(params.jobId, nextStatus, {
        summary: 'finished',
        ...(params.gitReceipt !== undefined ? { gitReceipt: params.gitReceipt } : {}),
        ...(autoVerification ? { verificationReceipt: autoVerification } : {}),
      });
    }
  }

  function makeOrchestrator(opts?: {
    prCalls?: SelfEvoOpenPrRequest[];
  }): {
    orch: SelfEvoOrchestrator;
    prCalls: SelfEvoOpenPrRequest[];
  } {
    const prCalls = opts?.prCalls ?? [];
    let seq = 0;
    const executionPort: SelfEvoExecutionPort = {
      async startSelfDev(req: SelfEvoStartDevRequest) {
        seq += 1;
        const jobId = `job_b4a_${seq}`;
        return {
          jobId,
          worktreePath: `/workspace/wt-${jobId}`,
          branchName: `neeko-evo/${jobId}`,
        };
      },
    };
    const prPort: SelfEvoPrPort = {
      async openPullRequest(req: SelfEvoOpenPrRequest) {
        prCalls.push(req);
        return { prNumber: 400 + prCalls.length, prUrl: `https://github.com/cs1lion/Neeko/pull/${400 + prCalls.length}` };
      },
    };
    const orch = new SelfEvoOrchestrator({
      brainStore: store,
      executionPort,
      prPort,
      clock,
      fuseConfig: {
        perRunMaxUsdMicros: 2_000_000,
        dailyMaxUsdMicros: 10_000_000,
        maxConcurrentSelfDev: 2,
        maxOpenPrs: 2,
        failureCooldownMs: 0,
      },
    });
    return { orch, prCalls };
  }

  it('persists gitReceipt in SQLite remote_tasks across reopen and via coordinator callback/reconcile', async () => {
    expect(store.inspectPragmas().userVersion).toBeGreaterThanOrEqual(9);

    let pollStatus: Record<string, unknown> = {};
    const mcpPlugin: McpActionCaller = {
      async invokeControlTool(toolName, args) {
        if (toolName === 'tasks.submit') {
          const reqId = String(args.requestId);
          return {
            isError: false,
            text: '',
            structured: {
              jobId: reqId === 'self_dev:evo_cb' ? 'job_cb' : 'job_poll',
              requestId: reqId,
              status: 'queued',
              acceptedAt: clock.nowIso(),
            },
          };
        }
        if (toolName === 'tasks.status') {
          return { isError: false, text: '', structured: pollStatus };
        }
        throw new Error(`unexpected control tool ${toolName}`);
      },
    };

    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      mcpPlugin,
      clock,
      hostId: 'neeko-pc',
      stalePollAfterMs: 1_000,
    });

    // 1. Callback path persists valid receipt
    await coordinator.submitTask({
      requestId: 'self_dev:evo_cb',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { prompt: 'cb', role: 'self_dev' },
    });
    const cbReceipt = makeReceipt({
      jobId: 'job_cb',
      requestId: 'self_dev:evo_cb',
      workspaceDir: '/workspace/wt-job_cb',
      branchName: 'neeko-evo/job_cb',
      changedPaths: ['docs/CURRENT_STATE.md'],
    });
    const cbRes = await coordinator.handleTaskEvent({
      eventId: 'evt_cb_done',
      jobId: 'job_cb',
      requestId: 'self_dev:evo_cb',
      hostId: 'neeko-pc',
      timestamp: clock.nowIso(),
      kind: 'completed',
      summary: 'done via callback',
      gitReceipt: cbReceipt,
    });
    expect(cbRes.applied).toBe(true);
    expect(store.getRemoteTask('job_cb')?.gitReceipt).toEqual(cbReceipt);

    // 2. Reconcile path recovers gitReceipt when callback was lost
    await coordinator.submitTask({
      requestId: 'self_dev:evo_poll',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { prompt: 'poll', role: 'self_dev' },
    });
    clock.advanceMs(5_000);
    const pollReceipt = makeReceipt({
      jobId: 'job_poll',
      requestId: 'self_dev:evo_poll',
      workspaceDir: '/workspace/wt-job_poll',
      branchName: 'neeko-evo/job_poll',
      changedPaths: ['docs/ROADMAP.md'],
    });
    pollStatus = {
      jobId: 'job_poll',
      status: 'completed',
      summary: 'done via poll',
      artifactRefs: [],
      workspaceDir: '/workspace/wt-job_poll',
      worktreeBranch: 'neeko-evo/job_poll',
      gitReceipt: pollReceipt,
      updatedAt: clock.nowIso(),
    };
    const reconciled = await coordinator.reconcileActiveTasks();
    expect(reconciled.reconciled).toBe(1);
    expect(store.getRemoteTask('job_poll')?.gitReceipt).toEqual(pollReceipt);

    // 3. Reopen DB from disk and verify persistence
    store.close();
    const reopened = new SqliteBrainStore({ dbPath, clock });
    reopened.init();
    acquireTestLease(reopened);
    store = reopened;
    expect(store.getRemoteTask('job_cb')?.gitReceipt).toEqual(cbReceipt);
    expect(store.getRemoteTask('job_poll')?.gitReceipt).toEqual(pollReceipt);
  });

  it('ignores spoofed caller changedPaths and gates PR strictly on execution-domain gitReceipt', async () => {
    const { orch, prCalls } = makeOrchestrator();

    // Case 1a: Caller claims in-scope docs/README.md, but execution receipt touched out-of-scope L1 doc
    const pOut = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Scoped docs edit',
      summary: 'Edit docs/README.md only',
      targetPaths: ['docs/README.md'],
    });
    const devOut = await orch.startDevRun(pOut.run.runId);
    seedCompletedRemoteTask({
      jobId: devOut.jobId!,
      requestId: `self_dev:${devOut.runId}`,
      gitReceipt: makeReceipt({
        jobId: devOut.jobId!,
        requestId: `self_dev:${devOut.runId}`,
        workspaceDir: devOut.worktreePath!,
        branchName: devOut.branchName!,
        changedPaths: ['docs/README.md', 'docs/ROADMAP.md'],
      }),
    });

    await expect(
      orch.openPullRequest(devOut.runId, {
        changedPaths: ['docs/README.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: devOut.branchName!,
        costUsdMicros: 100_000,
      }),
    ).rejects.toThrow(/diff_target_scope_rejected/);
    expect(prCalls).toHaveLength(0);
    expect(orch.getRun(devOut.runId)?.state).toBe('ABORTED');

    // Case 1b: Caller claims in-scope docs/README.md, but execution receipt escalated to L2 code file
    const pEsc = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Scoped docs edit (tier escalation)',
      summary: 'Edit docs/README.md only',
      targetPaths: ['docs/README.md'],
    });
    const devEsc = await orch.startDevRun(pEsc.run.runId);
    seedCompletedRemoteTask({
      jobId: devEsc.jobId!,
      requestId: `self_dev:${devEsc.runId}`,
      gitReceipt: makeReceipt({
        jobId: devEsc.jobId!,
        requestId: `self_dev:${devEsc.runId}`,
        workspaceDir: devEsc.worktreePath!,
        branchName: devEsc.branchName!,
        changedPaths: ['docs/README.md', 'apps/brain/src/other.ts'],
      }),
    });

    await expect(
      orch.openPullRequest(devEsc.runId, {
        changedPaths: ['docs/README.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: devEsc.branchName!,
        costUsdMicros: 100_000,
      }),
    ).rejects.toThrow(/diff_security_gate_rejected/);
    expect(prCalls).toHaveLength(0);
    expect(orch.getRun(devEsc.runId)?.state).toBe('ABORTED');

    // Case 2: Happy path uses execution receipt changedPaths even when caller omits changedPaths
    const pOk = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Valid docs edit',
      summary: 'Edit docs/README.md',
      targetPaths: ['docs/README.md'],
    });
    const devOk = await orch.startDevRun(pOk.run.runId);
    seedCompletedRemoteTask({
      jobId: devOk.jobId!,
      requestId: `self_dev:${devOk.runId}`,
      gitReceipt: makeReceipt({
        jobId: devOk.jobId!,
        requestId: `self_dev:${devOk.runId}`,
        workspaceDir: devOk.worktreePath!,
        branchName: devOk.branchName!,
        changedPaths: ['docs/README.md'],
      }),
    });

    const opened = await orch.openPullRequest(devOk.runId, {
      deterministicVerifyPassed: true,
      worktreeIsolated: true,
      targetBranch: devOk.branchName!,
      costUsdMicros: 100_000,
    });
    expect(opened.state).toBe('PR_OPEN');
    expect(prCalls).toHaveLength(1);
    expect(prCalls[0]?.changedPaths).toEqual(['docs/README.md']);
  });

  it('fails closed on missing receipt, cross-job replay, dirty worktree, no new commit, or symlink receipt', async () => {
    const { orch, prCalls } = makeOrchestrator();

    const startRun = async (title: string) => {
      const p = orch.detectAndPropose({
        trigger: OWNER_TRIGGER,
        title,
        summary: title,
        targetPaths: ['docs/README.md'],
      });
      return orch.startDevRun(p.run.runId);
    };

    // 1. Missing remote task / receipt
    const rMissing = await startRun('Missing receipt');
    await expect(
      orch.openPullRequest(rMissing.runId, {
        changedPaths: ['docs/README.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: rMissing.branchName!,
        costUsdMicros: 10_000,
      }),
    ).rejects.toThrow(/missing_execution_git_receipt/);

    // 2. Cross-job / wrong requestId receipt binding mismatch
    const rCross = await startRun('Cross-job receipt');
    seedCompletedRemoteTask({
      jobId: rCross.jobId!,
      requestId: `self_dev:${rCross.runId}`,
      gitReceipt: makeReceipt({
        jobId: 'job_some_other_run',
        requestId: `self_dev:${rCross.runId}`,
        workspaceDir: rCross.worktreePath!,
        branchName: rCross.branchName!,
        changedPaths: ['docs/README.md'],
      }),
    });
    await expect(
      orch.openPullRequest(rCross.runId, {
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: rCross.branchName!,
        costUsdMicros: 10_000,
      }),
    ).rejects.toThrow(/execution_receipt_binding_mismatch/);

    // 3. Dirty worktree
    const rDirty = await startRun('Dirty worktree');
    seedCompletedRemoteTask({
      jobId: rDirty.jobId!,
      requestId: `self_dev:${rDirty.runId}`,
      gitReceipt: makeReceipt({
        jobId: rDirty.jobId!,
        requestId: `self_dev:${rDirty.runId}`,
        workspaceDir: rDirty.worktreePath!,
        branchName: rDirty.branchName!,
        worktreeClean: false,
        dirtyPaths: ['docs/untracked.md'],
        changedPaths: ['docs/README.md'],
      }),
    });
    await expect(
      orch.openPullRequest(rDirty.runId, {
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: rDirty.branchName!,
        costUsdMicros: 10_000,
      }),
    ).rejects.toThrow(/execution_worktree_dirty/);

    // 4. No new commit (headCommit === baseCommit)
    const rNoCommit = await startRun('No new commit');
    seedCompletedRemoteTask({
      jobId: rNoCommit.jobId!,
      requestId: `self_dev:${rNoCommit.runId}`,
      gitReceipt: makeReceipt({
        jobId: rNoCommit.jobId!,
        requestId: `self_dev:${rNoCommit.runId}`,
        workspaceDir: rNoCommit.worktreePath!,
        branchName: rNoCommit.branchName!,
        baseCommit: 'c'.repeat(40),
        headCommit: 'c'.repeat(40),
        changedPaths: ['docs/README.md'],
      }),
    });
    await expect(
      orch.openPullRequest(rNoCommit.runId, {
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: rNoCommit.branchName!,
        costUsdMicros: 10_000,
      }),
    ).rejects.toThrow(/execution_no_new_commit/);

    // 5. Execution-domain symlink detected
    const rSym = await startRun('Symlink detected');
    seedCompletedRemoteTask({
      jobId: rSym.jobId!,
      requestId: `self_dev:${rSym.runId}`,
      gitReceipt: makeReceipt({
        jobId: rSym.jobId!,
        requestId: `self_dev:${rSym.runId}`,
        workspaceDir: rSym.worktreePath!,
        branchName: rSym.branchName!,
        changedPaths: ['docs/README.md'],
        symlinkPaths: ['docs/README.md'],
      }),
    });
    await expect(
      orch.openPullRequest(rSym.runId, {
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: rSym.branchName!,
        costUsdMicros: 10_000,
      }),
    ).rejects.toThrow(/symlink_path_forbidden/);

    expect(prCalls).toHaveLength(0);
  });
});
