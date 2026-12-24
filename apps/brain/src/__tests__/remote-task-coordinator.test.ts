import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createFixedClock,
  REMOTE_TASK_JOB_NOT_FOUND,
  type ActionExecutionResult,
  type BrainDeltaEvent,
  type ProjectionEvent,
  type RemoteTask,
} from '@neeko/protocol';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GovernedBrain, SqliteBrainStore, UnifiedProjectionBus } from '../index.js';
import { HostRegistry, RemoteHostConfigSchema } from '../host-registry.js';
import { BrainHttpServer } from '../http-server.js';
import {
  RemoteTaskCoordinator,
  RemoteTaskReconcileScheduler,
  type RemoteTaskNotifyMessage,
} from '../remote-task-coordinator.js';
import { appendApprovalDecisionEpisode } from '../projection-subscribers.js';
import { OutboxDispatcher } from '../outbox.js';
import type { McpActionPlugin } from '../tools/mcp-plugin.js';

// -----------------------------------------------------------------------------
// Mock MCP action plugin: emulates the future apps/mcp-host control plane
// -----------------------------------------------------------------------------

interface HostJob {
  status: RemoteTask['status'];
  summary: string;
  artifactRefs: RemoteTask['artifactRefs'];
  errorMessage?: string;
}

class MockHostPlugin {
  public readonly pluginId = 'neeko-mcp-neeko-pc';
  public readonly name = 'Mock MCP Host';
  public readonly description = 'in-process mcp-host control plane double';
  public readonly actions = [];

  public readonly jobs = new Map<string, HostJob>();
  public readonly approveCalls: Array<Record<string, unknown>> = [];
  public readonly cancelCalls: Array<Record<string, unknown>> = [];
  public readonly steerCalls: Array<Record<string, unknown>> = [];
  public readonly statusCalls: string[] = [];
  public submitCount = 0;
  /** AUD-26c: simulate transport failures for next N tasks.approve calls. */
  public approveFailuresRemaining = 0;
  /** R3-REM-01: simulate remote ack `accepted: false` for next N tasks.approve calls. */
  public approveNotAcceptedRemaining = 0;
  public approveNotAcceptedStatus: RemoteTask['status'] = 'completed';
  /** jobId -> statuses the host reports on tasks.status poll (reconcile path). */
  public statusOverrides = new Map<string, Partial<HostJob>>();

  private jobSeq = 0;

  /**
   * Control-plane surface (P1-2/P1-3): only `invokeControlTool` is reachable;
   * `tasks.*` tools are never exposed to the persona brain's action list.
   */
  async invokeControlTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; structured?: unknown; isError: boolean }> {
    const result = await this.dispatch(toolName, args ?? {});
    if (!result.success) {
      return { text: result.error ?? `mock failure: ${toolName}`, isError: true };
    }
    const structured = (result.data as { structuredContent?: unknown } | undefined)?.structuredContent;
    return {
      text: JSON.stringify(structured ?? {}),
      ...(structured !== undefined ? { structured } : {}),
      isError: false,
    };
  }

  private async dispatch(
    control: string,
    args: Record<string, unknown>,
  ): Promise<ActionExecutionResult> {
    switch (control) {
      case 'tasks.submit': {
        this.submitCount += 1;
        const jobId = `job_${++this.jobSeq}_${args.requestId}`;
        this.jobs.set(jobId, { status: 'queued', summary: '', artifactRefs: [] });
        return {
          success: true,
          data: {
            structuredContent: { jobId, requestId: args.requestId, status: 'queued', acceptedAt: '2026-11-28T00:00:00.000Z' },
          },
        };
      }
      case 'tasks.status': {
        const jobId = String(args.jobId);
        this.statusCalls.push(jobId);
        const job = this.statusOverrides.get(jobId) ?? this.jobs.get(jobId);
        if (!job) {
          // Mirrors the real host: an unknown job is a non-terminal signal, not
          // a failure (the host may have restarted and lost the job).
          return {
            success: true,
            data: {
              structuredContent: {
                jobId,
                status: 'failed',
                summary: '',
                artifactRefs: [],
                errorMessage: REMOTE_TASK_JOB_NOT_FOUND,
                updatedAt: '2026-11-28T00:10:00.000Z',
              },
            },
          };
        }
        return {
          success: true,
          data: {
            structuredContent: {
              jobId,
              status: job.status,
              summary: job.summary,
              artifactRefs: job.artifactRefs,
              errorMessage: job.errorMessage ?? null,
              updatedAt: '2026-11-28T00:10:00.000Z',
            },
          },
        };
      }
      case 'tasks.approve': {
        this.approveCalls.push(args);
        if (this.approveFailuresRemaining > 0) {
          this.approveFailuresRemaining -= 1;
          return { success: false, error: 'mock tasks.approve transport failure' };
        }
        const jobId = String(args.jobId);
        if (this.approveNotAcceptedRemaining > 0) {
          this.approveNotAcceptedRemaining -= 1;
          return {
            success: true,
            data: {
              structuredContent: {
                jobId,
                accepted: false,
                status: this.approveNotAcceptedStatus,
              },
            },
          };
        }
        const decision = args.decision;
        const job = this.jobs.get(jobId);
        if (job) {
          if (decision === 'approved') job.status = 'running';
          else job.status = 'cancelled';
        }
        return {
          success: true,
          data: {
            structuredContent: {
              jobId,
              accepted: true,
              status: decision === 'approved' ? 'running' : 'cancelled',
            },
          },
        };
      }
      case 'tasks.cancel': {
        this.cancelCalls.push(args);
        const jobId = String(args.jobId);
        const job = this.jobs.get(jobId);
        if (job && job.status !== 'completed') job.status = 'cancelled';
        return {
          success: true,
          data: { structuredContent: { jobId, accepted: true, status: 'cancelled' } },
        };
      }
      case 'tasks.steer': {
        this.steerCalls.push(args);
        const jobId = String(args.jobId);
        const job = this.jobs.get(jobId);
        if (job) {
          job.status = 'running';
          job.summary = `steered: ${args.instruction}`;
        }
        return {
          success: true,
          data: { structuredContent: { jobId, accepted: true, status: 'running' } },
        };
      }
      default:
        return { success: false, error: `Unknown control ${control}` };
    }
  }
}

type MockPlugin = MockHostPlugin & McpActionPlugin;

function makeCoordinator(
  brainStore: SqliteBrainStore,
  host: MockHostPlugin,
  clock: ReturnType<typeof createFixedClock>,
  overrides: Partial<ConstructorParameters<typeof RemoteTaskCoordinator>[0]> = {},
): RemoteTaskCoordinator {
  return new RemoteTaskCoordinator({
    brainStore,
    mcpPlugin: host as unknown as McpActionPlugin,
    clock,
    hostId: 'neeko-pc',
    callbackUrl: 'https://instabox.sh/api/webhooks/mcp_host',
    ...overrides,
  });
}

function captureAlertDelivery(): {
  alerts: Array<{ eventId: string; jobId: string; errorMessage: string }>;
  failNext: { count: number };
  attach: (coordinator: RemoteTaskCoordinator) => void;
} {
  const alerts: Array<{ eventId: string; jobId: string; errorMessage: string }> = [];
  const failNext = { count: 0 };
  return {
    alerts,
    failNext,
    attach: (coordinator: RemoteTaskCoordinator) => {
      coordinator.setApprovalForwardAlertDelivery((alert) => {
        if (failNext.count > 0) {
          failNext.count -= 1;
          throw new Error('simulated outbox persistence failure');
        }
        alerts.push(alert);
        return { ack: 'outbox_persisted' as const };
      });
    },
  };
}

interface LedgerShape {
  version: number;
  forwards: Record<string, { state: string; attempts: number; alertEventId?: string }>;
  alerts: Record<
    string,
    {
      state: string;
      attempts: number;
      ackBoundary?: string;
      eventId: string;
      approvalId: string;
      lastError?: string;
      manualRetryCount?: number;
    }
  >;
  terminals: Record<
    string,
    {
      outcome: string;
      attempts?: number;
      alertEventId?: string;
      alertState?: string;
      alertAttempts?: number;
      alertLastError?: string;
      ackBoundary?: string;
      manualRetryCount?: number;
    }
  >;
  migration?: { entries: Record<string, unknown> };
}

function readLedger(store: SqliteBrainStore): LedgerShape | null {
  return store.getSystemState<LedgerShape>('remote_approval_forward_state_v2');
}

function evt(over: Record<string, unknown>): Record<string, unknown> {
  return {
    eventId: `evt_${Math.random().toString(36).slice(2, 10)}`,
    hostId: 'neeko-pc',
    timestamp: '2026-11-28T00:05:00.000Z',
    ...over,
  };
}

async function parkRejectedApproval(
  coordinator: RemoteTaskCoordinator,
  brainStore: SqliteBrainStore,
  clock: ReturnType<typeof createFixedClock>,
  brief: string,
): Promise<{ jobId: string; approvalId: string }> {
  const submitted = await coordinator.submitTask({
    toolName: 'coding.run_task',
    domain: 'coding',
    arguments: { repo: 'cs1lion/Neeko', brief },
  });
  const jobId = submitted.jobId;
  await coordinator.handleTaskEvent(
    evt({
      kind: 'need_approval',
      jobId,
      requestId: submitted.requestId,
      actionType: 'git.push',
      target: 'cs1lion/Neeko@main',
      summary: '等待审批',
      riskLevel: 'high',
    }),
  );
  const approval = brainStore.listPendingApprovals().find((a) => a.taskProgressId === jobId);
  if (!approval) throw new Error('expected pending approval for job');
  if (!brainStore.rejectApprovalIfPending(approval.id, clock.nowIso())) {
    throw new Error('expected approval reject to apply');
  }
  return { jobId, approvalId: approval.id };
}

describe('RemoteTaskCoordinator (Phase 3 #37)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-rtc-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('AUD-26c: rejected approval forward retries in-call, then reconcile converges the parked task', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 2,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 60_000,
    });

    const submitted = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { repo: 'cs1lion/Neeko', brief: 'AUD-26c rejection forward retry' },
    });
    const jobId = submitted.jobId;
    await coordinator.handleTaskEvent(
      evt({
        kind: 'need_approval',
        jobId,
        requestId: submitted.requestId,
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '等待批准推送',
        riskLevel: 'high',
      }),
    );
    const approval = brainStore.listPendingApprovals()[0]!;
    expect(approval.taskProgressId).toBe(jobId);
    expect(brainStore.rejectApprovalIfPending(approval.id, clock.nowIso())).toBe(true);
    const rejected = brainStore.getApproval(approval.id)!;
    expect(rejected.status).toBe('rejected');

    // Remote host unreachable: both in-call attempts fail, but the local task
    // is NOT silently marked cancelled/failed while the host is still parked.
    host.approveFailuresRemaining = 2;
    const failed = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(failed.forwarded).toBe(false);
    expect(failed.error).toContain('approval_forward_failed');
    expect(host.approveCalls).toHaveLength(2);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');

    // Host recovers; reconcileActiveTasks finds the rejected approval and
    // retries forwarding without waiting for the task TTL.
    host.approveFailuresRemaining = 0;
    const notes: RemoteTaskNotifyMessage[] = [];
    clock.advanceMs(1);
    const result = await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(result.reconciled).toBeGreaterThanOrEqual(1);
    expect(host.approveCalls).toHaveLength(3);
    expect(host.approveCalls[2]).toMatchObject({ jobId, decision: 'rejected' });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
    expect(notes.some((n) => n.kind === 'cancelled' && n.jobId === jobId)).toBe(true);

    // A second reconcile pass is idempotent: no extra approve calls once terminal.
    await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(host.approveCalls).toHaveLength(3);
    brainStore.close();
  });

  it('PM-REM-01: delayed rejection forward via reconcile emits session.cancelled on projectionBus', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'pm-rem-01.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const projectionBus = new UnifiedProjectionBus();
    const projected: ProjectionEvent[] = [];
    projectionBus.subscribe((e) => projected.push(e));

    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      projectionBus,
      approvalForwardMaxAttempts: 2,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 60_000,
    });

    const submitted = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { repo: 'cs1lion/Neeko', brief: 'PM-REM-01 projection emission' },
    });
    const jobId = submitted.jobId;
    await coordinator.handleTaskEvent(
      evt({
        kind: 'need_approval',
        jobId,
        requestId: submitted.requestId,
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '等待审批',
        riskLevel: 'high',
      }),
    );
    const approval = brainStore.listPendingApprovals()[0]!;
    expect(brainStore.rejectApprovalIfPending(approval.id, clock.nowIso())).toBe(true);
    const rejected = brainStore.getApproval(approval.id)!;

    host.approveFailuresRemaining = 2;
    const failed = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(failed.forwarded).toBe(false);
    expect(projected.filter((e) => e.kind === 'session.cancelled')).toHaveLength(0);

    host.approveFailuresRemaining = 0;
    clock.advanceMs(1);
    const notes: RemoteTaskNotifyMessage[] = [];
    const rec = await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(rec.reconciled).toBe(1);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
    expect(brainStore.getAgentSessionByJobId(jobId)?.status).toBe('cancelled');
    expect(projected.filter((e) => e.kind === 'session.cancelled' && e.status === 'cancelled')).toHaveLength(1);
    const ledger = readLedger(brainStore)!;
    expect(ledger.forwards[approval.id]?.state).toBe('resolved');
    expect(ledger.terminals[approval.id]?.outcome).toBe('resolved');
    expect(ledger.alerts[`approval_forward_exhausted:${approval.id}`]).toBeUndefined();
    expect(notes.some((n) => n.kind === 'cancelled' && n.jobId === jobId)).toBe(true);
    brainStore.close();
  });

  it('PM-REM-02: rejected approval continues bounded retry after TTL expiry without overwriting local failed status', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'pm-rem-02.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const projectionBus = new UnifiedProjectionBus();
    const projected: ProjectionEvent[] = [];
    projectionBus.subscribe((e) => projected.push(e));

    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      projectionBus,
      defaultTtlMs: 300_000,
      approvalForwardMaxAttempts: 2,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 5,
      approvalForwardBackoffBaseMs: 15_000,
      approvalForwardBackoffMaxMs: 60_000,
      stalePollAfterMs: 60_000,
    });

    const submitted = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { repo: 'cs1lion/Neeko', brief: 'PM-REM-02 TTL expiry forward retry' },
    });
    const jobId = submitted.jobId;
    await coordinator.handleTaskEvent(
      evt({
        kind: 'need_approval',
        jobId,
        requestId: submitted.requestId,
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '等待审批',
        riskLevel: 'high',
      }),
    );
    const approval = brainStore.listPendingApprovals()[0]!;
    expect(brainStore.rejectApprovalIfPending(approval.id, clock.nowIso())).toBe(true);
    const rejected = brainStore.getApproval(approval.id)!;

    // Initial in-call fails (2 attempts); durable retry state persisted at attempts=0.
    host.approveFailuresRemaining = 20;
    const failed = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(failed.forwarded).toBe(false);
    expect(host.approveCalls).toHaveLength(2);

    // Advance past TTL: reconcile retries once (still down), then TTL expires task to failed.
    clock.advanceMs(301_000);
    const notes: RemoteTaskNotifyMessage[] = [];
    const expRec = await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(expRec.expired).toHaveLength(1);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('failed');
    expect(brainStore.getApproval(approval.id)?.status).toBe('rejected');
    const callsAfterExpiry = host.approveCalls.length;
    expect(callsAfterExpiry).toBe(4);

    // Host recovers, but backoff window (15s) has not elapsed yet -> no RPC yet.
    host.approveFailuresRemaining = 0;
    clock.advanceMs(5_000);
    await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(host.approveCalls).toHaveLength(callsAfterExpiry);

    // Past backoff window -> remote rejection is finally delivered; local stays failed.
    clock.advanceMs(15_000);
    const recoveredNotes: RemoteTaskNotifyMessage[] = [];
    const rec2 = await coordinator.reconcileActiveTasks((m) => recoveredNotes.push(m));
    expect(rec2.reconciled).toBe(1);
    expect(host.approveCalls).toHaveLength(callsAfterExpiry + 1);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('failed');
    expect(projected.filter((e) => e.kind === 'session.cancelled')).toHaveLength(0);
    expect(recoveredNotes).toHaveLength(0);
    expect(readLedger(brainStore)?.forwards[approval.id]?.state).toBe('resolved');

    // Subsequent reconcile does not re-send.
    clock.advanceMs(60_000);
    await coordinator.reconcileActiveTasks();
    expect(host.approveCalls).toHaveLength(callsAfterExpiry + 1);
    brainStore.close();
  });

  it('PM-REM-03: enforces exponential backoff, retry cap, single exhausted alert, and per-job in-flight mutex', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'pm-rem-03.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const delivery = captureAlertDelivery();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      defaultTtlMs: 600_000,
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 2,
      approvalForwardBackoffBaseMs: 10_000,
      approvalForwardBackoffMaxMs: 30_000,
      stalePollAfterMs: 600_000,
    });
    delivery.attach(coordinator);

    const submitted = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { repo: 'cs1lion/Neeko', brief: 'PM-REM-03 backoff and mutex' },
    });
    const jobId = submitted.jobId;
    await coordinator.handleTaskEvent(
      evt({
        kind: 'need_approval',
        jobId,
        requestId: submitted.requestId,
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '等待审批',
        riskLevel: 'high',
      }),
    );
    const approval = brainStore.listPendingApprovals()[0]!;
    expect(brainStore.rejectApprovalIfPending(approval.id, clock.nowIso())).toBe(true);
    const rejected = brainStore.getApproval(approval.id)!;

    // 1. Per-job mutex: block first approve call and trigger concurrent reconcile.
    let releaseFirst!: () => void;
    const origInvoke = host.invokeControlTool.bind(host);
    host.invokeControlTool = async (toolName, args) => {
      if (toolName === 'tasks.approve' && host.approveCalls.length === 0) {
        host.approveCalls.push(args);
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        return { text: 'down', isError: true };
      }
      return origInvoke(toolName, args);
    };

    const inFlightCall = coordinator.forwardApprovalDecision(rejected, 'rejected');
    const concurrentRec = await coordinator.reconcileActiveTasks();
    expect(concurrentRec.reconciled).toBe(0);
    expect(host.approveCalls).toHaveLength(1);
    releaseFirst();
    const firstRes = await inFlightCall;
    expect(firstRes.forwarded).toBe(false);

    // 2. Restore mock and exhaust 2 reconcile rounds with backoff.
    host.invokeControlTool = origInvoke;
    host.approveFailuresRemaining = 10;
    const notes: RemoteTaskNotifyMessage[] = [];
    await coordinator.reconcileActiveTasks((m) => notes.push(m)); // attempt 1/2 -> backoff 10s
    expect(host.approveCalls).toHaveLength(2);
    expect(notes.filter((n) => n.errorMessage === 'approval_forward_retries_exhausted')).toHaveLength(0);

    clock.advanceMs(5_000); // still inside backoff window
    await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(host.approveCalls).toHaveLength(2);

    clock.advanceMs(6_000); // past 10s backoff -> attempt 2/2 -> exhausted!
    await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(host.approveCalls).toHaveLength(3);
    expect(delivery.alerts.filter((a) => a.errorMessage === 'approval_forward_retries_exhausted')).toHaveLength(1);

    // Further ticks must not retry or re-alert.
    clock.advanceMs(120_000);
    await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(host.approveCalls).toHaveLength(3);
    expect(delivery.alerts.filter((a) => a.errorMessage === 'approval_forward_retries_exhausted')).toHaveLength(1);
    const pmLedger = readLedger(brainStore)!;
    expect(pmLedger.forwards[approval.id]?.state).toBe('exhausted');
    expect(pmLedger.alerts[`approval_forward_exhausted:${approval.id}`]).toMatchObject({
      state: 'handed_off',
      ackBoundary: 'outbox_persisted',
    });
    brainStore.close();
  });

  it('R3-REM-01: in-call accepted:false persists pending alert, hands off once, survives transport failure and restart', async () => {
    const delivery = captureAlertDelivery();
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-rem-01.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const options: Partial<ConstructorParameters<typeof RemoteTaskCoordinator>[0]> = {
      defaultTtlMs: 600_000,
      approvalForwardMaxAttempts: 2,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 4,
      approvalForwardBackoffBaseMs: 10_000,
      approvalForwardBackoffMaxMs: 30_000,
      stalePollAfterMs: 600_000,
    };
    const coordinator = makeCoordinator(brainStore, host, clock, options);
    delivery.attach(coordinator);
    const { jobId, approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'r3-rem-01 accepted false',
    );
    const rejected = brainStore.getApproval(approvalId)!;

    // 1-2. First in-call receives accepted:false -> persisted exhausted (not silent).
    host.approveNotAcceptedRemaining = 1;
    const first = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(first.forwarded).toBe(false);
    expect(first.exhausted).toBe(true);
    expect(first.error).toBe('approval_forward_not_accepted: status=completed');
    expect(host.approveCalls).toHaveLength(1);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');
    const ledger1 = readLedger(brainStore)!;
    expect(ledger1.forwards[approvalId]).toMatchObject({
      approvalId,
      jobId,
      state: 'exhausted',
    });
    expect(String(ledger1.forwards[approvalId]?.attempts)).toBe('1');
    expect(ledger1.alerts[`approval_forward_exhausted:${approvalId}`]).toMatchObject({
      state: 'pending_delivery',
      attempts: 0,
    });
    expect(delivery.alerts).toHaveLength(0);

    // 5. A later transport failure must NOT flip exhausted back to retrying.
    host.approveFailuresRemaining = 2;
    const transportRetry = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(transportRetry.forwarded).toBe(false);
    expect(transportRetry.error).toContain('approval_forward_failed');
    expect(host.approveCalls).toHaveLength(3);
    expect(readLedger(brainStore)!.forwards[approvalId]?.state).toBe('exhausted');
    expect(readLedger(brainStore)!.alerts[`approval_forward_exhausted:${approvalId}`]?.state).toBe(
      'pending_delivery',
    );

    // 3. First reconcile hands the alert to the delivery port exactly once (no extra RPC).
    host.approveFailuresRemaining = 0;
    const notes: RemoteTaskNotifyMessage[] = [];
    await coordinator.reconcileActiveTasks((m) => notes.push(m));
    expect(host.approveCalls).toHaveLength(3);
    expect(delivery.alerts.filter((a) => a.errorMessage === 'approval_forward_retries_exhausted')).toHaveLength(1);
    const afterAlert = readLedger(brainStore)!;
    expect(afterAlert.alerts[`approval_forward_exhausted:${approvalId}`]).toMatchObject({
      state: 'handed_off',
      ackBoundary: 'outbox_persisted',
    });

    // 4. Subsequent reconcile must not duplicate the alert.
    await coordinator.reconcileActiveTasks();
    expect(host.approveCalls).toHaveLength(3);
    expect(delivery.alerts).toHaveLength(1);

    // 6. Restart keeps handed_off and does not re-handoff or retry RPC.
    const restarted = makeCoordinator(brainStore, host, clock, options);
    delivery.attach(restarted);
    await restarted.reconcileActiveTasks();
    expect(host.approveCalls).toHaveLength(3);
    expect(delivery.alerts).toHaveLength(1);
    expect(readLedger(brainStore)!.alerts[`approval_forward_exhausted:${approvalId}`]?.state).toBe(
      'handed_off',
    );
    brainStore.close();
  });

  it('R3-REM-01: pending_delivery stays pending without delivery port and recovers exactly once after restart', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'r3-rem-01-restart.sqlite'),
      clock,
    });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const options: Partial<ConstructorParameters<typeof RemoteTaskCoordinator>[0]> = {
      defaultTtlMs: 600_000,
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 4,
      stalePollAfterMs: 600_000,
    };
    const coordinator = makeCoordinator(brainStore, host, clock, options);
    const { approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'r3-rem-01 restart before alert',
    );
    const rejected = brainStore.getApproval(approvalId)!;

    host.approveNotAcceptedRemaining = 1;
    const first = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(first.exhausted).toBe(true);

    // No delivery port: reconcile must not mark handed_off.
    await coordinator.reconcileActiveTasks();
    expect(readLedger(brainStore)!.alerts[`approval_forward_exhausted:${approvalId}`]?.state).toBe(
      'pending_delivery',
    );

    // Process restart + first reconcile with delivery port hands off once.
    const delivery = captureAlertDelivery();
    const restarted = makeCoordinator(brainStore, host, clock, options);
    delivery.attach(restarted);
    await restarted.reconcileActiveTasks();
    expect(delivery.alerts.filter((a) => a.errorMessage === 'approval_forward_retries_exhausted')).toHaveLength(1);
    expect(readLedger(brainStore)!.alerts[`approval_forward_exhausted:${approvalId}`]).toMatchObject({
      state: 'handed_off',
      ackBoundary: 'outbox_persisted',
    });

    await restarted.reconcileActiveTasks();
    expect(delivery.alerts).toHaveLength(1);
    expect(host.approveCalls).toHaveLength(1);
    brainStore.close();
  });

  it('R3-REM-04: real waiting_approval tasks survive pruning of 205 completed histories; no re-enqueue after restart', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-rem-04a.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 2,
      stalePollAfterMs: 600_000,
    });
    // 205 real completed tasks with real linked ledger history.
    const legacy: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 205; i += 1) {
      const submitted = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
        requestId: `history-${i}`,
      });
      brainStore.transitionRemoteTaskStatus(submitted.jobId, 'running');
      brainStore.transitionRemoteTaskStatus(submitted.jobId, 'completed');
      const id = `appr_hist_${String(i).padStart(3, '0')}`;
      legacy[id] = {
        approvalId: id,
        jobId: submitted.jobId,
        attempts: 4,
        nextRetryAtMs: 0,
        lastError: 'history_exhausted',
        exhausted: true,
        alerted: true,
        updatedAt: new Date(Date.UTC(2026, 10, 27, 0, i)).toISOString(),
      };
    }
    brainStore.setSystemState('remote_approval_forward_state', legacy);

    const { jobId: activeJobId, approvalId: activeApprovalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'r3-rem-04 real active',
    );
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      // Trigger migration + a ledger mutation; only completed terminal histories
      // are pruned, the real waiting_approval task stays.
      host.approveNotAcceptedRemaining = 1;
      const res = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(activeApprovalId)!,
        'rejected',
      );
      expect(res.exhausted).toBe(true);
      const ledger = readLedger(brainStore)!;
      // 205 legacy + 1 active = 206 in each bounded collection; prune the 6
      // oldest completed histories together and keep the active pinned work.
      expect(Object.keys(ledger.terminals)).toHaveLength(200);
      expect(Object.keys(ledger.forwards)).toHaveLength(200);
      expect(Object.keys(ledger.alerts)).toHaveLength(200);
      expect(ledger.terminals['appr_hist_000']).toBeUndefined();
      expect(ledger.forwards['appr_hist_000']).toBeUndefined();
      expect(ledger.alerts['approval_forward_exhausted:appr_hist_000']).toBeUndefined();
      expect(ledger.migration?.entries['appr_hist_000']).toBeDefined();
      expect(ledger.terminals[activeApprovalId]).toBeDefined();
      expect(ledger.forwards[activeApprovalId]?.state).toBe('exhausted');
      expect(ledger.alerts[`approval_forward_exhausted:${activeApprovalId}`]?.state).toBe(
        'pending_delivery',
      );
      const warns = warnSpy.mock.calls.map((args) => args.map(String).join(' '));
      expect(warns.some((m) => m.includes('approval forward ledger pruned 6 terminal record(s)'))).toBe(
        true,
      );

      // Reconcile + restart must not re-enqueue RPCs for any pruned/legacy record
      // nor for the real waiting_approval task (already exhausted).
      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(1);
      expect(delivery.alerts).toHaveLength(1);
      const restarted = makeCoordinator(brainStore, host, clock, {
        approvalForwardMaxAttempts: 1,
        approvalForwardRetryDelayMs: 0,
        approvalForwardReconcileMaxAttempts: 2,
        stalePollAfterMs: 600_000,
      });
      delivery.attach(restarted);
      await restarted.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(1);
      expect(delivery.alerts).toHaveLength(1);
      expect(brainStore.getRemoteTask(activeJobId)?.status).toBe('waiting_approval');

      // Deterministic eventId still deduplicates a repeated dispatch after prune.
      const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
      const outbox = new OutboxDispatcher({ brainStore, memoryStore, clock });
      const eventId = `approval_forward_exhausted:${activeApprovalId}`;
      const firstDispatch = await outbox.dispatchOnceByEventId({
        eventId,
        content: 'repeated dispatch after ledger prune',
        topicKey: `remote_task:${activeJobId}`,
      });
      const secondDispatch = await outbox.dispatchOnceByEventId({
        eventId,
        content: 'repeated dispatch after ledger prune',
        topicKey: `remote_task:${activeJobId}`,
      });
      expect(firstDispatch.duplicate).toBe(false);
      expect(secondDispatch.duplicate).toBe(true);
      expect(
        brainStore
          .listRecentOutbox(1000)
          .filter((m) => m.metadata?.['eventId'] === eventId),
      ).toHaveLength(1);
    } finally {
      warnSpy.mockRestore();
    }
    brainStore.close();
  });

  it('R3-REM-04: never drops live retries or pending alerts over the cap; logs live overflow warning', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-rem-04b.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const { approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'r3-rem-04 live overflow',
    );
    const rejected = brainStore.getApproval(approvalId)!;

    const seeded: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 103; i += 1) {
      const id = `appr_live_${String(i).padStart(3, '0')}`;
      seeded[id] = {
        approvalId: id,
        jobId: `job_live_${i}`,
        attempts: 1,
        nextRetryAtMs: 0,
        lastError: 'seed_live_pending',
        exhausted: false,
        alerted: false,
        updatedAt: new Date(Date.UTC(2026, 10, 27, 0, i)).toISOString(),
      };
    }
    for (let i = 0; i < 102; i += 1) {
      const id = `appr_exh_unalerted_${String(i).padStart(3, '0')}`;
      seeded[id] = {
        approvalId: id,
        jobId: `job_unalerted_${i}`,
        attempts: 4,
        nextRetryAtMs: 0,
        lastError: 'seed_exhausted_unnotified',
        exhausted: true,
        alerted: false,
        updatedAt: new Date(Date.UTC(2026, 10, 27, 1, i)).toISOString(),
      };
    }
    brainStore.setSystemState('remote_approval_forward_state', seeded);

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      host.approveFailuresRemaining = 1;
      const res = await coordinator.forwardApprovalDecision(rejected, 'rejected');
      expect(res.forwarded).toBe(false);

      const warns = warnSpy.mock.calls.map((args) => args.map(String).join(' '));
      const ledger = readLedger(brainStore)!;
      expect(Object.keys(ledger.forwards)).toHaveLength(206);
      expect(Object.keys(ledger.alerts)).toHaveLength(102);
      expect(ledger.forwards['appr_live_000']).toBeDefined();
      expect(ledger.forwards['appr_live_102']).toBeDefined();
      expect(ledger.forwards['appr_exh_unalerted_000']?.state).toBe('exhausted');
      expect(ledger.alerts['approval_forward_exhausted:appr_exh_unalerted_101']?.state).toBe(
        'pending_delivery',
      );
      expect(ledger.forwards[approvalId]).toBeDefined();
      expect(warns.some((m) => m.includes('approval forward ledger cap exceeded; retaining all live entries'))).toBe(true);
      expect(warns.some((m) => m.includes('live=308') && m.includes('cap=200'))).toBe(true);
      expect(warns.some((m) => m.includes('pruned'))).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
    brainStore.close();
  });

  it('F-R3F-04: 205 waiting_approval tasks pin anti-repeat state; pending_delivery stays intact, handed_off history then bounds', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-waiting-cap.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const options: Partial<ConstructorParameters<typeof RemoteTaskCoordinator>[0]> = {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    };
    const coordinator = makeCoordinator(brainStore, host, clock, options);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const items: Array<{ jobId: string; approvalId: string }> = [];
      for (let i = 0; i < 205; i += 1) {
        items.push(await parkRejectedApproval(coordinator, brainStore, clock, `waiting-cap-${i}`));
      }
      const legacy: Record<string, Record<string, unknown>> = {};
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        legacy[item.approvalId] = {
          approvalId: item.approvalId,
          jobId: item.jobId,
          attempts: 4,
          nextRetryAtMs: 0,
          lastError: 'seed_waiting_pending_delivery',
          exhausted: true,
          alerted: false,
          updatedAt: new Date(Date.UTC(2026, 10, 27, 0, i)).toISOString(),
        };
      }
      brainStore.setSystemState('remote_approval_forward_state', legacy);

      // One mutation triggers migration + pruning while all 205 tasks are
      // waiting_approval and all 205 alerts are pending_delivery.
      host.approveNotAcceptedRemaining = 1;
      const first = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(items[0]!.approvalId)!,
        'rejected',
      );
      expect(first.exhausted).toBe(true);
      let ledger = readLedger(brainStore)!;
      expect(Object.keys(ledger.forwards)).toHaveLength(205);
      expect(Object.keys(ledger.terminals)).toHaveLength(205);
      expect(Object.keys(ledger.alerts)).toHaveLength(205);
      expect(Object.values(ledger.alerts).every((a) => a.state === 'pending_delivery')).toBe(true);
      expect(host.approveCalls).toHaveLength(1);
      const warnsBeforeDelivery = warnSpy.mock.calls.map((args) => args.map(String).join(' '));
      expect(warnsBeforeDelivery.some((m) => m.includes('live=410') && m.includes('cap=200'))).toBe(true);
      expect(warnsBeforeDelivery.some((m) => m.includes('retaining all live entries'))).toBe(true);

      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(1);
      expect(Object.keys(readLedger(brainStore)!.alerts)).toHaveLength(205);

      const delivery = captureAlertDelivery();
      delivery.attach(coordinator);
      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(1);
      expect(delivery.alerts).toHaveLength(205);
      ledger = readLedger(brainStore)!;
      expect(Object.keys(ledger.forwards)).toHaveLength(205);
      expect(Object.keys(ledger.terminals)).toHaveLength(205);
      expect(Object.keys(ledger.alerts)).toHaveLength(200);
      expect(Object.values(ledger.alerts).every((a) => a.state === 'handed_off')).toBe(true);
      let prunedAlertDetails = 0;
      for (const item of items) {
        const eventId = `approval_forward_exhausted:${item.approvalId}`;
        expect(ledger.terminals[item.approvalId]?.alertEventId).toBe(eventId);
        expect(ledger.terminals[item.approvalId]?.alertState).toBe('handed_off');
        if (!ledger.alerts[eventId]) prunedAlertDetails += 1;
      }
      expect(prunedAlertDetails).toBe(5);

      const restarted = makeCoordinator(brainStore, host, clock, options);
      delivery.attach(restarted);
      await restarted.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(1);
      expect(delivery.alerts).toHaveLength(205);
      expect(brainStore.getRemoteTask(items[0]!.jobId)?.status).toBe('waiting_approval');

      // Once the real tasks settle to terminal, the next mutation compacts the
      // pinned overflow history to the cap without touching old approvals.
      for (const item of items) {
        brainStore.transitionRemoteTaskStatus(item.jobId, 'cancelled');
      }
      const extra = await parkRejectedApproval(restarted, brainStore, clock, 'waiting-cap-extra');
      host.approveFailuresRemaining = 1;
      const extraRes = await restarted.forwardApprovalDecision(
        brainStore.getApproval(extra.approvalId)!,
        'rejected',
      );
      expect(extraRes.forwarded).toBe(false);
      brainStore.transitionRemoteTaskStatus(extra.jobId, 'cancelled');
      ledger = readLedger(brainStore)!;
      expect(Object.keys(ledger.forwards)).toHaveLength(200);
      expect(Object.keys(ledger.terminals)).toHaveLength(200);
      expect(Object.keys(ledger.alerts)).toHaveLength(200);
      expect(host.approveCalls).toHaveLength(2);

      const third = makeCoordinator(brainStore, host, clock, options);
      delivery.attach(third);
      await third.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(2);
      expect(delivery.alerts).toHaveLength(205);
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('F-R3F-04: 205 failed tasks retain active recovery forwards while terminal history prunes to bounds', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-failed-cap.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const options: Partial<ConstructorParameters<typeof RemoteTaskCoordinator>[0]> = {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    };
    const coordinator = makeCoordinator(brainStore, host, clock, options);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const items: Array<{ jobId: string; approvalId: string }> = [];
      for (let i = 0; i < 205; i += 1) {
        const item = await parkRejectedApproval(coordinator, brainStore, clock, `failed-cap-${i}`);
        brainStore.transitionRemoteTaskStatus(item.jobId, 'failed');
        items.push(item);
      }
      const legacy: Record<string, Record<string, unknown>> = {};
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]!;
        const retainedRecovery = i >= 200;
        legacy[item.approvalId] = {
          approvalId: item.approvalId,
          jobId: item.jobId,
          attempts: retainedRecovery ? 1 : 4,
          nextRetryAtMs: retainedRecovery ? Date.UTC(2026, 11, 1) : 0,
          lastError: retainedRecovery ? 'seed_failed_recovery' : 'seed_failed_terminal',
          exhausted: !retainedRecovery,
          alerted: !retainedRecovery,
          updatedAt: new Date(Date.UTC(2026, 10, 27, retainedRecovery ? 2 : 0, i)).toISOString(),
        };
      }
      brainStore.setSystemState('remote_approval_forward_state', legacy);

      const extra = await parkRejectedApproval(coordinator, brainStore, clock, 'failed-cap-trigger');
      host.approveFailuresRemaining = 1;
      const res = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(extra.approvalId)!,
        'rejected',
      );
      expect(res.forwarded).toBe(false);
      brainStore.transitionRemoteTaskStatus(extra.jobId, 'cancelled');
      const ledger = readLedger(brainStore)!;
      expect(Object.keys(ledger.forwards)).toHaveLength(200);
      expect(Object.keys(ledger.alerts)).toHaveLength(200);
      expect(Object.keys(ledger.terminals)).toHaveLength(200);
      expect(ledger.forwards[extra.approvalId]?.state).toBe('pending');
      for (const item of items.slice(200)) {
        expect(ledger.forwards[item.approvalId]).toMatchObject({
          state: 'retrying',
          attempts: 1,
        });
        expect(brainStore.getRemoteTask(item.jobId)?.status).toBe('failed');
      }
      const warns = warnSpy.mock.calls.map((args) => args.map(String).join(' '));
      expect(
        warns.some(
          (m) =>
            m.includes('approval forward ledger pruned 0 terminal record(s)') &&
            m.includes('6 forward record(s)'),
        ),
      ).toBe(true);

      const rpcCalls = host.approveCalls.length;
      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(rpcCalls);
      expect(readLedger(brainStore)?.forwards[items[200]!.approvalId]?.state).toBe('retrying');
      expect(readLedger(brainStore)?.forwards[extra.approvalId]?.state).toBe('resolved');

      const restarted = makeCoordinator(brainStore, host, clock, options);
      await restarted.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(rpcCalls);
      for (const item of items.slice(200)) {
        expect(readLedger(brainStore)?.forwards[item.approvalId]?.state).toBe('retrying');
      }
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('R3-REM-05: reverse per-job mutex blocks concurrent in-call forward while reconcile is in flight', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'r3-rem-05-mutex.sqlite'),
      clock,
    });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 2,
      approvalForwardBackoffBaseMs: 10_000,
      approvalForwardBackoffMaxMs: 30_000,
      stalePollAfterMs: 600_000,
    });
    const { jobId, approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'r3-rem-05 reverse mutex',
    );
    const rejected = brainStore.getApproval(approvalId)!;

    let releaseReconcile!: () => void;
    let reconcileStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      reconcileStarted = resolve;
    });
    const origInvoke = host.invokeControlTool.bind(host);
    host.invokeControlTool = async (toolName, args) => {
      if (toolName === 'tasks.approve' && host.approveCalls.length === 0) {
        host.approveCalls.push(args);
        reconcileStarted();
        await new Promise<void>((resolve) => {
          releaseReconcile = resolve;
        });
        return { text: 'down', isError: true };
      }
      return origInvoke(toolName, args);
    };

    const reconcilePromise = coordinator.reconcileActiveTasks();
    await started;
    const inCall = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(inCall.forwarded).toBe(false);
    expect(inCall.error).toBe('approval_forward_in_flight');
    expect(host.approveCalls).toHaveLength(1);
    releaseReconcile();
    await reconcilePromise;
    expect(host.approveCalls).toHaveLength(1);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');

    host.invokeControlTool = origInvoke;
    clock.advanceMs(10_001);
    const rec = await coordinator.reconcileActiveTasks();
    expect(rec.reconciled).toBe(1);
    expect(host.approveCalls).toHaveLength(2);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
    expect(readLedger(brainStore)?.forwards[approvalId]?.state).toBe('resolved');
    brainStore.close();
  });

  it('full loop: submit -> progress -> need_approval -> approve -> completed with ToolFact + Outbox', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);

    // 1. Non-blocking submit persists an idempotent task row.
    const submitted = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: { repo: 'cs1lion/Neeko', brief: 'fix flaky test' },
    });    expect(submitted.created).toBe(true);
    expect(submitted.status).toBe('queued');
    const jobId = submitted.jobId;
    expect(brainStore.getRemoteTask(jobId)?.requestId).toBe(submitted.requestId);

    // 2. Progress updates.
    clock.advanceMs(30_000);
    const progress = await coordinator.handleTaskEvent(
      evt({ kind: 'progress', jobId, requestId: submitted.requestId, summary: '跑测试中 3/12' }),
    );
    expect(progress.applied).toBe(true);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');

    // 3. need_approval creates a DeferredApproval bound to the job.
    const approvalNotifs: RemoteTaskNotifyMessage[] = [];
    const needApproval = await coordinator.handleTaskEvent(
      evt({
        kind: 'need_approval',
        jobId,
        requestId: submitted.requestId,
        actionType: 'git.push',
        target: 'cs1lion/Neeko@main',
        summary: '准备推送修复分支',
        riskLevel: 'high',
      }),
      (m) => approvalNotifs.push(m),
    );
    expect(needApproval.applied).toBe(true);
    const task = brainStore.getRemoteTask(jobId)!;
    expect(task.status).toBe('waiting_approval');
    expect(task.approvalId).toBeTruthy();
    expect(approvalNotifs[0]).toMatchObject({
      kind: 'waiting_approval',
      jobId,
      summary: '准备推送修复分支',
    });
    expect(approvalNotifs[0]?.approvalId).toBeTruthy();

    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    const approval = pending[0]!;
    expect(approval.actionType).toBe('mcp_host.approve');
    expect(approval.taskProgressId).toBe(jobId);
    expect(approval.actionInvocation.arguments).toMatchObject({ jobId, hostId: 'neeko-pc' });

    // 4. Owner approves -> forwardApprovalDecision returns the job to running.
    const forwarded = await coordinator.forwardApprovalDecision(approval, 'approved');
    expect(forwarded.forwarded).toBe(true);
    expect(host.approveCalls[0]).toMatchObject({ jobId, decision: 'approved' });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');
    expect(brainStore.getRemoteTask(jobId)?.approvalId).toBeNull();

    // 5. completed -> terminal state + artifact refs; structured milestone fired.
    const terminalNotifs: RemoteTaskNotifyMessage[] = [];
    const completed = await coordinator.handleTaskEvent(
      evt({
        kind: 'completed',
        jobId,
        requestId: submitted.requestId,
        summary: 'PR #100 已创建并 CI 通过',
        artifactRefs: [{ kind: 'pr', label: 'PR #100', uri: 'https://github.com/cs1lion/Neeko/pull/100' }],
      }),
      (m) => terminalNotifs.push(m),
    );
    expect(completed.applied).toBe(true);
    expect(completed.task?.status).toBe('completed');
    expect(completed.task?.artifactRefs[0]?.uri).toContain('pull/100');
    expect(terminalNotifs).toHaveLength(1);
    expect(terminalNotifs[0]).toMatchObject({
      kind: 'completed',
      jobId,
      summary: 'PR #100 已创建并 CI 通过',
    });
    expect(terminalNotifs[0]?.artifactRefs?.[0]?.uri).toContain('pull/100');
    expect(brainStore.listActiveRemoteTasks()).toHaveLength(0);

    brainStore.close();
  });

  it('guards out-of-order and duplicate callbacks without re-notifying', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);

    const { jobId, requestId } = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });

    await coordinator.handleTaskEvent(evt({ kind: 'completed', jobId, requestId, summary: 'done' }));

    // Late/duplicate progress after terminal: applied=false, zero notifications.
    let notified = 0;
    const late = await coordinator.handleTaskEvent(
      evt({ kind: 'progress', jobId, requestId, summary: '迟到的进度' }),
      () => {
        notified += 1;
      },
    );
    expect(late.applied).toBe(false);
    expect(notified).toBe(0);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('completed');

    // Duplicate need_approval for a waiting_approval task: no second approval.
    const { jobId: job2, requestId: req2 } = await coordinator.submitTask({ toolName: 'browser.run_task', domain: 'browser' });
    await coordinator.handleTaskEvent(
      evt({ kind: 'need_approval', jobId: job2, requestId: req2, actionType: 'x.post', target: 't', summary: 's', riskLevel: 'medium' }),
    );
    const dup = await coordinator.handleTaskEvent(
      evt({ kind: 'need_approval', jobId: job2, requestId: req2, actionType: 'x.post', target: 't', summary: 's', riskLevel: 'medium' }),
    );
    expect(dup.applied).toBe(false);
    expect(brainStore.listPendingApprovals()).toHaveLength(1);

    // need_approval for an unknown job must not mint an orphan approval.
    const orphan = await coordinator.handleTaskEvent(
      evt({ kind: 'need_approval', jobId: 'job_ghost', requestId: 'req_ghost', actionType: 'x', target: 't', summary: 's', riskLevel: 'high' }),
    );
    expect(orphan.applied).toBe(false);
    expect(brainStore.listPendingApprovals()).toHaveLength(1);

    brainStore.close();
  });

  it('persists callback usage into the linked session and charges each cumulative delta once', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    clock.advanceMs(15 * 3600_000);
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'usage.sqlite'),
      clock,
      timezone: 'Asia/Shanghai',
    });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);
    const submitted = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });

    const base = {
      jobId: submitted.jobId,
      requestId: submitted.requestId,
      kind: 'progress' as const,
      summary: '运行中',
      costUsdMicros: 125,
      inputTokens: 10,
      outputTokens: 5,
    };
    await coordinator.handleTaskEvent(evt(base));
    clock.advanceMs(2 * 3600_000);
    brainStore.recordSessionUsage(submitted.jobId, { costUsdMicros: 150 });
    await coordinator.handleTaskEvent(
      evt({ ...base, eventId: 'evt_usage_2', costUsdMicros: 200, inputTokens: 20 }),
    );
    await coordinator.handleTaskEvent(
      evt({
        ...base,
        eventId: 'evt_usage_done',
        kind: 'completed',
        summary: '完成',
        artifactRefs: [],
        costUsdMicros: 200,
        inputTokens: 20,
        outputTokens: 8,
      }),
    );

    const session = brainStore.getAgentSessionByJobId(submitted.jobId);
    expect(brainStore.getRemoteTask(submitted.jobId)?.status).toBe('completed');
    // The session lifecycle is projected separately by GovernedBrain or the monitor.
    expect(session).toMatchObject({
      status: 'queued',
      costUsdMicros: 200,
      inputTokens: 20,
      outputTokens: 8,
    });
    expect(brainStore.getDailyUsdUsage('2026-11-28').costUsdMicros).toBe(125);
    expect(brainStore.getDailyUsdUsage('2026-11-29').costUsdMicros).toBe(75);
    brainStore.close();
  });

  it('cancel and steer mid-flight sync local state from acks', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);

    const { jobId } = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });

    const steered = await coordinator.steerTask(jobId, '改用 bun 跑测试');
    expect(steered.steered).toBe(true);
    expect(host.steerCalls[0]).toMatchObject({ jobId, instruction: '改用 bun 跑测试' });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');

    const cancelled = await coordinator.cancelTask(jobId, '主人改主意了');
    expect(cancelled.cancelled).toBe(true);
    expect(host.cancelCalls[0]).toMatchObject({ jobId });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');

    brainStore.close();
  });

  it('AUD-18: cancelTask reconciles the linked session to cancelled in the same store transaction', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);

    const { jobId } = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });
    expect(brainStore.getAgentSessionByJobId(jobId)).not.toBeNull();

    const cancelled = await coordinator.cancelTask(jobId, '主人改主意了');
    expect(cancelled.cancelled).toBe(true);
    const session = brainStore.getAgentSessionByJobId(jobId);
    expect(session?.status).toBe('cancelled');
    expect(session?.endedAt).not.toBeNull();

    brainStore.close();
  });

  it('AUD-18: failExternalTask reconciles the linked session to failed in the same store transaction', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      externalDrivers: [
        {
          hostId: 'neeko-pc',
          domain: 'coding',
          pollJob: async () => ({ status: 'failed', summary: '外部接口失败' }),
        },
      ],
    });

    const { jobId } = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });
    const failed = coordinator.failExternalTask(jobId, '外部接口失败', 'boom');
    expect(failed?.status).toBe('failed');
    const session = brainStore.getAgentSessionByJobId(jobId);
    expect(session?.status).toBe('failed');
    expect(session?.errorMessage).toBe('boom');
    expect(session?.endedAt).not.toBeNull();

    brainStore.close();
  });

  it('reconcile sweeps zombie expiry and catches up lost completed callbacks via tasks.status', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    // No callbackUrl: pure status-polling path.
    const coordinator = makeCoordinator(brainStore, host, clock, {
      stalePollAfterMs: 60_000,
    });

    // Zombie: expiresAt already passed, no callback ever arrives.
    const zombie = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      ttlMs: 30_000,
    });
    // Lost-callback task: host actually finished during Brain sleep (past expiresAt),
    // so reconcile MUST poll tasks.status before expiring local rows.
    const lost = await coordinator.submitTask({
      toolName: 'browser.run_task',
      domain: 'browser',
      ttlMs: 30_000,
    });
    host.jobs.set(lost.jobId, {
      status: 'completed',
      summary: '网页回复已发送',
      artifactRefs: [{ kind: 'url', label: '帖子', uri: 'https://x.com/neeko/1' }],
    });
    // A fresh task still running normally, not stale yet.
    const fresh = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });
    void fresh;

    // Advance past zombie TTL and the stale-poll threshold.
    clock.advanceMs(120_000);

    const notifications: RemoteTaskNotifyMessage[] = [];
    const result = await coordinator.reconcileActiveTasks((m) => notifications.push(m));

    // Zombie expired to failed with a structured alert.
    expect(result.expired.map((t) => t.jobId)).toContain(zombie.jobId);
    expect(brainStore.getRemoteTask(zombie.jobId)?.status).toBe('failed');
    expect(notifications.some((n) => n.jobId === zombie.jobId && n.kind === 'failed')).toBe(true);

    // Lost callback caught up to completed via tasks.status.
    expect(result.reconciled).toBe(1);
    expect(host.statusCalls).toContain(lost.jobId);
    expect(brainStore.getRemoteTask(lost.jobId)?.status).toBe('completed');
    expect(
      notifications.some(
        (n) =>
          n.jobId === lost.jobId &&
          n.artifactRefs?.some((r) => r.uri.includes('x.com/neeko/1')) === true,
      ),
    ).toBe(true);

    // A second reconcile right after must not re-poll fresh rows (updatedAt refreshed).
    const before = host.statusCalls.length;
    await coordinator.reconcileActiveTasks();
    expect(host.statusCalls.length).toBe(before);

    brainStore.close();
  });

  it('reconcile is a no-op without an MCP plugin and survives per-task host errors', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'b.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);

    const noPlugin = new RemoteTaskCoordinator({
      brainStore,
      mcpPlugin: null,
      clock,
      hostId: 'neeko-pc',
    });
    expect(await noPlugin.reconcileActiveTasks()).toEqual({ expired: [], reconciled: 0 });

    // One job whose tasks.status throws must not break the sweep for others.
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, { stalePollAfterMs: 10_000 });
    const good = await coordinator.submitTask({ toolName: 'a', domain: 'general' });
    const bad = await coordinator.submitTask({ toolName: 'b', domain: 'general' });
    const origInvoke = host.invokeControlTool.bind(host);
    host.invokeControlTool = async (toolName, args) => {
      if (toolName === 'tasks.status' && args.jobId === bad.jobId) {
        throw new Error('host exploded');
      }
      return origInvoke(toolName, args);
    };
    host.jobs.set(good.jobId, { status: 'completed', summary: 'ok', artifactRefs: [] });

    clock.advanceMs(60_000);
    const res = await coordinator.reconcileActiveTasks();
    expect(res.reconciled).toBe(1);
    expect(brainStore.getRemoteTask(good.jobId)?.status).toBe('completed');
    // bad job stays active (error was contained) until it expires.
    expect(brainStore.getRemoteTask(bad.jobId)?.status).not.toBe('completed');

    brainStore.close();
  });

  it('treats job_not_found_on_host as non-terminal (no false failure after a host restart)', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'c.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);

    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, { stalePollAfterMs: 10_000 });
    const submitted = await coordinator.submitTask({ toolName: 'a', domain: 'general' });

    // Host restarted and lost the job: `tasks.status` now answers with the
    // non-terminal sentinel instead of a real snapshot.
    host.jobs.delete(submitted.jobId);
    clock.advanceMs(60_000);

    const res = await coordinator.reconcileActiveTasks();
    expect(res.reconciled).toBe(0);
    const task = brainStore.getRemoteTask(submitted.jobId);
    expect(task?.status).toBe('queued');
    expect(task?.status).not.toBe('failed');

    brainStore.close();
  });
});

describe('GovernedBrain mcp_host event routing (Phase 3 #37)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-rt-gov-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('routes source=mcp_host events through the coordinator, emits approval + outbox deltas, and forwards the owner decision', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'rt-gov-1',
      remoteTaskCoordinator: coordinator,
    });
    await brain.start();

    const { jobId, requestId } = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
    });

    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((evts) => {
      deltas.push(...evts);
    });

    // Webhook-shaped inbox event (what the Gateway forwards after HMAC checks).
    await brain.enqueueEvent({
      id: 'mcp_evt_a1',
      source: 'mcp_host',
      idempotencyKey: 'mcp_event:neeko-pc:evt_a1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted', // Gateway claims trusted; zero-trust must downgrade it
      payload: evt({ kind: 'need_approval', eventId: 'evt_a1', jobId, requestId, actionType: 'git.push', target: 'main', summary: '准备推送', riskLevel: 'high' }),
    });
    await brain.flush();

    // Event was normalized to untrusted (external source).
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');
    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);
    expect(deltas.some((d) => d.kind === 'approval.updated')).toBe(true);
    // Untrusted external content must not push persona chat lines.
    const outbox = deltas.filter((d) => d.kind === 'outbox.message');
    expect(outbox.every((d) => d.kind === 'outbox.message' && d.message.content.includes('准备推送'))).toBe(true);

    // Owner approves through the standard approval_decision path.
    deltas.length = 0;
    await brain.enqueueEvent({
      id: 'evt_ad_1',
      source: 'approval_decision',
      idempotencyKey: 'ad:1',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId: pending[0]!.id, decision: 'approved' },
    });
    await brain.flush();

    // Decision forwarded to the host; task resumed.
    expect(host.approveCalls).toHaveLength(1);
    expect(host.approveCalls[0]).toMatchObject({ jobId, decision: 'approved' });
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');
    expect(deltas.some((d) => d.kind === 'approval.updated')).toBe(true);

    await brain.stop();
    brainStore.close();
  });

  it('R2-NEW-04: failed callback reconciles session + pending approval atomically and emits one projection event', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const projectionBus = new UnifiedProjectionBus();
    const projectionEvents: ProjectionEvent[] = [];
    projectionBus.subscribe((event) => projectionEvents.push(event));
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, { projectionBus });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'rt-gov-r2',
      remoteTaskCoordinator: coordinator,
      projectionBus,
    });
    await brain.start();

    try {
      const { jobId, requestId } = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      await brain.enqueueEvent({
        id: 'mcp_evt_need_1',
        source: 'mcp_host',
        idempotencyKey: 'mcp_event:neeko-pc:need_1',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: evt({
          kind: 'need_approval',
          eventId: 'need_1',
          jobId,
          requestId,
          actionType: 'git.push',
          target: 'main',
          summary: '准备推送',
          riskLevel: 'high',
        }),
      });
      await brain.flush();
      const pending = brainStore.listPendingApprovals();
      expect(pending).toHaveLength(1);
      expect(brainStore.getAgentSessionByJobId(jobId)?.status).toBe('waiting_approval');

      projectionEvents.length = 0;
      const failedEvent = evt({
        kind: 'failed',
        eventId: 'failed_1',
        jobId,
        requestId,
        summary: '远端执行失败',
        errorMessage: 'remote_boom',
      });
      await brain.enqueueEvent({
        id: 'mcp_evt_failed_1',
        source: 'mcp_host',
        idempotencyKey: 'mcp_event:neeko-pc:failed_1',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: failedEvent,
      });
      await brain.flush();

      expect(brainStore.getRemoteTask(jobId)?.status).toBe('failed');
      expect(brainStore.getAgentSessionByJobId(jobId)?.status).toBe('failed');
      expect(brainStore.getApproval(pending[0]!.id)?.status).toBe('expired');
      expect(projectionEvents.filter((e) => e.kind === 'session.failed')).toHaveLength(1);

      // Duplicate callback is not applied and must not emit a second event.
      await brain.enqueueEvent({
        id: 'mcp_evt_failed_2',
        source: 'mcp_host',
        idempotencyKey: 'mcp_event:neeko-pc:failed_2',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { ...failedEvent, eventId: 'failed_2' },
      });
      await brain.flush();
      expect(projectionEvents.filter((e) => e.kind === 'session.failed')).toHaveLength(1);
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });

  it('AUD-08 E2E: handleTaskEvent need_approval through GovernedBrain persists takeover_url', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock);
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'rt-gov-aud08',
      remoteTaskCoordinator: coordinator,
    });
    await brain.start();
    try {
      const { jobId, requestId } = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      const takeoverUrl = 'https://box.simular.ai/session/takeover-aud08';
      await brain.enqueueEvent({
        id: 'mcp_evt_aud08',
        source: 'mcp_host',
        idempotencyKey: 'mcp_event:neeko-pc:aud08',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: evt({
          kind: 'need_approval',
          eventId: 'evt_aud08',
          jobId,
          requestId,
          actionType: 'git.push',
          target: 'main',
          summary: '准备推送（带 takeover 链接）',
          riskLevel: 'high',
          takeoverUrl,
        }),
      });
      await brain.flush();

      const task = brainStore.getRemoteTask(jobId);
      expect(task?.status).toBe('waiting_approval');
      expect(task?.approvalId).toBeTruthy();
      const pending = brainStore.listPendingApprovals();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.id).toBe(task?.approvalId);
      expect(pending[0]?.takeoverUrl).toBe(takeoverUrl);
      // Persisted row (not just in-memory projection) carries takeover_url.
      expect(brainStore.getApproval(pending[0]!.id)?.takeoverUrl).toBe(takeoverUrl);
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });

  it('AUD-26c: GovernedBrain rejection with failed forward stays parked, then reconcile cancels it', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 2,
      approvalForwardRetryDelayMs: 0,
    });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'rt-gov-26c',
      remoteTaskCoordinator: coordinator,
    });
    await brain.start();

    const { jobId, requestId } = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
    });
    await brain.enqueueEvent({
      id: 'mcp_evt_26c',
      source: 'mcp_host',
      idempotencyKey: 'mcp_event:neeko-pc:evt_26c',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: evt({
        kind: 'need_approval',
        eventId: 'evt_26c',
        jobId,
        requestId,
        actionType: 'git.push',
        target: 'main',
        summary: '等待拒绝转发重试',
        riskLevel: 'high',
      }),
    });
    await brain.flush();
    const pending = brainStore.listPendingApprovals();
    expect(pending).toHaveLength(1);

    host.approveFailuresRemaining = 2;
    await brain.enqueueEvent({
      id: 'evt_ad_26c',
      source: 'approval_decision',
      idempotencyKey: 'ad:26c',
      timestamp: clock.nowIso(),
      trustLevel: 'trusted',
      payload: { approvalId: pending[0]!.id, decision: 'rejected' },
    });
    await brain.flush();

    expect(host.approveCalls).toHaveLength(2);
    expect(brainStore.getApproval(pending[0]!.id)?.status).toBe('rejected');
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');

    host.approveFailuresRemaining = 0;
    await coordinator.reconcileActiveTasks();
    expect(host.approveCalls).toHaveLength(3);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');

    await brain.stop();
    brainStore.close();
  });

  it('R3-REM-05: GovernedBrain full chain delivers approval_forward_retries_exhausted once for in-call accepted:false', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const projectionBus = new UnifiedProjectionBus();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      projectionBus,
      defaultTtlMs: 600_000,
      approvalForwardMaxAttempts: 2,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 4,
      approvalForwardBackoffBaseMs: 10_000,
      stalePollAfterMs: 600_000,
    });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'rt-gov-r3-rem-01',
      remoteTaskCoordinator: coordinator,
      projectionBus,
    });
    await brain.start();
    try {
      const deltas: BrainDeltaEvent[] = [];
      brain.onDelta((evts) => {
        deltas.push(...evts);
      });
      const submitted = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      const jobId = submitted.jobId;
      await brain.enqueueEvent({
        id: 'mcp_evt_r3_rem_01_need',
        source: 'mcp_host',
        idempotencyKey: 'mcp_event:neeko-pc:r3_rem_01_need',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: evt({
          kind: 'need_approval',
          eventId: 'evt_r3_rem_01_need',
          jobId,
          requestId: submitted.requestId,
          actionType: 'git.push',
          target: 'main',
          summary: '等待拒绝转发（accepted:false）',
          riskLevel: 'high',
        }),
      });
      await brain.flush();
      const pending = brainStore.listPendingApprovals();
      expect(pending).toHaveLength(1);

      host.approveNotAcceptedRemaining = 1;
      await brain.enqueueEvent({
        id: 'evt_ad_r3_rem_01',
        source: 'approval_decision',
        idempotencyKey: 'ad:r3-rem-01',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: pending[0]!.id, decision: 'rejected' },
      });
      await brain.flush();

      // In-call accepted:false: approval rejected, task parked, exhausted persisted.
      expect(host.approveCalls).toHaveLength(1);
      expect(brainStore.getApproval(pending[0]!.id)?.status).toBe('rejected');
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');
      expect(readLedger(brainStore)?.forwards[pending[0]!.id]).toMatchObject({
        state: 'exhausted',
      });
      expect(
        readLedger(brainStore)?.alerts[`approval_forward_exhausted:${pending[0]!.id}`],
      ).toMatchObject({ state: 'pending_delivery', attempts: 0 });
      const decisionEpisode = brainStore
        .listEpisodesAfterSeq(0)
        .find(
          (ep) =>
            ep.source === 'approval_decision' &&
            ep.content.includes('approval_forward_not_accepted: status=completed'),
        );
      expect(decisionEpisode).toBeDefined();

      // Full chain: brain.reconcileRemoteTasks() surfaces the single alert once.
      deltas.length = 0;
      await brain.reconcileRemoteTasks();
      const alertOutbox = deltas.filter(
        (d) =>
          d.kind === 'outbox.message' &&
          JSON.stringify(d.message.metadata ?? {}).includes('approval_forward_retries_exhausted'),
      );
      expect(alertOutbox).toHaveLength(1);
      expect(host.approveCalls).toHaveLength(1);
      expect(
        readLedger(brainStore)?.alerts[`approval_forward_exhausted:${pending[0]!.id}`],
      ).toMatchObject({ state: 'handed_off', ackBoundary: 'outbox_persisted' });

      // Subsequent GovernedBrain reconcile must not repeat the alert or RPC.
      deltas.length = 0;
      await brain.reconcileRemoteTasks();
      expect(
        deltas.filter(
          (d) =>
            d.kind === 'outbox.message' &&
            JSON.stringify(d.message.metadata ?? {}).includes('approval_forward_retries_exhausted'),
        ),
      ).toHaveLength(0);
      expect(host.approveCalls).toHaveLength(1);
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });

  it('R3-REM-05: GovernedBrain reconcile converges a delayed rejection and projects session.cancelled once', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    brainStore.init();
    const projectionBus = new UnifiedProjectionBus();
    const projected: ProjectionEvent[] = [];
    projectionBus.subscribe((e) => projected.push(e));
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      projectionBus,
      approvalForwardMaxAttempts: 2,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 4,
      approvalForwardBackoffBaseMs: 10_000,
      stalePollAfterMs: 600_000,
    });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'rt-gov-r3-rem-05',
      remoteTaskCoordinator: coordinator,
      projectionBus,
    });
    await brain.start();
    try {
      const submitted = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      const jobId = submitted.jobId;
      await brain.enqueueEvent({
        id: 'mcp_evt_r3_rem_05_need',
        source: 'mcp_host',
        idempotencyKey: 'mcp_event:neeko-pc:r3_rem_05_need',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: evt({
          kind: 'need_approval',
          eventId: 'evt_r3_rem_05_need',
          jobId,
          requestId: submitted.requestId,
          actionType: 'git.push',
          target: 'main',
          summary: '等待拒绝转发（transport failure）',
          riskLevel: 'high',
        }),
      });
      await brain.flush();
      const pending = brainStore.listPendingApprovals();
      expect(pending).toHaveLength(1);

      host.approveFailuresRemaining = 2;
      await brain.enqueueEvent({
        id: 'evt_ad_r3_rem_05',
        source: 'approval_decision',
        idempotencyKey: 'ad:r3-rem-05',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: pending[0]!.id, decision: 'rejected' },
      });
      await brain.flush();

      expect(host.approveCalls).toHaveLength(2);
      expect(brainStore.getApproval(pending[0]!.id)?.status).toBe('rejected');
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');
      expect(projected.filter((e) => e.kind === 'session.cancelled')).toHaveLength(0);

      host.approveFailuresRemaining = 0;
      clock.advanceMs(1);
      await brain.reconcileRemoteTasks();
      expect(host.approveCalls).toHaveLength(3);
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
      expect(brainStore.getAgentSessionByJobId(jobId)?.status).toBe('cancelled');
      expect(
        projected.filter((e) => e.kind === 'session.cancelled' && e.status === 'cancelled'),
      ).toHaveLength(1);
      expect(readLedger(brainStore)?.forwards[pending[0]!.id]?.state).toBe('resolved');

      // Idempotent follow-up could not re-send or duplicate the projection.
      await brain.reconcileRemoteTasks();
      expect(host.approveCalls).toHaveLength(3);
      expect(
        projected.filter((e) => e.kind === 'session.cancelled' && e.status === 'cancelled'),
      ).toHaveLength(1);
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });

  it('D3 migration: legacy alerted:true -> legacy_unverified (no resend), alerted:false -> pending_delivery once, provenance kept', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-migrate.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const a = await parkRejectedApproval(coordinator, brainStore, clock, 'legacy alerted true');
    const b = await parkRejectedApproval(coordinator, brainStore, clock, 'legacy alerted false');
    brainStore.setSystemState('remote_approval_forward_state', {
      [a.approvalId]: {
        approvalId: a.approvalId,
        jobId: a.jobId,
        attempts: 4,
        nextRetryAtMs: 0,
        lastError: 'old_alerted',
        exhausted: true,
        alerted: true,
        updatedAt: '2026-11-27T00:00:00.000Z',
      },
      [b.approvalId]: {
        approvalId: b.approvalId,
        jobId: b.jobId,
        attempts: 4,
        nextRetryAtMs: 0,
        lastError: 'old_not_alerted',
        exhausted: true,
        alerted: false,
        updatedAt: '2026-11-27T00:00:00.000Z',
      },
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    await coordinator.reconcileActiveTasks();
    expect(host.approveCalls).toHaveLength(0);
    expect(delivery.alerts.map((x) => x.eventId)).toEqual([
      `approval_forward_exhausted:${b.approvalId}`,
    ]);
    const ledger = readLedger(brainStore)!;
    expect(ledger.alerts[`approval_forward_exhausted:${a.approvalId}`]?.state).toBe(
      'legacy_unverified',
    );
    expect(ledger.alerts[`approval_forward_exhausted:${b.approvalId}`]).toMatchObject({
      state: 'handed_off',
      ackBoundary: 'outbox_persisted',
    });
    expect(ledger.migration?.entries[a.approvalId]).toEqual({
      alerted: true,
      exhausted: true,
      attempts: 4,
    });
    // Repeat reconcile + restart stay idempotent, never resend legacy history.
    await coordinator.reconcileActiveTasks();
    const restarted = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    delivery.attach(restarted);
    await restarted.reconcileActiveTasks();
    expect(delivery.alerts).toHaveLength(1);
    expect(readLedger(brainStore)?.migration?.entries[b.approvalId]).toEqual({
      alerted: false,
      exhausted: true,
      attempts: 4,
    });
    brainStore.close();
  });

  it('R3-REM-01: delivery failure retries then hands off; dispatching crash recovers without duplicate ACK', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-retry.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const { approvalId } = await parkRejectedApproval(coordinator, brainStore, clock, 'delivery retry');
    host.approveNotAcceptedRemaining = 1;
    await coordinator.forwardApprovalDecision(brainStore.getApproval(approvalId)!, 'rejected');
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    delivery.failNext.count = 1;
    await coordinator.reconcileActiveTasks();
    expect(readLedger(brainStore)!.alerts[`approval_forward_exhausted:${approvalId}`]).toMatchObject({
      state: 'pending_delivery',
      attempts: 1,
    });
    await coordinator.reconcileActiveTasks();
    expect(readLedger(brainStore)!.alerts[`approval_forward_exhausted:${approvalId}`]).toMatchObject({
      state: 'handed_off',
      ackBoundary: 'outbox_persisted',
    });
    expect(delivery.alerts).toHaveLength(1);

    // Simulate crash after persisting dispatching before ACK was recorded.
    const ledger = readLedger(brainStore)!;
    const eventId = `approval_forward_exhausted:${approvalId}`;
    const existingAlert = ledger.alerts[eventId]!;
    const { ackBoundary: _ackBoundary, ...withoutAck } = existingAlert;
    ledger.alerts[eventId] = { ...withoutAck, state: 'dispatching' };
    brainStore.setSystemState('remote_approval_forward_state_v2', ledger);
    const restarted = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    delivery.attach(restarted);
    await restarted.reconcileActiveTasks();
    // Re-offers the exact same eventId; outbox dedup makes this idempotent.
    expect(delivery.alerts).toHaveLength(2);
    expect(delivery.alerts[1]!.eventId).toBe(eventId);
    expect(readLedger(brainStore)!.alerts[eventId]?.state).toBe('handed_off');
    brainStore.close();
  });

  it('R3-REM-01: alert recovery runs with zero active tasks and no MCP host', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-nohost.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const seeded = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const { jobId, approvalId } = await parkRejectedApproval(seeded, brainStore, clock, 'zero active no host');
    host.approveNotAcceptedRemaining = 1;
    await seeded.forwardApprovalDecision(brainStore.getApproval(approvalId)!, 'rejected');
    // waiting_approval -> failed is terminal locally, so active list is empty.
    brainStore.transitionRemoteTaskStatus(jobId, 'failed');
    expect(brainStore.listActiveRemoteTasks()).toHaveLength(0);

    const hostless = new RemoteTaskCoordinator({ brainStore, clock });
    const delivery = captureAlertDelivery();
    delivery.attach(hostless);
    await hostless.reconcileActiveTasks();
    expect(delivery.alerts).toHaveLength(1);
    expect(readLedger(brainStore)!.alerts[`approval_forward_exhausted:${approvalId}`]?.state).toBe(
      'handed_off',
    );
    expect(hostless.hasPendingApprovalForwardWork()).toBe(false);
    brainStore.close();
  });

  it('D2 reconciliation: duplicate rejection ack accepted:false + cancelled cancels locally without false exhausted alert', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-cancelled.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const { jobId, approvalId } = await parkRejectedApproval(coordinator, brainStore, clock, 'dup cancel');
    host.approveNotAcceptedStatus = 'cancelled';
    host.approveNotAcceptedRemaining = 1;
    const res = await coordinator.forwardApprovalDecision(brainStore.getApproval(approvalId)!, 'rejected');
    expect(res.forwarded).toBe(true);
    expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
    expect(readLedger(brainStore)?.forwards[approvalId]?.state).not.toBe('exhausted');
    expect(readLedger(brainStore)?.alerts[`approval_forward_exhausted:${approvalId}`]).toBeUndefined();
    await coordinator.reconcileActiveTasks();
    expect(delivery.alerts).toHaveLength(0);
    expect(host.approveCalls).toHaveLength(1);
    brainStore.close();
  });

  it('F-R3F-06: cancelled ack persists task cancellation first; restart cleans stale forward without RPC', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-cancel-order.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const options: Partial<ConstructorParameters<typeof RemoteTaskCoordinator>[0]> = {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    };
    const coordinator = makeCoordinator(brainStore, host, clock, options);
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const { jobId, approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'cancelled cleanup failure',
    );
    const rejected = brainStore.getApproval(approvalId)!;
    host.approveFailuresRemaining = 1;
    const failed = await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(failed.forwarded).toBe(false);
    expect(readLedger(brainStore)?.forwards[approvalId]?.state).toBe('pending');

    const originalSet = brainStore.setSystemState.bind(brainStore);
    let failLedgerWrite = true;
    const setSpy = vi.spyOn(brainStore, 'setSystemState').mockImplementation((key, value) => {
      if (failLedgerWrite && key === 'remote_approval_forward_state_v2') {
        throw new Error('SQLITE_FULL');
      }
      return originalSet(key, value);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      host.approveNotAcceptedStatus = 'cancelled';
      host.approveNotAcceptedRemaining = 1;
      const res = await coordinator.forwardApprovalDecision(rejected, 'rejected');
      expect(res.forwarded).toBe(true);
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
      expect(res.ledgerMutationFailure).toMatchObject({ status: 'storage_error' });
      expect(res.taskTransitioned).toBe(true);
      expect(readLedger(brainStore)?.forwards[approvalId]?.state).toBe('pending');
      expect(readLedger(brainStore)?.alerts[`approval_forward_exhausted:${approvalId}`]).toBeUndefined();
      expect(coordinator.hasPendingApprovalForwardWork()).toBe(true);
      expect(host.approveCalls).toHaveLength(2);
      expect(delivery.alerts).toHaveLength(0);

      failLedgerWrite = false;
      setSpy.mockRestore();
      const restarted = makeCoordinator(brainStore, host, clock, options);
      delivery.attach(restarted);
      const rpcBefore = host.approveCalls.length;
      await restarted.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(rpcBefore);
      expect(readLedger(brainStore)?.forwards[approvalId]?.state).toBe('resolved');
      expect(readLedger(brainStore)?.terminals[approvalId]?.outcome).toBe('resolved');
      expect(readLedger(brainStore)?.alerts[`approval_forward_exhausted:${approvalId}`]).toBeUndefined();
      expect(restarted.hasPendingApprovalForwardWork()).toBe(false);

      await restarted.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(rpcBefore);
      expect(delivery.alerts).toHaveLength(0);
    } finally {
      setSpy.mockRestore();
      warn.mockRestore();
      brainStore.close();
    }
  });

  it('F-R3F-06: cancel transition failure keeps forward retryable and retry converges without false exhausted/alert', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-cancel-first-fail.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const { jobId, approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'cancelled transition fails',
    );
    const rejected = brainStore.getApproval(approvalId)!;
    host.approveFailuresRemaining = 1;
    await coordinator.forwardApprovalDecision(rejected, 'rejected');
    expect(readLedger(brainStore)?.forwards[approvalId]?.state).toBe('pending');

    const transitionSpy = vi
      .spyOn(brainStore, 'transitionRemoteTaskStatus')
      .mockImplementationOnce(() => {
        throw new Error('SQLITE_BUSY');
      });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      host.approveNotAcceptedStatus = 'cancelled';
      host.approveNotAcceptedRemaining = 1;
      const res = await coordinator.forwardApprovalDecision(rejected, 'rejected');
      expect(res.forwarded).toBe(false);
      expect(Object.prototype.hasOwnProperty.call(res, 'exhausted')).toBe(false);
      expect(res.error).toContain('approval_forward_cancel_transition_failed');
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');
      expect(readLedger(brainStore)?.forwards[approvalId]?.state).toBe('pending');
      expect(readLedger(brainStore)?.alerts[`approval_forward_exhausted:${approvalId}`]).toBeUndefined();
      expect(delivery.alerts).toHaveLength(0);
      transitionSpy.mockRestore();

      // The same duplicate rejected ack is retried idempotently by reconcile.
      clock.advanceMs(1);
      host.approveNotAcceptedRemaining = 1;
      const rec = await coordinator.reconcileActiveTasks();
      expect(rec.reconciled).toBe(1);
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
      expect(readLedger(brainStore)?.forwards[approvalId]?.state).toBe('resolved');
      expect(readLedger(brainStore)?.terminals[approvalId]?.outcome).toBe('resolved');
      expect(readLedger(brainStore)?.alerts[`approval_forward_exhausted:${approvalId}`]).toBeUndefined();
      expect(delivery.alerts).toHaveLength(0);
      expect(host.approveCalls).toHaveLength(3);
      expect(coordinator.hasPendingApprovalForwardWork()).toBe(false);

      // A repeated cancelled ack after convergence must not trigger another RPC.
      host.approveNotAcceptedRemaining = 1;
      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(3);
      expect(delivery.alerts).toHaveLength(0);
    } finally {
      transitionSpy.mockRestore();
      warn.mockRestore();
      brainStore.close();
    }
  });

  it('F-R3F-01: lease loss reports rejected_by_lease and never fabricates pending/exhausted state', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-lease.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    coordinator.setLeaseCheck(() => false);
    const { approvalId } = await parkRejectedApproval(coordinator, brainStore, clock, 'lease lost');
    host.approveFailuresRemaining = 1;
    const res = await coordinator.forwardApprovalDecision(brainStore.getApproval(approvalId)!, 'rejected');
    expect(res.forwarded).toBe(false);
    expect(res.ledgerMutationFailure).toMatchObject({ status: 'rejected_by_lease' });
    expect(Object.prototype.hasOwnProperty.call(res, 'exhausted')).toBe(false);
    expect(res.error).toContain('ledger_mutation_failed: rejected_by_lease');
    expect(readLedger(brainStore)).toBeNull();

    const rpcCalls = host.approveCalls.length;
    await coordinator.reconcileActiveTasks();
    expect(host.approveCalls).toHaveLength(rpcCalls);
    expect(delivery.alerts).toHaveLength(0);
    expect(readLedger(brainStore)).toBeNull();
    brainStore.close();
  });

  it('F-R3F-01: forceExhausted + corrupt ledger fails closed without fake exhausted, alert, or overwrite', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-mutation-corrupt.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const { jobId, approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'force exhausted corrupt ledger',
    );
    const corrupt = {
      version: 1,
      forwards: {
        [approvalId]: {
          approvalId,
          jobId,
          attempts: 1,
          nextRetryAtMs: 0,
          lastError: 'x',
          state: 'pending',
          updatedAt: clock.nowIso(),
        },
      },
      alerts: {},
      terminals: {},
    };
    brainStore.setSystemState('remote_approval_forward_state_v2', corrupt);
    const snapshot = structuredClone(corrupt);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      host.approveNotAcceptedRemaining = 1;
      const res = await coordinator.forwardApprovalDecision(brainStore.getApproval(approvalId)!, 'rejected');
      expect(res.forwarded).toBe(false);
      expect(res.ledgerMutationFailure).toMatchObject({ status: 'corrupt_ledger' });
      expect(Object.prototype.hasOwnProperty.call(res, 'exhausted')).toBe(false);
      expect(res.error).toContain('ledger_mutation_failed: corrupt_ledger');
      expect(readLedger(brainStore)).toEqual(snapshot);

      const rpcCalls = host.approveCalls.length;
      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(rpcCalls);
      expect(delivery.alerts).toHaveLength(0);
      expect(readLedger(brainStore)).toEqual(snapshot);
    } finally {
      warn.mockRestore();
      brainStore.close();
    }
  });

  it('F-R3F-01: SQLite write failure returns storage_error, stops dependent delivery, and recovers after writes resume', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'r3-mutation-storage.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const { approvalId } = await parkRejectedApproval(
      coordinator,
      brainStore,
      clock,
      'storage write failure',
    );
    const rejected = brainStore.getApproval(approvalId)!;
    const originalSet = brainStore.setSystemState.bind(brainStore);
    let failWrites = true;
    const setSpy = vi.spyOn(brainStore, 'setSystemState').mockImplementation((key, value) => {
      if (failWrites && key === 'remote_approval_forward_state_v2') {
        throw new Error('SQLITE_FULL');
      }
      return originalSet(key, value);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      host.approveFailuresRemaining = 1;
      const failed = await coordinator.forwardApprovalDecision(rejected, 'rejected');
      expect(failed.forwarded).toBe(false);
      expect(failed.ledgerMutationFailure).toMatchObject({ status: 'storage_error' });
      expect(Object.prototype.hasOwnProperty.call(failed, 'exhausted')).toBe(false);
      expect(failed.error).toContain('ledger_mutation_failed: storage_error');
      expect(readLedger(brainStore)).toBeNull();

      const rpcCalls = host.approveCalls.length;
      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(rpcCalls);
      expect(readLedger(brainStore)).toBeNull();

      failWrites = false;
      host.approveFailuresRemaining = 0;
      host.approveNotAcceptedRemaining = 1;
      const seeded = await coordinator.forwardApprovalDecision(rejected, 'rejected');
      expect(seeded.exhausted).toBe(true);
      const eventId = `approval_forward_exhausted:${approvalId}`;
      expect(readLedger(brainStore)?.alerts[eventId]?.state).toBe('pending_delivery');

      const delivery = captureAlertDelivery();
      delivery.attach(coordinator);
      failWrites = true;
      await coordinator.reconcileActiveTasks();
      expect(delivery.alerts).toHaveLength(0);
      expect(readLedger(brainStore)?.alerts[eventId]?.state).toBe('pending_delivery');

      failWrites = false;
      await coordinator.reconcileActiveTasks();
      expect(delivery.alerts).toHaveLength(1);
      expect(readLedger(brainStore)?.alerts[eventId]).toMatchObject({
        state: 'handed_off',
        ackBoundary: 'outbox_persisted',
      });
    } finally {
      setSpy.mockRestore();
      warn.mockRestore();
    }
    brainStore.close();
  });

  it('F-R3F-02: delivery_failed is terminal manual state; logs once, skips scheduler, explicit retry re-arms budget', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'r3-delivery-failed.sqlite'),
      clock,
    });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { approvalId, jobId } = await parkRejectedApproval(
        coordinator,
        brainStore,
        clock,
        'delivery failed terminal',
      );
      host.approveNotAcceptedRemaining = 1;
      const seeded = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(approvalId)!,
        'rejected',
      );
      expect(seeded.exhausted).toBe(true);
      const eventId = `approval_forward_exhausted:${approvalId}`;
      delivery.failNext.count = 3;

      await coordinator.reconcileActiveTasks();
      expect(readLedger(brainStore)?.alerts[eventId]).toMatchObject({
        state: 'pending_delivery',
        attempts: 1,
      });
      await coordinator.reconcileActiveTasks();
      expect(readLedger(brainStore)?.alerts[eventId]).toMatchObject({
        state: 'pending_delivery',
        attempts: 2,
      });
      expect(
        errorSpy.mock.calls.some((args) => args.map(String).join(' ').includes('entered delivery_failed')),
      ).toBe(false);

      await coordinator.reconcileActiveTasks();
      expect(readLedger(brainStore)?.alerts[eventId]).toMatchObject({
        state: 'delivery_failed',
        attempts: 3,
      });
      expect(readLedger(brainStore)?.alerts[eventId]?.lastError).toContain(
        'simulated outbox persistence failure',
      );
      expect(coordinator.hasPendingApprovalForwardWork()).toBe(false);
      expect(delivery.alerts).toHaveLength(0);
      const failureLogs = errorSpy.mock.calls
        .map((args) => args.map(String).join(' '))
        .filter((m) => m.includes('entered delivery_failed'));
      expect(failureLogs).toHaveLength(1);
      const failureLog = failureLogs[0]!;
      for (const part of [
        eventId,
        jobId,
        approvalId,
        'attempts=3',
        'simulated outbox persistence failure',
        'retryApprovalForwardAlert',
      ]) {
        expect(failureLog).toContain(part);
      }

      await coordinator.reconcileActiveTasks();
      expect(delivery.alerts).toHaveLength(0);
      expect(
        errorSpy.mock.calls
          .map((args) => args.map(String).join(' '))
          .filter((m) => m.includes('entered delivery_failed')),
      ).toHaveLength(1);

      const restarted = makeCoordinator(brainStore, host, clock, {
        approvalForwardMaxAttempts: 1,
        approvalForwardRetryDelayMs: 0,
        stalePollAfterMs: 600_000,
      });
      const restartedDelivery = captureAlertDelivery();
      restartedDelivery.attach(restarted);
      await restarted.reconcileActiveTasks();
      expect(restartedDelivery.alerts).toHaveLength(0);
      expect(restarted.hasPendingApprovalForwardWork()).toBe(false);
      expect(readLedger(brainStore)?.alerts[eventId]?.state).toBe('delivery_failed');

      const retried = restarted.retryApprovalForwardAlert(approvalId);
      expect(retried.status).toBe('rearmed');
      expect(readLedger(brainStore)?.alerts[eventId]).toMatchObject({
        state: 'pending_delivery',
        attempts: 0,
        lastError: '',
        manualRetryCount: 1,
      });
      expect(readLedger(brainStore)?.terminals[approvalId]?.alertLastError).toContain(
        'simulated outbox persistence failure',
      );
      expect(restarted.hasPendingApprovalForwardWork()).toBe(true);
      await restarted.reconcileActiveTasks();
      expect(restartedDelivery.alerts).toHaveLength(1);
      expect(restartedDelivery.alerts[0]?.eventId).toBe(eventId);
      expect(readLedger(brainStore)?.alerts[eventId]).toMatchObject({
        state: 'handed_off',
        lastError: '',
        ackBoundary: 'outbox_persisted',
        manualRetryCount: 1,
      });
      expect(readLedger(brainStore)?.terminals[approvalId]).toMatchObject({
        alertState: 'handed_off',
        manualRetryCount: 1,
      });
      expect(readLedger(brainStore)?.terminals[approvalId]?.alertLastError).toContain(
        'simulated outbox persistence failure',
      );
      expect(restarted.hasPendingApprovalForwardWork()).toBe(false);

      const setSpy = vi.spyOn(brainStore, 'setSystemState');
      const again = restarted.retryApprovalForwardAlert(approvalId);
      expect(again.status).toBe('not_retryable');
      expect(setSpy).not.toHaveBeenCalled();
      setSpy.mockRestore();
      expect(readLedger(brainStore)?.alerts[eventId]?.state).toBe('handed_off');
      await restarted.reconcileActiveTasks();
      expect(restartedDelivery.alerts).toHaveLength(1);
    } finally {
      errorSpy.mockRestore();
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('F-R3F-07: hasPendingApprovalForwardWork is read-only for legacy work; reconcile performs migration', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'r3-pending-readonly.sqlite'),
      clock,
    });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    try {
      const { approvalId, jobId } = await parkRejectedApproval(
        coordinator,
        brainStore,
        clock,
        'legacy pending readonly',
      );
      brainStore.setSystemState('remote_approval_forward_state', {
        [approvalId]: {
          approvalId,
          jobId,
          attempts: 0,
          nextRetryAtMs: 0,
          lastError: 'legacy_pending',
          exhausted: false,
          alerted: false,
          updatedAt: clock.nowIso(),
        },
      });
      const setSpy = vi.spyOn(brainStore, 'setSystemState');
      let leaseCalls = 0;
      coordinator.setLeaseCheck(() => {
        leaseCalls += 1;
        throw new Error('leaseCheck must not run from read-only predicate');
      });
      expect(coordinator.hasPendingApprovalForwardWork()).toBe(true);
      expect(leaseCalls).toBe(0);
      expect(setSpy).not.toHaveBeenCalled();
      expect(readLedger(brainStore)).toBeNull();

      coordinator.setLeaseCheck(() => {
        leaseCalls += 1;
        return true;
      });
      await coordinator.reconcileActiveTasks();
      expect(leaseCalls).toBeGreaterThan(0);
      expect(
        setSpy.mock.calls.some(([key]) => key === 'remote_approval_forward_state_v2'),
      ).toBe(true);
      expect(readLedger(brainStore)?.migration?.entries[approvalId]).toEqual({
        alerted: false,
        exhausted: false,
        attempts: 0,
      });
      setSpy.mockRestore();
    } finally {
      brainStore.close();
    }
  });

  it('F-R3F-08: corrupt v2 ledger fails closed for invalid JSON and invalid shapes without overwrite, RPC, or alerts', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'r3-corrupt-v2.sqlite');
    const brainStore = new SqliteBrainStore({ dbPath, clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { approvalId, jobId } = await parkRejectedApproval(
        coordinator,
        brainStore,
        clock,
        'corrupt v2 shapes',
      );
      const corruptRaw = '{"version":2,"forwards":';
      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {},
        alerts: {},
        terminals: {},
      });
      const rawDb = new DatabaseSync(dbPath);
      rawDb
        .prepare('UPDATE system_state SET value_json = ? WHERE key = ?')
        .run(corruptRaw, 'remote_approval_forward_state_v2');
      rawDb.close();

      const forwardRes = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(approvalId)!,
        'rejected',
      );
      expect(forwardRes.ledgerMutationFailure).toMatchObject({ status: 'corrupt_ledger' });
      expect(Object.prototype.hasOwnProperty.call(forwardRes, 'exhausted')).toBe(false);
      const rpcAfterForward = host.approveCalls.length;
      await coordinator.reconcileActiveTasks();
      expect(host.approveCalls).toHaveLength(rpcAfterForward);
      expect(delivery.alerts).toHaveLength(0);
      const checkDb = new DatabaseSync(dbPath);
      const preserved = checkDb
        .prepare('SELECT value_json FROM system_state WHERE key = ?')
        .get('remote_approval_forward_state_v2') as { value_json: string };
      checkDb.close();
      expect(preserved.value_json).toBe(corruptRaw);
      expect(
        warnSpy.mock.calls
          .map((args) => args.map(String).join(' '))
          .some((m) => m.includes('unreadable (fail-closed, not overwritten)')),
      ).toBe(true);

      const baseForward = {
        approvalId,
        jobId,
        attempts: 1,
        nextRetryAtMs: 0,
        lastError: 'x',
        state: 'retrying',
        updatedAt: clock.nowIso(),
      };
      const shapes: unknown[] = [
        { version: 3, forwards: {}, alerts: {}, terminals: {} },
        { version: 2, forwards: [], alerts: {}, terminals: {} },
        {
          version: 2,
          forwards: { [approvalId]: { ...baseForward, approvalId: 'other' } },
          alerts: {},
          terminals: {},
        },
        {
          version: 2,
          forwards: { [approvalId]: { ...baseForward, attempts: -1 } },
          alerts: {},
          terminals: {},
        },
        {
          version: 2,
          forwards: { [approvalId]: { ...baseForward, state: 'bogus' } },
          alerts: {},
          terminals: {},
        },
        {
          version: 2,
          forwards: {},
          alerts: {
            [`approval_forward_exhausted:${approvalId}`]: {
              eventId: 'wrong',
              approvalId,
              jobId,
              state: 'pending_delivery',
              attempts: 0,
              lastError: 'x',
              updatedAt: clock.nowIso(),
            },
          },
          terminals: {},
        },
        {
          version: 2,
          forwards: {},
          alerts: {},
          terminals: {
            [approvalId]: {
              approvalId,
              jobId,
              outcome: 'bogus',
              updatedAt: clock.nowIso(),
            },
          },
        },
        {
          version: 2,
          forwards: {},
          alerts: {},
          terminals: {},
          migration: {
            fromLegacyKey: 'remote_approval_forward_state',
            migratedAt: clock.nowIso(),
            entries: { [approvalId]: { alerted: false, exhausted: false, attempts: -1 } },
          },
        },
      ];
      for (const shape of shapes) {
        brainStore.setSystemState('remote_approval_forward_state_v2', shape);
        const snapshot = structuredClone(shape);
        const callsBefore = host.approveCalls.length;
        const deliveryBefore = delivery.alerts.length;
        await coordinator.reconcileActiveTasks();
        expect(host.approveCalls).toHaveLength(callsBefore);
        expect(delivery.alerts).toHaveLength(deliveryBefore);
        expect(readLedger(brainStore)).toEqual(snapshot);
        expect(coordinator.hasPendingApprovalForwardWork()).toBe(false);
      }

      const withExtras = {
        version: 2,
        forwards: {},
        alerts: {},
        terminals: {},
        futureField: { ok: true },
        migration: {
          fromLegacyKey: 'remote_approval_forward_state',
          migratedAt: clock.nowIso(),
          entries: {},
          futureMigration: 'ignored',
        },
      };
      brainStore.setSystemState('remote_approval_forward_state_v2', withExtras);
      expect(coordinator.hasPendingApprovalForwardWork()).toBe(false);
      expect(readLedger(brainStore)).toEqual(withExtras);
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('F-R3F-08: legacy migration fails closed on bad root/entry, ignores unknown fields, and retry/write-once hold', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'r3-legacy-strict.sqlite'),
      clock,
    });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { approvalId, jobId } = await parkRejectedApproval(
        coordinator,
        brainStore,
        clock,
        'legacy strict',
      );
      const rpcCalls = host.approveCalls.length;

      for (const badRoot of [['not', 'object'], 'scalar'] as unknown[]) {
        brainStore.setSystemState('remote_approval_forward_state', badRoot);
        await coordinator.reconcileActiveTasks();
        expect(readLedger(brainStore)).toBeNull();
        expect(host.approveCalls).toHaveLength(rpcCalls);
        expect(delivery.alerts).toHaveLength(0);
        expect(brainStore.getSystemState('remote_approval_forward_state')).toEqual(badRoot);
      }

      brainStore.setSystemState('remote_approval_forward_state', {
        [approvalId]: {
          approvalId,
          jobId,
          attempts: -1,
          nextRetryAtMs: 0,
          lastError: 'bad_attempts',
          exhausted: false,
          alerted: false,
          updatedAt: clock.nowIso(),
        },
      });
      await coordinator.reconcileActiveTasks();
      expect(readLedger(brainStore)).toBeNull();
      expect(host.approveCalls).toHaveLength(rpcCalls);
      expect(delivery.alerts).toHaveLength(0);

      brainStore.setSystemState('remote_approval_forward_state', {
        [approvalId]: {
          approvalId,
          jobId,
          attempts: 4,
          nextRetryAtMs: 0,
          lastError: 'legacy_alerted',
          exhausted: true,
          alerted: true,
          updatedAt: '2026-11-27T00:00:00.000Z',
          legacyExtra: 'ignored',
        },
      });
      await coordinator.reconcileActiveTasks();
      const migrated = readLedger(brainStore)!;
      expect(migrated.forwards[approvalId]?.state).toBe('exhausted');
      expect(migrated.alerts[`approval_forward_exhausted:${approvalId}`]?.state).toBe(
        'legacy_unverified',
      );
      expect(migrated.migration?.entries[approvalId]).toEqual({
        alerted: true,
        exhausted: true,
        attempts: 4,
      });

      brainStore.deleteSystemState('remote_approval_forward_state_v2');
      const originalSet = brainStore.setSystemState.bind(brainStore);
      let failMigration = true;
      let v2Writes = 0;
      const setSpy = vi.spyOn(brainStore, 'setSystemState').mockImplementation((key, value) => {
        if (key === 'remote_approval_forward_state_v2') {
          v2Writes += 1;
          if (failMigration) throw new Error('SQLITE_FULL');
        }
        return originalSet(key, value);
      });
      await coordinator.reconcileActiveTasks();
      expect(readLedger(brainStore)).toBeNull();
      expect(brainStore.getSystemState('remote_approval_forward_state')).toBeTruthy();
      expect(v2Writes).toBeGreaterThanOrEqual(1);
      expect(
        warnSpy.mock.calls
          .map((args) => args.map(String).join(' '))
          .some((m) => m.includes('migration write failed')),
      ).toBe(true);
      const writesBeforeRetry = v2Writes;
      failMigration = false;
      await coordinator.reconcileActiveTasks();
      expect(readLedger(brainStore)).not.toBeNull();
      expect(v2Writes).toBe(writesBeforeRetry + 1);
      setSpy.mockRestore();

      const store2 = new SqliteBrainStore({
        dbPath: path.join(tmpDir, 'r3-legacy-concurrent.sqlite'),
        clock,
      });
      store2.init();       acquireTestLease(store2);
      const host2 = new MockHostPlugin();
      const coordinator2 = makeCoordinator(store2, host2, clock, {
        approvalForwardMaxAttempts: 1,
        approvalForwardRetryDelayMs: 0,
        stalePollAfterMs: 600_000,
      });
      const second = await parkRejectedApproval(coordinator2, store2, clock, 'legacy concurrent');
      store2.setSystemState('remote_approval_forward_state', {
        [second.approvalId]: {
          approvalId: second.approvalId,
          jobId: second.jobId,
          attempts: 2,
          nextRetryAtMs: 0,
          lastError: 'legacy',
          exhausted: true,
          alerted: true,
          updatedAt: clock.nowIso(),
        },
      });
      let concurrentWrites = 0;
      const originalSet2 = store2.setSystemState.bind(store2);
      const setSpy2 = vi.spyOn(store2, 'setSystemState').mockImplementation((key, value) => {
        if (key === 'remote_approval_forward_state_v2') concurrentWrites += 1;
        return originalSet2(key, value);
      });
      await Promise.all([coordinator2.reconcileActiveTasks(), coordinator2.reconcileActiveTasks()]);
      expect(concurrentWrites).toBe(1);
      expect(readLedger(store2)?.forwards[second.approvalId]?.state).toBe('exhausted');
      setSpy2.mockRestore();
      store2.close();
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('without a coordinator, mcp_host events are dropped silently (zero regression)', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    const brain = new GovernedBrain({ brainStore, memoryStore, clock, workerId: 'rt-gov-2' });
    await brain.start();

    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((evts) => {
      deltas.push(...evts);
    });

    await brain.enqueueEvent({
      id: 'mcp_evt_x',
      source: 'mcp_host',
      idempotencyKey: 'mcp_event:h:x',
      timestamp: clock.nowIso(),
      trustLevel: 'untrusted',
      payload: evt({ kind: 'progress', jobId: 'job_none', summary: 'ignored' }),
    });
    await brain.flush();

    expect(brainStore.getEventStatus('mcp_evt_x')).toBe('completed');
    expect(deltas.filter((d) => d.kind === 'outbox.message')).toHaveLength(0);
    expect(brainStore.listPendingApprovals()).toHaveLength(0);

    await brain.stop();
    brainStore.close();
  });
});

// -----------------------------------------------------------------------------
// On-demand reconnect: offline startup hosts are retained and probed lazily on
// the first submit; sleep mode must not add any idle timer.
// -----------------------------------------------------------------------------

interface OfflineRegistryState {
  failConnect: boolean;
  initialized: boolean;
}

function buildOfflineRegistry(
  clock: ReturnType<typeof createFixedClock>,
): { registry: HostRegistry; state: OfflineRegistryState } {
  const state: OfflineRegistryState = { failConnect: true, initialized: false };
  const plugin = {
    isInitialized: false,
    hasTool: () => state.initialized,
    initialize: async () => {
      if (state.failConnect) {
        throw new Error('fetch failed');
      }
      state.initialized = true;
      plugin.isInitialized = true;
      return [];
    },
    invokeControlTool: async (toolName: string, args: Record<string, unknown>) => {
      if (toolName === 'tasks.submit') {
        const requestId = String(args['requestId']);
        return {
          isError: false,
          text: JSON.stringify({
            jobId: `job_${requestId}`,
            requestId,
            status: 'queued',
            acceptedAt: '2026-12-22T03:00:00.000Z',
          }),
          structured: {
            jobId: `job_${requestId}`,
            requestId,
            status: 'queued',
            acceptedAt: '2026-12-22T03:00:00.000Z',
          },
        };
      }
      return { isError: true, text: `unknown control ${toolName}` };
    },
  };
  const config = RemoteHostConfigSchema.parse({
    hostId: 'worker-a',
    endpointUrl: 'https://worker-a.example.internal/mcp',
    driver: 'mcp_task_host',
    capabilities: ['coding', 'self_dev', 'research', 'browser'],
    priority: 10,
  });
  const registry = new HostRegistry({
    clock,
    hosts: [
      {
        hostId: config.hostId,
        config,
        driver: 'mcp_task_host',
        boxType: 'instabox',
        capabilities: new Set(config.capabilities),
        plugin,
      },
    ],
  });
  return { registry, state };
}

describe('RemoteTaskCoordinator on-demand reconnect', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-rtc-reconnect-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  it('probes disconnected hosts on submitTask, fires onHostsReconnected, and submits successfully', async () => {
    const clock = createFixedClock('2026-12-22T03:00:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'reconnect.sqlite'),
      clock,
    });
    brainStore.init();     acquireTestLease(brainStore);
    const { registry, state } = buildOfflineRegistry(clock);
    await registry.initializeAll();
    // Startup failed; the later on-demand reconnect probe brings the worker back.
    state.failConnect = false;

    let reconnected = false;
    const coordinator = new RemoteTaskCoordinator({
      brainStore,
      hostRegistry: registry,
      clock,
      onHostsReconnected: () => {
        reconnected = true;
      },
    });

    clock.advanceMs(15_001);
    const result = await coordinator.submitTask({
      toolName: 'coding.run_task',
      domain: 'coding',
      arguments: {},
    });

    expect(reconnected).toBe(true);
    expect(result.hostId).toBe('worker-a');
    expect(result.status).toBe('queued');
    brainStore.close();
  });

  it('reports a pinned offline host as "is offline" instead of a domain mismatch', async () => {
    const clock = createFixedClock('2026-12-22T03:10:00.000Z');
    const brainStore = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 'offline.sqlite'),
      clock,
    });
    brainStore.init();     acquireTestLease(brainStore);
    const { registry } = buildOfflineRegistry(clock);
    await registry.initializeAll();

    const coordinator = new RemoteTaskCoordinator({
      brainStore,
      hostRegistry: registry,
      clock,
    });

    clock.advanceMs(15_001);
    await expect(
      coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
        preferredHostId: 'worker-a',
        arguments: {},
      }),
    ).rejects.toThrow(/is offline/);
    brainStore.close();
  });
});

describe('BrainHttpServer hosts reconnect endpoint', () => {
  it('returns 401 without the internal token and exposes host summaries behind a valid token', async () => {
    const token = 'reconnect-http-test-token-0123456789';
    let forced: boolean | null = null;
    const server = new BrainHttpServer({
      brain: {} as unknown as GovernedBrain,
      internalToken: token,
      host: '127.0.0.1',
      port: 0,
      onReconnectHosts: async (force) => {
        forced = force;
        return [{ hostId: 'worker-a', connected: true, toolCount: 3 }];
      },
    });
    const addr = await server.start();
    try {
      const res401 = await fetch(`${addr.url}/internal/hosts/reconnect`, { method: 'POST' });
      expect(res401.status).toBe(401);

      const res = await fetch(`${addr.url}/internal/hosts/reconnect`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': token },
      });
      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toEqual({
        ok: true,
        hosts: [{ hostId: 'worker-a', connected: true, toolCount: 3 }],
      });
      expect(forced).toBe(true);
    } finally {
      await server.stop();
    }
  });
});

describe('R3 Follow-up Remediation Round 3 regression & contract suite', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-r3-round3-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  function fixedUtcIso(baseMs: number, offsetSec: number): string {
    return new Date(baseMs + offsetSec * 1_000).toISOString();
  }

  async function seedRealTerminalTasks(
    coordinator: RemoteTaskCoordinator,
    brainStore: SqliteBrainStore,
    count: number,
    baseMs: number,
    prefix: string,
  ): Promise<Record<string, Record<string, unknown>>> {
    const terminals: Record<string, Record<string, unknown>> = {};
    for (let i = 1; i <= count; i += 1) {
      const idx = String(i).padStart(3, '0');
      const submitted = await coordinator.submitTask({
        requestId: `req_${prefix}_${idx}`,
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { brief: `${prefix}_${idx}` },
      });
      brainStore.transitionRemoteTaskStatus(submitted.jobId, 'completed', {
        summary: `done ${idx}`,
      });
      const approvalId = `appr_${prefix}_${idx}`;
      terminals[approvalId] = {
        approvalId,
        jobId: submitted.jobId,
        outcome: 'resolved',
        attempts: 1,
        updatedAt: fixedUtcIso(baseMs, i + 1),
      };
    }
    return terminals;
  }

  async function seedDeliveryFailedTarget(
    coordinator: RemoteTaskCoordinator,
    brainStore: SqliteBrainStore,
    clock: ReturnType<typeof createFixedClock>,
    tag: string,
  ): Promise<{ jobId: string; approvalId: string; eventId: string }> {
    const { jobId, approvalId } = await parkRejectedApproval(coordinator, brainStore, clock, tag);
    return { jobId, approvalId, eventId: `approval_forward_exhausted:${approvalId}` };
  }

  it('TC-R3-03: single getRemoteTask failure pins only fault record, preserves active delivery_failed->pending_delivery target, and prunes 2 oldest normal rows (isolated wake)', async () => {
    const baseMs = Date.parse('2026-11-28T00:00:00.000Z');
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'tc-r3-03.sqlite');
    const brainStore = new SqliteBrainStore({ dbPath, clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const wakeSpy = vi.fn();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
      onApprovalForwardAlertRearmed: wakeSpy,
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const normalTerminals = await seedRealTerminalTasks(
        coordinator,
        brainStore,
        200,
        baseMs,
        'norm',
      );
      const faultSubmitted = await coordinator.submitTask({
        requestId: 'req_fault_001',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { brief: 'fault' },
      });
      const target = await seedDeliveryFailedTarget(coordinator, brainStore, clock, 'target_r3_03');
      const targetTs = '2026-11-28T00:04:00.000Z';

      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {
          [target.approvalId]: {
            approvalId: target.approvalId,
            jobId: target.jobId,
            attempts: 1,
            nextRetryAtMs: 0,
            lastError: 'not_accepted',
            state: 'exhausted',
            alertEventId: target.eventId,
            updatedAt: targetTs,
          },
        },
        alerts: {
          [target.eventId]: {
            eventId: target.eventId,
            approvalId: target.approvalId,
            jobId: target.jobId,
            state: 'delivery_failed',
            attempts: 3,
            lastError: 'outbox down',
            updatedAt: targetTs,
          },
        },
        terminals: {
          appr_fault: {
            approvalId: 'appr_fault',
            jobId: faultSubmitted.jobId,
            outcome: 'resolved',
            attempts: 1,
            updatedAt: fixedUtcIso(baseMs, 1),
          },
          ...normalTerminals,
          [target.approvalId]: {
            approvalId: target.approvalId,
            jobId: target.jobId,
            outcome: 'exhausted',
            attempts: 1,
            alertEventId: target.eventId,
            alertState: 'delivery_failed',
            alertAttempts: 3,
            alertLastError: 'outbox down',
            updatedAt: targetTs,
          },
        },
      });

      expect(Object.keys(readLedger(brainStore)!.terminals)).toHaveLength(202);
      const origGet = brainStore.getRemoteTask.bind(brainStore);
      const getSpy = vi.spyOn(brainStore, 'getRemoteTask').mockImplementation((jobId) => {
        if (jobId === faultSubmitted.jobId) {
          throw new Error('SQLITE_IOERR: injected read failure');
        }
        return origGet(jobId);
      });

      const res = coordinator.retryApprovalForwardAlert(target.approvalId);
      getSpy.mockRestore();

      expect(res.status).toBe('rearmed');
      expect(wakeSpy).toHaveBeenCalledTimes(1);
      const after = readLedger(brainStore)!;
      expect(Object.keys(after.alerts)).toHaveLength(1);
      expect(after.alerts[target.eventId]?.state).toBe('pending_delivery');
      expect(after.alerts[target.eventId]?.lastError).toBe('');
      expect(Object.keys(after.forwards)).toHaveLength(1);
      expect(Object.keys(after.terminals)).toHaveLength(200);
      expect(after.terminals['appr_fault']).toBeDefined();
      expect(after.terminals[target.approvalId]).toBeDefined();
      expect(after.terminals['appr_norm_001']).toBeUndefined();
      expect(after.terminals['appr_norm_002']).toBeUndefined();
      expect(after.terminals['appr_norm_003']).toBeDefined();
      expect(after.terminals['appr_norm_200']).toBeDefined();
      expect(after.terminals[target.approvalId]?.alertLastError).toBe('outbox down');
      expect(
        warnSpy.mock.calls.some((c) => c.map(String).join(' ').includes('conservatively pinned')),
      ).toBe(true);
    } finally {
      warnSpy.mockRestore();
      infoSpy.mockRestore();
      brainStore.close();
    }
  });

  it('TC-R3-04: forwardApprovalDecision resolves and persists failure when pruneLedger hits single getRemoteTask SQLITE_IOERR', async () => {
    const baseMs = Date.parse('2026-11-28T00:00:00.000Z');
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r3-04.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      approvalForwardReconcileMaxAttempts: 4,
      stalePollAfterMs: 600_000,
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const normalTerminals = await seedRealTerminalTasks(
        coordinator,
        brainStore,
        200,
        baseMs,
        'n04',
      );
      const faultSubmitted = await coordinator.submitTask({
        requestId: 'req_fault_04',
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      const target = await parkRejectedApproval(coordinator, brainStore, clock, 'target_r3_04');
      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {},
        alerts: {},
        terminals: {
          appr_fault_04: {
            approvalId: 'appr_fault_04',
            jobId: faultSubmitted.jobId,
            outcome: 'resolved',
            attempts: 1,
            updatedAt: fixedUtcIso(baseMs, 1),
          },
          ...normalTerminals,
        },
      });

      const origGet = brainStore.getRemoteTask.bind(brainStore);
      const getSpy = vi.spyOn(brainStore, 'getRemoteTask').mockImplementation((jobId) => {
        if (jobId === faultSubmitted.jobId) {
          throw new Error('SQLITE_IOERR: injected prune failure');
        }
        return origGet(jobId);
      });
      host.approveFailuresRemaining = 1;
      const res = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(target.approvalId)!,
        'rejected',
      );
      getSpy.mockRestore();

      expect(res.forwarded).toBe(false);
      expect(res.ledgerMutationFailure).toBeUndefined();
      const after = readLedger(brainStore)!;
      expect(after.forwards[target.approvalId]?.state).toBe('pending');
      expect(Object.keys(after.terminals)).toHaveLength(200);
      expect(after.terminals['appr_fault_04']).toBeDefined();
      expect(after.terminals['appr_n04_001']).toBeUndefined();
      expect(after.terminals['appr_n04_002']).toBeDefined();
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('TC-R3-05: recoverApprovalForwardAlerts isolates per-alert getRemoteTask failure and continues delivering later alerts', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r3-05.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a1 = await parkRejectedApproval(coordinator, brainStore, clock, 'alert_1');
      const a2 = await parkRejectedApproval(coordinator, brainStore, clock, 'alert_2');
      const e1 = `approval_forward_exhausted:${a1.approvalId}`;
      const e2 = `approval_forward_exhausted:${a2.approvalId}`;
      const nowIso = clock.nowIso();
      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {},
        alerts: {
          [e1]: { eventId: e1, approvalId: a1.approvalId, jobId: a1.jobId, state: 'pending_delivery', attempts: 0, lastError: 'e1', updatedAt: nowIso },
          [e2]: { eventId: e2, approvalId: a2.approvalId, jobId: a2.jobId, state: 'pending_delivery', attempts: 0, lastError: 'e2', updatedAt: nowIso },
        },
        terminals: {},
      });

      const origGet = brainStore.getRemoteTask.bind(brainStore);
      const getSpy = vi.spyOn(brainStore, 'getRemoteTask').mockImplementation((jobId) => {
        if (jobId === a1.jobId) throw new Error('SQLITE_IOERR: alert 1 task unreadable');
        return origGet(jobId);
      });
      await coordinator.reconcileActiveTasks();
      getSpy.mockRestore();

      expect(delivery.alerts.map((a) => a.eventId)).toEqual([e2]);
      const after = readLedger(brainStore)!;
      expect(after.alerts[e1]?.state).toBe('pending_delivery');
      expect(after.alerts[e2]?.state).toBe('handed_off');
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('TC-R3-06: GovernedBrain persists executionError episode when mutateLedger returns storage_error and converges later after recovery', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'tc-r3-06.sqlite');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-r3-06'), clock });
    const brainStore = new SqliteBrainStore({ dbPath, clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      defaultTtlMs: 600_000,
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'r3-tc06',
      remoteTaskCoordinator: coordinator,
    });
    await brain.start();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { jobId, requestId } = await coordinator.submitTask({
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      await brain.enqueueEvent({
        id: 'mcp_tc06',
        source: 'mcp_host',
        idempotencyKey: 'mcp:tc06',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: evt({
          kind: 'need_approval',
          eventId: 'evt_tc06',
          jobId,
          requestId,
          actionType: 'git.push',
          target: 'main',
          summary: 'tc06',
          riskLevel: 'high',
        }),
      });
      await brain.flush();
      const appr = brainStore.listPendingApprovals()[0]!;

      const origSet = brainStore.setSystemState.bind(brainStore);
      const setSpy = vi.spyOn(brainStore, 'setSystemState').mockImplementation((key, value) => {
        if (key === 'remote_approval_forward_state_v2') throw new Error('SQLITE_FULL');
        return origSet(key, value);
      });
      const rpcBefore = host.approveCalls.length;
      await brain.enqueueEvent({
        id: 'ad_tc06',
        source: 'approval_decision',
        idempotencyKey: 'ad:tc06',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: appr.id, decision: 'rejected' },
      });
      await brain.flush();
      expect(host.approveCalls).toHaveLength(rpcBefore);
      const ep = brainStore
        .listEpisodesAfterSeq(0)
        .find((e) => e.id === `ep_collab_approval_${appr.id}`);
      expect(ep).toBeDefined();
      expect(ep?.content).toContain('ledger_mutation_failed: storage_error');

      // Storage still failing after reconcile does not fake success.
      await coordinator.reconcileActiveTasks();
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('waiting_approval');

      // After recovery, reconcile converges remote task.
      setSpy.mockRestore();
      await coordinator.reconcileActiveTasks();
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('cancelled');
    } finally {
      warnSpy.mockRestore();
      await brain.stop();
    }
  });

  it('TC-R3-07, TC-R3-08, TC-R3-09, TC-R3-10, TC-R3-11, TC-R3-21: JSON null fail-closed and exact row-existence semantics across reopen', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // TC-R3-07 & TC-R3-11: v2 = 'null' + valid legacy -> corrupt, no fallback, 0 RPC, persists across reopen
      const db7 = path.join(tmpDir, 'tc-r3-07.sqlite');
      const s7 = new SqliteBrainStore({ dbPath: db7, clock });
      s7.init();       acquireTestLease(s7);
      const h7 = new MockHostPlugin();
      const c7 = makeCoordinator(s7, h7, clock, { approvalForwardMaxAttempts: 1, approvalForwardRetryDelayMs: 0 });
      const d7 = captureAlertDelivery();
      d7.attach(c7);
      const t7 = await parkRejectedApproval(c7, s7, clock, 'tc07');
      s7.setSystemState('remote_approval_forward_state', {
        appr_leg: {
          approvalId: 'appr_leg',
          jobId: t7.jobId,
          attempts: 1,
          nextRetryAtMs: 0,
          lastError: 'legacy_err',
          exhausted: false,
          alerted: false,
          updatedAt: clock.nowIso(),
        },
      });
      s7.setSystemState('remote_approval_forward_state_v2', null);
      let leaseCalls = 0;
      c7.setLeaseCheck(() => {
        leaseCalls += 1;
        return true;
      });
      const setSpy7 = vi.spyOn(s7, 'setSystemState');
      expect(c7.inspectPendingApprovalForwardWork()).toEqual({
        status: 'corrupt',
        key: 'v2',
        errorCategory: 'ledger_corrupt',
      });
      expect(c7.hasPendingApprovalForwardWork()).toBe(false);
      expect(setSpy7).not.toHaveBeenCalled();
      expect(leaseCalls).toBe(0);
      const fwd7 = await c7.forwardApprovalDecision(s7.getApproval(t7.approvalId)!, 'rejected');
      expect(fwd7.forwarded).toBe(false);
      expect(fwd7.ledgerMutationFailure?.status).toBe('corrupt_ledger');
      expect(h7.approveCalls).toHaveLength(0);
      expect(d7.alerts).toHaveLength(0);
      const raw7 = new DatabaseSync(db7);
      expect(
        (raw7.prepare('SELECT value_json FROM system_state WHERE key = ?').get('remote_approval_forward_state_v2') as { value_json: string }).value_json,
      ).toBe('null');
      raw7.close();
      s7.close();

      // Reopen (TC-R3-11)
      const s7b = new SqliteBrainStore({ dbPath: db7, clock });
      s7b.init();       acquireTestLease(s7b);
      const h7b = new MockHostPlugin();
      const c7b = makeCoordinator(s7b, h7b, clock, { approvalForwardMaxAttempts: 1, approvalForwardRetryDelayMs: 0 });
      await c7b.reconcileActiveTasks();
      const fwd7b = await c7b.forwardApprovalDecision(s7b.getApproval(t7.approvalId)!, 'rejected');
      expect(fwd7b.ledgerMutationFailure?.status).toBe('corrupt_ledger');
      expect(h7b.approveCalls).toHaveLength(0);
      const raw7b = new DatabaseSync(db7);
      expect(
        (raw7b.prepare('SELECT value_json FROM system_state WHERE key = ?').get('remote_approval_forward_state_v2') as { value_json: string }).value_json,
      ).toBe('null');
      raw7b.close();
      s7b.close();

      // TC-R3-08: v2 missing + legacy 'null' -> migration refused
      const db8 = path.join(tmpDir, 'tc-r3-08.sqlite');
      const s8 = new SqliteBrainStore({ dbPath: db8, clock });
      s8.init();       acquireTestLease(s8);
      const h8 = new MockHostPlugin();
      const c8 = makeCoordinator(s8, h8, clock);
      s8.setSystemState('remote_approval_forward_state', null);
      expect(c8.hasPendingApprovalForwardWork()).toBe(false);
      await c8.reconcileActiveTasks();
      expect(s8.hasSystemState('remote_approval_forward_state_v2')).toBe(false);
      expect(h8.approveCalls).toHaveLength(0);
      const raw8 = new DatabaseSync(db8);
      expect(
        (raw8.prepare('SELECT value_json FROM system_state WHERE key = ?').get('remote_approval_forward_state') as { value_json: string }).value_json,
      ).toBe('null');
      raw8.close();
      s8.close();

      // TC-R3-09: v2 missing + legacy invalid JSON / array '[]' -> fail-closed
      const db9 = path.join(tmpDir, 'tc-r3-09.sqlite');
      const s9 = new SqliteBrainStore({ dbPath: db9, clock });
      s9.init();       acquireTestLease(s9);
      const h9 = new MockHostPlugin();
      const c9 = makeCoordinator(s9, h9, clock);
      s9.setSystemState('remote_approval_forward_state', []);
      await c9.reconcileActiveTasks();
      expect(s9.hasSystemState('remote_approval_forward_state_v2')).toBe(false);
      const raw9 = new DatabaseSync(db9);
      raw9.prepare('UPDATE system_state SET value_json = ? WHERE key = ?').run('{broken', 'remote_approval_forward_state');
      raw9.close();
      await c9.reconcileActiveTasks();
      expect(s9.hasSystemState('remote_approval_forward_state_v2')).toBe(false);
      expect(h9.approveCalls).toHaveLength(0);
      s9.close();

      // TC-R3-10: v2 truly missing + valid legacy -> migrates cleanly
      const db10 = path.join(tmpDir, 'tc-r3-10.sqlite');
      const s10 = new SqliteBrainStore({ dbPath: db10, clock });
      s10.init();       acquireTestLease(s10);
      const h10 = new MockHostPlugin();
      const c10 = makeCoordinator(s10, h10, clock);
      const t10 = await parkRejectedApproval(c10, s10, clock, 'tc10');
      s10.setSystemState('remote_approval_forward_state', {
        [t10.approvalId]: {
          approvalId: t10.approvalId,
          jobId: t10.jobId,
          attempts: 1,
          nextRetryAtMs: 9999999999999,
          lastError: 'ok_leg',
          exhausted: false,
          alerted: false,
          updatedAt: clock.nowIso(),
        },
      });
      expect(s10.hasSystemState('remote_approval_forward_state_v2')).toBe(false);
      await c10.reconcileActiveTasks();
      expect(s10.hasSystemState('remote_approval_forward_state_v2')).toBe(true);
      expect(readLedger(s10)?.forwards[t10.approvalId]?.state).toBe('retrying');
      s10.close();
    } finally {
      warnSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('TC-R3-19 & TC-R3-20: mutator/prune runtime errors and forceExhausted storage errors return storage_error with no fake exhausted or wake', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r3-19.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const wakeSpy = vi.fn();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      onApprovalForwardAlertRearmed: wakeSpy,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const t19 = await parkRejectedApproval(coordinator, brainStore, clock, 'tc19');
      const e19 = `approval_forward_exhausted:${t19.approvalId}`;
      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {},
        alerts: {
          [e19]: { eventId: e19, approvalId: t19.approvalId, jobId: t19.jobId, state: 'delivery_failed', attempts: 3, lastError: 'down', updatedAt: clock.nowIso() },
        },
        terminals: {},
      });
      const snapshot = structuredClone(readLedger(brainStore));

      // 1) Throw directly inside mutator (recordApprovalForwardFailure calls clock.nowIso inside mutateLedger)
      const tMut = await parkRejectedApproval(coordinator, brainStore, clock, 'tc19_mut');
      const setSpyCheck = vi.spyOn(brainStore, 'setSystemState');
      const clockSpy = vi.spyOn(clock, 'nowIso').mockImplementationOnce(() => {
        throw new Error('MUTATOR_RUNTIME_ERR');
      });
      host.approveFailuresRemaining = 1;
      const rMut = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(tMut.approvalId)!,
        'rejected',
      );
      clockSpy.mockRestore();
      expect(rMut.forwarded).toBe(false);
      expect(rMut.ledgerMutationFailure?.status).toBe('storage_error');
      expect(rMut.ledgerMutationFailure?.error).toContain('MUTATOR_RUNTIME_ERR');
      expect(setSpyCheck).not.toHaveBeenCalled();
      expect(readLedger(brainStore)).toEqual(snapshot);
      setSpyCheck.mockRestore();

      // 2) Storage failure during retryApprovalForwardAlert leaves ledger intact and does not wake
      const origSet = brainStore.setSystemState.bind(brainStore);
      const setSpy = vi.spyOn(brainStore, 'setSystemState').mockImplementation((k, v) => {
        if (k === 'remote_approval_forward_state_v2') throw new Error('PRUNE_RUNTIME_ERR');
        return origSet(k, v);
      });
      const r19 = coordinator.retryApprovalForwardAlert(t19.approvalId);
      expect(r19.status).toBe('storage_error');
      expect(wakeSpy).not.toHaveBeenCalled();
      expect(readLedger(brainStore)).toEqual(snapshot);

      // TC-R3-20: forceExhausted + storage failure -> no exhausted property, 0 alerts
      const t20 = await parkRejectedApproval(coordinator, brainStore, clock, 'tc20');
      host.approveNotAcceptedRemaining = 1;
      const r20 = await coordinator.forwardApprovalDecision(
        brainStore.getApproval(t20.approvalId)!,
        'rejected',
      );
      setSpy.mockRestore();
      expect(r20.forwarded).toBe(false);
      expect(r20.ledgerMutationFailure?.status).toBe('storage_error');
      expect(Object.prototype.hasOwnProperty.call(r20, 'exhausted')).toBe(false);
      expect(delivery.alerts).toHaveLength(0);
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('TC-R3-26: when all 201 prune candidates throw SQLITE_IOERR, all 202 terminals stay pinned safely and target still rearms', async () => {
    const baseMs = Date.parse('2026-11-28T00:00:00.000Z');
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r3-26.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const wakeSpy = vi.fn();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      onApprovalForwardAlertRearmed: wakeSpy,
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const target = await parkRejectedApproval(coordinator, brainStore, clock, 'tc26_target');
      const eTarget = `approval_forward_exhausted:${target.approvalId}`;
      const terminals: Record<string, Record<string, unknown>> = {};
      for (let i = 1; i <= 201; i += 1) {
        const id = `appr_allfail_${String(i).padStart(3, '0')}`;
        terminals[id] = {
          approvalId: id,
          jobId: `job_allfail_${i}`,
          outcome: 'resolved',
          attempts: 1,
          updatedAt: fixedUtcIso(baseMs, i),
        };
      }
      terminals[target.approvalId] = {
        approvalId: target.approvalId,
        jobId: target.jobId,
        outcome: 'exhausted',
        attempts: 1,
        alertEventId: eTarget,
        alertState: 'delivery_failed',
        alertAttempts: 3,
        alertLastError: 'down',
        updatedAt: '2026-11-28T00:05:00.000Z',
      };
      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {},
        alerts: {
          [eTarget]: {
            eventId: eTarget,
            approvalId: target.approvalId,
            jobId: target.jobId,
            state: 'delivery_failed',
            attempts: 3,
            lastError: 'down',
            updatedAt: '2026-11-28T00:05:00.000Z',
          },
        },
        terminals,
      });

      const origGet = brainStore.getRemoteTask.bind(brainStore);
      const getSpy = vi.spyOn(brainStore, 'getRemoteTask').mockImplementation((jobId) => {
        if (jobId.startsWith('job_allfail_')) throw new Error('SQLITE_IOERR: all fail');
        return origGet(jobId);
      });
      const res = coordinator.retryApprovalForwardAlert(target.approvalId);
      getSpy.mockRestore();

      expect(res.status).toBe('rearmed');
      expect(wakeSpy).toHaveBeenCalledTimes(1);
      expect(Object.keys(readLedger(brainStore)!.terminals)).toHaveLength(202);
      const warns = warnSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
      expect(warns).toContain('conservatively pinned');
      expect(warns).toContain('retaining pinned entries');
    } finally {
      warnSpy.mockRestore();
      infoSpy.mockRestore();
      brainStore.close();
    }
  });

  it('TC-R3-27, TC-R3-28, TC-R3-31: missing/throwing/invalid hasSystemState maps to unknown, keeps scheduler probing fail-closed, and converges on recovery', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // TC-R3-27: adapter missing hasSystemState
      const rawStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r3-27.sqlite'), clock });
      rawStore.init();       acquireTestLease(rawStore);
      const storeNoHas = Object.assign(Object.create(Object.getPrototypeOf(rawStore)), rawStore, {
        hasSystemState: undefined,
      }) as SqliteBrainStore;
      const host = new MockHostPlugin();
      const c27 = makeCoordinator(storeNoHas, host, clock, { approvalForwardMaxAttempts: 1, approvalForwardRetryDelayMs: 0 });
      const d27 = captureAlertDelivery();
      d27.attach(c27);
      const t27 = await parkRejectedApproval(c27, rawStore, clock, 'tc27');
      rawStore.setSystemState('remote_approval_forward_state', {
        [t27.approvalId]: { approvalId: t27.approvalId, jobId: t27.jobId, attempts: 0, nextRetryAtMs: 0, lastError: 'e', exhausted: false, alerted: false, updatedAt: clock.nowIso() },
      });
      let leaseCalls = 0;
      c27.setLeaseCheck(() => {
        leaseCalls += 1;
        return true;
      });
      const setSpy27 = vi.spyOn(rawStore, 'setSystemState');
      expect(c27.inspectPendingApprovalForwardWork()).toEqual({
        status: 'unknown',
        key: 'v2',
        errorCategory: 'existence_check_unavailable',
      });
      expect(c27.hasPendingApprovalForwardWork()).toBe(true);
      expect(leaseCalls).toBe(0);
      expect(setSpy27).not.toHaveBeenCalled();
      expect(c27.retryApprovalForwardAlert(t27.approvalId).status).toBe('storage_error');
      const f27 = await c27.forwardApprovalDecision(rawStore.getApproval(t27.approvalId)!, 'rejected');
      expect(f27.ledgerMutationFailure?.status).toBe('storage_error');
      expect(host.approveCalls).toHaveLength(0);
      expect(d27.alerts).toHaveLength(0);
      await c27.reconcileActiveTasks();
      expect(rawStore.hasSystemState('remote_approval_forward_state_v2')).toBe(false);
      rawStore.close();

      // TC-R3-28 & TC-R3-31: hasSystemState throws / invalid return -> unknown keeps scheduler alive & fail-closed, recovers to idle
      const s31 = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r3-31.sqlite'), clock });
      s31.init();       acquireTestLease(s31);
      const h31 = new MockHostPlugin();
      const c31 = makeCoordinator(s31, h31, clock, { stalePollAfterMs: 600_000 });
      const d31 = captureAlertDelivery();
      d31.attach(c31);
      let mode: 'throw' | 'invalid' | 'ok' = 'throw';
      const origHas = s31.hasSystemState.bind(s31);
      const hasSpy = vi.spyOn(s31, 'hasSystemState').mockImplementation((key) => {
        if (mode === 'throw') throw new Error('SQLITE_BUSY');
        if (mode === 'invalid') return 'yes' as unknown as boolean;
        return origHas(key);
      });
      expect(c31.inspectPendingApprovalForwardWork()).toEqual({
        status: 'unknown',
        key: 'v2',
        errorCategory: 'existence_check_failed',
      });
      expect(c31.hasPendingApprovalForwardWork()).toBe(true);
      mode = 'invalid';
      expect(c31.inspectPendingApprovalForwardWork()).toEqual({
        status: 'unknown',
        key: 'v2',
        errorCategory: 'existence_check_invalid_return',
      });
      expect(c31.hasPendingApprovalForwardWork()).toBe(true);

      mode = 'throw';
      const scheduler = new RemoteTaskReconcileScheduler({
        hasActiveTasks: () => {
          const insp = c31.inspectPendingApprovalForwardWork();
          return insp.status === 'pending' || insp.status === 'unknown';
        },
        reconcile: () => c31.reconcileActiveTasks(),
        intervalMs: 60_000,
      });
      try {
        expect(scheduler.syncRunningState()).toBe(true);
        await scheduler.tickOnce();
        expect(h31.approveCalls).toHaveLength(0);
        expect(d31.alerts).toHaveLength(0);
        expect(origHas('remote_approval_forward_state_v2')).toBe(false);

        mode = 'ok';
        hasSpy.mockRestore();
        expect(scheduler.syncRunningState()).toBe(false);
      } finally {
        scheduler.dispose();
        s31.close();
      }
    } finally {
      warnSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  it('TC-R3-25: F-R3F-04 native v2 hardening (205 delivery_failed pinned + 205 failed tasks converge after clock advance)', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'tc-r3-25a.sqlite');
    const store1 = new SqliteBrainStore({ dbPath, clock });
    store1.init();     acquireTestLease(store1);
    const host1 = new MockHostPlugin();
    const c1 = makeCoordinator(store1, host1, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const d1 = captureAlertDelivery();
    d1.attach(c1);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const approvalIds: string[] = [];
      for (let i = 0; i < 205; i += 1) {
        const parked = await parkRejectedApproval(c1, store1, clock, `df_${i}`);
        approvalIds.push(parked.approvalId);
        host1.approveNotAcceptedRemaining = 1;
        await c1.forwardApprovalDecision(store1.getApproval(parked.approvalId)!, 'rejected');
      }
      d1.failNext.count = 205 * 3;
      await c1.reconcileActiveTasks();
      await c1.reconcileActiveTasks();
      await c1.reconcileActiveTasks();

      const snap = readLedger(store1)!;
      expect(Object.keys(snap.alerts)).toHaveLength(205);
      expect(Object.keys(snap.forwards)).toHaveLength(205);
      expect(Object.keys(snap.terminals)).toHaveLength(205);
      expect(c1.hasPendingApprovalForwardWork()).toBe(false);
      store1.close();

      // Reopen: zero auto redeliveries, single selective re-arm delivers +1
      const store2 = new SqliteBrainStore({ dbPath, clock });
      store2.init();       acquireTestLease(store2);
      const c2 = makeCoordinator(store2, new MockHostPlugin(), clock, { stalePollAfterMs: 600_000 });
      const d2 = captureAlertDelivery();
      d2.attach(c2);
      await c2.reconcileActiveTasks();
      expect(d2.alerts).toHaveLength(0);
      expect(c2.retryApprovalForwardAlert(approvalIds[0]!).status).toBe('rearmed');
      await c2.reconcileActiveTasks();
      expect(d2.alerts).toHaveLength(1);
      expect(Object.values(readLedger(store2)!.alerts).filter((a) => a.state === 'delivery_failed')).toHaveLength(204);
      store2.close();

      // Part (b): 205 real failed tasks with pending forwards converge after clock advance
      const dbB = path.join(tmpDir, 'tc-r3-25b.sqlite');
      const sb = new SqliteBrainStore({ dbPath: dbB, clock });
      sb.init();       acquireTestLease(sb);
      const hb = new MockHostPlugin();
      const cb = makeCoordinator(sb, hb, clock, {
        approvalForwardMaxAttempts: 1,
        approvalForwardRetryDelayMs: 0,
        approvalForwardBackoffBaseMs: 1_000,
        stalePollAfterMs: 600_000,
      });
      for (let i = 0; i < 205; i += 1) {
        clock.advanceMs(1);
        const p = await parkRejectedApproval(cb, sb, clock, `fail_${i}`);
        hb.approveFailuresRemaining = 1;
        await cb.forwardApprovalDecision(sb.getApproval(p.approvalId)!, 'rejected');
        sb.transitionRemoteTaskStatus(p.jobId, 'failed', { summary: 'ttl', errorMessage: 'ttl' });
      }
      expect(Object.keys(readLedger(sb)!.forwards)).toHaveLength(205);
      const beforeRetry = hb.approveCalls.length;
      clock.advanceMs(60_000);
      await cb.reconcileActiveTasks();
      expect(hb.approveCalls.length - beforeRetry).toBe(205);
      expect(Object.keys(readLedger(sb)!.forwards)).toHaveLength(200);
      sb.close();
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });

  it('TC-R3-30 (RR-R3-01 diagnostic): documents non-transactional episode omission on retry and confirms ID idempotency', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-tc30'), clock });
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r3-30.sqlite'), clock });
    brainStore.init();
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      defaultTtlMs: 600_000,
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'r3-tc30',
      remoteTaskCoordinator: coordinator,
    });
    await brain.start();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { jobId, requestId } = await coordinator.submitTask({ toolName: 'coding.run_task', domain: 'coding' });
      await brain.enqueueEvent({
        id: 'mcp_tc30',
        source: 'mcp_host',
        idempotencyKey: 'mcp:tc30',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: evt({ kind: 'need_approval', eventId: 'evt_tc30', jobId, requestId, actionType: 'git.push', target: 'main', summary: 'tc30', riskLevel: 'high' }),
      });
      await brain.flush();
      const appr = brainStore.listPendingApprovals()[0]!;

      // Inject appendEpisode failure on first attempt (simulating memory.sqlite write error)
      const origAppend = brainStore.appendEpisode.bind(brainStore);
      const appendSpy = vi.spyOn(brainStore, 'appendEpisode').mockImplementation((input) => {
        if (input.id === `ep_collab_approval_${appr.id}`) throw new Error('MEMORY_DB_FULL');
        return origAppend(input);
      });
      await brain.enqueueEvent({
        id: 'ad_tc30',
        source: 'approval_decision',
        idempotencyKey: 'ad:tc30',
        timestamp: clock.nowIso(),
        trustLevel: 'trusted',
        payload: { approvalId: appr.id, decision: 'rejected' },
      });
      await brain.flush();
      appendSpy.mockRestore();

      // Advance past retry backoff so inbox retries; rejectApprovalIfPending returns false and short-circuits (RR-R3-01)
      clock.advanceMs(2_000);
      await brain.flush();
      const missingAfterRetry = brainStore
        .listEpisodesAfterSeq(0)
        .find((e) => e.id === `ep_collab_approval_${appr.id}`);
      expect(missingAfterRetry).toBeUndefined();

      // Confirm deterministic episode ID idempotency (1 row on repeated calls)
      appendApprovalDecisionEpisode(brainStore, {
        approvalId: appr.id,
        actionType: appr.actionType,
        target: appr.target,
        summary: appr.summary,
        decision: 'rejected',
        executionError: 'first_error',
        timestamp: clock.nowIso(),
      });
      appendApprovalDecisionEpisode(brainStore, {
        approvalId: appr.id,
        actionType: appr.actionType,
        target: appr.target,
        summary: appr.summary,
        decision: 'rejected',
        executionError: 'second_error',
        timestamp: clock.nowIso(),
      });
      const matches = brainStore
        .listEpisodesAfterSeq(0)
        .filter((e) => e.id === `ep_collab_approval_${appr.id}`);
      expect(matches).toHaveLength(1);
      expect(matches[0]?.content).toContain('first_error');
    } finally {
      warnSpy.mockRestore();
      await brain.stop();
    }
  });

  it('TC-R4-01 (REV-R3-01 Probe A): skipped claim when a2 becomes handed_off during a1 await does not trigger delivery or report persisted, and restart stays silent', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'tc-r4-01.sqlite');
    const brainStore = new SqliteBrainStore({ dbPath, clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });

    const delivered: string[] = [];
    let resolveA1Started!: () => void;
    const a1Started = new Promise<void>((resolve) => {
      resolveA1Started = resolve;
    });
    let releaseA1!: () => void;
    const a1Gate = new Promise<void>((resolve) => {
      releaseA1 = resolve;
    });

    coordinator.setApprovalForwardAlertDelivery(async (alert) => {
      delivered.push(alert.eventId);
      if (delivered.length === 1) {
        resolveA1Started();
        await a1Gate;
      }
      return { ack: 'outbox_persisted' as const };
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a1 = await parkRejectedApproval(coordinator, brainStore, clock, 'r4_p_a1');
      const a2 = await parkRejectedApproval(coordinator, brainStore, clock, 'r4_p_a2');
      const e1 = `approval_forward_exhausted:${a1.approvalId}`;
      const e2 = `approval_forward_exhausted:${a2.approvalId}`;
      const initialIso = clock.nowIso();

      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {},
        alerts: {
          [e1]: { eventId: e1, approvalId: a1.approvalId, jobId: a1.jobId, state: 'pending_delivery', attempts: 0, lastError: 'e1', updatedAt: initialIso },
          [e2]: { eventId: e2, approvalId: a2.approvalId, jobId: a2.jobId, state: 'pending_delivery', attempts: 0, lastError: 'e2', updatedAt: initialIso },
        },
        terminals: {},
      });

      const reconcilePromise = coordinator.reconcileActiveTasks();
      await a1Started;

      // External update marks a2 as handed_off while a1 delivery is in flight.
      const externalIso = '2026-11-28T00:00:05.000Z';
      const midLedger = readLedger(brainStore)!;
      brainStore.setSystemState('remote_approval_forward_state_v2', {
        ...midLedger,
        alerts: {
          ...midLedger.alerts,
          [e2]: {
            ...midLedger.alerts[e2]!,
            state: 'handed_off',
            lastError: '',
            ackBoundary: 'outbox_persisted',
            updatedAt: externalIso,
          },
        },
      });

      const setStateSpy = vi.spyOn(brainStore, 'setSystemState');
      releaseA1();
      await reconcilePromise;

      // Only a1's handoff write should occur after a1 releases; skipped a2 claim must not write.
      const ledgerWritesAfterRelease = setStateSpy.mock.calls.filter(
        ([key]) => key === 'remote_approval_forward_state_v2',
      );
      expect(ledgerWritesAfterRelease).toHaveLength(1);
      setStateSpy.mockRestore();

      expect(delivered).toEqual([e1]);
      const after = readLedger(brainStore)!;
      expect(after.alerts[e1]?.state).toBe('handed_off');
      expect(after.alerts[e2]).toMatchObject({
        state: 'handed_off',
        ackBoundary: 'outbox_persisted',
        lastError: '',
        updatedAt: externalIso,
      });

      const warnMessages = warnSpy.mock.calls.map((args) => args.map(String).join(' '));
      expect(
        warnMessages.some((m) => m.includes(e2) && m.includes('claim skipped') && m.includes('status=skipped')),
      ).toBe(true);
      expect(
        warnMessages.some((m) => m.includes(e2) && m.includes('handed_off to durable outbox')),
      ).toBe(false);

      // Restart recovery must not re-deliver either alert.
      brainStore.close();
      const reopenedStore = new SqliteBrainStore({ dbPath, clock });
      reopenedStore.init();       acquireTestLease(reopenedStore);
      const restartedCoordinator = makeCoordinator(reopenedStore, host, clock, {
        approvalForwardMaxAttempts: 1,
        approvalForwardRetryDelayMs: 0,
        stalePollAfterMs: 600_000,
      });
      const restartDelivered: string[] = [];
      restartedCoordinator.setApprovalForwardAlertDelivery(async (alert) => {
        restartDelivered.push(alert.eventId);
        return { ack: 'outbox_persisted' as const };
      });
      try {
        await restartedCoordinator.reconcileActiveTasks();
        expect(restartDelivered).toEqual([]);
      } finally {
        reopenedStore.close();
      }
    } finally {
      warnSpy.mockRestore();
      try {
        brainStore.close();
      } catch {
        // Already closed above during restart check.
      }
    }
  });

  it('TC-R4-02 (REV-R3-01): skipped claim when a2 becomes superseded during a1 await does not trigger delivery', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'tc-r4-02.sqlite'), clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });

    const delivered: string[] = [];
    let resolveA1Started!: () => void;
    const a1Started = new Promise<void>((resolve) => {
      resolveA1Started = resolve;
    });
    let releaseA1!: () => void;
    const a1Gate = new Promise<void>((resolve) => {
      releaseA1 = resolve;
    });
    coordinator.setApprovalForwardAlertDelivery(async (alert) => {
      delivered.push(alert.eventId);
      if (delivered.length === 1) {
        resolveA1Started();
        await a1Gate;
      }
      return { ack: 'outbox_persisted' as const };
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a1 = await parkRejectedApproval(coordinator, brainStore, clock, 'r4_s_a1');
      const a2 = await parkRejectedApproval(coordinator, brainStore, clock, 'r4_s_a2');
      const e1 = `approval_forward_exhausted:${a1.approvalId}`;
      const e2 = `approval_forward_exhausted:${a2.approvalId}`;
      const initialIso = clock.nowIso();

      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {},
        alerts: {
          [e1]: { eventId: e1, approvalId: a1.approvalId, jobId: a1.jobId, state: 'pending_delivery', attempts: 0, lastError: 'e1', updatedAt: initialIso },
          [e2]: { eventId: e2, approvalId: a2.approvalId, jobId: a2.jobId, state: 'pending_delivery', attempts: 0, lastError: 'e2', updatedAt: initialIso },
        },
        terminals: {},
      });

      const reconcilePromise = coordinator.reconcileActiveTasks();
      await a1Started;

      const externalIso = '2026-11-28T00:00:09.000Z';
      const midLedger = readLedger(brainStore)!;
      brainStore.setSystemState('remote_approval_forward_state_v2', {
        ...midLedger,
        alerts: {
          ...midLedger.alerts,
          [e2]: {
            ...midLedger.alerts[e2]!,
            state: 'superseded',
            updatedAt: externalIso,
          },
        },
      });

      releaseA1();
      await reconcilePromise;

      expect(delivered).toEqual([e1]);
      const after = brainStore.getSystemState<{
        alerts: Record<string, { state: string; updatedAt?: string }>;
      }>('remote_approval_forward_state_v2')!;
      expect(after.alerts[e1]?.state).toBe('handed_off');
      expect(after.alerts[e2]?.state).toBe('superseded');
      expect(after.alerts[e2]?.updatedAt).toBe(externalIso);

      const warnMessages = warnSpy.mock.calls.map((args) => args.map(String).join(' '));
      expect(
        warnMessages.some((m) => m.includes(e2) && m.includes('claim skipped') && m.includes('status=skipped')),
      ).toBe(true);
    } finally {
      warnSpy.mockRestore();
      brainStore.close();
    }
  });

  it('TC-R4-03 (REV-R3-01): claim write failure skips delivery; subsequent real claim delivers once and restart does not replay', async () => {
    const clock = createFixedClock('2026-11-28T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'tc-r4-03.sqlite');
    const brainStore = new SqliteBrainStore({ dbPath, clock });
    brainStore.init();     acquireTestLease(brainStore);
    const host = new MockHostPlugin();
    const coordinator = makeCoordinator(brainStore, host, clock, {
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      stalePollAfterMs: 600_000,
    });
    const delivery = captureAlertDelivery();
    delivery.attach(coordinator);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const a1 = await parkRejectedApproval(coordinator, brainStore, clock, 'r4_w_a1');
      const e1 = `approval_forward_exhausted:${a1.approvalId}`;
      const nowIso = clock.nowIso();

      brainStore.setSystemState('remote_approval_forward_state_v2', {
        version: 2,
        forwards: {
          [a1.approvalId]: { approvalId: a1.approvalId, jobId: a1.jobId, attempts: 6, nextRetryAtMs: clock.nowMs(), lastError: 'exhausted', state: 'exhausted', updatedAt: nowIso },
        },
        alerts: {
          [e1]: { eventId: e1, approvalId: a1.approvalId, jobId: a1.jobId, state: 'pending_delivery', attempts: 0, lastError: 'e1', updatedAt: nowIso },
        },
        terminals: {},
      });

      const origSet = brainStore.setSystemState.bind(brainStore);
      const setSpy = vi.spyOn(brainStore, 'setSystemState').mockImplementation((key, value) => {
        if (key === 'remote_approval_forward_state_v2') {
          throw new Error('SQLITE_FULL: cannot persist dispatching claim');
        }
        origSet(key, value);
      });

      await coordinator.reconcileActiveTasks();
      setSpy.mockRestore();

      expect(delivery.alerts).toEqual([]);
      expect(readLedger(brainStore)!.alerts[e1]?.state).toBe('pending_delivery');
      expect(
        warnSpy.mock.calls
          .map((args) => args.map(String).join(' '))
          .some((m) => m.includes(e1) && m.includes('claim failed') && m.includes('status=storage_error')),
      ).toBe(true);

      // Once persistence succeeds, real claim triggers delivery exactly once.
      await coordinator.reconcileActiveTasks();
      expect(delivery.alerts.map((a) => a.eventId)).toEqual([e1]);
      expect(readLedger(brainStore)!.alerts[e1]?.state).toBe('handed_off');

      // Reopen store and reconcile again: must not deliver a second time.
      brainStore.close();
      const reopenedStore = new SqliteBrainStore({ dbPath, clock });
      reopenedStore.init();       acquireTestLease(reopenedStore);
      const restartedCoordinator = makeCoordinator(reopenedStore, host, clock, {
        approvalForwardMaxAttempts: 1,
        approvalForwardRetryDelayMs: 0,
        stalePollAfterMs: 600_000,
      });
      const restartDelivery = captureAlertDelivery();
      restartDelivery.attach(restartedCoordinator);
      try {
        await restartedCoordinator.reconcileActiveTasks();
        expect(restartDelivery.alerts).toEqual([]);
      } finally {
        reopenedStore.close();
      }
    } finally {
      warnSpy.mockRestore();
      try {
        brainStore.close();
      } catch {
        // Already closed above during restart check.
      }
    }
  });
});
