import { acquireTestLease } from './test-lease.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createFixedClock } from '@neeko/protocol';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type GovernedBrain,
  SqliteBrainStore,
  UnifiedProjectionBus,
} from '../index.js';
import { BrainHttpServer } from '../http-server.js';
import { OutboxDispatcher } from '../outbox.js';
import {
  MAX_MANUAL_RETRY_HISTORY,
  RemoteTaskCoordinator,
  RemoteTaskReconcileScheduler,
  type McpActionCaller,
} from '../remote-task-coordinator.js';

const TOKEN = 'r3-approval-alerts-internal-token-0123456789';

function createControlPlaneDouble(): {
  caller: McpActionCaller;
  approveCalls: number;
} {
  const state = { approveCalls: 0 };
  return {
    get approveCalls() {
      return state.approveCalls;
    },
    caller: {
      invokeControlTool: async (toolName, args) => {
        if (toolName === 'tasks.submit') {
          return {
            isError: false,
            text: '',
            structured: {
              jobId: `job_${String(args.requestId ?? '1')}`,
              requestId: String(args.requestId ?? 'req_1'),
              status: 'running',
              acceptedAt: '2026-12-23T00:00:00.000Z',
            },
          };
        }
        if (toolName === 'tasks.approve') {
          state.approveCalls += 1;
          return {
            isError: false,
            text: '',
            structured: {
              jobId: String(args.jobId),
              accepted: false,
              status: 'running',
              message: 'simulated rejection not accepted',
            },
          };
        }
        throw new Error(`unexpected tool ${toolName}`);
      },
    },
  };
}

async function seedDeliveryFailedAlert(
  coordinator: RemoteTaskCoordinator,
  store: SqliteBrainStore,
  clock: ReturnType<typeof createFixedClock>,
  tag: string,
): Promise<{ jobId: string; approvalId: string; eventId: string }> {
  const submitted = await coordinator.submitTask({
    requestId: `req_${tag}`,
    toolName: 'coding.run_task',
    domain: 'coding',
    arguments: { brief: tag },
  });
  await coordinator.handleTaskEvent({
    eventId: `evt_need_${tag}`,
    jobId: submitted.jobId,
    requestId: submitted.requestId,
    hostId: 'neeko-pc',
    timestamp: clock.nowIso(),
    kind: 'need_approval',
    actionType: 'git.push',
    target: 'cs1lion/Neeko@main',
    summary: `审批 ${tag}`,
    riskLevel: 'high',
  });
  const approval = store
    .listPendingApprovals()
    .find((a) => a.taskProgressId === submitted.jobId)!;
  store.rejectApprovalIfPending(approval.id, clock.nowIso());

  coordinator.setApprovalForwardAlertDelivery(() => {
    throw new Error('simulated outbox persistence failure');
  });
  await coordinator.forwardApprovalDecision(store.getApproval(approval.id)!, 'rejected');
  await coordinator.reconcileActiveTasks();
  await coordinator.reconcileActiveTasks();
  await coordinator.reconcileActiveTasks();
  return {
    jobId: submitted.jobId,
    approvalId: approval.id,
    eventId: `approval_forward_exhausted:${approval.id}`,
  };
}

describe('BrainHttpServer approval-forward alerts control plane (REV-R2-02)', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-http-alerts-'));
  });

  afterEach(async () => {
    await removeTreeRobust(tmpDir);
  });

  async function startServerFor(
    coordinator: RemoteTaskCoordinator,
    options?: {
      readonly listOverride?: () => ReturnType<RemoteTaskCoordinator['listApprovalForwardAlerts']>;
    },
  ) {
    const server = new BrainHttpServer({
      brain: {} as unknown as GovernedBrain,
      internalToken: TOKEN,
      host: '127.0.0.1',
      port: 0,
      listApprovalForwardAlerts: options?.listOverride
        ? () => options.listOverride!()
        : (filter) => coordinator.listApprovalForwardAlerts(filter),
      retryApprovalForwardAlert: (approvalId, opts) =>
        coordinator.retryApprovalForwardAlertAsync(approvalId, opts),
    });
    const addr = await server.start();
    return { server, url: addr.url };
  }

  it('TC-R3-12 & TC-R3-13: enforces internal token auth, exposes discovery view, and sanitizes corrupt/storage errors', async () => {
    const clock = createFixedClock('2026-12-23T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'http-alerts-discovery.sqlite');
    const store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    acquireTestLease(store);
    const host = createControlPlaneDouble();
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      mcpPlugin: host.caller,
      clock,
      hostId: 'neeko-pc',
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
    });
    const { server, url } = await startServerFor(coordinator);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const setSpy = vi.spyOn(store, 'setSystemState');
    try {
      // Unauthenticated GET & POST -> 401, no token leak in logs, zero writes/RPC
      const unauthGet = await fetch(`${url}/internal/approval-forward-alerts`);
      expect(unauthGet.status).toBe(401);
      const unauthPost = await fetch(`${url}/internal/approval-forward-alerts/appr_x/retry`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': 'wrong-secret-token-value' },
      });
      expect(unauthPost.status).toBe(401);
      const warnText = warnSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
      expect(warnText).toContain('unauthorized internal request');
      expect(warnText).not.toContain('wrong-secret-token-value');
      expect(warnText).not.toContain(TOKEN);
      expect(setSpy).not.toHaveBeenCalled();
      expect(host.approveCalls).toBe(0);

      // Missing ledger -> 200 ledgerStatus: 'missing', alerts: []
      const emptyRes = await fetch(`${url}/internal/approval-forward-alerts`, {
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(emptyRes.status).toBe(200);
      await expect(emptyRes.json()).resolves.toEqual({ ledgerStatus: 'missing', alerts: [] });

      // Invalid state filter -> 400
      const badFilter = await fetch(`${url}/internal/approval-forward-alerts?state=bogus`, {
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(badFilter.status).toBe(400);

      // Seed one delivery_failed alert and confirm discovery fields
      const { approvalId, jobId, eventId } = await seedDeliveryFailedAlert(
        coordinator,
        store,
        clock,
        'disc1',
      );
      const listRes = await fetch(
        `${url}/internal/approval-forward-alerts?state=delivery_failed`,
        { headers: { 'x-neeko-internal-token': TOKEN } },
      );
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        ledgerStatus: string;
        alerts: Array<Record<string, unknown>>;
      };
      expect(listJson.ledgerStatus).toBe('ok');
      expect(listJson.alerts).toHaveLength(1);
      expect(listJson.alerts[0]).toMatchObject({
        eventId,
        approvalId,
        jobId,
        state: 'delivery_failed',
        attempts: 3,
        retryable: true,
        notRetryableReason: null,
      });
      expect(String(listJson.alerts[0]?.lastError)).toContain('simulated outbox persistence failure');

      // Corrupt ledger -> 503 with fixed errorCategory and zero raw JSON/path leak
      store.setSystemState('remote_approval_forward_state_v2', null);
      const corruptRes = await fetch(`${url}/internal/approval-forward-alerts`, {
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(corruptRes.status).toBe(503);
      const corruptBody = await corruptRes.text();
      expect(JSON.parse(corruptBody)).toEqual({
        ledgerStatus: 'corrupt_ledger',
        errorCategory: 'ledger_corrupt',
      });
      expect(corruptBody).not.toContain(dbPath);
      expect(corruptBody).not.toContain('null_root');

      // Storage error -> 503 with fixed errorCategory and zero underlying exception message/path
      const origGet = store.getSystemState.bind(store);
      const getSpy = vi.spyOn(store, 'getSystemState').mockImplementation((key) => {
        if (key === 'remote_approval_forward_state_v2') {
          throw new Error(`SQLITE_IOERR secret_path=${dbPath}`);
        }
        return origGet(key);
      });
      const errRes = await fetch(`${url}/internal/approval-forward-alerts`, {
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(errRes.status).toBe(503);
      const errBody = await errRes.text();
      expect(JSON.parse(errBody)).toEqual({
        ledgerStatus: 'storage_error',
        errorCategory: 'ledger_read_failed',
      });
      expect(errBody).not.toContain('SQLITE_IOERR');
      expect(errBody).not.toContain(dbPath);
      getSpy.mockRestore();
    } finally {
      warnSpy.mockRestore();
      errSpy.mockRestore();
      await server.stop();
      store.close();
    }
  });

  it('TC-R3-14, TC-R3-15, TC-R3-23: rejects invalid targets with zero writes, wakes sleeping scheduler, and respects disposed state', async () => {
    const clock = createFixedClock('2026-12-23T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'http-alerts-wake.sqlite');
    const store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    acquireTestLease(store);
    const host = createControlPlaneDouble();
    const bus = new UnifiedProjectionBus();
    let scheduler: RemoteTaskReconcileScheduler | null = null;
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      mcpPlugin: host.caller,
      clock,
      hostId: 'neeko-pc',
      projectionBus: bus,
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      onApprovalForwardAlertRearmed: () => {
        scheduler?.syncRunningState();
      },
    });
    const outbox = new OutboxDispatcher({
      brainStore: store,
      memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-wake1'), clock }),
      clock,
    });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { server, url } = await startServerFor(coordinator);

    try {
      const { approvalId, jobId, eventId } = await seedDeliveryFailedAlert(
        coordinator,
        store,
        clock,
        'wake1',
      );
      // Move task to failed terminal so ONLY the delivery_failed alert exists.
      store.transitionRemoteTaskStatus(jobId, 'failed', {
        summary: 'ttl expired',
        errorMessage: 'ttl_expired',
      });
      scheduler = new RemoteTaskReconcileScheduler({
        hasActiveTasks: () =>
          store.listActiveRemoteTasks().length > 0 ||
          coordinator.inspectPendingApprovalForwardWork().status === 'pending' ||
          coordinator.inspectPendingApprovalForwardWork().status === 'unknown',
        reconcile: () => coordinator.reconcileActiveTasks(),
        intervalMs: 50,
        projectionBus: bus,
      });
      expect(scheduler.syncRunningState()).toBe(false);
      expect(scheduler.isRunning()).toBe(false);

      const setSpy = vi.spyOn(store, 'setSystemState');
      const rpcBefore = host.approveCalls;

      // not_found -> 404, 0 writes, 0 RPC, scheduler still sleeping
      const nf = await fetch(`${url}/internal/approval-forward-alerts/appr_missing/retry`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(nf.status).toBe(404);
      await expect(nf.json()).resolves.toMatchObject({ ok: false, status: 'not_found' });
      expect(setSpy).not.toHaveBeenCalled();
      expect(host.approveCalls).toBe(rpcBefore);
      expect(scheduler.isRunning()).toBe(false);

      // Healthy delivery port now ready; POST wakes sleeping scheduler with zero bus events
      coordinator.setApprovalForwardAlertDelivery(async (alert) => {
        await outbox.dispatchOnceByEventId({
          eventId: alert.eventId,
          content: alert.summary,
          topicKey: `approval_forward_alert:${alert.jobId}`,
          priority: 'high',
        });
        return { ack: 'outbox_persisted' as const };
      });
      const rearmRes = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'outbox recovered' }),
      });
      expect(rearmRes.status).toBe(200);
      await expect(rearmRes.json()).resolves.toMatchObject({
        ok: true,
        status: 'rearmed',
        wakeStatus: 'triggered',
        deliveryBoundary: 'pending_delivery_only_not_user_visible',
      });
      expect(scheduler.isRunning()).toBe(true);

      // Wait briefly for scheduler interval to deliver (task is failed -> stillRelevant=true).
      await vi.waitFor(() => {
        const ledger = store.getSystemState<{ alerts: Record<string, { state: string }> }>(
          'remote_approval_forward_state_v2',
        );
        expect(ledger?.alerts[eventId]?.state).toBe('handed_off');
      }, { timeout: 3_000 });
      expect(store.listRecentOutbox(10)).toHaveLength(1);
      expect(host.approveCalls).toBe(rpcBefore);

      // Retry on handed_off -> 409 not_retryable, 0 writes
      setSpy.mockClear();
      const dup = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(dup.status).toBe(409);
      await expect(dup.json()).resolves.toMatchObject({
        ok: false,
        status: 'not_retryable',
        currentState: 'handed_off',
      });
      expect(setSpy).not.toHaveBeenCalled();

      // TC-R3-23: disposed scheduler stays stopped on valid re-arm while DB persists pending_delivery
      const second = await seedDeliveryFailedAlert(coordinator, store, clock, 'disp1');
      store.transitionRemoteTaskStatus(second.jobId, 'failed', {
        summary: 'ttl expired 2',
        errorMessage: 'ttl_expired',
      });
      scheduler.dispose();
      const afterDispose = await fetch(
        `${url}/internal/approval-forward-alerts/${second.approvalId}/retry`,
        {
          method: 'POST',
          headers: { 'x-neeko-internal-token': TOKEN },
        },
      );
      expect(afterDispose.status).toBe(200);
      expect(scheduler.isRunning()).toBe(false);
      const ledgerAfterDispose = store.getSystemState<{
        alerts: Record<string, { state: string }>;
      }>('remote_approval_forward_state_v2');
      expect(ledgerAfterDispose?.alerts[second.eventId]?.state).toBe('pending_delivery');
    } finally {
      scheduler?.dispose();
      errSpy.mockRestore();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
      await server.stop();
      store.close();
    }
  });

  it('TC-R3-16 & TC-R3-24: concurrent HTTP retries serialize cleanly and in-flight dispatching returns 409 conflict with zero writes', async () => {
    const clock = createFixedClock('2026-12-23T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'http-concurrent.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    const host = createControlPlaneDouble();
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      mcpPlugin: host.caller,
      clock,
      hostId: 'neeko-pc',
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
    });
    const { server, url } = await startServerFor(coordinator);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { approvalId, eventId } = await seedDeliveryFailedAlert(
        coordinator,
        store,
        clock,
        'conc1',
      );
      const [r1, r2] = await Promise.all([
        fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
          method: 'POST',
          headers: { 'x-neeko-internal-token': TOKEN },
        }),
        fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
          method: 'POST',
          headers: { 'x-neeko-internal-token': TOKEN },
        }),
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);
      const ledger1 = store.getSystemState<{
        alerts: Record<string, { state: string; manualRetryCount: number }>;
      }>('remote_approval_forward_state_v2');
      expect(ledger1?.alerts[eventId]?.state).toBe('pending_delivery');
      expect(ledger1?.alerts[eventId]?.manualRetryCount).toBe(1);

      // TC-R3-24: Hold delivery in-flight (dispatching) via Promise gate -> POST returns 409 conflict with 0 writes
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      let enteredDelivery!: () => void;
      const inDelivery = new Promise<void>((resolve) => {
        enteredDelivery = resolve;
      });
      coordinator.setApprovalForwardAlertDelivery(async () => {
        enteredDelivery();
        await gate;
        return { ack: 'outbox_persisted' as const };
      });
      const recPromise = coordinator.reconcileActiveTasks();
      await inDelivery;

      const setSpy = vi.spyOn(store, 'setSystemState');
      const during = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(during.status).toBe(409);
      await expect(during.json()).resolves.toMatchObject({
        ok: false,
        status: 'conflict',
        currentState: 'dispatching',
        reason: 'alert_dispatch_in_flight',
      });
      expect(setSpy).not.toHaveBeenCalled();

      releaseGate();
      await recPromise;
      const ledger2 = store.getSystemState<{
        alerts: Record<string, { state: string; manualRetryCount: number }>;
      }>('remote_approval_forward_state_v2');
      expect(ledger2?.alerts[eventId]?.state).toBe('handed_off');
      expect(ledger2?.alerts[eventId]?.manualRetryCount).toBe(1);
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
      await server.stop();
      store.close();
    }
  });

  it('TC-R3-17a: DB persistence failure returns 503 storage_error with zero wake callbacks and preserves delivery_failed', async () => {
    const clock = createFixedClock('2026-12-23T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'http-persist-fail.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    const host = createControlPlaneDouble();
    const wakeSpy = vi.fn();
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      mcpPlugin: host.caller,
      clock,
      hostId: 'neeko-pc',
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      onApprovalForwardAlertRearmed: wakeSpy,
    });
    const { server, url } = await startServerFor(coordinator);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { approvalId, eventId } = await seedDeliveryFailedAlert(
        coordinator,
        store,
        clock,
        'pf1',
      );
      const origSet = store.setSystemState.bind(store);
      const setSpy = vi.spyOn(store, 'setSystemState').mockImplementation((key, value) => {
        if (key === 'remote_approval_forward_state_v2') {
          throw new Error('SQLITE_FULL');
        }
        return origSet(key, value);
      });
      const res = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({
        ok: false,
        status: 'storage_error',
        errorCategory: 'ledger_storage_error',
      });
      expect(text).not.toContain('SQLITE_FULL');
      expect(wakeSpy).not.toHaveBeenCalled();
      const ledger = store.getSystemState<{
        alerts: Record<string, { state: string; manualRetryCount?: number }>;
      }>('remote_approval_forward_state_v2');
      expect(ledger?.alerts[eventId]?.state).toBe('delivery_failed');
      expect(ledger?.alerts[eventId]?.manualRetryCount ?? 0).toBe(0);
      setSpy.mockRestore();
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
      await server.stop();
      store.close();
    }
  });

  it('TC-R3-17b: post-persist unwoken controlled close/reopen restart recovery restores pending_delivery and delivers once', async () => {
    // Note: controlled store.close() + reopen is NOT SIGKILL/TerminateProcess/power-loss.
    const clock = createFixedClock('2026-12-23T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'http-reopen-recovery.sqlite');
    const store1 = new SqliteBrainStore({ dbPath, clock });
    store1.init();
    acquireTestLease(store1);
    const host1 = createControlPlaneDouble();
    const coord1 = new RemoteTaskCoordinator({
      brainStore: store1,
      mcpPlugin: host1.caller,
      clock,
      hostId: 'neeko-pc',
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
      onApprovalForwardAlertRearmed: () => {
        // Isolated no-op simulating unwoken persistence before controlled restart.
      },
    });
    const { server, url } = await startServerFor(coord1);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    let store2: SqliteBrainStore | null = null;
    let scheduler2: RemoteTaskReconcileScheduler | null = null;
    try {
      const { approvalId, jobId, eventId } = await seedDeliveryFailedAlert(
        coord1,
        store1,
        clock,
        'reopen1',
      );
      store1.transitionRemoteTaskStatus(jobId, 'failed', {
        summary: 'ttl expired',
        errorMessage: 'ttl_expired',
      });
      const res = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
        method: 'POST',
        headers: { 'x-neeko-internal-token': TOKEN },
      });
      expect(res.status).toBe(200);
      await server.stop();
      store1.close();

      store2 = new SqliteBrainStore({ dbPath, clock });
      store2.init();
      acquireTestLease(store2);
      const host2 = createControlPlaneDouble();
      const outbox2 = new OutboxDispatcher({
        brainStore: store2,
        memoryStore: new FileMemoryStore({ rootDir: path.join(tmpDir, 'mem-reopen1'), clock }),
        clock,
      });
      const coord2 = new RemoteTaskCoordinator({
        brainStore: store2,
        mcpPlugin: host2.caller,
        clock,
        hostId: 'neeko-pc',
      });
      coord2.setApprovalForwardAlertDelivery(async (alert) => {
        await outbox2.dispatchOnceByEventId({
          eventId: alert.eventId,
          content: alert.summary,
          topicKey: `approval_forward_alert:${alert.jobId}`,
          priority: 'high',
        });
        return { ack: 'outbox_persisted' as const };
      });
      expect(coord2.inspectPendingApprovalForwardWork()).toEqual({
        status: 'pending',
        source: 'v2',
      });
      scheduler2 = new RemoteTaskReconcileScheduler({
        hasActiveTasks: () =>
          store2!.listActiveRemoteTasks().length > 0 ||
          coord2.inspectPendingApprovalForwardWork().status === 'pending',
        reconcile: () => coord2.reconcileActiveTasks(),
        intervalMs: 50,
      });
      expect(scheduler2.syncRunningState()).toBe(true);
      await vi.waitFor(() => {
        const ledger = store2!.getSystemState<{ alerts: Record<string, { state: string }> }>(
          'remote_approval_forward_state_v2',
        );
        expect(ledger?.alerts[eventId]?.state).toBe('handed_off');
      }, { timeout: 3_000 });
      expect(store2.listRecentOutbox(10)).toHaveLength(1);
    } finally {
      scheduler2?.dispose();
      await server.stop();
      store2?.close();
      errSpy.mockRestore();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });

  it('TC-R3-22: ignores forged body operator, binds fixed service identity, caps history at 5, and clears stale alert.lastError while keeping terminal history', async () => {
    const clock = createFixedClock('2026-12-23T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'http-audit.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    const host = createControlPlaneDouble();
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      mcpPlugin: host.caller,
      clock,
      hostId: 'neeko-pc',
      approvalForwardMaxAttempts: 1,
      approvalForwardRetryDelayMs: 0,
    });
    const { server, url } = await startServerFor(coordinator);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const { approvalId, eventId } = await seedDeliveryFailedAlert(
        coordinator,
        store,
        clock,
        'audit1',
      );
      for (let i = 1; i <= 6; i += 1) {
        clock.advanceMs(1_000);
        const res = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
          method: 'POST',
          headers: { 'x-neeko-internal-token': TOKEN, 'content-type': 'application/json' },
          body: JSON.stringify({ operator: 'admin-alice', reason: `outbox recovered ${i}` }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body).toMatchObject({
          status: 'rearmed',
          authenticatedActor: 'internal_service_token',
          authSource: 'x-neeko-internal-token',
          requestedReason: `outbox recovered ${i}`,
          reasonSource: 'requester_provided',
          manualRetryCount: i,
        });
        expect(JSON.stringify(body)).not.toContain('admin-alice');

        const midLedger = store.getSystemState<{
          alerts: Record<
            string,
            { lastError: string; manualRetryHistory: Array<Record<string, unknown>> }
          >;
          terminals: Record<string, { alertLastError: string }>;
        }>('remote_approval_forward_state_v2');
        expect(midLedger?.alerts[eventId]?.lastError).toBe('');
        expect(midLedger?.terminals[approvalId]?.alertLastError).toContain(
          'simulated outbox persistence failure',
        );

        if (i < 6) {
          coordinator.setApprovalForwardAlertDelivery(() => {
            throw new Error('simulated outbox persistence failure');
          });
          await coordinator.reconcileActiveTasks();
          await coordinator.reconcileActiveTasks();
          await coordinator.reconcileActiveTasks();
        }
      }

      coordinator.setApprovalForwardAlertDelivery(() => ({ ack: 'outbox_persisted' as const }));
      await coordinator.reconcileActiveTasks();

      const finalLedger = store.getSystemState<{
        alerts: Record<
          string,
          {
            state: string;
            lastError: string;
            manualRetryCount: number;
            lastManualRetryBy: string;
            lastManualRetryAuthSource: string;
            lastManualRetryReason: string;
            lastManualRetryReasonSource: string;
            manualRetryHistory: Array<Record<string, unknown>>;
          }
        >;
        terminals: Record<string, { alertLastError: string; manualRetryCount: number }>;
      }>('remote_approval_forward_state_v2');
      const finalAlert = finalLedger!.alerts[eventId]!;
      expect(finalAlert.state).toBe('handed_off');
      expect(finalAlert.lastError).toBe('');
      expect(finalAlert.manualRetryCount).toBe(6);
      expect(finalAlert.lastManualRetryBy).toBe('internal_service_token');
      expect(finalAlert.lastManualRetryAuthSource).toBe('x-neeko-internal-token');
      expect(finalAlert.lastManualRetryReason).toBe('outbox recovered 6');
      expect(finalAlert.lastManualRetryReasonSource).toBe('requester_provided');
      expect(finalAlert.manualRetryHistory).toHaveLength(MAX_MANUAL_RETRY_HISTORY);
      expect(finalAlert.manualRetryHistory[0]?.manualRetryCount).toBe(2);
      expect(finalLedger?.terminals[approvalId]?.alertLastError).toContain(
        'simulated outbox persistence failure',
      );
      expect(finalLedger?.terminals[approvalId]?.manualRetryCount).toBe(6);
      const auditLogs = infoSpy.mock.calls.map((c) => c.map(String).join(' ')).join('\n');
      expect(auditLogs).toContain('approval_forward_alert_rearmed');
      expect(auditLogs).toContain('actor=internal_service_token');
      expect(auditLogs).toContain('authSource=x-neeko-internal-token');
      expect(auditLogs).toContain('reasonSource=requester_provided');
      expect(auditLogs).not.toContain('admin-alice');
    } finally {
      errSpy.mockRestore();
      warnSpy.mockRestore();
      infoSpy.mockRestore();
      await server.stop();
      store.close();
    }
  });

  it('TC-R3-29: wake callback sync throw and async reject preserve HTTP 200 status=rearmed with wakeStatus=failed and recover on next syncRunningState', async () => {
    for (const mode of ['sync_throw', 'async_reject'] as const) {
      const clock = createFixedClock('2026-12-23T00:00:00.000Z');
      const store = new SqliteBrainStore({
        dbPath: path.join(tmpDir, `http-wake-err-${mode}.sqlite`),
        clock,
      });
      store.init();
      acquireTestLease(store);
      const host = createControlPlaneDouble();
      const bus = new UnifiedProjectionBus();
      const coordinator = new RemoteTaskCoordinator({
        brainStore: store,
        mcpPlugin: host.caller,
        clock,
        hostId: 'neeko-pc',
        projectionBus: bus,
        approvalForwardMaxAttempts: 1,
        approvalForwardRetryDelayMs: 0,
        onApprovalForwardAlertRearmed: () => {
          if (mode === 'sync_throw') {
            throw new Error('sync wake boom');
          }
          return Promise.reject(new Error('async wake boom'));
        },
      });
      const { server, url } = await startServerFor(coordinator);
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
      let scheduler: RemoteTaskReconcileScheduler | null = null;
      try {
        const { approvalId, jobId, eventId } = await seedDeliveryFailedAlert(
          coordinator,
          store,
          clock,
          `wk_${mode}`,
        );
        store.transitionRemoteTaskStatus(jobId, 'failed', {
          summary: 'ttl expired',
          errorMessage: 'ttl_expired',
        });
        const res = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
          method: 'POST',
          headers: { 'x-neeko-internal-token': TOKEN },
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as Record<string, unknown>;
        expect(body).toMatchObject({
          ok: true,
          status: 'rearmed',
          wakeStatus: 'failed',
          wakeError: mode === 'sync_throw' ? 'sync wake boom' : 'async wake boom',
        });
        expect(body.status).not.toBe('storage_error');

        // Repeat POST returns 409 not_retryable proving DB state actually persisted.
        const dup = await fetch(`${url}/internal/approval-forward-alerts/${approvalId}/retry`, {
          method: 'POST',
          headers: { 'x-neeko-internal-token': TOKEN },
        });
        expect(dup.status).toBe(409);

        // Next syncRunningState / bus event recovers delivery to handed_off.
        coordinator.setApprovalForwardAlertDelivery(() => ({ ack: 'outbox_persisted' as const }));
        scheduler = new RemoteTaskReconcileScheduler({
          hasActiveTasks: () => coordinator.inspectPendingApprovalForwardWork().status === 'pending',
          reconcile: () => coordinator.reconcileActiveTasks(),
          intervalMs: 50,
          projectionBus: bus,
        });
        expect(scheduler.syncRunningState()).toBe(true);
        await vi.waitFor(() => {
          const ledger = store.getSystemState<{ alerts: Record<string, { state: string }> }>(
            'remote_approval_forward_state_v2',
          );
          expect(ledger?.alerts[eventId]?.state).toBe('handed_off');
        }, { timeout: 3_000 });
        expect(
          errSpy.mock.calls.some((c) => c.map(String).join(' ').includes('scheduler wake failed')),
        ).toBe(true);
      } finally {
        scheduler?.dispose();
        errSpy.mockRestore();
        warnSpy.mockRestore();
        infoSpy.mockRestore();
        await server.stop();
        store.close();
      }
    }
  });
});
