import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  createFixedClock,
  type ActionExecutionResult,
  type AgentSessionRecord,
  type RemoteTask,
} from '@neeko/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LeaseLostError, SqliteBrainStore } from '../brain-store.js';
import { acquireTestLease } from './test-lease.js';
import { HostRegistry, RemoteHostConfigSchema } from '../host-registry.js';
import { UnifiedProjectionBus } from '../projection-bus.js';
import {
  RemoteTaskCoordinator,
  RemoteTaskReconcileScheduler,
} from '../remote-task-coordinator.js';
import type { McpActionPlugin } from '../tools/mcp-plugin.js';

interface FakeHostResult {
  jobId?: string;
  status?: RemoteTask['status'];
  acceptedAt?: string;
}

class SubmitFakeHost {
  public readonly pluginId: string;
  public readonly name: string;
  public readonly description = 'T7 submit idempotency test host';
  public readonly actions = [];
  public readonly submitCalls: Array<Record<string, unknown>> = [];
  public executions = 0;
  public readonly jobsByRequest = new Map<string, string>();
  public persistedFilePath: string | null = null;

  constructor(
    public readonly hostId: string,
    private readonly handler: (
      args: Record<string, unknown>,
      host: SubmitFakeHost,
    ) => Promise<ActionExecutionResult> | ActionExecutionResult,
  ) {
    this.pluginId = `fake-${hostId}`;
    this.name = `Fake ${hostId}`;
  }

  public loadPersistedJobs(filePath: string): void {
    this.persistedFilePath = filePath;
  }

  public async invokeControlTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; structured?: unknown; isError: boolean }> {
    if (toolName !== 'tasks.submit') {
      return { isError: true, text: `unexpected tool ${toolName}` };
    }
    this.submitCalls.push({ ...args });
    try {
      const res = await this.handler(args, this);
      if (!res.success) {
        return { isError: true, text: res.error ?? `mock failure: ${toolName}` };
      }
      const payload = (res.data as { structuredContent?: unknown } | undefined)?.structuredContent;
      return {
        isError: false,
        text: JSON.stringify(payload ?? {}),
        ...(payload !== undefined ? { structured: payload } : {}),
      };
    } catch (err) {
      throw err;
    }
  }

  public accept(args: Record<string, unknown>, namespace = this.hostId): FakeHostResult {
    const requestId = String(args.requestId);
    const existing = this.jobsByRequest.get(requestId);
    if (existing) {
      return { jobId: existing, status: 'queued', acceptedAt: '2026-12-24T00:00:00.000Z' };
    }
    const jobId = `job_${namespace}_${this.jobsByRequest.size + 1}`;
    this.jobsByRequest.set(requestId, jobId);
    this.executions += 1;
    return { jobId, status: 'queued', acceptedAt: '2026-12-24T00:00:00.000Z' };
  }

  public reply(
    args: Record<string, unknown>,
    result = this.accept(args),
  ): ActionExecutionResult {
    return {
      success: true,
      data: {
        structuredContent: {
          jobId: result.jobId,
          requestId: String(args.requestId),
          status: result.status ?? 'queued',
          acceptedAt: result.acceptedAt ?? '2026-12-24T00:00:00.000Z',
        },
      },
    };
  }
}

function buildRegistry(
  clock: ReturnType<typeof createFixedClock>,
  hosts: SubmitFakeHost[],
): HostRegistry {
  return new HostRegistry({
    clock,
    hosts: hosts.map((host, idx) => {
      const config = RemoteHostConfigSchema.parse({
        hostId: host.hostId,
        endpointUrl: `https://${host.hostId}.example.test/mcp`,
        driver: 'mcp_task_host',
        capabilities: ['coding'],
        priority: 10 + idx * 10,
      });
      return {
        hostId: host.hostId,
        config,
        driver: 'mcp_task_host' as const,
        boxType: 'instabox' as const,
        capabilities: new Set(['coding']),
        plugin: host as unknown as McpActionPlugin,
      };
    }),
  });
}

function hostRegistryFor(
  clock: ReturnType<typeof createFixedClock>,
  hosts: SubmitFakeHost[],
): HostRegistry {
  return buildRegistry(clock, hosts);
}

function buildTestSession(
  task: RemoteTask,
  existing: AgentSessionRecord | null,
): AgentSessionRecord {
  return {
    sessionId: existing?.sessionId ?? `sess_${task.jobId}`,
    jobId: task.jobId,
    requestId: task.requestId,
    hostId: task.hostId,
    mode: 'coding',
    status: task.status,
    title: task.toolName,
    summary: task.summary,
    worktreePath: null,
    approvalId: null,
    costUsdMicros: 0,
    budgetUsdMicros: null,
    inputTokens: 0,
    outputTokens: 0,
    artifactRefs: [],
    errorMessage: null,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    endedAt: null,
  };
}

function buildTestTask(params: {
  requestId: string;
  jobId: string;
  hostId?: string;
  status?: RemoteTask['status'];
}): RemoteTask {
  const now = '2026-12-24T00:00:00.000Z';
  return {
    jobId: params.jobId,
    requestId: params.requestId,
    hostId: params.hostId ?? 'host-1',
    toolName: 'coding.run_task',
    domain: 'coding',
    status: params.status ?? 'queued',
    summary: '',
    artifactRefs: [],
    createdAt: now,
    updatedAt: now,
    expiresAt: '2026-12-24T01:00:00.000Z',
  };
}

async function waitForCondition(
  condition: () => boolean,
  timeoutMs = 2_500,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!condition()) {
    throw new Error(`condition not met within ${timeoutMs}ms`);
  }
}

describe('T7 submit intent idempotency & failover fencing', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-t07-submit-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it.each(['timeout', 'http_503'] as const)(
    'keeps Host 2 untouched when Host 1 may have accepted (%s) and reconciles only Host 1',
    async (failureKind) => {
      const clock = createFixedClock('2026-12-24T00:00:00.000Z');
      const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
      store.init();
      acquireTestLease(store);

      let host1Tries = 0;
      const host1 = new SubmitFakeHost('host-1', (args, host) => {
        host1Tries += 1;
        if (host1Tries === 1) {
          // The host ACCEPTED the job before the response was lost.
          host.accept(args, 'host1');
          if (failureKind === 'timeout') {
            const timeout = new Error('request timeout');
            timeout.name = 'TimeoutError';
            throw timeout;
          }
          return {
            success: false,
            error: 'HTTP 503 service unavailable',
          };
        }
        return host.reply(args);
      });
      const host2 = new SubmitFakeHost('host-2', (args, host) => host.reply(args));

      const registry = hostRegistryFor(clock, [host1, host2]);
      const coordinator = new RemoteTaskCoordinator({
        brainStore: store,
        hostRegistry: registry,
        clock,
        callbackUrl: 'https://instabox.sh/api/webhooks/mcp_host',
      });

      await expect(
        coordinator.submitTask({
          requestId: 'req-ambiguous-timeout',
          toolName: 'coding.run_task',
          domain: 'coding',
        }),
      ).rejects.toThrow();

      const intentBefore = (store as unknown as { getSubmitIntent(requestId: string): Record<string, unknown> | null }).getSubmitIntent(
        'req-ambiguous-timeout',
      );
      expect(intentBefore).toMatchObject({
        requestId: 'req-ambiguous-timeout',
        hostId: 'host-1',
        attempt: 1,
        status: 'ambiguous',
      });
      expect(host2.submitCalls).toHaveLength(0);
      expect(registry.isInCooldown('host-2', clock.nowMs())).toBe(false);
      expect(registry.isInCooldown('host-1', clock.nowMs())).toBe(false);
      expect(store.getRemoteTaskByRequestId('req-ambiguous-timeout')).toBeNull();

      const reconcileResult = await (
        coordinator as unknown as { reconcileSubmitIntents(): Promise<{ reconciled: number; accepted: number }> }
      ).reconcileSubmitIntents();
      expect(reconcileResult).toMatchObject({ reconciled: 1, accepted: 1 });

      expect(host1.submitCalls).toHaveLength(2);
      expect(host2.submitCalls).toHaveLength(0);
      expect(host1.submitCalls[1]).toMatchObject({
        requestId: 'req-ambiguous-timeout',
        attempt: 1,
      });
      expect(host1.executions).toBe(1);
      expect(host1.jobsByRequest.size).toBe(1);

      const intentAfter = (store as unknown as { getSubmitIntent(requestId: string): Record<string, unknown> | null }).getSubmitIntent(
        'req-ambiguous-timeout',
      );
      expect(intentAfter).toMatchObject({
        status: 'accepted',
        hostId: 'host-1',
        attempt: 1,
        jobId: host1.jobsByRequest.get('req-ambiguous-timeout'),
      });
      expect(store.listActiveRemoteTasks()).toHaveLength(1);
      expect(store.listAgentSessions({ limit: 10 })).toHaveLength(1);
      expect(store.getRemoteTaskByRequestId('req-ambiguous-timeout')).toMatchObject({
        requestId: 'req-ambiguous-timeout',
        hostId: 'host-1',
      });
      store.close();
    },
  );

  it.each(['machine_cooldown', 'http_400', 'econnrefused'] as const)(
    'fails over with attempt + 1 only when Host 1 is definitively not accepted (%s)',
    async (failureKind) => {
      const clock = createFixedClock('2026-12-24T00:00:00.000Z');
      const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, `brain-${failureKind}.sqlite`), clock });
      store.init();
      acquireTestLease(store);

      const host1 = new SubmitFakeHost('host-1', () => {
        if (failureKind === 'machine_cooldown') {
          return { success: false, error: 'machine_cooldown' };
        }
        if (failureKind === 'http_400') {
          return { success: false, error: 'HTTP 400 validation_error' };
        }
        throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:4102'), {
          code: 'ECONNREFUSED',
        });
      });
      const host2 = new SubmitFakeHost('host-2', (args, host) => host.reply(args));

      const registry = hostRegistryFor(clock, [host1, host2]);
      const coordinator = new RemoteTaskCoordinator({
        brainStore: store,
        hostRegistry: registry,
        clock,
        callbackUrl: 'https://instabox.sh/api/webhooks/mcp_host',
      });

      const submitted = await coordinator.submitTask({
        requestId: `req-definite-${failureKind}`,
        toolName: 'coding.run_task',
        domain: 'coding',
      });

      expect(submitted.hostId).toBe('host-2');
      expect(host1.submitCalls).toHaveLength(1);
      expect(host2.submitCalls).toHaveLength(1);
      expect(host2.submitCalls[0]).toMatchObject({
        requestId: `req-definite-${failureKind}`,
        attempt: 2,
      });

      const intent = (store as unknown as { getSubmitIntent(requestId: string): Record<string, unknown> | null }).getSubmitIntent(
        `req-definite-${failureKind}`,
      );
      expect(intent).toMatchObject({
        status: 'accepted',
        hostId: 'host-2',
        attempt: 2,
        jobId: host2.jobsByRequest.get(`req-definite-${failureKind}`),
      });
      expect(intent?.lastError).toBeTruthy();
      expect(store.getRemoteTaskByRequestId(`req-definite-${failureKind}`)).toMatchObject({
        hostId: 'host-2',
      });
      store.close();
    },
  );

  it('records definitely_not_accepted when the only host rejects before creating a task', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain-single.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    const host1 = new SubmitFakeHost('host-1', () => ({ success: false, error: 'machine_cooldown' }));
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      hostRegistry: hostRegistryFor(clock, [host1]),
      clock,
    });

    await expect(
      coordinator.submitTask({
        requestId: 'req-single-definite',
        toolName: 'coding.run_task',
        domain: 'coding',
      }),
    ).rejects.toThrow();

    expect(
      (store as unknown as { getSubmitIntent(requestId: string): Record<string, unknown> | null }).getSubmitIntent(
        'req-single-definite',
      ),
    ).toMatchObject({
      status: 'definitely_not_accepted',
      hostId: 'host-1',
      attempt: 1,
    });
    expect(host1.submitCalls[0]).toMatchObject({ requestId: 'req-single-definite', attempt: 1 });
    store.close();
  });

  it('reconciles a prepared/ambiguous intent after Brain SQLite reopen and host jobs reload with one execution', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'brain-crash.sqlite');
    const hostStatePath = path.join(tmpDir, 'host-jobs.json');

    const store1 = new SqliteBrainStore({ dbPath, clock });
    store1.init();
    acquireTestLease(store1);

    const host1Before = new SubmitFakeHost('host-1', async (args, host) => {
      host.accept(args, 'host1');
      // Persist the host-side requestId index to emulate mcp-host jobs.json
      // being reloaded after a crash.
      await fs.writeFile(
        hostStatePath,
        JSON.stringify({ jobsByRequest: Object.fromEntries(host.jobsByRequest) }),
        'utf8',
      );
      throw new Error('socket hang up');
    });
    const coordinator1 = new RemoteTaskCoordinator({
      brainStore: store1,
      hostRegistry: hostRegistryFor(clock, [host1Before]),
      clock,
    });

    await expect(
      coordinator1.submitTask({
        requestId: 'req-crash-reconcile',
        toolName: 'coding.run_task',
        domain: 'coding',
      }),
    ).rejects.toThrow();
    store1.close();

    // Reload Brain SQLite and host jobs.json into a fresh coordinator/host.
    const persisted = JSON.parse(await fs.readFile(hostStatePath, 'utf8')) as {
      jobsByRequest: Record<string, string>;
    };
    const host1After = new SubmitFakeHost('host-1', (args, host) => host.reply(args));
    for (const [requestId, jobId] of Object.entries(persisted.jobsByRequest)) {
      host1After.jobsByRequest.set(requestId, jobId);
    }
    // Pre-populate executions from the persisted record: the accepted task has
    // already run once on the host.
    host1After.executions = Object.keys(persisted.jobsByRequest).length;

    const store2 = new SqliteBrainStore({ dbPath, clock });
    store2.init();
    acquireTestLease(store2);
    expect(
      (store2 as unknown as { getSubmitIntent(requestId: string): Record<string, unknown> | null }).getSubmitIntent(
        'req-crash-reconcile',
      ),
    ).toMatchObject({ status: 'ambiguous', hostId: 'host-1', attempt: 1 });

    const coordinator2 = new RemoteTaskCoordinator({
      brainStore: store2,
      hostRegistry: hostRegistryFor(clock, [host1After]),
      clock,
    });
    const reconciled = await (
      coordinator2 as unknown as { reconcileSubmitIntents(): Promise<{ reconciled: number; accepted: number }> }
    ).reconcileSubmitIntents();
    expect(reconciled).toMatchObject({ reconciled: 1, accepted: 1 });

    expect(host1After.submitCalls).toHaveLength(1);
    expect(host1After.submitCalls[0]).toMatchObject({
      requestId: 'req-crash-reconcile',
      attempt: 1,
    });
    expect(host1After.executions).toBe(1);
    expect(store2.listActiveRemoteTasks()).toHaveLength(1);
    expect(store2.listAgentSessions({ limit: 10 })).toHaveLength(1);
    expect(store2.getRemoteTaskByRequestId('req-crash-reconcile')).toMatchObject({
      jobId: 'job_host1_1',
      hostId: 'host-1',
    });
    store2.close();
  });

  it('reconciles a prepared intent that survived a crash before any submit response', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'brain-prepared.sqlite');
    const store1 = new SqliteBrainStore({ dbPath, clock });
    store1.init();
    acquireTestLease(store1);
    const storeAny = store1 as unknown as {
      createSubmitIntent(input: Record<string, unknown>): { created: boolean };
    };
    expect(
      storeAny.createSubmitIntent({
        requestId: 'req-prepared-crash',
        hostId: 'host-1',
        attempt: 1,
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'prepared before crash' },
        ttlMs: 60_000,
        callbackUrl: null,
        traceparent: null,
      }).created,
    ).toBe(true);
    store1.close();

    const store2 = new SqliteBrainStore({ dbPath, clock });
    store2.init();
    acquireTestLease(store2);
    expect(store2.getSubmitIntent('req-prepared-crash')).toMatchObject({
      status: 'prepared',
      hostId: 'host-1',
      attempt: 1,
    });
    const host1 = new SubmitFakeHost('host-1', (args, host) => host.reply(args));
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store2,
      hostRegistry: hostRegistryFor(clock, [host1]),
      clock,
    });
    await expect(coordinator.reconcileSubmitIntents()).resolves.toMatchObject({
      reconciled: 1,
      accepted: 1,
    });
    expect(host1.submitCalls).toHaveLength(1);
    expect(host1.submitCalls[0]).toMatchObject({
      requestId: 'req-prepared-crash',
      attempt: 1,
    });
    expect(store2.getSubmitIntent('req-prepared-crash')).toMatchObject({
      status: 'accepted',
      jobId: host1.jobsByRequest.get('req-prepared-crash'),
    });
    expect(store2.getRemoteTaskByRequestId('req-prepared-crash')).not.toBeNull();
    expect(store2.listAgentSessions({ limit: 10 })).toHaveLength(1);
    store2.close();
  });

  it('creates the independent intent table on v13 (T8 integrated) and preserves existing lease data without changing user_version', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const v13NewPath = path.join(tmpDir, 'v13-fresh.sqlite');
    const storeFresh = new SqliteBrainStore({ dbPath: v13NewPath, clock });
    storeFresh.init();
    expect(storeFresh.inspectPragmas().userVersion).toBe(13);
    const rawFresh = new DatabaseSync(v13NewPath);
    const tableFresh = rawFresh
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='remote_task_submit_intents'")
      .get() as { name: string } | undefined;
    rawFresh.close();
    expect(tableFresh?.name).toBe('remote_task_submit_intents');
    storeFresh.close();

    const v13Path = path.join(tmpDir, 'v13.sqlite');
    const store13 = new SqliteBrainStore({ dbPath: v13Path, clock });
    store13.init();
    acquireTestLease(store13);
    store13.createRemoteTaskIdempotent({
      jobId: 'job_legacy_v13',
      requestId: 'req_legacy_v13',
      hostId: 'host-1',
      toolName: 'coding.run_task',
      domain: 'coding',
      status: 'queued',
      summary: 'legacy',
      artifactRefs: [],
      approvalId: null,
      errorMessage: null,
      createdAt: '2026-12-24T00:00:00.000Z',
      updatedAt: '2026-12-24T00:00:00.000Z',
      expiresAt: '2026-12-24T01:00:00.000Z',
    });
    store13.close();

    const raw13 = new DatabaseSync(v13Path);
    raw13.exec(`
      UPDATE remote_tasks
      SET lease_owner = 'lease_t8_existing',
          lease_expires_at = '2026-12-24T00:10:00.000Z',
          heartbeat_at = '2026-12-24T00:00:00.000Z',
          attempt = 4,
          fencing_epoch = 7,
          checkpoint_seq = 9,
          checkpoint_json = '{"seq":9}'
      WHERE job_id = 'job_legacy_v13';
    `);
    raw13.close();

    const reopened = new SqliteBrainStore({ dbPath: v13Path, clock });
    reopened.init();
    expect(reopened.inspectPragmas().userVersion).toBe(13);
    const rawCheck = new DatabaseSync(v13Path);
    const intentTable = rawCheck
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='remote_task_submit_intents'")
      .get() as { name: string } | undefined;
    const leaseRow = rawCheck
      .prepare(
        'SELECT lease_owner, lease_expires_at, attempt, fencing_epoch, checkpoint_seq, checkpoint_json FROM remote_tasks WHERE job_id = ?',
      )
      .get('job_legacy_v13') as Record<string, unknown> | undefined;
    rawCheck.close();
    expect(intentTable?.name).toBe('remote_task_submit_intents');
    expect(leaseRow).toMatchObject({
      lease_owner: 'lease_t8_existing',
      lease_expires_at: '2026-12-24T00:10:00.000Z',
      attempt: 4,
      fencing_epoch: 7,
      checkpoint_seq: 9,
      checkpoint_json: '{"seq":9}',
    });
    reopened.close();
  });

  it('F1 startup: a real RemoteTaskReconcileScheduler wakes for a pending submit intent with zero remote_tasks and reconciles immediately', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const dbPath = path.join(tmpDir, 'f1-startup.sqlite');
    const storeBefore = new SqliteBrainStore({ dbPath, clock });
    storeBefore.init();
    acquireTestLease(storeBefore);
    expect(
      storeBefore.createSubmitIntent({
        requestId: 'req-f1-startup',
        hostId: 'host-1',
        attempt: 1,
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { prompt: 'prepared before crash' },
        ttlMs: 60_000,
        callbackUrl: null,
        traceparent: null,
      }).created,
    ).toBe(true);
    storeBefore.close();

    const store = new SqliteBrainStore({ dbPath, clock });
    store.init();
    acquireTestLease(store);
    const host1 = new SubmitFakeHost('host-1', (args, host) => host.reply(args));
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      hostRegistry: hostRegistryFor(clock, [host1]),
      clock,
    });
    const scheduler = new RemoteTaskReconcileScheduler({
      hasActiveTasks: () =>
        store.listActiveRemoteTasks().length > 0 ||
        store.listPendingSubmitIntents().length > 0,
      reconcile: async () => {
        await coordinator.reconcileSubmitIntents();
      },
      intervalMs: 60_000,
    });
    try {
      expect(store.listActiveRemoteTasks()).toHaveLength(0);
      expect(store.listPendingSubmitIntents()).toHaveLength(1);
      expect(scheduler.syncRunningState()).toBe(true);
      expect(scheduler.isRunning()).toBe(true);

      // Mirrors apps/brain/src/main.ts startup: pending intent triggers one
      // immediate tickOnce instead of waiting for the 60s timer interval.
      const immediateTick = scheduler.tickOnce();
      await immediateTick;

      expect(host1.submitCalls).toHaveLength(1);
      expect(host1.submitCalls[0]).toMatchObject({
        requestId: 'req-f1-startup',
        attempt: 1,
      });
      expect(store.getSubmitIntent('req-f1-startup')).toMatchObject({
        status: 'accepted',
        hostId: 'host-1',
        attempt: 1,
      });
      expect(store.listActiveRemoteTasks()).toHaveLength(1);
      expect(store.listAgentSessions({ limit: 10 })).toHaveLength(1);
    } finally {
      scheduler.dispose();
      store.close();
    }
  });

  it('F1 runtime: an idle real scheduler is woken by an ambiguous submit and reconciles the same host', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'f1-runtime.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    let host1Calls = 0;
    const host1 = new SubmitFakeHost('host-1', (args, host) => {
      host1Calls += 1;
      if (host1Calls === 1) {
        host.accept(args, 'host1');
        const timeout = new Error('request timeout after host accept');
        timeout.name = 'TimeoutError';
        throw timeout;
      }
      return host.reply(args);
    });
    const host2 = new SubmitFakeHost('host-2', (args, host) => host.reply(args));
    let scheduler: RemoteTaskReconcileScheduler | null = null;
    const coordinator = new RemoteTaskCoordinator({
      brainStore: store,
      hostRegistry: hostRegistryFor(clock, [host1, host2]),
      clock,
      onPendingSubmitIntent: () => scheduler?.syncRunningState(),
    });
    scheduler = new RemoteTaskReconcileScheduler({
      hasActiveTasks: () =>
        store.listActiveRemoteTasks().length > 0 ||
        store.listPendingSubmitIntents().length > 0,
      reconcile: async () => {
        await coordinator.reconcileSubmitIntents();
      },
      intervalMs: 50,
      getIntervalMs: () => 50,
    });
    try {
      expect(store.listActiveRemoteTasks()).toHaveLength(0);
      expect(scheduler.isRunning()).toBe(false);

      await expect(
        coordinator.submitTask({
          requestId: 'req-f1-runtime',
          toolName: 'coding.run_task',
          domain: 'coding',
        }),
      ).rejects.toThrow();
      expect(store.getSubmitIntent('req-f1-runtime')).toMatchObject({
        status: 'ambiguous',
        hostId: 'host-1',
        attempt: 1,
      });
      expect(host2.submitCalls).toHaveLength(0);
      expect(scheduler.isRunning()).toBe(true);

      await waitForCondition(
        () => store.getSubmitIntent('req-f1-runtime')?.status === 'accepted',
      );
      expect(host1.submitCalls).toHaveLength(2);
      expect(host1.submitCalls[1]).toMatchObject({
        requestId: 'req-f1-runtime',
        attempt: 1,
      });
      expect(host1.executions).toBe(1);
      expect(host2.submitCalls).toHaveLength(0);
      expect(store.listAgentSessions({ limit: 10 })).toHaveLength(1);
    } finally {
      scheduler.dispose();
      store.close();
    }
  });

  it('F3: acceptRemoteTaskSubmitIntent guards intent existence/status/host/attempt and is idempotent only for the same jobId', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'f3-guards.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    try {
      store.createSubmitIntent({
        requestId: 'req-f3-guard',
        hostId: 'host-1',
        attempt: 1,
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
        ttlMs: 60_000,
        callbackUrl: null,
        traceparent: null,
      });

      expect(() =>
        store.acceptRemoteTaskSubmitIntent({
          requestId: 'req-f3-guard',
          hostId: 'host-2',
          attempt: 2,
          task: buildTestTask({
            requestId: 'req-f3-guard',
            jobId: 'job_f3_wrong_host',
            hostId: 'host-2',
          }),
          buildSession: buildTestSession,
        }),
      ).toThrow(/host\/attempt mismatch/i);
      expect(store.getSubmitIntent('req-f3-guard')).toMatchObject({
        status: 'prepared',
        hostId: 'host-1',
        attempt: 1,
        jobId: null,
      });
      expect(store.getRemoteTaskByRequestId('req-f3-guard')).toBeNull();

      const accepted = store.acceptRemoteTaskSubmitIntent({
        requestId: 'req-f3-guard',
        hostId: 'host-1',
        attempt: 1,
        task: buildTestTask({ requestId: 'req-f3-guard', jobId: 'job_f3_ok', hostId: 'host-1' }),
        buildSession: buildTestSession,
      });
      expect(accepted).toMatchObject({ created: true, sessionCreated: true });
      expect(accepted.intent).toMatchObject({
        status: 'accepted',
        hostId: 'host-1',
        attempt: 1,
        jobId: 'job_f3_ok',
      });

      const idempotentReplay = store.acceptRemoteTaskSubmitIntent({
        requestId: 'req-f3-guard',
        hostId: 'host-1',
        attempt: 1,
        task: buildTestTask({ requestId: 'req-f3-guard', jobId: 'job_f3_ok', hostId: 'host-1' }),
        buildSession: buildTestSession,
      });
      expect(idempotentReplay).toMatchObject({ created: false, sessionCreated: false });
      expect(idempotentReplay.task.jobId).toBe('job_f3_ok');
      expect(idempotentReplay.session.sessionId).toBe(accepted.session.sessionId);

      expect(() =>
        store.acceptRemoteTaskSubmitIntent({
          requestId: 'req-f3-guard',
          hostId: 'host-1',
          attempt: 1,
          task: buildTestTask({
            requestId: 'req-f3-guard',
            jobId: 'job_f3_conflict',
            hostId: 'host-1',
          }),
          buildSession: buildTestSession,
        }),
      ).toThrow(/already accepted|conflict/i);
      expect(store.getSubmitIntent('req-f3-guard')).toMatchObject({
        status: 'accepted',
        hostId: 'host-1',
        attempt: 1,
        jobId: 'job_f3_ok',
      });
      expect(store.listAgentSessions({ limit: 10 })).toHaveLength(1);

      expect(() =>
        store.acceptRemoteTaskSubmitIntent({
          requestId: 'req-f3-missing',
          hostId: 'host-1',
          attempt: 1,
          task: buildTestTask({ requestId: 'req-f3-missing', jobId: 'job_f3_missing' }),
          buildSession: buildTestSession,
        }),
      ).toThrow(/submit intent not found/i);
      expect(store.getRemoteTaskByRequestId('req-f3-missing')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('F3: acceptRemoteTaskSubmitIntent rejects non-acceptable intent states without materializing a task', () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'f3-state.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    try {
      store.createSubmitIntent({
        requestId: 'req-f3-definite',
        hostId: 'host-1',
        attempt: 1,
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
        ttlMs: 60_000,
        callbackUrl: null,
        traceparent: null,
      });
      expect(
        store.markSubmitIntentDefinitelyNotAccepted(
          'req-f3-definite',
          'host-1',
          1,
          'machine_cooldown',
        ),
      ).toBe(true);

      expect(() =>
        store.acceptRemoteTaskSubmitIntent({
          requestId: 'req-f3-definite',
          hostId: 'host-1',
          attempt: 1,
          task: buildTestTask({ requestId: 'req-f3-definite', jobId: 'job_f3_definite' }),
          buildSession: buildTestSession,
        }),
      ).toThrow(/non-acceptable state|not prepared/i);
      expect(store.getSubmitIntent('req-f3-definite')).toMatchObject({
        status: 'definitely_not_accepted',
        jobId: null,
      });
      expect(store.getRemoteTaskByRequestId('req-f3-definite')).toBeNull();
    } finally {
      store.close();
    }
  });

  it('F4: reconcileSubmitIntents does not emit session.started when the host already reports a terminal status', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    for (const terminalStatus of ['completed', 'failed', 'cancelled'] as const) {
      const store = new SqliteBrainStore({
        dbPath: path.join(tmpDir, `f4-${terminalStatus}.sqlite`),
        clock,
      });
      store.init();
      acquireTestLease(store);
      try {
        store.createSubmitIntent({
          requestId: `req-f4-${terminalStatus}`,
          hostId: 'host-1',
          attempt: 1,
          toolName: 'coding.run_task',
          domain: 'coding',
          arguments: {},
          ttlMs: 60_000,
          callbackUrl: null,
          traceparent: null,
        });
        const host = new SubmitFakeHost('host-1', (args, fakeHost) => {
          const accepted = fakeHost.accept(args, 'terminal');
          return fakeHost.reply(args, { ...accepted, status: terminalStatus });
        });
        const bus = new UnifiedProjectionBus();
        const events: Array<{ kind: string }> = [];
        bus.subscribe((event) => events.push(event));
        const coordinator = new RemoteTaskCoordinator({
          brainStore: store,
          hostRegistry: hostRegistryFor(clock, [host]),
          clock,
          projectionBus: bus,
        });

        await expect(coordinator.reconcileSubmitIntents()).resolves.toMatchObject({
          reconciled: 1,
          accepted: 1,
        });
        expect(store.getSubmitIntent(`req-f4-${terminalStatus}`)).toMatchObject({
          status: 'accepted',
        });
        expect(store.getRemoteTaskByRequestId(`req-f4-${terminalStatus}`)?.status).toBe(
          terminalStatus,
        );
        expect(events.filter((event) => event.kind === 'session.started')).toHaveLength(0);
        expect(store.listAgentSessions({ limit: 10 })).toHaveLength(1);
      } finally {
        store.close();
      }
    }

    const store = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'f4-queued.sqlite'), clock });
    store.init();
    acquireTestLease(store);
    try {
      store.createSubmitIntent({
        requestId: 'req-f4-queued',
        hostId: 'host-1',
        attempt: 1,
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
        ttlMs: 60_000,
        callbackUrl: null,
        traceparent: null,
      });
      const host = new SubmitFakeHost('host-1', (args, fakeHost) => fakeHost.reply(args));
      const bus = new UnifiedProjectionBus();
      const events: Array<{ kind: string }> = [];
      bus.subscribe((event) => events.push(event));
      const coordinator = new RemoteTaskCoordinator({
        brainStore: store,
        hostRegistry: hostRegistryFor(clock, [host]),
        clock,
        projectionBus: bus,
      });
      await expect(coordinator.reconcileSubmitIntents()).resolves.toMatchObject({
        reconciled: 1,
        accepted: 1,
      });
      expect(events.filter((event) => event.kind === 'session.started')).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it.each([
    {
      key: 'http_500_invalid_argument',
      errorText: 'HTTP 500: downstream invalid_argument',
    },
    {
      key: 'http_502_certificate',
      errorText: 'HTTP 502: upstream certificate expired',
    },
    {
      key: 'status_503_validation_error',
      errorText: 'validation_error at upstream gateway',
      statusCode: 503,
    },
    {
      key: 'status_504_bad_request',
      errorText: 'status 504 bad_request',
    },
  ])(
    'F5: classifies $key as ambiguous instead of failing over',
    async ({ key, errorText, statusCode }) => {
      const clock = createFixedClock('2026-12-24T00:00:00.000Z');
      const store = new SqliteBrainStore({
        dbPath: path.join(tmpDir, `f5-${key}.sqlite`),
        clock,
      });
      store.init();
      acquireTestLease(store);
      try {
        const host1 = new SubmitFakeHost('host-1', () => {
          if (statusCode !== undefined) {
            throw Object.assign(new Error(errorText), { status: statusCode });
          }
          return { success: false, error: errorText };
        });
        const host2 = new SubmitFakeHost('host-2', (args, host) => host.reply(args));
        const registry = hostRegistryFor(clock, [host1, host2]);
        const coordinator = new RemoteTaskCoordinator({
          brainStore: store,
          hostRegistry: registry,
          clock,
        });
        const requestId = `req-f5-${key}`;

        await expect(
          coordinator.submitTask({
            requestId,
            toolName: 'coding.run_task',
            domain: 'coding',
          }),
        ).rejects.toThrow();
        expect(host1.submitCalls).toHaveLength(1);
        expect(host2.submitCalls).toHaveLength(0);
        expect(store.getSubmitIntent(requestId)).toMatchObject({
          status: 'ambiguous',
          hostId: 'host-1',
          attempt: 1,
        });
        expect(store.getRemoteTaskByRequestId(requestId)).toBeNull();
        expect(registry.isInCooldown('host-1', clock.nowMs())).toBe(false);
        expect(registry.isInCooldown('host-2', clock.nowMs())).toBe(false);
      } finally {
        store.close();
      }
    },
  );

  it('T7 × T8: submit intent writes fail closed with LeaseLostError when no lease is held or lease is lost, and reconcileSubmitIntents does not swallow LeaseLostError', async () => {
    const clock = createFixedClock('2026-12-24T00:00:00.000Z');
    const store = new SqliteBrainStore({
      dbPath: path.join(tmpDir, 't7-t8-lease-fence.sqlite'),
      clock,
    });
    store.init();
    try {
      // 1. Without holding any lease, all T7 intent write methods must fail closed.
      expect(() =>
        store.createSubmitIntent({
          requestId: 'req-no-lease',
          hostId: 'host-1',
          attempt: 1,
          toolName: 'coding.run_task',
          domain: 'coding',
          arguments: {},
          ttlMs: 60_000,
          callbackUrl: null,
          traceparent: null,
        }),
      ).toThrow(LeaseLostError);
      expect(() =>
        store.markSubmitIntentAmbiguous('req-no-lease', 'host-1', 1, 'err'),
      ).toThrow(LeaseLostError);
      expect(() =>
        store.markSubmitIntentDefinitelyNotAccepted('req-no-lease', 'host-1', 1, 'err'),
      ).toThrow(LeaseLostError);
      expect(() =>
        store.prepareSubmitIntentNextAttempt('req-no-lease', 'host-2', 2, 1, 'err'),
      ).toThrow(LeaseLostError);

      // 2. Acquire lease, seed a pending intent, then release lease before mutations/reconcile.
      const leaseId = acquireTestLease(store);
      store.createSubmitIntent({
        requestId: 'req-lost-lease',
        hostId: 'host-1',
        attempt: 1,
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: {},
        ttlMs: 60_000,
        callbackUrl: null,
        traceparent: null,
      });
      store.releaseLease(leaseId);

      expect(() =>
        store.markSubmitIntentAmbiguous('req-lost-lease', 'host-1', 1, 'err'),
      ).toThrow(LeaseLostError);
      expect(() =>
        store.markSubmitIntentDefinitelyNotAccepted('req-lost-lease', 'host-1', 1, 'err'),
      ).toThrow(LeaseLostError);
      expect(() =>
        store.prepareSubmitIntentNextAttempt('req-lost-lease', 'host-2', 2, 1, 'err'),
      ).toThrow(LeaseLostError);
      expect(() =>
        store.acceptRemoteTaskSubmitIntent({
          requestId: 'req-lost-lease',
          hostId: 'host-1',
          attempt: 1,
          task: buildTestTask({ requestId: 'req-lost-lease', jobId: 'job_lost_lease' }),
          buildSession: buildTestSession,
        }),
      ).toThrow(LeaseLostError);
      expect(store.getSubmitIntent('req-lost-lease')?.status).toBe('prepared');

      // 3. reconcileSubmitIntents must propagate LeaseLostError rather than swallowing it as ambiguous.
      const host1 = new SubmitFakeHost('host-1', (args, host) => host.reply(args));
      const coordinator = new RemoteTaskCoordinator({
        brainStore: store,
        hostRegistry: hostRegistryFor(clock, [host1]),
        clock,
      });
      await expect(coordinator.reconcileSubmitIntents()).rejects.toThrow(LeaseLostError);
      expect(store.getSubmitIntent('req-lost-lease')?.status).toBe('prepared');
    } finally {
      store.close();
    }
  });
});