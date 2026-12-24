import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createFixedClock,
  type SelfEvoTriggerInput,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { acquireTestLease } from './test-lease.js';
import {
  SelfEvoOrchestrator,
  type SelfEvoExecutionPort,
  type SelfEvoOpenPrRequest,
  type SelfEvoOpenPrResult,
  type SelfEvoPrPort,
  type SelfEvoStartDevRequest,
  type SelfEvoStartDevResult,
} from '../self-evo-orchestrator.js';

class MockExecutionPort implements SelfEvoExecutionPort {
  public readonly calls: SelfEvoStartDevRequest[] = [];
  public failNext = false;
  public nextWorktreePath = '/tmp/worktrees/neeko-evo-t02';

  public async startSelfDev(req: SelfEvoStartDevRequest): Promise<SelfEvoStartDevResult> {
    this.calls.push(req);
    if (this.failNext) {
      this.failNext = false;
      throw new Error('mock_execution_start_failed');
    }
    return {
      jobId: `job_evo_t02_${this.calls.length}`,
      worktreePath: this.nextWorktreePath,
    };
  }
}

class MockPrPort implements SelfEvoPrPort {
  public async openPullRequest(_req: SelfEvoOpenPrRequest): Promise<SelfEvoOpenPrResult> {
    return { prNumber: 901, prUrl: 'https://example.invalid/pr/901' };
  }
}

const OWNER_TRIGGER: SelfEvoTriggerInput = {
  source: 'owner_instruction',
  trustLevel: 'owner_trusted',
  tainted: false,
  summary: 'Owner asks for bounded protocol change',
};

type LooseStartOptions = { approvalId?: string; ownerApproved?: boolean };

describe('T2 · L3 self-evo DeferredApproval binding', () => {
  let tmpDir: string;
  let store: SqliteBrainStore;
  let clock: ReturnType<typeof createFixedClock>;
  let execPort: MockExecutionPort;
  let prPort: MockPrPort;
  let orch: SelfEvoOrchestrator;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t02-evo-'));
    clock = createFixedClock('2026-12-24T10:00:00.000Z');
    store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    execPort = new MockExecutionPort();
    prPort = new MockPrPort();
    orch = new SelfEvoOrchestrator({
      brainStore: store,
      executionPort: execPort,
      prPort,
      clock,
      fuseConfig: {
        perRunMaxUsdMicros: 2_000_000,
        dailyMaxUsdMicros: 5_000_000,
        maxConcurrentSelfDev: 2,
        maxOpenPrs: 2,
        failureCooldownMs: 0,
      },
    });
  });

  afterEach(async () => {
    store.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function proposeL3(): { runId: string; approvalId: string | null } {
    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Update protocol schema',
      summary: 'Add field to agent-session protocol',
      targetPaths: ['packages/protocol/src/agent-session.ts'],
    });
    expect(proposed.accepted).toBe(true);
    expect(proposed.run.tier).toBe('L3');
    return { runId: proposed.run.runId, approvalId: proposed.run.approvalId };
  }

  function startL3(runId: string, opts: LooseStartOptions): Promise<unknown> {
    return orch.startDevRun(runId, opts as unknown as Parameters<SelfEvoOrchestrator['startDevRun']>[1]);
  }

  function resetRunState(runId: string, state: 'PROPOSED'): void {
    const runs = orch.listRuns();
    const mutated = runs.map((run) =>
      run.runId === runId ? { ...run, state, branchName: null, worktreePath: null, jobId: null } : run,
    );
    store.setSystemState('self_evo:runs', mutated);
  }

  it('detectAndPropose creates a pending L3 approval bound to argsSha256 and hides it from generic pending queue', () => {
    const { runId, approvalId } = proposeL3();
    expect(approvalId).toBeTruthy();
    expect(approvalId).toMatch(/^appr_self_evo_/);

    const approval = store.getApproval(approvalId!);
    expect(approval).not.toBeNull();
    expect(approval?.actionType).toBe('self_evo.start_dev_run');
    expect(approval?.target).toBe(runId);
    expect(approval?.status).toBe('pending');
    expect(approval?.riskLevel).toBe('high');
    expect(approval?.actionInvocation.actionName).toBe('self_evo.start_dev_run');
    expect(approval?.actionInvocation.arguments).toEqual({
      runId,
      tier: 'L3',
      targetPaths: ['packages/protocol/src/agent-session.ts'],
      summary: 'Add field to agent-session protocol',
    });

    const run = orch.getRun(runId)!;
    const canonical = JSON.stringify({
      runId,
      tier: run.tier,
      targetPaths: run.targetPaths,
      summary: run.summary,
    });
    const expectedSha = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    expect(approval?.payload).toMatchObject({
      kind: 'self_evo_l3',
      runId,
      tier: 'L3',
      argsSha256: expectedSha,
    });

    // Generic approval queue/snapshot must not expose control-plane self-evo approvals.
    expect(store.listPendingApprovals().some((a) => a.id === approvalId)).toBe(false);
  });

  it('rejects L3 start that only forges ownerApproved=true without a real approval record', async () => {
    const { runId } = proposeL3();
    await expect(startL3(runId, { ownerApproved: true })).rejects.toThrow(
      /l3_owner_approval_required/,
    );
    expect(execPort.calls).toHaveLength(0);
    expect(orch.getRun(runId)?.state).toBe('PROPOSED');
  });

  it('rejects L3 start with a nonexistent approvalId even when ownerApproved=true', async () => {
    const { runId } = proposeL3();
    await expect(
      startL3(runId, { approvalId: 'appr_missing', ownerApproved: true }),
    ).rejects.toThrow(/l3_approval_not_found/);
    expect(execPort.calls).toHaveLength(0);
    expect(orch.getRun(runId)?.state).toBe('PROPOSED');
  });

  it('rejects cross-run approval reuse without consuming the other run approval', async () => {
    const first = proposeL3();
    const second = proposeL3();
    expect(first.approvalId).toBeTruthy();
    expect(second.approvalId).toBeTruthy();
    expect(first.approvalId).not.toBe(second.approvalId);

    await expect(
      startL3(second.runId, { approvalId: first.approvalId!, ownerApproved: true }),
    ).rejects.toThrow(/l3_approval_binding_mismatch/);
    expect(execPort.calls).toHaveLength(0);
    expect(store.getApproval(first.approvalId!)?.status).toBe('pending');
    expect(store.getApproval(second.approvalId!)?.status).toBe('pending');
  });

  it('rejects a non-self-evo approval bound as run.approvalId without consuming it', async () => {
    const { runId } = proposeL3();
    store.createApproval({
      id: 'appr_email_foreign',
      actionType: 'email.send',
      target: 'owner@example.com',
      summary: 'Send email',
      riskLevel: 'high',
      status: 'pending',
      actionInvocation: { actionName: 'email.send', arguments: { to: 'owner@example.com' } },
      taskProgressId: null,
      sourceEventId: null,
      requestedAt: clock.nowIso(),
    });
    const runs = orch.listRuns();
    store.setSystemState(
      'self_evo:runs',
      runs.map((run) => (run.runId === runId ? { ...run, approvalId: 'appr_email_foreign' } : run)),
    );

    await expect(
      startL3(runId, { approvalId: 'appr_email_foreign', ownerApproved: true }),
    ).rejects.toThrow(/l3_approval_action_type_mismatch/);
    expect(execPort.calls).toHaveLength(0);
    expect(store.getApproval('appr_email_foreign')?.status).toBe('pending');
  });

  it('rejects L3 start when run parameters were modified after approval issuance', async () => {
    const { runId, approvalId } = proposeL3();
    const runs = orch.listRuns();
    store.setSystemState(
      'self_evo:runs',
      runs.map((run) =>
        run.runId === runId ? { ...run, summary: 'Tampered summary after approval' } : run,
      ),
    );

    await expect(
      startL3(runId, { approvalId: approvalId!, ownerApproved: true }),
    ).rejects.toThrow(/l3_approval_args_digest_mismatch/);
    expect(execPort.calls).toHaveLength(0);
    expect(store.getApproval(approvalId!)?.status).toBe('pending');
  });

  it('rejects executed approval replay after run is reset to PROPOSED', async () => {
    const { runId, approvalId } = proposeL3();
    const started = await orch.startDevRun(runId, { approvalId: approvalId ?? undefined });
    expect(started.state).toBe('DEV_RUNNING');
    expect(started.ownerApproved).toBe(true);
    expect(started.approvalId).toBe(approvalId);
    expect(store.getApproval(approvalId!)?.status).toBe('executed');
    expect(execPort.calls).toHaveLength(1);

    resetRunState(runId, 'PROPOSED');
    await expect(
      startL3(runId, { approvalId: approvalId!, ownerApproved: true }),
    ).rejects.toThrow(/l3_approval_not_usable/);
    expect(execPort.calls).toHaveLength(1);
    expect(store.getApproval(approvalId!)?.status).toBe('executed');
  });

  it('rejects executing approval replay without rewriting the approval status', async () => {
    const { runId, approvalId } = proposeL3();
    expect(store.claimApprovalForExecution(approvalId!, clock.nowIso())).toBe(true);
    await expect(
      startL3(runId, { approvalId: approvalId!, ownerApproved: true }),
    ).rejects.toThrow(/l3_approval_not_usable/);
    expect(execPort.calls).toHaveLength(0);
    expect(store.getApproval(approvalId!)?.status).toBe('executing');
  });

  it('marks approval failed when execution start fails and disallows reuse', async () => {
    const { runId, approvalId } = proposeL3();
    execPort.failNext = true;
    await expect(orch.startDevRun(runId, { approvalId: approvalId ?? undefined })).rejects.toThrow(
      /mock_execution_start_failed/,
    );
    expect(store.getApproval(approvalId!)?.status).toBe('failed');
    expect(orch.getRun(runId)?.state).toBe('ABORTED');

    resetRunState(runId, 'PROPOSED');
    await expect(
      startL3(runId, { approvalId: approvalId!, ownerApproved: true }),
    ).rejects.toThrow(/l3_approval_not_usable/);
    expect(execPort.calls).toHaveLength(1);
  });

  it('rejects approvalId on L1/L2 runs while keeping non-L3 start unchanged', async () => {
    const proposed = orch.detectAndPropose({
      trigger: OWNER_TRIGGER,
      title: 'Docs follow-up',
      summary: 'Update docs only',
      targetPaths: ['docs/CURRENT_STATE.md'],
    });
    expect(proposed.run.tier).toBe('L1');
    expect(proposed.run.approvalId).toBeNull();

    await expect(
      startL3(proposed.run.runId, { approvalId: 'appr_l1_forged', ownerApproved: true }),
    ).rejects.toThrow(/approval_not_applicable_for_non_l3/);
    expect(execPort.calls).toHaveLength(0);

    const started = await orch.startDevRun(proposed.run.runId);
    expect(started.state).toBe('DEV_RUNNING');
    expect(execPort.calls).toHaveLength(1);
  });
});