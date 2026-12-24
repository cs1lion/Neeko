import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE,
  createFixedClock,
  type ExecutionGitReceipt,
  type ExecutionVerificationCommandId,
  type ExecutionVerificationProfile,
  type ExecutionVerificationReceipt,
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
  summary: 'B4b execution verification receipt test',
};

function makeGitReceipt(overrides: Partial<ExecutionGitReceipt> = {}): ExecutionGitReceipt {
  return {
    jobId: 'job_b4b_1',
    requestId: 'self_dev:evo_1',
    workspaceDir: '/workspace/wt-job_b4b_1',
    branchName: 'neeko-evo/job_b4b_1',
    baseCommit: 'a'.repeat(40),
    headCommit: 'b'.repeat(40),
    worktreeClean: true,
    dirtyPaths: [],
    changedPaths: ['docs/README.md'],
    symlinkPaths: [],
    collectedAt: '2026-12-19T00:00:00.000Z',
    ...overrides,
  };
}

function makeVerificationReceipt(
  profile: ExecutionVerificationProfile,
  overrides: Partial<ExecutionVerificationReceipt> = {},
): ExecutionVerificationReceipt {
  const commandIds: readonly ExecutionVerificationCommandId[] =
    REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE[profile];
  const commands = commandIds.map((id) => ({
    id,
    command: `cmd:${id}`,
    passed: true,
    exitCode: 0,
    timedOut: false,
    startedAt: '2026-12-19T00:00:00.000Z',
    endedAt: '2026-12-19T00:00:01.000Z',
    durationMs: 1_000,
    outputTail: `${id} ok`,
  }));
  return {
    jobId: 'job_b4b_1',
    requestId: 'self_dev:evo_1',
    workspaceDir: '/workspace/wt-job_b4b_1',
    branchName: 'neeko-evo/job_b4b_1',
    headCommit: 'b'.repeat(40),
    profile,
    commands,
    passedCount: commands.length,
    totalCount: commands.length,
    passed: true,
    postVerifyHeadCommit: 'b'.repeat(40),
    postVerifyWorktreeClean: true,
    collectedAt: '2026-12-19T00:00:02.000Z',
    ...overrides,
  };
}

describe('P0-B4b Brain execution verification receipt persistence & fail-closed PR gate', () => {
  let tmpDir: string;
  let dbPath: string;
  let clock: ReturnType<typeof createFixedClock>;
  let store: SqliteBrainStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-b4b-brain-'));
    dbPath = path.join(tmpDir, 'brain.sqlite');
    clock = createFixedClock('2026-12-19T00:00:00.000Z');
    store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    acquireTestLease(store);
  });

  afterEach(async () => {
    store.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function seedCompletedTask(params: {
    jobId: string;
    requestId: string;
    gitReceipt: ExecutionGitReceipt;
    verificationReceipt?: ExecutionVerificationReceipt | null;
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
      expiresAt: '2026-12-20T00:00:00.000Z',
    });
    store.transitionRemoteTaskStatus(params.jobId, 'completed', {
      summary: 'finished',
      gitReceipt: params.gitReceipt,
      ...(params.verificationReceipt !== undefined
        ? { verificationReceipt: params.verificationReceipt }
        : {}),
    });
  }

  function makeOrchestrator(): {
    orch: SelfEvoOrchestrator;
    startRequests: SelfEvoStartDevRequest[];
    prCalls: SelfEvoOpenPrRequest[];
  } {
    const startRequests: SelfEvoStartDevRequest[] = [];
    const prCalls: SelfEvoOpenPrRequest[] = [];
    let seq = 0;
    const executionPort: SelfEvoExecutionPort = {
      async startSelfDev(req: SelfEvoStartDevRequest) {
        startRequests.push(req);
        seq += 1;
        const jobId = `job_b4b_${seq}`;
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
        return {
          prNumber: 500 + prCalls.length,
          prUrl: `https://github.com/cs1lion/Neeko/pull/${500 + prCalls.length}`,
        };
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
        maxOpenPrs: 4,
        failureCooldownMs: 0,
      },
    });
    return { orch, startRequests, prCalls };
  }

  it('persists verificationReceipt in SQLite v10 across reopen via callback and tasks.status reconcile', async () => {
    expect(store.inspectPragmas().userVersion).toBeGreaterThanOrEqual(10);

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

    // 1. Callback path
    await coordinator.submitTask({
      requestId: 'self_dev:evo_cb',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { prompt: 'cb', role: 'self_dev' },
    });
    const cbGit = makeGitReceipt({
      jobId: 'job_cb',
      requestId: 'self_dev:evo_cb',
      workspaceDir: '/workspace/wt-job_cb',
      branchName: 'neeko-evo/job_cb',
    });
    const cbVerify = makeVerificationReceipt('L1', {
      jobId: 'job_cb',
      requestId: 'self_dev:evo_cb',
      workspaceDir: '/workspace/wt-job_cb',
      branchName: 'neeko-evo/job_cb',
      headCommit: cbGit.headCommit,
      postVerifyHeadCommit: cbGit.headCommit,
    });
    const cbRes = await coordinator.handleTaskEvent({
      eventId: 'evt_b4b_cb',
      jobId: 'job_cb',
      requestId: 'self_dev:evo_cb',
      hostId: 'neeko-pc',
      timestamp: clock.nowIso(),
      kind: 'completed',
      summary: 'done via callback',
      gitReceipt: cbGit,
      verificationReceipt: cbVerify,
    });
    expect(cbRes.applied).toBe(true);
    expect(store.getRemoteTask('job_cb')?.verificationReceipt).toEqual(cbVerify);

    // 2. Reconcile path
    await coordinator.submitTask({
      requestId: 'self_dev:evo_poll',
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { prompt: 'poll', role: 'self_dev' },
    });
    clock.advanceMs(5_000);
    const pollGit = makeGitReceipt({
      jobId: 'job_poll',
      requestId: 'self_dev:evo_poll',
      workspaceDir: '/workspace/wt-job_poll',
      branchName: 'neeko-evo/job_poll',
      changedPaths: ['apps/brain/src/fts-tokenizer.ts'],
    });
    const pollVerify = makeVerificationReceipt('L2', {
      jobId: 'job_poll',
      requestId: 'self_dev:evo_poll',
      workspaceDir: '/workspace/wt-job_poll',
      branchName: 'neeko-evo/job_poll',
      headCommit: pollGit.headCommit,
      postVerifyHeadCommit: pollGit.headCommit,
    });
    pollStatus = {
      jobId: 'job_poll',
      status: 'completed',
      summary: 'done via poll',
      artifactRefs: [],
      workspaceDir: '/workspace/wt-job_poll',
      worktreeBranch: 'neeko-evo/job_poll',
      gitReceipt: pollGit,
      verificationReceipt: pollVerify,
      updatedAt: clock.nowIso(),
    };
    const reconciled = await coordinator.reconcileActiveTasks();
    expect(reconciled.reconciled).toBe(1);
    expect(store.getRemoteTask('job_poll')?.verificationReceipt).toEqual(pollVerify);

    // 3. Survives SQLite reopen
    store.close();
    const reopened = new SqliteBrainStore({ dbPath, clock });
    reopened.init();
    acquireTestLease(reopened);
    store = reopened;
    expect(store.getRemoteTask('job_cb')?.verificationReceipt).toEqual(cbVerify);
    expect(store.getRemoteTask('job_poll')?.verificationReceipt).toEqual(pollVerify);
  });

  it('opens PRs per actual diff tier (L1/L2/L3) without caller deterministicVerifyPassed, and passes verificationProfile to startSelfDev', async () => {
    const { orch, startRequests, prCalls } = makeOrchestrator();

    const cases: Array<{
      readonly targetPath: string;
      readonly expectedProfile: ExecutionVerificationProfile;
    }> = [
      { targetPath: 'docs/README.md', expectedProfile: 'L1' },
      { targetPath: 'apps/brain/src/fts-tokenizer.ts', expectedProfile: 'L2' },
      {
        targetPath: 'packages/protocol/src/agent-session.ts',
        expectedProfile: 'L3',
      },
    ];

    for (const tc of cases) {
      const prop = orch.detectAndPropose({
        trigger: OWNER_TRIGGER,
        title: `Valid ${tc.expectedProfile} run`,
        summary: `Edit ${tc.targetPath}`,
        targetPaths: [tc.targetPath],
      });
      expect(prop.accepted).toBe(true);
      const dev = await orch.startDevRun(
        prop.run.runId,
        tc.expectedProfile === 'L3' && prop.run.approvalId
          ? { approvalId: prop.run.approvalId }
          : undefined,
      );
      expect(startRequests[startRequests.length - 1]?.verificationProfile).toBe(tc.expectedProfile);

      const gitReceipt = makeGitReceipt({
        jobId: dev.jobId!,
        requestId: `self_dev:${dev.runId}`,
        workspaceDir: dev.worktreePath!,
        branchName: dev.branchName!,
        changedPaths: [tc.targetPath],
      });
      const verificationReceipt = makeVerificationReceipt(tc.expectedProfile, {
        jobId: dev.jobId!,
        requestId: `self_dev:${dev.runId}`,
        workspaceDir: dev.worktreePath!,
        branchName: dev.branchName!,
        headCommit: gitReceipt.headCommit,
        postVerifyHeadCommit: gitReceipt.headCommit,
      });
      seedCompletedTask({
        jobId: dev.jobId!,
        requestId: `self_dev:${dev.runId}`,
        gitReceipt,
        verificationReceipt,
      });

      const opened = await orch.openPullRequest(dev.runId, {
        worktreeIsolated: true,
        targetBranch: dev.branchName!,
        costUsdMicros: 50_000,
      });
      expect(opened.state).toBe('PR_OPEN');
    }

    expect(prCalls).toHaveLength(3);
  });

  it('fails closed even when caller spoofs deterministicVerifyPassed=true & 5/5 gates if execution verification receipt is missing, failed, insufficient for tier, commit-mismatched, or mutated', async () => {
    const { orch, prCalls } = makeOrchestrator();

    const startRun = async (targetPath: string, title: string) => {
      const p = orch.detectAndPropose({
        trigger: OWNER_TRIGGER,
        title,
        summary: title,
        targetPaths: [targetPath],
      });
      return orch.startDevRun(p.run.runId);
    };

    const spoofedCallerOutcome = (branchName: string) => ({
      changedPaths: ['docs/README.md'],
      deterministicVerifyPassed: true,
      verificationGates: { passed: 5, total: 5 },
      worktreeIsolated: true,
      targetBranch: branchName,
      costUsdMicros: 10_000,
    });

    // 1. Missing verificationReceipt
    const rMissing = await startRun('docs/README.md', 'Missing verify receipt');
    seedCompletedTask({
      jobId: rMissing.jobId!,
      requestId: `self_dev:${rMissing.runId}`,
      gitReceipt: makeGitReceipt({
        jobId: rMissing.jobId!,
        requestId: `self_dev:${rMissing.runId}`,
        workspaceDir: rMissing.worktreePath!,
        branchName: rMissing.branchName!,
      }),
    });
    await expect(
      orch.openPullRequest(rMissing.runId, spoofedCallerOutcome(rMissing.branchName!)),
    ).rejects.toThrow(/missing_execution_verification_receipt/);

    // 2. Verification command failed (exitCode 1)
    const rFailed = await startRun('docs/README.md', 'Failed verify command');
    const gFailed = makeGitReceipt({
      jobId: rFailed.jobId!,
      requestId: `self_dev:${rFailed.runId}`,
      workspaceDir: rFailed.worktreePath!,
      branchName: rFailed.branchName!,
    });
    const vFailed = makeVerificationReceipt('L1', {
      jobId: rFailed.jobId!,
      requestId: `self_dev:${rFailed.runId}`,
      workspaceDir: rFailed.worktreePath!,
      branchName: rFailed.branchName!,
      headCommit: gFailed.headCommit,
      postVerifyHeadCommit: gFailed.headCommit,
      passed: false,
      passedCount: 0,
      commands: [
        {
          id: 'ci_hygiene',
          command: 'node scripts/ci/check-hygiene.mjs',
          passed: false,
          exitCode: 1,
          timedOut: false,
          startedAt: '2026-12-19T00:00:00.000Z',
          endedAt: '2026-12-19T00:00:01.000Z',
          durationMs: 1_000,
          outputTail: 'hygiene failed',
        },
      ],
    });
    seedCompletedTask({
      jobId: rFailed.jobId!,
      requestId: `self_dev:${rFailed.runId}`,
      gitReceipt: gFailed,
      verificationReceipt: vFailed,
    });
    await expect(
      orch.openPullRequest(rFailed.runId, spoofedCallerOutcome(rFailed.branchName!)),
    ).rejects.toThrow(/deterministic_verify_failed/);

    // 3. L2 diff with only L1 verification commands (insufficient coverage)
    const rUnder = await startRun('apps/brain/src/fts-tokenizer.ts', 'Insufficient L1 verify for L2');
    const gUnder = makeGitReceipt({
      jobId: rUnder.jobId!,
      requestId: `self_dev:${rUnder.runId}`,
      workspaceDir: rUnder.worktreePath!,
      branchName: rUnder.branchName!,
      changedPaths: ['apps/brain/src/fts-tokenizer.ts'],
    });
    const vUnder = makeVerificationReceipt('L1', {
      jobId: rUnder.jobId!,
      requestId: `self_dev:${rUnder.runId}`,
      workspaceDir: rUnder.worktreePath!,
      branchName: rUnder.branchName!,
      headCommit: gUnder.headCommit,
      postVerifyHeadCommit: gUnder.headCommit,
    });
    seedCompletedTask({
      jobId: rUnder.jobId!,
      requestId: `self_dev:${rUnder.runId}`,
      gitReceipt: gUnder,
      verificationReceipt: vUnder,
    });
    await expect(
      orch.openPullRequest(rUnder.runId, spoofedCallerOutcome(rUnder.branchName!)),
    ).rejects.toThrow(/deterministic_verify_failed/);

    // 4. Commit mismatch between gitReceipt and verificationReceipt
    const rCommit = await startRun('docs/README.md', 'Commit mismatch');
    const gCommit = makeGitReceipt({
      jobId: rCommit.jobId!,
      requestId: `self_dev:${rCommit.runId}`,
      workspaceDir: rCommit.worktreePath!,
      branchName: rCommit.branchName!,
      headCommit: 'b'.repeat(40),
    });
    const vCommit = makeVerificationReceipt('L1', {
      jobId: rCommit.jobId!,
      requestId: `self_dev:${rCommit.runId}`,
      workspaceDir: rCommit.worktreePath!,
      branchName: rCommit.branchName!,
      headCommit: 'c'.repeat(40),
      postVerifyHeadCommit: 'c'.repeat(40),
    });
    seedCompletedTask({
      jobId: rCommit.jobId!,
      requestId: `self_dev:${rCommit.runId}`,
      gitReceipt: gCommit,
      verificationReceipt: vCommit,
    });
    await expect(
      orch.openPullRequest(rCommit.runId, spoofedCallerOutcome(rCommit.branchName!)),
    ).rejects.toThrow(/execution_verification_commit_mismatch/);

    // 5. Post-verify worktree mutated (dirty after verify)
    const rMut = await startRun('docs/README.md', 'Post-verify mutated');
    const gMut = makeGitReceipt({
      jobId: rMut.jobId!,
      requestId: `self_dev:${rMut.runId}`,
      workspaceDir: rMut.worktreePath!,
      branchName: rMut.branchName!,
    });
    const vMut = makeVerificationReceipt('L1', {
      jobId: rMut.jobId!,
      requestId: `self_dev:${rMut.runId}`,
      workspaceDir: rMut.worktreePath!,
      branchName: rMut.branchName!,
      headCommit: gMut.headCommit,
      postVerifyHeadCommit: gMut.headCommit,
      postVerifyWorktreeClean: false,
    });
    seedCompletedTask({
      jobId: rMut.jobId!,
      requestId: `self_dev:${rMut.runId}`,
      gitReceipt: gMut,
      verificationReceipt: vMut,
    });
    await expect(
      orch.openPullRequest(rMut.runId, spoofedCallerOutcome(rMut.branchName!)),
    ).rejects.toThrow(/execution_verification_worktree_mutated/);

    expect(prCalls).toHaveLength(0);
  });
});
