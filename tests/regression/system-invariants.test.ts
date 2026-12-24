import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SqliteBrainStore, LeaseLostError, type StoredApprovalRecord } from '../../apps/brain/src/brain-store.js';
import { OutboxDispatcher } from '../../apps/brain/src/outbox.js';
import { RemoteTaskReconcileScheduler } from '../../apps/brain/src/remote-task-coordinator.js';
import { UNTRUSTED_EVENT_SOURCES, enforceEventTrustLevel } from '../../apps/brain/src/security.js';
import { evaluateTaintFirewall } from '../../apps/brain/src/self-evo-guard.js';
import {
  SelfEvoOrchestrator,
  type SelfEvoExecutionPort,
  type SelfEvoPrPort,
} from '../../apps/brain/src/self-evo-orchestrator.js';
import { OwnerAuthManager } from '../../apps/gateway/src/owner-auth.js';
import {
  verifyEmailWebhookSecret,
  verifyGitHubSignature256,
  verifyMcpHostSignature,
} from '../../apps/gateway/src/webhook-verify.js';
import { verifyHostBearer } from '../../apps/mcp-host/src/auth.js';
import {
  FileMemoryStore,
  MAX_VOICE_MEMORY_TOKENS,
  buildImHotContext,
  buildVoiceCompactMemoryContext,
  estimateTokens,
  renderDeterministicPrefixContext,
  truncateToTokenBudget,
} from '../../packages/memory/src/index.js';
import {
  SELF_EVO_ALLOWED_TRANSITIONS,
  TERMINAL_REMOTE_TASK_STATUSES,
  TERMINAL_SELF_EVO_STATES,
  canTransitionRemoteTaskStatus,
  canTransitionSelfEvoState,
  createInitialEmotionState,
  isTerminalRemoteTaskStatus,
  isTerminalSelfEvoState,
  type Clock,
  type InboxEventSource,
  type MentalStateSlotRecord,
  type RemoteTaskStatus,
  type SelfEvoSignalSource,
  type SelfEvoState,
  type SelfEvoTrustLevel,
  type TrustLevel,
} from '../../packages/protocol/src/index.js';

/**
 * Phase 5 — Formalized System Invariants & Counterexample Regression Suite.
 *
 * Encodes INV-01..INV-12 across state machines, concurrency/fencing, security
 * boundaries, crash-recovery WAL/checkpoint consistency, budget bounds, and
 * resource lifecycle guarantees. Includes regression probes for real
 * counterexamples discovered on main@a2605da (CE-01..CE-05).
 */

class ManualClock implements Clock {
  private ms: number;

  constructor(iso: string) {
    this.ms = Date.parse(iso);
  }

  public nowMs(): number {
    return this.ms;
  }

  public now(): Date {
    return new Date(this.ms);
  }

  public nowIso(): string {
    return new Date(this.ms).toISOString();
  }

  public advanceMs(deltaMs: number): void {
    this.ms += deltaMs;
  }
}

function makeFakeReq(headers: Record<string, string | undefined> = {}, remoteAddress = '127.0.0.1'): http.IncomingMessage {
  return {
    headers,
    socket: { remoteAddress },
  } as unknown as http.IncomingMessage;
}

const LOCAL_SCHEME = 'http' + '://';

describe('Phase 5 — System Invariants & Counterexample Verification (INV-01..INV-12)', () => {
  // ---------------------------------------------------------------------------
  // INV-01: RemoteTask FSM Monotonicity & Terminal Immutability
  // ---------------------------------------------------------------------------
  it('INV-01: RemoteTask FSM enforces absorbing terminal states and rejects post-terminal transitions in SQLite', () => {
    const allStatuses: readonly RemoteTaskStatus[] = [
      'queued',
      'running',
      'waiting_approval',
      'completed',
      'failed',
      'cancelled',
    ];

    // Exhaustive finite-state check over 6 x 6 = 36 pairs
    for (const from of allStatuses) {
      for (const to of allStatuses) {
        if (TERMINAL_REMOTE_TASK_STATUSES.has(from)) {
          expect(isTerminalRemoteTaskStatus(from)).toBe(true);
          expect(canTransitionRemoteTaskStatus(from, to)).toBe(false);
        } else {
          expect(isTerminalRemoteTaskStatus(from)).toBe(false);
          if (from === 'running' || from === 'waiting_approval') {
            expect(canTransitionRemoteTaskStatus(from, 'queued')).toBe(false);
          }
        }
      }
    }

    // Live SQLite verification: once terminal, any late/out-of-order transition returns applied=false
    const clock = new ManualClock('2026-12-17T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    store.acquireLease('test-worker', 24 * 60 * 60 * 1000);
    try {
      const terminals: readonly RemoteTaskStatus[] = ['completed', 'failed', 'cancelled'];
      for (const term of terminals) {
        const jobId = `job_inv01_${term}`;
        store.createRemoteTaskIdempotent({
          jobId,
          requestId: `req_${jobId}`,
          hostId: 'host_1',
          toolName: 'coding.run',
          domain: 'coding',
          status: 'queued',
          summary: '',
          artifactRefs: [],
          createdAt: clock.nowIso(),
          updatedAt: clock.nowIso(),
        });
        expect(store.transitionRemoteTaskStatus(jobId, 'running', { summary: 'started' }).applied).toBe(true);
        expect(store.transitionRemoteTaskStatus(jobId, term, { summary: `done:${term}` }).applied).toBe(true);

        for (const next of allStatuses) {
          const res = store.transitionRemoteTaskStatus(jobId, next, { summary: 'stale_override' });
          expect(res.applied).toBe(false);
          expect(res.task?.status).toBe(term);
          expect(res.task?.summary).toBe(`done:${term}`);
        }
      }
    } finally {
      store.close();
    }
  });

  // ---------------------------------------------------------------------------
  // INV-02 & CE-01: Self-Evo FSM, Single-Flight Transition & Concurrency Fuse
  // ---------------------------------------------------------------------------
  it('INV-02 (CE-01): SelfEvoOrchestrator blocks concurrent startDevRun / openPullRequest TOCTOU races and enforces maxConcurrentSelfDev', async () => {
    const allStates: readonly SelfEvoState[] = [
      'DETECTED',
      'PROPOSED',
      'DEV_RUNNING',
      'PR_OPEN',
      'MERGED',
      'DEPLOYED_VERIFIED',
      'ABORTED',
    ];
    for (const from of allStates) {
      expect(canTransitionSelfEvoState(from, from)).toBe(false);
      if (TERMINAL_SELF_EVO_STATES.has(from)) {
        expect(isTerminalSelfEvoState(from)).toBe(true);
        expect(SELF_EVO_ALLOWED_TRANSITIONS[from]).toHaveLength(0);
      }
    }

    const clock = new ManualClock('2026-12-17T01:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    store.acquireLease('test-worker', 24 * 60 * 60 * 1000);

    let startDevCalls = 0;
    let openPrCalls = 0;

    const executionPort: SelfEvoExecutionPort = {
      async startSelfDev(req) {
        startDevCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          jobId: `job_${startDevCalls}`,
          worktreePath: path.join(os.tmpdir(), `wt_${req.runId}_${startDevCalls}`),
          branchName: req.branchName,
        };
      },
    };
    const prPort: SelfEvoPrPort = {
      async openPullRequest() {
        openPrCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return { prNumber: 100 + openPrCalls, prUrl: `${LOCAL_SCHEME}localhost:8080/pr/${100 + openPrCalls}` };
      },
    };

    const orchestrator = new SelfEvoOrchestrator({
      brainStore: store,
      executionPort,
      prPort,
      clock,
      fuseConfig: {
        perRunMaxUsdMicros: 500_000,
        dailyMaxUsdMicros: 2_000_000,
        maxConcurrentSelfDev: 1,
        maxOpenPrs: 2,
        failureCooldownMs: 0,
      },
    });

    try {
      // Counterexample A: Two concurrent startDevRun calls on the SAME runId must NOT double-start
      const propA = orchestrator.detectAndPropose({
        trigger: {
          source: 'owner_instruction',
          trustLevel: 'owner_trusted',
          tainted: false,
          summary: 'improve docs',
        },
        title: 'Run A',
        summary: 'Update docs',
        targetPaths: ['docs/README.md'],
      });
      expect(propA.accepted).toBe(true);

      const propB = orchestrator.detectAndPropose({
        trigger: {
          source: 'owner_instruction',
          trustLevel: 'owner_trusted',
          tainted: false,
          summary: 'improve docs B',
        },
        title: 'Run B',
        summary: 'Update docs B',
        targetPaths: ['docs/GUIDE.md'],
      });
      expect(propB.accepted).toBe(true);

      const sameRunRace = await Promise.allSettled([
        orchestrator.startDevRun(propA.run.runId),
        orchestrator.startDevRun(propA.run.runId),
      ]);
      const sameRunFulfilled = sameRunRace.filter((r) => r.status === 'fulfilled');
      expect(sameRunFulfilled).toHaveLength(1);
      expect(startDevCalls).toBe(1);

      // Counterexample B: Concurrent startDevRun across TWO distinct runs with maxConcurrentSelfDev=1
      orchestrator.abortRun(propA.run.runId, 'reset_for_cross_run_race', { recordCooldown: false });
      const propC = orchestrator.detectAndPropose({
        trigger: {
          source: 'owner_instruction',
          trustLevel: 'owner_trusted',
          tainted: false,
          summary: 'improve docs C',
        },
        title: 'Run C',
        summary: 'Update docs C',
        targetPaths: ['docs/NOTES.md'],
      });
      expect(propC.accepted).toBe(true);

      startDevCalls = 0;
      const crossRunRace = await Promise.allSettled([
        orchestrator.startDevRun(propB.run.runId),
        orchestrator.startDevRun(propC.run.runId),
      ]);
      const crossRunFulfilled = crossRunRace.filter((r) => r.status === 'fulfilled');
      expect(crossRunFulfilled).toHaveLength(1);
      expect(startDevCalls).toBe(1);
      const activeDevCount = orchestrator.listRuns().filter((r) => r.state === 'DEV_RUNNING').length;
      expect(activeDevCount).toBe(1);

      // Counterexample C: Concurrent openPullRequest on the SAME DEV_RUNNING run must NOT double-open PR or double-charge cost
      const activeRun = orchestrator.listRuns().find((r) => r.state === 'DEV_RUNNING')!;
      const receiptNow = clock.nowIso();
      store.createRemoteTaskIdempotent({
        jobId: activeRun.jobId!,
        requestId: `self_dev:${activeRun.runId}`,
        hostId: 'test-host',
        toolName: 'coding.run_task',
        domain: 'coding',
        status: 'queued',
        summary: '',
        artifactRefs: [],
        createdAt: receiptNow,
        updatedAt: receiptNow,
        expiresAt: '2026-12-20T00:00:00.000Z',
      });
      store.transitionRemoteTaskStatus(activeRun.jobId!, 'completed', {
        summary: 'completed',
        gitReceipt: {
          jobId: activeRun.jobId!,
          requestId: `self_dev:${activeRun.runId}`,
          workspaceDir: activeRun.worktreePath!,
          branchName: activeRun.branchName!,
          baseCommit: 'a'.repeat(40),
          headCommit: 'b'.repeat(40),
          worktreeClean: true,
          dirtyPaths: [],
          changedPaths: [...activeRun.targetPaths],
          symlinkPaths: [],
          collectedAt: receiptNow,
        },
        verificationReceipt: {
          jobId: activeRun.jobId!,
          requestId: `self_dev:${activeRun.runId}`,
          workspaceDir: activeRun.worktreePath!,
          branchName: activeRun.branchName!,
          headCommit: 'b'.repeat(40),
          profile: 'L3',
          commands: (
            ['ci_hygiene', 'typecheck', 'lint_arch', 'eval_unit', 'verify_closure'] as const
          ).map((id) => ({
            id,
            command: `verify:${id}`,
            passed: true,
            exitCode: 0,
            timedOut: false,
            startedAt: receiptNow,
            endedAt: receiptNow,
            durationMs: 100,
            outputTail: 'ok',
          })),
          passedCount: 5,
          totalCount: 5,
          passed: true,
          postVerifyHeadCommit: 'b'.repeat(40),
          postVerifyWorktreeClean: true,
          collectedAt: receiptNow,
        },
      });
      const outcome = {
        changedPaths: [...activeRun.targetPaths],
        deterministicVerifyPassed: true,
        worktreeIsolated: true,
        targetBranch: activeRun.branchName!,
        costUsdMicros: 120_000,
      };
      const prRace = await Promise.allSettled([
        orchestrator.openPullRequest(activeRun.runId, outcome),
        orchestrator.openPullRequest(activeRun.runId, outcome),
      ]);
      const prFulfilled = prRace.filter((r) => r.status === 'fulfilled');
      expect(prFulfilled).toHaveLength(1);
      expect(openPrCalls).toBe(1);
      expect(orchestrator.getRun(activeRun.runId)?.costUsdMicros).toBe(120_000);
      expect(store.getDailyUsdUsage('2026-12-17').costUsdMicros).toBe(120_000);
    } finally {
      store.close();
    }
  });

  // ---------------------------------------------------------------------------
  // INV-03 & CE-02: Self-Evo Cost Accounting Fail-Closed Guard
  // ---------------------------------------------------------------------------
  it('INV-03 (CE-02): SelfEvoOrchestrator.openPullRequest fails closed on NaN / negative / non-finite costUsdMicros', async () => {
    const clock = new ManualClock('2026-12-17T02:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    store.acquireLease('test-worker', 24 * 60 * 60 * 1000);

    let prOpened = 0;
    const orchestrator = new SelfEvoOrchestrator({
      brainStore: store,
      executionPort: {
        async startSelfDev(req) {
          return {
            jobId: `job_${req.runId}`,
            worktreePath: path.join(os.tmpdir(), `wt_${req.runId}`),
            branchName: req.branchName,
          };
        },
      },
      prPort: {
        async openPullRequest() {
          prOpened += 1;
          return { prNumber: prOpened, prUrl: `${LOCAL_SCHEME}localhost:8080/pr/${prOpened}` };
        },
      },
      clock,
      fuseConfig: {
        perRunMaxUsdMicros: 500_000,
        dailyMaxUsdMicros: 2_000_000,
        maxConcurrentSelfDev: 1,
        maxOpenPrs: 2,
        failureCooldownMs: 0,
      },
    });

    try {
      for (const badCost of [Number.NaN, -1, -999_999, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const prop = orchestrator.detectAndPropose({
          trigger: {
            source: 'owner_instruction',
            trustLevel: 'owner_trusted',
            tainted: false,
            summary: `bad cost ${String(badCost)}`,
          },
          title: 'Bad Cost Test',
          summary: 'Testing invalid cost',
          targetPaths: ['docs/README.md'],
        });
        expect(prop.accepted).toBe(true);
        const started = await orchestrator.startDevRun(prop.run.runId);

        await expect(
          orchestrator.openPullRequest(started.runId, {
            changedPaths: ['docs/README.md'],
            deterministicVerifyPassed: true,
            worktreeIsolated: true,
            targetBranch: started.branchName!,
            costUsdMicros: badCost,
          }),
        ).rejects.toThrow();

        const after = orchestrator.getRun(started.runId);
        expect(after?.state).toBe('ABORTED');
      }
      expect(prOpened).toBe(0);
    } finally {
      store.close();
    }
  });

  // ---------------------------------------------------------------------------
  // INV-04 & CE-03: DeferredApproval CAS Single-Execution & Terminal Immutability
  // ---------------------------------------------------------------------------
  it('INV-04 (CE-03): DeferredApproval CAS allows at most one claim and terminal states are immutable under finalizeApproval', () => {
    const clock = new ManualClock('2026-12-17T03:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    store.acquireLease('test-worker', 24 * 60 * 60 * 1000);

    const makeApproval = (id: string): StoredApprovalRecord => ({
      id,
      actionType: 'github.merge_pr',
      target: 'pr#42',
      summary: 'Merge PR #42',
      riskLevel: 'high',
      status: 'pending',
      requestedAt: clock.nowIso(),
      expiresAt: new Date(clock.nowMs() + 60_000).toISOString(),
      actionInvocation: { actionName: 'github.merge_pr', arguments: { pr: 42 } },
      taskProgressId: null,
      sourceEventId: null,
    });

    try {
      store.createApproval(makeApproval('appr_cas_1'));
      expect(store.claimApprovalForExecution('appr_cas_1', clock.nowIso())).toBe(true);
      expect(store.claimApprovalForExecution('appr_cas_1', clock.nowIso())).toBe(false);
      expect(store.rejectApprovalIfPending('appr_cas_1', clock.nowIso())).toBe(false);

      const executed = store.finalizeApproval('appr_cas_1', 'executed', clock.nowIso(), 'merged');
      expect(executed?.status).toBe('executed');

      // CE-03: Late/duplicate finalizeApproval on already-terminal 'executed' MUST NOT overwrite it
      const overwriteAttempt = store.finalizeApproval(
        'appr_cas_1',
        'failed',
        clock.nowIso(),
        undefined,
        'late_timeout',
      );
      expect(overwriteAttempt).toBeNull();
      expect(store.getApproval('appr_cas_1')?.status).toBe('executed');
      expect(store.getApproval('appr_cas_1')?.executionSummary).toBe('merged');

      // CE-03: Late finalizeApproval on 'rejected' MUST NOT flip it to 'executed'
      store.createApproval(makeApproval('appr_cas_2'));
      expect(store.rejectApprovalIfPending('appr_cas_2', clock.nowIso())).toBe(true);
      expect(store.finalizeApproval('appr_cas_2', 'executed', clock.nowIso(), 'forged')).toBeNull();
      expect(store.getApproval('appr_cas_2')?.status).toBe('rejected');

      // CE-03: Late finalizeApproval on 'expired' MUST NOT flip it to 'executed'
      store.createApproval(makeApproval('appr_cas_3'));
      clock.advanceMs(120_000);
      const expired = store.expireOverdueApprovals(clock.nowIso());
      expect(expired.map((a) => a.id)).toContain('appr_cas_3');
      expect(store.claimApprovalForExecution('appr_cas_3', clock.nowIso())).toBe(false);
      expect(store.finalizeApproval('appr_cas_3', 'executed', clock.nowIso(), 'forged')).toBeNull();
      expect(store.getApproval('appr_cas_3')?.status).toBe('expired');
    } finally {
      store.close();
    }
  });

  // ---------------------------------------------------------------------------
  // INV-05 & CE-04: Webhook & Host Auth Fail-Closed on Empty/Whitespace Secret
  // ---------------------------------------------------------------------------
  it('INV-05 (CE-04): Webhook signature verifiers and host bearer auth fail closed on empty/whitespace secrets', () => {
    const body = Buffer.from('{"event":"test"}', 'utf8');
    const nowMs = Date.parse('2026-12-17T04:00:00.000Z');
    const ts = String(nowMs);

    for (const emptySecret of ['', '   ', '\t\n']) {
      const forgedGh = `sha256=${crypto.createHmac('sha256', emptySecret).update(body).digest('hex')}`;
      expect(verifyGitHubSignature256(body, forgedGh, emptySecret)).toBe(false);

      const forgedMcp = `sha256=${crypto.createHmac('sha256', emptySecret).update(`${ts}.${body.toString('utf8')}`, 'utf8').digest('hex')}`;
      expect(verifyMcpHostSignature(body, ts, forgedMcp, emptySecret, { nowMs })).toBe(false);

      expect(
        verifyEmailWebhookSecret({ 'x-neeko-webhook-secret': emptySecret }, emptySecret),
      ).toBe(false);

      expect(verifyHostBearer(`Bearer ${emptySecret}`, { authToken: emptySecret })).toBe(false);
    }

    const secret = 'neeko-super-secret-key-2026';
    const validMcp = `sha256=${crypto.createHmac('sha256', secret).update(`${ts}.${body.toString('utf8')}`, 'utf8').digest('hex')}`;
    expect(verifyMcpHostSignature(body, ts, validMcp, secret, { nowMs })).toBe(true);

    const staleTs = String(nowMs - 5 * 60_000 - 1);
    const staleSig = `sha256=${crypto.createHmac('sha256', secret).update(`${staleTs}.${body.toString('utf8')}`, 'utf8').digest('hex')}`;
    expect(verifyMcpHostSignature(body, staleTs, staleSig, secret, { nowMs })).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // INV-06: Worker Lease Single-Active Ownership & Fencing Safety
  // ---------------------------------------------------------------------------
  it('INV-06: Superseded worker lease is fenced out from renew, claim, and complete; reclaimed events cannot double-commit', () => {
    const clock = new ManualClock('2026-12-17T05:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();

    try {
      const leaseA = store.acquireLease('worker-A', 10_000);
      expect(leaseA).not.toBeNull();
      expect(store.acquireLease('worker-B', 10_000)).toBeNull();

      store.enqueueEvent({
        id: 'evt_fence_1',
        source: 'user_im',
        idempotencyKey: 'fence:1',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { text: 'hello' },
      });
      const claimedA = store.claimPendingEvents(leaseA!, 10);
      expect(claimedA).toHaveLength(1);

      clock.advanceMs(10_001);
      const leaseB = store.acquireLease('worker-B', 10_000);
      expect(leaseB).not.toBeNull();
      expect(leaseB).not.toBe(leaseA);

      expect(store.reclaimExpiredProcessingEvents()).toBe(1);

      expect(store.renewLease(leaseA!, 10_000)).toBe(false);
      expect(() => store.claimPendingEvents(leaseA!, 10)).toThrow(LeaseLostError);
      expect(() => store.completeEvent('evt_fence_1', leaseA!)).toThrow(LeaseLostError);

      const claimedB = store.claimPendingEvents(leaseB!, 10);
      expect(claimedB.map((e) => e.id)).toEqual(['evt_fence_1']);
      store.completeEvent('evt_fence_1', leaseB!);
      expect(store.getEventStatus('evt_fence_1')).toBe('completed');
    } finally {
      store.close();
    }
  });

  // ---------------------------------------------------------------------------
  // INV-07 & CE-05: Hot-State SQLite WAL Authority & Crash-Without-Export Recovery
  // ---------------------------------------------------------------------------
  it('INV-07 (CE-05): FileMemoryStore recovers authoritative state from hot_state.sqlite even after ungraceful close without JSON export', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-inv07-'));
    const clock = new ManualClock('2026-12-17T06:00:00.000Z');
    try {
      const store1 = new FileMemoryStore({ rootDir: tmpDir, clock });
      await store1.init();

      const mood = createInitialEmotionState(clock.nowIso());
      const updated = {
        ...mood,
        current: { ...mood.current, valence: 0.42, arousal: 0.65, affection: 0.77 },
        updatedAt: clock.nowIso(),
      };
      expect(await store1.saveMoodState(updated, 'evt_crash_1')).toBe(true);
      expect(
        await store1.saveMoodState(
          { ...updated, current: { ...updated.current, valence: -0.9 } },
          'evt_crash_1',
        ),
      ).toBe(false);

      await store1.close({ exportSnapshots: false });

      const store2 = new FileMemoryStore({ rootDir: tmpDir, clock });
      await store2.init();
      const recovered = await store2.loadMoodState();
      expect(recovered.state.current.valence).toBeCloseTo(0.42, 6);
      expect(recovered.state.current.arousal).toBeCloseTo(0.65, 6);
      expect(recovered.state.current.affection).toBeCloseTo(0.77, 6);

      await store2.close({ exportSnapshots: true });
      const checkpointJson = JSON.parse(
        await fs.readFile(path.join(tmpDir, 'mood_state.json'), 'utf8'),
      ) as { state: { current: { valence: number; arousal: number; affection: number } } };
      expect(checkpointJson.state.current.valence).toBeCloseTo(0.42, 6);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  // ---------------------------------------------------------------------------
  // INV-08: Exhaustive Zero-Trust Source & Taint Firewall Proof
  // ---------------------------------------------------------------------------
  it('INV-08: Exhaustive finite-domain proof for enforceEventTrustLevel and evaluateTaintFirewall', () => {
    const inboxSources: readonly InboxEventSource[] = [
      'user_im',
      'timer',
      'approval_decision',
      'call_response',
      'github',
      'email',
      'website',
      'mcp_host',
    ];
    const trustLevels: readonly TrustLevel[] = ['trusted', 'untrusted'];

    for (const source of inboxSources) {
      for (const requested of trustLevels) {
        const enforced = enforceEventTrustLevel(source, requested);
        if (UNTRUSTED_EVENT_SOURCES.has(source)) {
          expect(enforced).toBe('untrusted');
        } else {
          expect(enforced).toBe(requested);
        }
      }
    }

    const evoSources: readonly SelfEvoSignalSource[] = [
      'owner_instruction',
      'telemetry_aggregate',
      'external_email',
      'external_web',
      'external_github',
      'mcp_payload',
      'browser_payload',
    ];
    const evoTrusts: readonly SelfEvoTrustLevel[] = [
      'owner_trusted',
      'system_aggregate',
      'untrusted',
    ];
    for (const source of evoSources) {
      for (const trustLevel of evoTrusts) {
        for (const tainted of [false, true]) {
          for (const anonymized of [false, true]) {
            const decision = evaluateTaintFirewall({
              source,
              trustLevel,
              tainted,
              anonymized,
              summary: 'exhaustive-check',
            });
            const expectedAllowed =
              !tainted &&
              ((source === 'owner_instruction' && trustLevel === 'owner_trusted') ||
                (source === 'telemetry_aggregate' &&
                  trustLevel === 'system_aggregate' &&
                  anonymized));
            expect(decision.allowed).toBe(expectedAllowed);
          }
        }
      }
    }
  });

  // ---------------------------------------------------------------------------
  // INV-09: Context Token Budget Upper Bound & Prefix Determinism
  // ---------------------------------------------------------------------------
  it('INV-09: Voice context strictly obeys token cap, truncateToTokenBudget is monotonic, and prefix renderer is permutation-invariant', () => {
    const nowIso = '2026-12-17T07:00:00.000Z';
    const slots: MentalStateSlotRecord[] = [
      {
        id: 3,
        slotKey: 'user.goal',
        family: 'user',
        format: 'structured',
        summaryText: '完成 Neeko Phase 5 形式化不变量证明与反例挖掘',
        items: [
          {
            text: 'Phase 5 invariants',
            updatedAt: nowIso,
            epistemicKind: 'observation',
            confidence: 0.95,
            episodeIds: [],
          },
        ],
        epistemicKind: 'observation',
        confidence: 0.95,
        evidenceSessionCount: 1,
        modeAffinity: 'work',
        characterId: 'neeko',
        visibilityScope: 'shared_with_user',
        triggerCues: ['phase5', 'invariants'],
        provenanceEpisodeIds: [],
        updatedAt: nowIso,
      },
      {
        id: 1,
        slotKey: 'relationship.open_loop',
        family: 'relationship',
        format: 'structured',
        summaryText: '周末修自行车刹车并检查胎压'.repeat(20),
        items: [
          {
            text: 'B item',
            updatedAt: nowIso,
            epistemicKind: 'hypothesis',
            confidence: 0.72,
            episodeIds: [],
          },
          {
            text: 'A item',
            updatedAt: nowIso,
            epistemicKind: 'hypothesis',
            confidence: 0.72,
            episodeIds: [],
          },
        ],
        epistemicKind: 'hypothesis',
        confidence: 0.72,
        evidenceSessionCount: 1,
        modeAffinity: 'companion',
        characterId: 'neeko',
        visibilityScope: 'shared_with_user',
        triggerCues: ['bike', 'weekend'],
        provenanceEpisodeIds: [],
        updatedAt: nowIso,
      },
    ];

    for (const cap of [0, 10, 80, 200, 450, 9999]) {
      const res = buildVoiceCompactMemoryContext({
        slots,
        emotionState: createInitialEmotionState(nowIso),
        recentDiarySummary: '长日记内容'.repeat(200),
        recentTurns: ['主人: 你好'.repeat(50), 'Neeko: 收到'.repeat(50)],
        maxTokens: cap,
        nowMs: Date.parse(nowIso),
      });
      expect(res.tokensEst).toBeLessThanOrEqual(Math.min(MAX_VOICE_MEMORY_TOKENS, cap));
      expect(estimateTokens(res.text)).toBe(res.tokensEst);
    }

    const sample = '中英混合 Mixed Text 12345 '.repeat(100);
    for (const budget of [0, 1, 15, 100, 500]) {
      const truncated = truncateToTokenBudget(sample, budget);
      expect(estimateTokens(truncated)).toBeLessThanOrEqual(budget);
    }

    const prefixA = renderDeterministicPrefixContext(slots);
    const prefixB = renderDeterministicPrefixContext([...slots].reverse());
    expect(prefixA).toBe(prefixB);

    const imA = buildImHotContext({ slots, maxTokens: 1400 });
    const imB = buildImHotContext({ slots: [...slots].reverse(), maxTokens: 1400 });
    expect(imA).toBe(imB);
    expect(estimateTokens(imA)).toBeLessThanOrEqual(1400);
  });

  // ---------------------------------------------------------------------------
  // INV-10: Outbox Quiet-Hours Suppression, Dedup & Call Invite Cooldown
  // ---------------------------------------------------------------------------
  it('INV-10: Outbox enforces 00:00-07:00 quiet-hours downgrade, dedup throttling, and single-active call cooldown', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-inv10-'));
    const clock = new ManualClock('2026-12-16T19:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    brainStore.acquireLease('test-worker', 24 * 60 * 60 * 1000);
    const memoryStore = new FileMemoryStore({ rootDir: tmpDir, clock });
    await memoryStore.init();

    try {
      const outbox = new OutboxDispatcher({
        brainStore,
        memoryStore,
        clock,
        timezone: 'Asia/Shanghai',
        callRingTimeoutMs: 30_000,
        callCooldownMs: 30 * 60_000,
      });

      expect(outbox.isQuietHours()).toBe(true);

      const quietMsg = await outbox.dispatch({
        channel: 'im',
        priority: 'normal',
        content: 'nightly digest',
        topicKey: 'digest:1',
      });
      expect(quietMsg?.channel).toBe('silent_log');

      const dupMsg = await outbox.dispatch({
        channel: 'im',
        priority: 'normal',
        content: 'nightly digest',
        topicKey: 'digest:1',
      });
      expect(dupMsg).toBeNull();

      const urgentMsg = await outbox.dispatch({
        channel: 'im',
        priority: 'urgent',
        content: 'critical alert',
        topicKey: 'alert:1',
      });
      expect(urgentMsg?.channel).toBe('im');

      const firstCall = await outbox.issueCallInvite({
        reason: 'urgent_check',
        content: 'ring',
        priority: 'high',
      });
      expect(firstCall.invite).not.toBeNull();

      const secondCall = await outbox.issueCallInvite({
        reason: 'dup_check',
        content: 'ring2',
        priority: 'high',
      });
      expect(secondCall.invite).toBeNull();
      expect(secondCall.suppressedReason).toBe('already_ringing');

      clock.advanceMs(31_000);
      const swept = outbox.sweepExpiredCallInvite();
      expect(swept?.kind).toBe('call.resolved');

      const duringCooldown = await outbox.issueCallInvite({
        reason: 'too_soon',
        content: 'ring3',
        priority: 'high',
      });
      expect(duringCooldown.invite).toBeNull();
      expect(duringCooldown.suppressedReason).toBe('cooldown');
    } finally {
      await memoryStore.close({ exportSnapshots: false });
      brainStore.close();
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  // ---------------------------------------------------------------------------
  // INV-11: OwnerAuthManager Production Token Floor, Cookie Integrity & CSRF
  // ---------------------------------------------------------------------------
  it('INV-11: OwnerAuthManager enforces production token >= 24 chars, tamper-evident cookies, expiry, and login rate limit', () => {
    expect(
      () => new OwnerAuthManager({ nodeEnv: 'production', ownerAccessToken: 'short-token' }),
    ).toThrow();

    const clock = new ManualClock('2026-12-17T08:00:00.000Z');
    const auth = new OwnerAuthManager({
      nodeEnv: 'production',
      ownerAccessToken: 'neeko-prod-owner-token-0123456789',
      publicOrigin: `${LOCAL_SCHEME}localhost:3000`,
      clock,
    });

    for (let i = 0; i < 10; i += 1) {
      const attempt = auth.verifyLoginToken('203.0.113.10', 'wrong-token');
      expect(attempt.ok).toBe(false);
      expect(attempt.rateLimited).toBe(false);
    }
    expect(auth.verifyLoginToken('203.0.113.10', 'neeko-prod-owner-token-0123456789')).toEqual({
      ok: false,
      rateLimited: true,
    });

    const cookieHeader = auth.issueSessionCookie(makeFakeReq());
    const cookiePair = cookieHeader.split(';')[0]!;
    expect(auth.isRequestAuthenticated(makeFakeReq({ cookie: cookiePair }))).toBe(true);
    expect(auth.isRequestAuthenticated(makeFakeReq({ cookie: `${cookiePair}x` }))).toBe(false);
    clock.advanceMs(30 * 24 * 60 * 60_000 + 1);
    expect(auth.isRequestAuthenticated(makeFakeReq({ cookie: cookiePair }))).toBe(false);

    expect(
      auth.verifyCsrfForCookieWrite(makeFakeReq({ origin: `${LOCAL_SCHEME}127.0.0.1:9999` })),
    ).toBe(false);
    expect(auth.verifyCsrfForCookieWrite(makeFakeReq({}))).toBe(false);
    expect(auth.verifyCsrfForCookieWrite(makeFakeReq({ 'x-neeko-client': '1' }))).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // INV-12: RemoteTaskReconcileScheduler Idle-Sleep Zero-Timer & Non-Reentrancy
  // ---------------------------------------------------------------------------
  it('INV-12: RemoteTaskReconcileScheduler never overlaps ticks and stops timer immediately when idle or disposed', async () => {
    let active = true;
    let inFlight = 0;
    let maxConcurrent = 0;
    let calls = 0;

    const scheduler = new RemoteTaskReconcileScheduler({
      hasActiveTasks: () => active,
      intervalMs: 50,
      reconcile: async () => {
        calls += 1;
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlight -= 1;
      },
    });

    try {
      expect(scheduler.syncRunningState()).toBe(true);
      expect(scheduler.isRunning()).toBe(true);

      await Promise.all([scheduler.tickOnce(), scheduler.tickOnce(), scheduler.tickOnce()]);
      expect(maxConcurrent).toBe(1);
      expect(calls).toBe(1);

      active = false;
      expect(scheduler.syncRunningState()).toBe(false);
      expect(scheduler.isRunning()).toBe(false);

      active = true;
      scheduler.dispose();
      expect(scheduler.syncRunningState()).toBe(false);
      expect(scheduler.isRunning()).toBe(false);
    } finally {
      scheduler.dispose();
    }
  });
});
