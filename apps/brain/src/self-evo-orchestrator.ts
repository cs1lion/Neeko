import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ExecutionGitReceiptSchema,
  ExecutionVerificationReceiptSchema,
  REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE,
  SelfEvoFuseConfigSchema,
  SelfEvoRunRecordSchema,
  SelfEvoTriggerInputSchema,
  canTransitionSelfEvoState,
  isTerminalSelfEvoState,
  systemClock,
  type AgentSessionStatus,
  type Clock,
  type ExecutionVerificationProfile,
  type ProjectionEventKind,
  type SelfEvoFuseConfig,
  type SelfEvoRunRecord,
  type SelfEvoState,
  type SelfEvoTier,
  type SelfEvoTriggerInput,
  type UnifiedProjectionBusPort,
} from '@neeko/protocol';
import type { SqliteBrainStore, StoredApprovalRecord } from './brain-store.js';
import {
  SELF_EVO_START_APPROVAL_ACTION_TYPE,
  assertSelfEvoDiffAllowed,
  classifySelfEvoTier,
  evaluateTaintFirewall,
  normalizeRepoPath,
} from './self-evo-guard.js';

/**
 * Wave 3 · Slice 3B — Self-Evolution Governance Orchestrator.
 *
 * Enforces the full Self-Evo state machine, Taint Firewall, Immutable Security
 * Core L4 hard-blocks, L3 DeferredApproval gate, worktree + PR-only isolation,
 * frequency/cooldown/USD fuses, and SQLite persistence via `system_state`.
 */

const RUNS_STATE_KEY = 'self_evo:runs';
const DAILY_USD_KEY_PREFIX = 'self_evo:daily_usd:';
const LAST_FAILURE_AT_KEY = 'self_evo:last_failure_at';
const SELF_EVO_BRANCH_PREFIX = 'neeko-evo/';
const SELF_EVO_L3_APPROVAL_KIND = 'self_evo_l3';

export interface SelfEvoStartApprovalArgs {
  readonly runId: string;
  readonly tier: SelfEvoTier;
  readonly targetPaths: readonly string[];
  readonly summary: string;
}

/** Canonical SHA-256 digest frozen into L3 DeferredApproval payload_json. */
export function computeSelfEvoStartArgsSha256(args: SelfEvoStartApprovalArgs): string {
  const canonical = JSON.stringify({
    runId: args.runId,
    tier: args.tier,
    targetPaths: [...args.targetPaths],
    summary: args.summary,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

function parseFrozenSelfEvoStartArgs(raw: unknown): SelfEvoStartApprovalArgs | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.runId !== 'string' ||
    (obj.tier !== 'L1' && obj.tier !== 'L2' && obj.tier !== 'L3' && obj.tier !== 'L4') ||
    !Array.isArray(obj.targetPaths) ||
    !obj.targetPaths.every((item) => typeof item === 'string') ||
    typeof obj.summary !== 'string'
  ) {
    return null;
  }
  return {
    runId: obj.runId,
    tier: obj.tier,
    targetPaths: obj.targetPaths as string[],
    summary: obj.summary,
  };
}

export interface SelfEvoStartDevRequest {
  readonly runId: string;
  readonly branchName: string;
  readonly mode: 'self_dev';
  readonly workspaceMode: 'git_worktree';
  readonly verificationProfile?: ExecutionVerificationProfile;
  readonly targetPaths: readonly string[];
  readonly summary: string;
  readonly budgetUsdMicros: number;
}

export interface SelfEvoStartDevResult {
  readonly jobId: string;
  readonly worktreePath: string;
  /** Actual branch created by the host (may differ from the requested name). */
  readonly branchName?: string;
}

export interface SelfEvoExecutionPort {
  startSelfDev(req: SelfEvoStartDevRequest): Promise<SelfEvoStartDevResult>;
}

export interface SelfEvoOpenPrRequest {
  readonly runId: string;
  readonly branchName: string;
  readonly baseBranch: 'main';
  readonly title: string;
  readonly body: string;
  readonly tier: SelfEvoTier;
  readonly changedPaths: readonly string[];
}

export interface SelfEvoOpenPrResult {
  readonly prNumber: number;
  readonly prUrl: string;
}

export interface SelfEvoPrPort {
  openPullRequest(req: SelfEvoOpenPrRequest): Promise<SelfEvoOpenPrResult>;
}

export interface SelfEvoFuseConfigInput {
  readonly perRunMaxUsdMicros: number;
  readonly dailyMaxUsdMicros: number;
  readonly maxConcurrentSelfDev?: number;
  readonly maxOpenPrs?: number;
  readonly failureCooldownMs?: number;
}

export interface SelfEvoOrchestratorOptions {
  readonly brainStore: SqliteBrainStore;
  readonly executionPort: SelfEvoExecutionPort;
  readonly prPort: SelfEvoPrPort;
  readonly fuseConfig: SelfEvoFuseConfigInput;
  readonly clock?: Clock;
  readonly projectionBus?: UnifiedProjectionBusPort;
  readonly dailyUsdBudgetMicros?: number | null;
}

export interface DetectAndProposeInput {
  readonly trigger: SelfEvoTriggerInput;
  readonly title: string;
  readonly summary: string;
  readonly targetPaths: readonly string[];
}

export interface DetectAndProposeResult {
  readonly accepted: boolean;
  readonly run: SelfEvoRunRecord;
  readonly reason?: string;
}

export interface StartDevRunOptions {
  readonly approvalId?: string;
}

export interface SelfEvoVerificationGates {
  readonly passed: number;
  readonly total: number;
}

export interface OpenPullRequestOutcome {
  /**
   * Deprecated caller-supplied hint; ignored by P0-B4a. Brain strictly gates
   * PR creation on the execution-domain `gitReceipt.changedPaths` bound to the
   * run's completed remote task.
   */
  readonly changedPaths?: readonly string[];
  /**
   * Deprecated caller-supplied hint; P0-B4b gates PR creation strictly on the
   * execution-domain `verificationReceipt` bound to `gitReceipt.headCommit`.
   * Explicit `false` still aborts fail-closed, while `true` never bypasses
   * execution-domain verification.
   */
  readonly deterministicVerifyPassed?: boolean;
  readonly worktreeIsolated: boolean;
  readonly targetBranch: string;
  readonly costUsdMicros: number;
  readonly body?: string;
  /** Deprecated caller-supplied hint; ignored by P0-B4b in favor of `verificationReceipt`. */
  readonly verificationGates?: SelfEvoVerificationGates;
}

export interface MarkMergedInfo {
  readonly prNumber: number;
  readonly prUrl: string;
}

export interface MarkDeployedVerifiedInfo {
  readonly postDeployVerifyPassed: boolean;
}

export interface AbortRunOptions {
  readonly recordCooldown?: boolean;
}

function mapStateToProjection(state: SelfEvoState): {
  readonly kind: ProjectionEventKind;
  readonly status: AgentSessionStatus;
} {
  switch (state) {
    case 'DETECTED':
    case 'PROPOSED':
      return { kind: 'session.started', status: 'queued' };
    case 'DEV_RUNNING':
    case 'MERGED':
      return { kind: 'session.progress', status: 'running' };
    case 'PR_OPEN':
      return { kind: 'session.waiting_approval', status: 'waiting_approval' };
    case 'DEPLOYED_VERIFIED':
      return { kind: 'session.completed', status: 'completed' };
    case 'ABORTED':
      return { kind: 'session.failed', status: 'failed' };
  }
}

export class SelfEvoOrchestrator {
  private readonly brainStore: SqliteBrainStore;
  private readonly executionPort: SelfEvoExecutionPort;
  private readonly prPort: SelfEvoPrPort;
  private readonly fuseConfig: SelfEvoFuseConfig;
  private readonly clock: Clock;
  private readonly projectionBus: UnifiedProjectionBusPort | null;
  private readonly dailyUsdBudgetMicros: number | null;
  private readonly inFlightRunIds = new Set<string>();
  private inFlightStartDevCount = 0;
  private inFlightOpenPrCount = 0;

  constructor(options: SelfEvoOrchestratorOptions) {
    this.brainStore = options.brainStore;
    this.executionPort = options.executionPort;
    this.prPort = options.prPort;
    this.fuseConfig = SelfEvoFuseConfigSchema.parse(options.fuseConfig);
    this.clock = options.clock ?? systemClock;
    this.projectionBus = options.projectionBus ?? null;
    this.dailyUsdBudgetMicros =
      options.dailyUsdBudgetMicros === undefined ? null : options.dailyUsdBudgetMicros;
  }

  public detectAndPropose(input: DetectAndProposeInput): DetectAndProposeResult {
    const trigger = SelfEvoTriggerInputSchema.parse(input.trigger);
    const nowIso = this.clock.nowIso();
    const runId = `evo_${crypto.randomUUID()}`;
    const tier = classifySelfEvoTier(input.targetPaths);
    const targetPaths = [...input.targetPaths];

    const makeBaseRun = (state: SelfEvoState, abortReason: string | null): SelfEvoRunRecord =>
      SelfEvoRunRecordSchema.parse({
        runId,
        state,
        tier,
        title: input.title,
        summary: input.summary,
        triggerSource: trigger.source,
        targetPaths,
        branchName: null,
        worktreePath: null,
        jobId: null,
        approvalId: null,
        ownerApproved: false,
        prNumber: null,
        prUrl: null,
        costUsdMicros: 0,
        abortReason,
        createdAt: nowIso,
        updatedAt: nowIso,
        endedAt: state === 'ABORTED' ? nowIso : null,
      });

    // 1. Taint Firewall
    const taintDecision = evaluateTaintFirewall(trigger);
    if (!taintDecision.allowed) {
      const aborted = makeBaseRun('ABORTED', taintDecision.reason);
      this.upsertRun(aborted);
      this.emitProjection(aborted);
      return { accepted: false, run: aborted, reason: taintDecision.reason };
    }

    // 2. L4 Immutable Security Core hard-block
    if (tier === 'L4') {
      const reason = 'l4_immutable_security_core_blocked';
      const aborted = makeBaseRun('ABORTED', reason);
      this.upsertRun(aborted);
      this.emitProjection(aborted);
      return { accepted: false, run: aborted, reason };
    }

    // 3. Frequency & budget fuses (do not overwrite lastFailureAtMs on fuse rejection)
    const fuseFailure = this.checkProposeFuses();
    if (fuseFailure !== null) {
      const aborted = makeBaseRun('ABORTED', fuseFailure);
      this.upsertRun(aborted);
      this.emitProjection(aborted);
      return { accepted: false, run: aborted, reason: fuseFailure };
    }

    // 4. Transition DETECTED -> PROPOSED
    if (!canTransitionSelfEvoState('DETECTED', 'PROPOSED')) {
      throw new Error('Invalid state transition: DETECTED -> PROPOSED');
    }

    // L3 proposals freeze their start arguments into a control-plane DeferredApproval.
    // The approval is consumed only by startDevRun (never by generic approval_decision).
    let approvalId: string | null = null;
    if (tier === 'L3') {
      approvalId = `appr_self_evo_${crypto.randomUUID()}`;
      const frozenArgs: SelfEvoStartApprovalArgs = {
        runId,
        tier,
        targetPaths,
        summary: input.summary,
      };
      const argsSha256 = computeSelfEvoStartArgsSha256(frozenArgs);
      this.brainStore.createApproval({
        id: approvalId,
        actionType: SELF_EVO_START_APPROVAL_ACTION_TYPE,
        target: runId,
        summary: `Approve L3 self-evo run: ${input.title}`.slice(0, 500),
        riskLevel: 'high',
        status: 'pending',
        actionInvocation: {
          actionName: SELF_EVO_START_APPROVAL_ACTION_TYPE,
          arguments: {
            runId,
            tier,
            targetPaths: [...targetPaths],
            summary: input.summary,
          },
        },
        taskProgressId: null,
        sourceEventId: null,
        requestedAt: nowIso,
        payload: {
          kind: SELF_EVO_L3_APPROVAL_KIND,
          runId,
          tier,
          argsSha256,
        },
      });
    }
    const proposed = SelfEvoRunRecordSchema.parse({
      ...makeBaseRun('PROPOSED', null),
      approvalId,
    });
    this.upsertRun(proposed);
    this.emitProjection(proposed);
    return { accepted: true, run: proposed };
  }

  public async startDevRun(
    runId: string,
    opts?: StartDevRunOptions,
  ): Promise<SelfEvoRunRecord> {
    if (this.inFlightRunIds.has(runId)) {
      throw new Error(`Self-evo run ${runId} already has a transition in flight`);
    }

    const run = this.requireRun(runId);

    if (!canTransitionSelfEvoState(run.state, 'DEV_RUNNING')) {
      throw new Error(`Cannot transition self-evo run ${runId} from ${run.state} to DEV_RUNNING`);
    }

    // Defense in depth: L4 must never execute
    if (run.tier === 'L4') {
      this.abortRun(runId, 'l4_immutable_security_core_blocked', { recordCooldown: false });
      throw new Error('l4_immutable_security_core_blocked');
    }

    // Re-check concurrency & daily budget fuses (including in-flight reservations)
    const startFuseFailure = this.checkStartDevFuses();
    if (startFuseFailure !== null) {
      throw new Error(startFuseFailure);
    }

    // L3 requires a real pending DeferredApproval bound to frozen argsSha256.
    let claimedApprovalId: string | null = null;
    if (run.tier === 'L3') {
      const approvalId = opts?.approvalId?.trim() ?? '';
      if (approvalId.length === 0) {
        throw new Error('l3_owner_approval_required');
      }
      const approval = this.brainStore.getApproval(approvalId);
      if (!approval) {
        throw new Error('l3_approval_not_found');
      }
      this.assertL3ApprovalBinding(run, approvalId, approval);
      if (approval.status !== 'pending') {
        throw new Error(`l3_approval_not_usable:${approval.status}`);
      }
      if (!this.brainStore.claimApprovalForExecution(approvalId, this.clock.nowIso())) {
        throw new Error('l3_approval_not_usable:claim_failed');
      }
      claimedApprovalId = approvalId;
    } else if ((opts?.approvalId?.trim() ?? '').length > 0) {
      throw new Error('approval_not_applicable_for_non_l3');
    }

    const branchName = `${SELF_EVO_BRANCH_PREFIX}${runId}`;
    if (branchName === 'main') {
      if (claimedApprovalId) {
        this.brainStore.finalizeApproval(
          claimedApprovalId,
          'failed',
          this.clock.nowIso(),
          undefined,
          'pr_only_target_branch_required',
        );
      }
      this.abortRun(runId, 'pr_only_target_branch_required', { recordCooldown: true });
      throw new Error('pr_only_target_branch_required');
    }

    // Reserve synchronously BEFORE the first await to eliminate TOCTOU races.
    this.inFlightRunIds.add(runId);
    this.inFlightStartDevCount += 1;
    try {
      let execResult: SelfEvoStartDevResult;
      const verificationProfile: ExecutionVerificationProfile =
        run.tier === 'L1' || run.tier === 'L3' ? run.tier : 'L2';
      try {
        execResult = await this.executionPort.startSelfDev({
          runId,
          branchName,
          mode: 'self_dev',
          workspaceMode: 'git_worktree',
          verificationProfile,
          targetPaths: [...run.targetPaths],
          summary: run.summary,
          budgetUsdMicros: this.fuseConfig.perRunMaxUsdMicros,
        });
      } catch (err) {
        this.abortRun(runId, 'execution_start_failed', { recordCooldown: true });
        throw err;
      }

      const worktreePath = execResult.worktreePath?.trim() ?? '';
      if (worktreePath.length === 0) {
        this.abortRun(runId, 'missing_worktree_isolation', { recordCooldown: true });
        throw new Error('missing_worktree_isolation');
      }

      const actualBranchName = execResult.branchName?.trim() || branchName;
      if (
        actualBranchName === 'main' ||
        !actualBranchName.startsWith(SELF_EVO_BRANCH_PREFIX)
      ) {
        this.abortRun(runId, 'pr_branch_not_self_evo', { recordCooldown: true });
        throw new Error('pr_branch_not_self_evo');
      }

      const nowIso = this.clock.nowIso();
      const updated = SelfEvoRunRecordSchema.parse({
        ...run,
        state: 'DEV_RUNNING',
        branchName: actualBranchName,
        worktreePath,
        jobId: execResult.jobId,
        // Server-derived audit marker: L3 only becomes ownerApproved by consuming
        // a verified approval; L1/L2 preserve the pre-existing value (false).
        ownerApproved: run.tier === 'L3' ? true : run.ownerApproved,
        approvalId: run.approvalId,
        updatedAt: nowIso,
      });
      this.upsertRun(updated);
      this.emitProjection(updated);
      if (claimedApprovalId) {
        this.brainStore.finalizeApproval(
          claimedApprovalId,
          'executed',
          nowIso,
          `self_evo_run_started:${runId}`,
        );
      }
      return updated;
    } catch (err) {
      if (claimedApprovalId) {
        this.brainStore.finalizeApproval(
          claimedApprovalId,
          'failed',
          this.clock.nowIso(),
          undefined,
          err instanceof Error ? err.message : String(err),
        );
      }
      throw err;
    } finally {
      this.inFlightStartDevCount -= 1;
      this.inFlightRunIds.delete(runId);
    }
  }

  private assertL3ApprovalBinding(
    run: SelfEvoRunRecord,
    approvalId: string,
    approval: StoredApprovalRecord,
  ): void {
    if (run.approvalId !== approvalId) {
      throw new Error('l3_approval_binding_mismatch');
    }
    if (approval.actionType !== SELF_EVO_START_APPROVAL_ACTION_TYPE) {
      throw new Error('l3_approval_action_type_mismatch');
    }
    if (approval.target !== run.runId) {
      throw new Error('l3_approval_target_mismatch');
    }
    const payload = approval.payload;
    if (
      !payload ||
      payload.kind !== SELF_EVO_L3_APPROVAL_KIND ||
      payload.runId !== run.runId ||
      payload.tier !== run.tier ||
      !isSha256Hex(payload.argsSha256)
    ) {
      throw new Error('l3_approval_payload_invalid');
    }
    if (approval.actionInvocation.actionName !== SELF_EVO_START_APPROVAL_ACTION_TYPE) {
      throw new Error('l3_approval_action_type_mismatch');
    }
    const frozenArgs = parseFrozenSelfEvoStartArgs(approval.actionInvocation.arguments);
    if (!frozenArgs) {
      throw new Error('l3_approval_args_invalid');
    }
    const frozenDigest = computeSelfEvoStartArgsSha256(frozenArgs);
    if (frozenDigest !== payload.argsSha256) {
      throw new Error('l3_approval_args_digest_mismatch');
    }
    const currentDigest = computeSelfEvoStartArgsSha256({
      runId: run.runId,
      tier: run.tier,
      targetPaths: run.targetPaths,
      summary: run.summary,
    });
    if (currentDigest !== payload.argsSha256) {
      throw new Error('l3_approval_args_digest_mismatch');
    }
  }

  public async openPullRequest(
    runId: string,
    outcome: OpenPullRequestOutcome,
  ): Promise<SelfEvoRunRecord> {
    if (this.inFlightRunIds.has(runId)) {
      throw new Error(`Self-evo run ${runId} already has a transition in flight`);
    }

    const run = this.requireRun(runId);

    if (!canTransitionSelfEvoState(run.state, 'PR_OPEN')) {
      throw new Error(`Cannot transition self-evo run ${runId} from ${run.state} to PR_OPEN`);
    }

    const abortAndThrow = (reason: string, detail?: string): never => {
      this.abortRun(runId, reason, { recordCooldown: true });
      throw new Error(detail ? `${reason}: ${detail}` : reason);
    };

    // Fail closed on NaN, negative, or non-finite cost BEFORE accounting or PR creation.
    if (!Number.isFinite(outcome.costUsdMicros) || outcome.costUsdMicros < 0) {
      abortAndThrow('invalid_cost_usd_micros');
    }

    this.inFlightRunIds.add(runId);
    this.inFlightOpenPrCount += 1;
    try {
      const dateStr = this.currentDateStr();
      const costDelta = Math.floor(outcome.costUsdMicros);

      // Accumulate cost into run, daily self-evo USD, and Brain daily USD usage
      const updatedCost = run.costUsdMicros + costDelta;
      this.addDailySelfEvoUsdMicros(dateStr, costDelta);
      this.brainStore.addDailyUsdUsage(dateStr, costDelta);

      const runWithCost = SelfEvoRunRecordSchema.parse({
        ...run,
        costUsdMicros: updatedCost,
        updatedAt: this.clock.nowIso(),
      });
      this.upsertRun(runWithCost);

      // Ordered fail-closed gates BEFORE calling prPort.openPullRequest
      const openPrCount =
        this.listRuns().filter((r) => r.state === 'PR_OPEN').length + this.inFlightOpenPrCount;
      if (openPrCount > this.fuseConfig.maxOpenPrs) {
        abortAndThrow('max_open_prs_reached');
      }

      if (
        outcome.costUsdMicros > this.fuseConfig.perRunMaxUsdMicros ||
        updatedCost > this.fuseConfig.perRunMaxUsdMicros
      ) {
        abortAndThrow('per_run_budget_exceeded');
      }

      if (this.getDailySelfEvoUsdMicros(dateStr) > this.fuseConfig.dailyMaxUsdMicros) {
        abortAndThrow('daily_self_evo_budget_exceeded');
      }

      if (this.dailyUsdBudgetMicros !== null) {
        const brainUsd = this.brainStore.getDailyUsdUsage(dateStr).costUsdMicros;
        if (brainUsd > this.dailyUsdBudgetMicros) {
          abortAndThrow('daily_brain_usd_budget_exceeded');
        }
      }

    if (!outcome.worktreeIsolated) {
      abortAndThrow('worktree_isolation_required');
    }

    const targetBranch = outcome.targetBranch.trim();
    if (targetBranch.length === 0 || targetBranch === 'main') {
      abortAndThrow('pr_only_target_branch_required');
    }

    if (outcome.deterministicVerifyPassed === false) {
      return abortAndThrow('deterministic_verify_failed');
    }

    const branchName = runWithCost.branchName?.trim() ?? '';
    if (branchName.length === 0 || branchName === 'main') {
      abortAndThrow('pr_only_target_branch_required');
    }
    if (targetBranch !== branchName) {
      abortAndThrow(
        'pr_branch_mismatch',
        `target=${targetBranch} actual=${branchName}`,
      );
    }

    // P0-B4a: fail-closed execution-domain Git receipt verification.
    // Never trust caller-supplied `outcome.changedPaths`; require an
    // authenticated receipt bound to this run's completed remote task.
    const jobId = runWithCost.jobId?.trim() ?? '';
    if (jobId.length === 0) {
      abortAndThrow('missing_execution_git_receipt', 'missing_job_id');
    }
    const remoteTask = this.brainStore.getRemoteTask(jobId);
    if (!remoteTask) {
      return abortAndThrow('missing_execution_git_receipt', `remote_task_not_found:${jobId}`);
    }
    const expectedRequestId = `self_dev:${runId}`;
    if (remoteTask.requestId !== expectedRequestId) {
      return abortAndThrow(
        'execution_receipt_binding_mismatch',
        `task_request_id=${remoteTask.requestId} expected=${expectedRequestId}`,
      );
    }
    if (remoteTask.status !== 'completed') {
      return abortAndThrow('execution_task_not_completed', `status=${remoteTask.status}`);
    }
    const parsedReceipt = ExecutionGitReceiptSchema.safeParse(remoteTask.gitReceipt);
    if (!parsedReceipt.success) {
      return abortAndThrow('missing_execution_git_receipt', 'receipt_missing_or_invalid');
    }
    const receipt = parsedReceipt.data;
    if (receipt.jobId !== jobId) {
      abortAndThrow(
        'execution_receipt_binding_mismatch',
        `receipt_job_id=${receipt.jobId} expected=${jobId}`,
      );
    }
    if (receipt.requestId !== expectedRequestId) {
      abortAndThrow(
        'execution_receipt_binding_mismatch',
        `receipt_request_id=${receipt.requestId ?? 'missing'} expected=${expectedRequestId}`,
      );
    }
    if (receipt.branchName !== branchName) {
      abortAndThrow(
        'execution_receipt_branch_mismatch',
        `receipt=${receipt.branchName} expected=${branchName}`,
      );
    }
    const worktreePath = runWithCost.worktreePath?.trim() ?? '';
    if (worktreePath.length > 0 && receipt.workspaceDir.trim() !== worktreePath) {
      abortAndThrow(
        'execution_receipt_workspace_mismatch',
        `receipt=${receipt.workspaceDir} expected=${worktreePath}`,
      );
    }
    if (!receipt.worktreeClean || receipt.dirtyPaths.length > 0) {
      abortAndThrow(
        'execution_worktree_dirty',
        receipt.dirtyPaths.slice(0, 5).join(',') || 'worktree_not_clean',
      );
    }
    if (receipt.headCommit.toLowerCase() === receipt.baseCommit.toLowerCase()) {
      abortAndThrow('execution_no_new_commit', receipt.headCommit);
    }
    if (receipt.symlinkPaths.length > 0) {
      abortAndThrow('symlink_path_forbidden', receipt.symlinkPaths[0]);
    }

    const authoritativeChangedPaths = receipt.changedPaths;

    const diffGate = assertSelfEvoDiffAllowed(
      authoritativeChangedPaths,
      runWithCost.tier,
      runWithCost.targetPaths,
    );
    if (!diffGate.allowed) {
      abortAndThrow(
        diffGate.targetScopeRejected === true
          ? 'diff_target_scope_rejected'
          : 'diff_security_gate_rejected',
        diffGate.reason,
      );
    }

    // Local defense-in-depth symlink/junction hardening when Brain shares the
    // worktree filesystem; remote worktrees are already checked by the execution
    // domain and surfaced via `receipt.symlinkPaths`.
    if (worktreePath.length > 0 && fs.existsSync(worktreePath)) {
      const worktreeRealRoot = fs.realpathSync(worktreePath);
      for (const rawPath of authoritativeChangedPaths) {
        const norm = normalizeRepoPath(rawPath);
        if (!norm.ok) continue;
        const segments = norm.normalized.split('/');
        let cursor = worktreePath;
        let symlinkHit = false;
        for (const segment of segments) {
          cursor = path.join(cursor, segment);
          try {
            const stat = fs.lstatSync(cursor);
            if (stat.isSymbolicLink()) {
              symlinkHit = true;
              break;
            }
          } catch {
            break;
          }
        }
        if (symlinkHit) {
          abortAndThrow('symlink_path_forbidden', norm.normalized);
        }
        try {
          const targetReal = fs.realpathSync(path.join(worktreePath, ...segments));
          const rel = path.relative(worktreeRealRoot, targetReal);
          if (rel.startsWith('..') || path.isAbsolute(rel)) {
            abortAndThrow('worktree_path_escape_forbidden', norm.normalized);
          }
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code !== 'ENOENT') throw err;
        }
      }
    }

    // P0-B4b: fail-closed execution-domain deterministic verification receipt.
    // Independently verify required commands for the actual diff tier against
    // the exact `gitReceipt.headCommit`, ignoring caller `deterministicVerifyPassed: true`
    // and `verificationGates` claims.
    const parsedVerify = ExecutionVerificationReceiptSchema.safeParse(
      remoteTask.verificationReceipt,
    );
    if (!parsedVerify.success) {
      return abortAndThrow(
        'missing_execution_verification_receipt',
        'verification_receipt_missing_or_invalid',
      );
    }
    const vReceipt = parsedVerify.data;
    if (vReceipt.jobId !== jobId) {
      return abortAndThrow(
        'execution_verification_binding_mismatch',
        `verify_job_id=${vReceipt.jobId} expected=${jobId}`,
      );
    }
    if (vReceipt.requestId !== expectedRequestId) {
      return abortAndThrow(
        'execution_verification_binding_mismatch',
        `verify_request_id=${vReceipt.requestId ?? 'missing'} expected=${expectedRequestId}`,
      );
    }
    if (vReceipt.branchName !== branchName) {
      return abortAndThrow(
        'execution_verification_binding_mismatch',
        `verify_branch=${vReceipt.branchName} expected=${branchName}`,
      );
    }
    if (worktreePath.length > 0 && vReceipt.workspaceDir.trim() !== worktreePath) {
      return abortAndThrow(
        'execution_verification_binding_mismatch',
        `verify_workspace=${vReceipt.workspaceDir} expected=${worktreePath}`,
      );
    }
    if (vReceipt.headCommit.toLowerCase() !== receipt.headCommit.toLowerCase()) {
      return abortAndThrow(
        'execution_verification_commit_mismatch',
        `verify=${vReceipt.headCommit} git=${receipt.headCommit}`,
      );
    }
    if (
      vReceipt.postVerifyHeadCommit.toLowerCase() !== receipt.headCommit.toLowerCase() ||
      !vReceipt.postVerifyWorktreeClean
    ) {
      return abortAndThrow(
        'execution_verification_worktree_mutated',
        `post_head=${vReceipt.postVerifyHeadCommit} clean=${String(vReceipt.postVerifyWorktreeClean)}`,
      );
    }

    const seenCmdIds = new Set<string>();
    const cmdById = new Map<string, (typeof vReceipt.commands)[number]>();
    let actualPassedCount = 0;
    for (const cmd of vReceipt.commands) {
      if (seenCmdIds.has(cmd.id)) {
        return abortAndThrow('deterministic_verify_failed', `duplicate_command:${cmd.id}`);
      }
      seenCmdIds.add(cmd.id);
      cmdById.set(cmd.id, cmd);
      if (cmd.passed && cmd.exitCode === 0 && !cmd.timedOut) {
        actualPassedCount += 1;
      }
    }
    if (
      !vReceipt.passed ||
      vReceipt.totalCount !== vReceipt.commands.length ||
      vReceipt.passedCount !== actualPassedCount ||
      actualPassedCount !== vReceipt.commands.length
    ) {
      return abortAndThrow(
        'deterministic_verify_failed',
        `execution_verify_${String(actualPassedCount)}_of_${String(vReceipt.commands.length)}`,
      );
    }

    const requiredTier: ExecutionVerificationProfile =
      diffGate.actualTier === 'L1' || diffGate.actualTier === 'L3' ? diffGate.actualTier : 'L2';
    const requiredCommandIds = REQUIRED_VERIFICATION_COMMANDS_BY_PROFILE[requiredTier];
    for (const reqId of requiredCommandIds) {
      const cmd = cmdById.get(reqId);
      if (!cmd || !cmd.passed || cmd.exitCode !== 0 || cmd.timedOut) {
        return abortAndThrow(
          'deterministic_verify_failed',
          `required_command_failed_or_missing:${reqId}`,
        );
      }
    }

    let prResult: SelfEvoOpenPrResult;
    try {
      prResult = await this.prPort.openPullRequest({
        runId,
        branchName,
        baseBranch: 'main',
        title: runWithCost.title,
        body: outcome.body ?? runWithCost.summary,
        tier: runWithCost.tier,
        changedPaths: [...authoritativeChangedPaths],
      });
    } catch (err) {
      this.abortRun(runId, 'pr_open_failed', { recordCooldown: true });
      throw err;
    }

      const nowIso = this.clock.nowIso();
      const prOpen = SelfEvoRunRecordSchema.parse({
        ...runWithCost,
        state: 'PR_OPEN',
        prNumber: prResult.prNumber,
        prUrl: prResult.prUrl,
        updatedAt: nowIso,
      });
      this.upsertRun(prOpen);
      this.emitProjection(prOpen);
      return prOpen;
    } finally {
      this.inFlightOpenPrCount -= 1;
      this.inFlightRunIds.delete(runId);
    }
  }

  public markMerged(runId: string, info: MarkMergedInfo): SelfEvoRunRecord {
    const run = this.requireRun(runId);

    if (!canTransitionSelfEvoState(run.state, 'MERGED')) {
      throw new Error(`Cannot transition self-evo run ${runId} from ${run.state} to MERGED`);
    }

    if (run.prNumber !== info.prNumber) {
      throw new Error(
        `PR number mismatch for self-evo run ${runId}: expected ${String(run.prNumber)}, got ${String(info.prNumber)}`,
      );
    }

    const nowIso = this.clock.nowIso();
    const merged = SelfEvoRunRecordSchema.parse({
      ...run,
      state: 'MERGED',
      prUrl: info.prUrl,
      updatedAt: nowIso,
    });
    this.upsertRun(merged);
    this.emitProjection(merged);
    return merged;
  }

  public markDeployedVerified(
    runId: string,
    info: MarkDeployedVerifiedInfo,
  ): SelfEvoRunRecord {
    const run = this.requireRun(runId);

    if (!canTransitionSelfEvoState(run.state, 'DEPLOYED_VERIFIED')) {
      throw new Error(
        `Cannot transition self-evo run ${runId} from ${run.state} to DEPLOYED_VERIFIED`,
      );
    }

    if (!info.postDeployVerifyPassed) {
      this.abortRun(runId, 'post_deploy_verify_failed', { recordCooldown: true });
      throw new Error('post_deploy_verify_failed');
    }

    const nowIso = this.clock.nowIso();
    const verified = SelfEvoRunRecordSchema.parse({
      ...run,
      state: 'DEPLOYED_VERIFIED',
      updatedAt: nowIso,
      endedAt: nowIso,
    });
    this.upsertRun(verified);
    this.emitProjection(verified);
    return verified;
  }

  public abortRun(
    runId: string,
    reason: string,
    opts?: AbortRunOptions,
  ): SelfEvoRunRecord {
    const run = this.requireRun(runId);

    if (isTerminalSelfEvoState(run.state) || !canTransitionSelfEvoState(run.state, 'ABORTED')) {
      throw new Error(`Cannot abort self-evo run ${runId} from terminal state ${run.state}`);
    }

    const nowIso = this.clock.nowIso();
    const aborted = SelfEvoRunRecordSchema.parse({
      ...run,
      state: 'ABORTED',
      abortReason: reason,
      updatedAt: nowIso,
      endedAt: nowIso,
    });
    this.upsertRun(aborted);

    if (opts?.recordCooldown === true) {
      this.brainStore.setSystemState(LAST_FAILURE_AT_KEY, this.clock.nowMs());
    }

    this.emitProjection(aborted);
    return aborted;
  }

  public getRun(runId: string): SelfEvoRunRecord | null {
    const runs = this.listRuns();
    return runs.find((r) => r.runId === runId) ?? null;
  }

  public listRuns(): SelfEvoRunRecord[] {
    const raw = this.brainStore.getSystemState<unknown>(RUNS_STATE_KEY);
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.map((item) => SelfEvoRunRecordSchema.parse(item));
  }

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  private requireRun(runId: string): SelfEvoRunRecord {
    const run = this.getRun(runId);
    if (!run) {
      throw new Error(`Self-evo run not found: ${runId}`);
    }
    return run;
  }

  private upsertRun(record: SelfEvoRunRecord): void {
    const runs = this.listRuns();
    const idx = runs.findIndex((r) => r.runId === record.runId);
    if (idx >= 0) {
      runs[idx] = record;
    } else {
      runs.push(record);
    }
    this.brainStore.setSystemState(RUNS_STATE_KEY, runs);
  }

  private currentDateStr(): string {
    return this.clock.nowIso().slice(0, 10);
  }

  private getDailySelfEvoUsdMicros(dateStr: string): number {
    const raw = this.brainStore.getSystemState<unknown>(`${DAILY_USD_KEY_PREFIX}${dateStr}`);
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
      return Math.floor(raw);
    }
    return 0;
  }

  private addDailySelfEvoUsdMicros(dateStr: string, deltaMicros: number): number {
    const next = this.getDailySelfEvoUsdMicros(dateStr) + Math.max(0, Math.floor(deltaMicros));
    this.brainStore.setSystemState(`${DAILY_USD_KEY_PREFIX}${dateStr}`, next);
    return next;
  }

  private getLastFailureAtMs(): number | null {
    const raw = this.brainStore.getSystemState<unknown>(LAST_FAILURE_AT_KEY);
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw;
    }
    return null;
  }

  private checkProposeFuses(): string | null {
    const runs = this.listRuns();
    const activeDevCount = runs.filter((r) => r.state === 'DEV_RUNNING').length + this.inFlightStartDevCount;
    if (activeDevCount >= this.fuseConfig.maxConcurrentSelfDev) {
      return 'max_concurrent_self_dev_reached';
    }

    const openPrCount = runs.filter((r) => r.state === 'PR_OPEN').length + this.inFlightOpenPrCount;
    if (openPrCount >= this.fuseConfig.maxOpenPrs) {
      return 'max_open_prs_reached';
    }

    const lastFailureAtMs = this.getLastFailureAtMs();
    if (
      lastFailureAtMs !== null &&
      this.clock.nowMs() - lastFailureAtMs < this.fuseConfig.failureCooldownMs
    ) {
      return 'failure_cooldown_active';
    }

    return this.checkDailyBudgetFuses();
  }

  private checkStartDevFuses(): string | null {
    const runs = this.listRuns();
    const activeDevCount = runs.filter((r) => r.state === 'DEV_RUNNING').length + this.inFlightStartDevCount;
    if (activeDevCount >= this.fuseConfig.maxConcurrentSelfDev) {
      return 'max_concurrent_self_dev_reached';
    }

    return this.checkDailyBudgetFuses();
  }

  private checkDailyBudgetFuses(): string | null {
    const dateStr = this.currentDateStr();
    const selfEvoUsd = this.getDailySelfEvoUsdMicros(dateStr);
    if (selfEvoUsd >= this.fuseConfig.dailyMaxUsdMicros) {
      return 'daily_self_evo_budget_exceeded';
    }

    if (this.dailyUsdBudgetMicros !== null) {
      const brainUsd = this.brainStore.getDailyUsdUsage(dateStr).costUsdMicros;
      if (brainUsd >= this.dailyUsdBudgetMicros) {
        return 'daily_brain_usd_budget_exceeded';
      }
    }

    return null;
  }

  private emitProjection(run: SelfEvoRunRecord): void {
    if (!this.projectionBus) {
      return;
    }
    const { kind, status } = mapStateToProjection(run.state);
    this.projectionBus.emit({
      kind,
      sessionId: run.runId,
      mode: 'self_dev',
      status,
      summary: run.abortReason ? `${run.title} (${run.abortReason})` : run.title,
      costUsdMicros: run.costUsdMicros,
      approvalId: run.approvalId,
      timestamp: run.updatedAt,
      payload: {
        selfEvoState: run.state,
        tier: run.tier,
        branchName: run.branchName,
        prNumber: run.prNumber,
        abortReason: run.abortReason,
      },
    });
  }
}
