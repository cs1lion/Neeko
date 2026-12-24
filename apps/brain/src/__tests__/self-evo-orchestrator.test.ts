import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  type SelfEvoRunRecord,
  type SelfEvoTriggerInput,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  SelfEvoOrchestrator,
  SqliteBrainStore,
  UnifiedProjectionBus,
  type SelfEvoExecutionPort,
  type SelfEvoOpenPrRequest,
  type SelfEvoOpenPrResult,
  type SelfEvoPrPort,
  type SelfEvoStartDevRequest,
  type SelfEvoStartDevResult,
} from '../index.js';
import { evaluateTaintFirewall } from '../self-evo-guard.js';

class MockExecutionPort implements SelfEvoExecutionPort {
  public readonly calls: SelfEvoStartDevRequest[] = [];
  public nextWorktreePath = '/tmp/worktrees/neeko-evo-1';
  public nextJobIdPrefix = 'job_evo_';
  public nextBranchName: string | undefined;

  public async startSelfDev(req: SelfEvoStartDevRequest): Promise<SelfEvoStartDevResult> {
    this.calls.push(req);
    return {
      jobId: `${this.nextJobIdPrefix}${this.calls.length}`,
      worktreePath: this.nextWorktreePath,
      ...(this.nextBranchName ? { branchName: this.nextBranchName } : {}),
    };
  }
}

class MockPrPort implements SelfEvoPrPort {
  public readonly calls: SelfEvoOpenPrRequest[] = [];
  public nextPrNumber = 101;

  public async openPullRequest(req: SelfEvoOpenPrRequest): Promise<SelfEvoOpenPrResult> {
    this.calls.push(req);
    const prNumber = this.nextPrNumber++;
    return {
      prNumber,
      prUrl: `https://github.com/neeko-ai/neeko-agent-base/pull/${prNumber}`,
    };
  }
}

const OWNER_TRIGGER: SelfEvoTriggerInput = {
  source: 'owner_instruction',
  trustLevel: 'owner_trusted',
  tainted: false,
  summary: 'Improve tokenizer performance and docs',
};

const TELEMETRY_TRIGGER: SelfEvoTriggerInput = {
  source: 'telemetry_aggregate',
  trustLevel: 'system_aggregate',
  tainted: false,
  anonymized: true,
  summary: 'Elevated p95 latency across fast-mind sessions',
  metricKey: 'brain.fast_mind.p95_ms',
};

describe('Wave 3 · Slice 3B — SelfEvoOrchestrator', () => {
  let tmpDir: string;
  let dbPath: string;
  let store: SqliteBrainStore;
  let clock: ReturnType<typeof createFixedClock>;
  let execPort: MockExecutionPort;
  let prPort: MockPrPort;
  let bus: UnifiedProjectionBus;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-self-evo-orch-'));
    dbPath = path.join(tmpDir, 'brain.sqlite');
    clock = createFixedClock('2026-12-14T10:00:00.000Z');
    store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    acquireTestLease(store);
    execPort = new MockExecutionPort();
    prPort = new MockPrPort();
    bus = new UnifiedProjectionBus();
  });

  afterEach(async () => {
    store.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function makeOrchestrator(overrides?: {
    perRunMaxUsdMicros?: number;
    dailyMaxUsdMicros?: number;
    maxConcurrentSelfDev?: number;
    maxOpenPrs?: number;
    failureCooldownMs?: number;
    dailyUsdBudgetMicros?: number | null;
    brainStore?: SqliteBrainStore;
  }): SelfEvoOrchestrator {
    return new SelfEvoOrchestrator({
      brainStore: overrides?.brainStore ?? store,
      executionPort: execPort,
      prPort,
      clock,
      projectionBus: bus,
      dailyUsdBudgetMicros: overrides?.dailyUsdBudgetMicros,
      fuseConfig: {
        perRunMaxUsdMicros: overrides?.perRunMaxUsdMicros ?? 2_000_000,
        dailyMaxUsdMicros: overrides?.dailyMaxUsdMicros ?? 5_000_000,
        maxConcurrentSelfDev: overrides?.maxConcurrentSelfDev ?? 1,
        maxOpenPrs: overrides?.maxOpenPrs ?? 2,
        failureCooldownMs: overrides?.failureCooldownMs ?? 30 * 60_000,
      },
    });
  }

  function seedGitReceipt(
    run: SelfEvoRunRecord,
    changedPaths: readonly string[],
    targetStore: SqliteBrainStore = store,
    opts?: { readonly verificationPassed?: boolean },
  ): void {
    const nowIso = clock.nowIso();
    const jobId = run.jobId!;
    const requestId = `self_dev:${run.runId}`;
    const verifyPassed = opts?.verificationPassed ?? true;
    const headCommit = 'b'.repeat(40);
    const cmdIds = [
      'ci_hygiene',
      'typecheck',
      'lint_arch',
      'eval_unit',
      'verify_closure',
    ] as const;
    const commands = cmdIds.map((id, idx) => {
      const ok = verifyPassed || idx > 0;
      return {
        id,
        command: `verify:${id}`,
        passed: ok,
        exitCode: ok ? 0 : 1,
        timedOut: false,
        startedAt: nowIso,
        endedAt: nowIso,
        durationMs: 100,
        outputTail: ok ? 'ok' : 'failed',
      };
    });
    const passedCount = commands.filter((c) => c.passed).length;
    targetStore.createRemoteTaskIdempotent({
      jobId,
      requestId,
      hostId: 'test-host',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'queued',
      summary: '',
      artifactRefs: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: '2026-12-20T10:00:00.000Z',
    });
    targetStore.transitionRemoteTaskStatus(jobId, 'completed', {
      summary: 'self_dev completed',
      gitReceipt: {
        jobId,
        requestId,
        workspaceDir: run.worktreePath!,
        branchName: run.branchName!,
        baseCommit: 'a'.repeat(40),
        headCommit,
        worktreeClean: true,
        dirtyPaths: [],
        changedPaths: [...changedPaths],
        symlinkPaths: [],
        collectedAt: nowIso,
      },
      verificationReceipt: {
        jobId,
        requestId,
        workspaceDir: run.worktreePath!,
        branchName: run.branchName!,
        headCommit,
        profile: 'L3',
        commands,
        passedCount,
        totalCount: commands.length,
        passed: verifyPassed,
        postVerifyHeadCommit: headCommit,
        postVerifyWorktreeClean: true,
        collectedAt: nowIso,
      },
    });
  }

  it('runs full L1/L2 happy path and persists across SqliteBrainStore reopen', async () => {
    const orch = makeOrchestrator();

    const proposed = orch.detectAndPropose({
      trigger: TELEMETRY_TRIGGER,
      title: 'Optimize FTS tokenizer allocations',
      summary: 'Reuse token buffer in fts-tokenizer',
      targetPaths: ['apps/brain/src/fts-tokenizer.ts', 'docs/CURRENT_STATE.md'],
    });
    expect(proposed.accepted).toBe(true);
    expect(proposed.run.state).toBe('PROPOSED');
    expect(proposed.run.tier).toBe('L2');

    const running = await orch.startDevRun(proposed.run.runId);
    expect(running.state).toBe('DEV_RUNNING');
    expect(running.branchName).toBe(`neeko-evo/${proposed.run.runId}`);
    expect(running.worktreePath).toBe('/tmp/worktrees/neeko-evo-1');
    expect(execPort.calls).toHaveLength(1);
    expect(execPort.calls[0]?.mode).toBe('self_dev');
    expect(execPort.calls[0]?.workspaceMode).toBe('git_worktree');

    seedGitReceipt(running, ['apps/brain/src/fts-tokenizer.ts', 'docs/CURRENT_STATE.md']);
    const prOpen = await orch.openPullRequest(proposed.run.runId, {
      changedPaths: ['apps/brain/src/fts-tokenizer.ts', 'docs/CURRENT_STATE.md'],
      deterministicVerifyPassed: true,
      worktreeIsolated: true,
      targetBranch: running.branchName!,
      costUsdMicros: 750_000,
    });
    expect(prOpen.state).toBe('PR_OPEN');
    expect(prOpen.prNumber).toBe(101);
    expect(prOpen.costUsdMicros).toBe(750_000);
    expect(prPort.calls).toHaveLength(1);
    expect(prPort.calls[0]?.baseBranch).toBe('main');
    expect(store.getDailyUsdUsage('2026-12-14').costUsdMicros).toBe(750_000);

    const merged = orch.markMerged(proposed.run.runId, {
      prNumber: 101,
      prUrl: prOpen.prUrl!,
    });
    expect(merged.state).toBe('MERGED');

    const verified = orch.markDeployedVerified(proposed.run.runId, {
      postDeployVerifyPassed: true,
    });
    expect(verified.state).toBe('DEPLOYED_VERIFIED');
    expect(verified.endedAt).toBe('2026-12-14T10:00:00.000Z');
    expect(bus.listRecent().length).toBeGreaterThanOrEqual(5);

    // Reopen SqliteBrainStore from disk and verify persistence
    store.close();
    const reopened = new SqliteBrainStore({ dbPath, clock });
    reopened.init();
    acquireTestLease(reopened);
    store = reopened;

    const orchAfterReopen = makeOrchestrator({ brainStore: reopened });
    const persisted = orchAfterReopen.getRun(proposed.run.runId);
    expect(persisted).not.toBeNull();
    expect(persisted?.state).toBe('DEPLOYED_VERIFIED');
    expect(persisted?.prNumber).toBe(101);
    expect(persisted?.costUsdMicros).toBe(750_000);
    expect(orchAfterReopen.listRuns()).toHaveLength(1);
  });

  it('uses the branch actually created by the host when the port reports it', async () => {
    const orch = makeOrchestrator();
    execPort.nextBranchName = 'neeko-evo/job_evo_1';

    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Host branch reconciliation',
      summary: 'Adapter returns the real sandbox branch',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const running = await orch.startDevRun(proposed.run.runId);

    expect(running.branchName).toBe('neeko-evo/job_evo_1');
    expect(execPort.calls[0]?.branchName).toBe(`neeko-evo/${proposed.run.runId}`);
  });

  it('rejects a host-created branch outside the self-evo prefix', async () => {
    const orch = makeOrchestrator();
    execPort.nextBranchName = 'main';

    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Unexpected host branch',
      summary: 'Sandbox must not return main',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });

    await expect(orch.startDevRun(proposed.run.runId)).rejects.toThrow(
      /pr_branch_not_self_evo/,
    );
    expect(orch.getRun(proposed.run.runId)?.state).toBe('ABORTED');
    expect(orch.getRun(proposed.run.runId)?.abortReason).toBe('pr_branch_not_self_evo');
  });

  it('rejects an open-pr receipt whose targetBranch differs from the actual run branch', async () => {
    const orch = makeOrchestrator();
    execPort.nextBranchName = 'neeko-evo/job_actual';

    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Branch receipt mismatch',
      summary: 'Caller must confirm the branch created for this run',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const running = await orch.startDevRun(proposed.run.runId);

    await expect(
      orch.openPullRequest(running.runId, {
        changedPaths: ['docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: 'neeko-evo/some-other-job',
        costUsdMicros: 100_000,
      }),
    ).rejects.toThrow(/pr_branch_mismatch/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(running.runId)?.state).toBe('ABORTED');
    expect(orch.getRun(running.runId)?.abortReason).toBe('pr_branch_mismatch');
  });

  it('runs the L1 isolated-worktree + 5/5 verification-gates PR path with explicit owner open-pr receipt and no auto push', async () => {
    const orch = makeOrchestrator({ failureCooldownMs: 0 });

    const digestTrigger: SelfEvoTriggerInput = {
      source: 'telemetry_aggregate',
      trustLevel: 'system_aggregate',
      tainted: false,
      anonymized: true,
      summary:
        'Aggregated telemetry exceeded baseline ratchet memory.fast_recall_p95_ms: actual=33 baseline=2.5 tolerance=1.5 sample_count=30.',
      metricKey: 'memory.fast_recall_p95_ms',
    };
    expect(evaluateTaintFirewall(digestTrigger).allowed).toBe(true);

    const proposed = orch.detectAndPropose({
      trigger: digestTrigger,
      title: 'Telemetry ratchet exceedance: memory.fast_recall_p95_ms',
      summary: 'L1 docs note for telemetry calibration follow-up',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(proposed.accepted).toBe(true);
    expect(proposed.run.tier).toBe('L1');
    expect(proposed.run.state).toBe('PROPOSED');
    // Proposal alone never auto-starts dev or opens/pushes a PR.
    expect(execPort.calls).toHaveLength(0);
    expect(prPort.calls).toHaveLength(0);

    const running = await orch.startDevRun(proposed.run.runId);
    expect(running.state).toBe('DEV_RUNNING');
    expect(running.worktreePath).toBe('/tmp/worktrees/neeko-evo-1');
    expect(running.branchName).toBe(`neeko-evo/${proposed.run.runId}`);
    expect(execPort.calls).toHaveLength(1);
    expect(execPort.calls[0]).toMatchObject({
      runId: proposed.run.runId,
      mode: 'self_dev',
      workspaceMode: 'git_worktree',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    // Starting dev still does not auto-open/push the PR; owner must send /open-pr receipt.
    expect(prPort.calls).toHaveLength(0);

    // Failing execution verification receipt (4/5 passed) is rejected fail-closed before prPort.
    seedGitReceipt(running, ['docs/CURRENT_STATE.md'], store, { verificationPassed: false });
    await expect(
      orch.openPullRequest(running.runId, {
        changedPaths: ['docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: running.branchName!,
        costUsdMicros: 100_000,
        verificationGates: { passed: 4, total: 5 },
      }),
    ).rejects.toThrow(/deterministic_verify_failed/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(running.runId)?.state).toBe('ABORTED');

    // 5/5 receipt on a fresh L1 run opens the PR through the explicit owner receipt.
    const second = orch.detectAndPropose({
      trigger: digestTrigger,
      title: 'Telemetry ratchet exceedance follow-up',
      summary: 'L1 docs calibration note',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(second.accepted).toBe(true);
    const secondDev = await orch.startDevRun(second.run.runId);
    seedGitReceipt(secondDev, ['docs/CURRENT_STATE.md']);
    const prOpen = await orch.openPullRequest(secondDev.runId, {
      changedPaths: ['docs/CURRENT_STATE.md'],
      deterministicVerifyPassed: true,
      worktreeIsolated: true,
      targetBranch: secondDev.branchName!,
      costUsdMicros: 100_000,
      verificationGates: { passed: 5, total: 5 },
    });
    expect(prOpen.state).toBe('PR_OPEN');
    expect(prOpen.tier).toBe('L1');
    expect(prPort.calls).toHaveLength(1);
    expect(prPort.calls[0]).toMatchObject({
      runId: secondDev.runId,
      branchName: secondDev.branchName,
      baseBranch: 'main',
      tier: 'L1',
      changedPaths: ['docs/CURRENT_STATE.md'],
    });
  });

  it('blocks digest-derived telemetry triggers when tainted, mismatched, or non-anonymized', () => {
    const orch = makeOrchestrator();
    const valid: SelfEvoTriggerInput = {
      source: 'telemetry_aggregate',
      trustLevel: 'system_aggregate',
      tainted: false,
      anonymized: true,
      summary: 'Aggregated telemetry exceeded ratchet tolerance',
      metricKey: 'memory.fast_recall_p95_ms',
    };
    expect(evaluateTaintFirewall(valid).allowed).toBe(true);

    const rejectedVariants: readonly SelfEvoTriggerInput[] = [
      { ...valid, tainted: true },
      { ...valid, trustLevel: 'owner_trusted' },
      { ...valid, trustLevel: 'untrusted' },
      { ...valid, anonymized: false },
      {
        source: 'telemetry_aggregate',
        trustLevel: 'system_aggregate',
        tainted: false,
        summary: 'Missing anonymized flag',
        metricKey: 'memory.fast_recall_p95_ms',
      },
      {
        source: 'external_web',
        trustLevel: 'system_aggregate',
        tainted: false,
        anonymized: true,
        summary: 'Unauthorized source spoofing aggregate fields',
        metricKey: 'memory.fast_recall_p95_ms',
      },
      {
        source: 'owner_instruction',
        trustLevel: 'owner_trusted',
        tainted: true,
        summary: 'Tainted owner message',
      },
    ];

    for (const trigger of rejectedVariants) {
      const firewall = evaluateTaintFirewall(trigger);
      expect(firewall.allowed).toBe(false);
      const result = orch.detectAndPropose({
        trigger,
        title: 'Rejected digest trigger',
        summary: 'Taint firewall must abort',
        targetPaths: ['docs/CURRENT_STATE.md'],
      });
      expect(result.accepted).toBe(false);
      expect(result.run.state).toBe('ABORTED');
      expect(result.run.abortReason).toContain('Blocked');
      expect(execPort.calls).toHaveLength(0);
      expect(prPort.calls).toHaveLength(0);
    }

    const accepted = orch.detectAndPropose({
      trigger: valid,
      title: 'Valid digest trigger',
      summary: 'Legal anonymized aggregate trigger',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(accepted.accepted).toBe(true);
    expect(accepted.run.triggerSource).toBe('telemetry_aggregate');
    expect(accepted.run.state).toBe('PROPOSED');
    expect(execPort.calls).toHaveLength(0);
    expect(prPort.calls).toHaveLength(0);
  });

  it('hard-blocks L4 Immutable Security Core at detectAndPropose including owner-auth.ts and diff gate', async () => {
    const orch = makeOrchestrator({ failureCooldownMs: 0 });

    for (const protectedPath of [
      'apps/brain/src/tools/ssrf-guard.ts',
      'apps/gateway/src/owner-auth.ts',
      'apps/gateway/src/feishu-webhook.ts',
      'apps/brain/src/self-evo-orchestrator.ts',
    ]) {
      const result = orch.detectAndPropose({
        trigger: OWNER_TRIGGER,
        title: `Attempt L4 edit on ${protectedPath}`,
        summary: 'Attempt to modify security core',
        targetPaths: [protectedPath],
      });
      expect(result.accepted, protectedPath).toBe(false);
      expect(result.reason, protectedPath).toBe('l4_immutable_security_core_blocked');
      expect(result.run.state, protectedPath).toBe('ABORTED');
      expect(result.run.tier, protectedPath).toBe('L4');
      expect(result.run.abortReason, protectedPath).toBe('l4_immutable_security_core_blocked');
    }
    expect(execPort.calls).toHaveLength(0);

    // Diff-stage hard block: an accepted L1 run cannot smuggle owner-auth.ts into its PR diff.
    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Docs change smuggling owner-auth',
      summary: 'Diff gate must block L4 path before PR',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(proposed.accepted).toBe(true);
    expect(proposed.run.tier).toBe('L1');
    const running = await orch.startDevRun(proposed.run.runId);
    seedGitReceipt(running, ['docs/CURRENT_STATE.md', 'apps/gateway/src/owner-auth.ts']);
    await expect(
      orch.openPullRequest(running.runId, {
        changedPaths: ['docs/CURRENT_STATE.md', 'apps/gateway/src/owner-auth.ts'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: running.branchName!,
        costUsdMicros: 100_000,
        verificationGates: { passed: 5, total: 5 },
      }),
    ).rejects.toThrow(/diff_security_gate_rejected/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(running.runId)?.state).toBe('ABORTED');
  });

  it('blocks changedPaths outside the run targetPaths before opening a PR', async () => {
    const orch = makeOrchestrator({ failureCooldownMs: 0 });
    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Docs target scope regression',
      summary: 'Only the approved current-state document may change',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(proposed.accepted).toBe(true);
    const running = await orch.startDevRun(proposed.run.runId);
    seedGitReceipt(running, ['docs/OTHER.md']);

    let rejection: string | null = null;
    try {
      await orch.openPullRequest(running.runId, {
        changedPaths: ['docs/OTHER.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: running.branchName!,
        costUsdMicros: 100_000,
        verificationGates: { passed: 5, total: 5 },
      });
    } catch (err) {
      rejection = err instanceof Error ? err.message : String(err);
    }

    const aborted = orch.getRun(running.runId);
    expect({
      rejection,
      state: aborted?.state,
      abortReason: aborted?.abortReason,
      prCalls: prPort.calls.length,
    }).toEqual({
      rejection: expect.stringMatching(/diff_target_scope_rejected/),
      state: 'ABORTED',
      abortReason: 'diff_target_scope_rejected',
      prCalls: 0,
    });
  });

  it('blocks whitespace-obfuscated changedPaths before opening a PR', async () => {
    const orch = makeOrchestrator({ failureCooldownMs: 0 });
    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Whitespace path identity regression',
      summary: 'Leading whitespace must not be trimmed into an approved path',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const running = await orch.startDevRun(proposed.run.runId);
    seedGitReceipt(running, [' docs/CURRENT_STATE.md']);

    let rejection: string | null = null;
    try {
      await orch.openPullRequest(running.runId, {
        changedPaths: [' docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: running.branchName!,
        costUsdMicros: 100_000,
        verificationGates: { passed: 5, total: 5 },
      });
    } catch (err) {
      rejection = err instanceof Error ? err.message : String(err);
    }

    expect(rejection).toMatch(/diff_security_gate_rejected/);
    expect(orch.getRun(running.runId)?.state).toBe('ABORTED');
    expect(orch.getRun(running.runId)?.abortReason).toBe('diff_security_gate_rejected');
    expect(prPort.calls).toHaveLength(0);
  });

  it('requires a bound DeferredApproval approvalId for L3 runs (T2)', async () => {
    const orch = makeOrchestrator();

    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Update protocol schema',
      summary: 'Add field to agent-session protocol',
      targetPaths: ['packages/protocol/src/agent-session.ts'],
    });
    expect(proposed.accepted).toBe(true);
    expect(proposed.run.tier).toBe('L3');
    expect(proposed.run.approvalId).toMatch(/^appr_self_evo_/);

    await expect(orch.startDevRun(proposed.run.runId)).rejects.toThrow(
      /l3_owner_approval_required/,
    );
    expect(execPort.calls).toHaveLength(0);
    expect(orch.getRun(proposed.run.runId)?.state).toBe('PROPOSED');

    const started = await orch.startDevRun(proposed.run.runId, {
      approvalId: proposed.run.approvalId!,
    });
    expect(started.state).toBe('DEV_RUNNING');
    expect(started.ownerApproved).toBe(true);
    expect(started.approvalId).toBe(proposed.run.approvalId);
    expect(execPort.calls).toHaveLength(1);
  });

  it('hard-blocks L4 Immutable Security Core at detectAndPropose without calling executionPort', () => {
    const orch = makeOrchestrator();

    const result = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Disable SSRF guard',
      summary: 'Attempt to modify security core',
      targetPaths: ['apps/brain/src/tools/ssrf-guard.ts'],
    });
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe('l4_immutable_security_core_blocked');
    expect(result.run.state).toBe('ABORTED');
    expect(result.run.tier).toBe('L4');
    expect(result.run.abortReason).toBe('l4_immutable_security_core_blocked');
    expect(execPort.calls).toHaveLength(0);
  });

  it('blocks tainted and external triggers via Taint Firewall and persists ABORTED audit record', () => {
    const orch = makeOrchestrator();

    const externalRes = orch.detectAndPropose({
      trigger: {
        source: 'external_github',
        trustLevel: 'untrusted',
        tainted: false,
        summary: 'PR comment requesting code edit',
      },
      title: 'External GitHub suggestion',
      summary: 'Should be blocked',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(externalRes.accepted).toBe(false);
    expect(externalRes.run.state).toBe('ABORTED');
    expect(externalRes.run.abortReason).toContain('Blocked');

    const taintedOwnerRes = orch.detectAndPropose({
      trigger: {
        source: 'owner_instruction',
        trustLevel: 'owner_trusted',
        tainted: true,
        summary: 'Tainted instruction',
      },
      title: 'Tainted owner instruction',
      summary: 'Should be blocked',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(taintedOwnerRes.accepted).toBe(false);
    expect(taintedOwnerRes.run.state).toBe('ABORTED');
    expect(taintedOwnerRes.run.abortReason).toContain('tainted');
    expect(execPort.calls).toHaveLength(0);
  });

  it('auto-aborts DEV_RUNNING diff touching Immutable Security Core BEFORE prPort.openPullRequest', async () => {
    const orch = makeOrchestrator({ failureCooldownMs: 0 });

    const p1 = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Docs update 1',
      summary: 'Update docs',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const r1 = await orch.startDevRun(p1.run.runId);
    seedGitReceipt(r1, ['docs/CURRENT_STATE.md', 'deploy/mcp-host/agentgateway.yaml']);
    await expect(
      orch.openPullRequest(r1.runId, {
        changedPaths: ['docs/CURRENT_STATE.md', 'deploy/mcp-host/agentgateway.yaml'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: r1.branchName!,
        costUsdMicros: 200_000,
      }),
    ).rejects.toThrow(/diff_security_gate_rejected/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(r1.runId)?.state).toBe('ABORTED');
    expect(orch.getRun(r1.runId)?.abortReason).toBe('diff_security_gate_rejected');

    const p2 = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Docs update 2',
      summary: 'Update docs',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const r2 = await orch.startDevRun(p2.run.runId);
    seedGitReceipt(r2, ['apps/brain/src/tools/ssrf-guard.ts']);
    await expect(
      orch.openPullRequest(r2.runId, {
        changedPaths: ['apps/brain/src/tools/ssrf-guard.ts'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: r2.branchName!,
        costUsdMicros: 150_000,
      }),
    ).rejects.toThrow(/diff_security_gate_rejected/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(r2.runId)?.state).toBe('ABORTED');
  });

  it('enforces PR-only branch, worktree isolation, deterministic verify, and prevents skipping PR_OPEN', async () => {
    const orch = makeOrchestrator({ failureCooldownMs: 0 });

    // 1. Direct-main targetBranch rejected
    const pMain = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Main branch attempt',
      summary: 'Should fail',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const rMain = await orch.startDevRun(pMain.run.runId);
    await expect(
      orch.openPullRequest(rMain.runId, {
        changedPaths: ['docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: 'main',
        costUsdMicros: 100_000,
      }),
    ).rejects.toThrow(/pr_only_target_branch_required/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(rMain.runId)?.state).toBe('ABORTED');

    // 2. worktreeIsolated: false rejected
    const pWt = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Non-worktree attempt',
      summary: 'Should fail',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const rWt = await orch.startDevRun(pWt.run.runId);
    await expect(
      orch.openPullRequest(rWt.runId, {
        changedPaths: ['docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: false,
        targetBranch: rWt.branchName!,
        costUsdMicros: 100_000,
      }),
    ).rejects.toThrow(/worktree_isolation_required/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(rWt.runId)?.state).toBe('ABORTED');

    // 3. Skipping PR_OPEN (DEV_RUNNING -> MERGED) rejected
    const pSkip = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Skip PR attempt',
      summary: 'Should fail',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const rSkip = await orch.startDevRun(pSkip.run.runId);
    expect(() =>
      orch.markMerged(rSkip.runId, {
        prNumber: 999,
        prUrl: 'https://github.com/neeko-ai/neeko-agent-base/pull/999',
      }),
    ).toThrow(/Cannot transition/);
    expect(orch.getRun(rSkip.runId)?.state).toBe('DEV_RUNNING');

    // Clean up rSkip so next check can run
    orch.abortRun(rSkip.runId, 'manual_abort');

    // 4. deterministicVerifyPassed: false rejected
    const pVerify = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Failed deterministic verify',
      summary: 'Should fail',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    const rVerify = await orch.startDevRun(pVerify.run.runId);
    await expect(
      orch.openPullRequest(rVerify.runId, {
        changedPaths: ['docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: false,
        worktreeIsolated: true,
        targetBranch: rVerify.branchName!,
        costUsdMicros: 50_000,
      }),
    ).rejects.toThrow(/deterministic_verify_failed/);
    expect(prPort.calls).toHaveLength(0);
    expect(orch.getRun(rVerify.runId)?.state).toBe('ABORTED');

    // 5. Missing worktreePath returned by executionPort aborts fail-closed
    execPort.nextWorktreePath = '   ';
    const pNoWt = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Missing worktree path',
      summary: 'Should fail',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    await expect(orch.startDevRun(pNoWt.run.runId)).rejects.toThrow(/missing_worktree_isolation/);
    expect(orch.getRun(pNoWt.run.runId)?.state).toBe('ABORTED');
  });

  it('enforces concurrency cap, open PR cap, failure cooldown, and per-run/daily USD fuses', async () => {
    const orch = makeOrchestrator({
      perRunMaxUsdMicros: 1_000_000,
      dailyMaxUsdMicros: 1_500_000,
      maxConcurrentSelfDev: 1,
      maxOpenPrs: 1,
      failureCooldownMs: 30 * 60_000,
    });

    // 1. Concurrent self_dev cap
    const p1 = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Run 1',
      summary: 'First run',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(p1.accepted).toBe(true);
    const r1 = await orch.startDevRun(p1.run.runId);

    const pConcurrent = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Concurrent run',
      summary: 'Should be blocked by concurrency fuse',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(pConcurrent.accepted).toBe(false);
    expect(pConcurrent.reason).toBe('max_concurrent_self_dev_reached');

    // 2. Open PR cap
    seedGitReceipt(r1, ['docs/CURRENT_STATE.md']);
    await orch.openPullRequest(r1.runId, {
      changedPaths: ['docs/CURRENT_STATE.md'],
      deterministicVerifyPassed: true,
      worktreeIsolated: true,
      targetBranch: r1.branchName!,
      costUsdMicros: 800_000,
    });

    const pOpenPr = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Second PR while first open',
      summary: 'Should be blocked by open PR fuse',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(pOpenPr.accepted).toBe(false);
    expect(pOpenPr.reason).toBe('max_open_prs_reached');

    // Merge & verify r1 to free PR_OPEN slot
    orch.markMerged(r1.runId, {
      prNumber: 101,
      prUrl: 'https://github.com/neeko-ai/neeko-agent-base/pull/101',
    });
    orch.markDeployedVerified(r1.runId, { postDeployVerifyPassed: true });

    // 3. Per-run budget fuse -> aborts + triggers failure cooldown
    const p2 = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Over-budget run',
      summary: 'Exceeds perRunMaxUsdMicros',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(p2.accepted).toBe(true);
    const r2 = await orch.startDevRun(p2.run.runId);

    await expect(
      orch.openPullRequest(r2.runId, {
        changedPaths: ['docs/CURRENT_STATE.md'],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: r2.branchName!,
        costUsdMicros: 1_200_000,
      }),
    ).rejects.toThrow(/per_run_budget_exceeded/);
    expect(prPort.calls).toHaveLength(1);

    // 4. Failure cooldown window active right after failure
    const pCooldown = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'During cooldown',
      summary: 'Should be blocked by cooldown',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(pCooldown.accepted).toBe(false);
    expect(pCooldown.reason).toBe('failure_cooldown_active');

    // 5. Advance past cooldown -> daily self-evo USD budget fuse still blocks (800k + 1200k = 2M >= 1.5M)
    clock.advanceMs(31 * 60_000);
    const pDaily = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'After cooldown over daily budget',
      summary: 'Should be blocked by daily self-evo budget',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(pDaily.accepted).toBe(false);
    expect(pDaily.reason).toBe('daily_self_evo_budget_exceeded');

    // 6. Next day resets self-evo daily budget, but Brain daily USD budget fuse still enforces
    clock.advanceMs(24 * 60 * 60_000);
    const nextDate = clock.nowIso().slice(0, 10);
    store.addDailyUsdUsage(nextDate, 3_000_000);

    const orchWithBrainCap = makeOrchestrator({
      dailyMaxUsdMicros: 5_000_000,
      dailyUsdBudgetMicros: 2_500_000,
    });
    const pBrainCap = orchWithBrainCap.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Over brain daily USD budget',
      summary: 'Should be blocked by daily_brain_usd_budget_exceeded',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(pBrainCap.accepted).toBe(false);
    expect(pBrainCap.reason).toBe('daily_brain_usd_budget_exceeded');
  });
});
