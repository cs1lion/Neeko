import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { FileMemoryStore, removeTreeRobust } from '@neeko/memory';
import {
  BrainDeltaEventSchema,
  ServerToClientMessageSchema,
  createFixedClock,
  type AgentSessionRecord,
  type ProjectionEvent,
} from '@neeko/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { UnifiedProjectionBus, projectSessionUpdate } from '../projection-bus.js';
import {
  RemoteTaskCoordinator,
  type McpActionCaller,
} from '../remote-task-coordinator.js';
import { SessionMonitor } from '../session-monitor.js';
import { acquireTestLease } from './test-lease.js';

function makeSession(overrides: Partial<AgentSessionRecord> = {}): AgentSessionRecord {
  return {
    sessionId: 'sess_snapshot_1',
    jobId: 'job_snapshot_1',
    requestId: 'req_snapshot_1',
    hostId: 'simbox',
    mode: 'coding',
    status: 'running',
    title: 'coding.run_task',
    summary: '正在运行快照测试',
    worktreePath: null,
    approvalId: null,
    costUsdMicros: 0,
    budgetUsdMicros: null,
    inputTokens: 0,
    outputTokens: 0,
    artifactRefs: [],
    errorMessage: null,
    createdAt: '2026-12-14T04:00:00.000Z',
    updatedAt: '2026-12-14T04:00:00.000Z',
    endedAt: null,
    ...overrides,
  };
}

describe('M1.1 session projection wiring', () => {
  const tmpDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tmpDirs.splice(0)) {
      await removeTreeRobust(dir);
    }
  });

  it('submitTask auto-creates agent_sessions and emits session.started in <2ms, idempotently', async () => {
    const clock = createFixedClock('2026-12-14T04:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);
    const bus = new UnifiedProjectionBus();

    let anchorMs = 0;
    const events: Array<{ event: ProjectionEvent; atMs: number }> = [];
    bus.subscribe((event) => {
      events.push({ event, atMs: performance.now() });
    });

    const mcpCaller: McpActionCaller = {
      invokeControlTool: async (toolName, args) => {
        if (toolName !== 'tasks.submit') {
          return { isError: true, text: `unexpected control tool ${toolName}` };
        }
        anchorMs = performance.now();
        const requestId = String(args['requestId']);
        return {
          isError: false,
          text: JSON.stringify({
            jobId: requestId === 'req_warmup' ? 'job_warmup' : 'job_remote_1',
            requestId,
            status: 'queued',
            acceptedAt: clock.nowIso(),
          }),
        };
      },
    };

    try {
      const coordinator = new RemoteTaskCoordinator({
        brainStore: store,
        mcpPlugin: mcpCaller,
        clock,
        hostId: 'simbox',
        projectionBus: bus,
      });

      // Warm up SQLite prepared statements / JIT so the measured submit reflects steady state.
      await coordinator.submitTask({
        requestId: 'req_warmup',
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      events.length = 0;

      const first = await coordinator.submitTask({
        requestId: 'req_remote_1',
        toolName: 'coding.run_task',
        domain: 'coding',
        arguments: { budgetUsd: 2.5 },
      });
      expect(first.jobId).toBe('job_remote_1');
      expect(first.created).toBe(true);

      const session = store.getAgentSessionByJobId('job_remote_1');
      expect(session).toMatchObject({
        sessionId: 'sess_job_remote_1',
        jobId: 'job_remote_1',
        requestId: 'req_remote_1',
        hostId: 'simbox',
        mode: 'coding',
        status: 'queued',
        title: 'coding.run_task',
        budgetUsdMicros: 2_500_000,
      });

      expect(events).toHaveLength(1);
      expect(events[0]?.event).toMatchObject({
        kind: 'session.started',
        sessionId: 'sess_job_remote_1',
        mode: 'coding',
        status: 'queued',
      });
      const emitLatencyMs = events[0]!.atMs - anchorMs;
      expect(emitLatencyMs).toBeGreaterThanOrEqual(0);
      expect(emitLatencyMs).toBeLessThan(2);

      // Retry with same requestId keeps the original job/session and emits nothing new.
      const retry = await coordinator.submitTask({
        requestId: 'req_remote_1',
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      expect(retry.created).toBe(false);
      expect(events).toHaveLength(1);
      expect(store.getAgentSession('sess_job_remote_1')?.jobId).toBe('job_remote_1');
    } finally {
      store.close();
    }
  });

  it('SessionMonitor auto-starts on session.started and auto-stops on terminal projection or drained poll', async () => {
    const clock = createFixedClock('2026-12-14T05:00:00.000Z');
    const store = new SqliteBrainStore({ dbPath: ':memory:', clock });
    store.init();
    acquireTestLease(store);
    const bus = new UnifiedProjectionBus();

    let pollCount = 0;
    const mcpCaller: McpActionCaller = {
      invokeControlTool: async (toolName, args) => {
        if (toolName === 'tasks.submit') {
          return {
            isError: false,
            text: JSON.stringify({
              jobId: 'job_mon_1',
              requestId: String(args['requestId']),
              status: 'running',
              acceptedAt: clock.nowIso(),
            }),
          };
        }
        pollCount += 1;
        return {
          isError: false,
          text: JSON.stringify({
            jobId: String(args['jobId']),
            status: 'completed',
            summary: '完成啦',
            artifactRefs: [],
            updatedAt: clock.nowIso(),
          }),
        };
      },
    };

    const monitor = new SessionMonitor({
      brainStore: store,
      mcpCaller,
      projectionBus: bus,
      clock,
      pollIntervalMs: 60_000,
    });

    try {
      // Zero active sessions -> never polling.
      expect(monitor.syncRunningState()).toBe(false);
      expect(monitor.isRunning()).toBe(false);

      const coordinator = new RemoteTaskCoordinator({
        brainStore: store,
        mcpPlugin: mcpCaller,
        clock,
        hostId: 'simbox',
        projectionBus: bus,
      });
      await coordinator.submitTask({
        requestId: 'req_mon_1',
        toolName: 'coding.run_task',
        domain: 'coding',
      });
      expect(monitor.isRunning()).toBe(true);

      // A terminal webhook/projection transition drains the last active session -> stop.
      projectSessionUpdate(store, bus, 'sess_job_mon_1', {
        status: 'completed',
        summary: '完成啦',
        updatedAt: clock.nowIso(),
        endedAt: clock.nowIso(),
      });
      expect(monitor.isRunning()).toBe(false);
      expect(pollCount).toBe(0);

      // Explicit poll that settles the last session also stops any running timer.
      store.upsertAgentSession(
        makeSession({ sessionId: 'sess_job_mon_2', jobId: 'job_mon_2', status: 'running' }),
      );
      monitor.start();
      expect(monitor.isRunning()).toBe(true);
      const polled = await monitor.pollOnce();
      expect(polled.polled).toBe(1);
      expect(polled.updated).toBe(1);
      expect(store.getAgentSession('sess_job_mon_2')?.status).toBe('completed');
      expect(monitor.isRunning()).toBe(false);
    } finally {
      monitor.dispose();
      store.close();
    }
  });

  it('getSnapshot carries activeAgentSessions + somaticPriming and schemas accept session.projected', async () => {
    const clock = createFixedClock('2026-12-14T06:00:00.000Z');
    const brainStore = new SqliteBrainStore({ dbPath: ':memory:', clock });
    brainStore.init();
    const preStartLease = acquireTestLease(brainStore);
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neeko-m11-snapshot-'));
    tmpDirs.push(tmpDir);
    const memoryStore = new FileMemoryStore({
      rootDir: path.join(tmpDir, 'memory'),
      clock,
    });
    await memoryStore.init();

    const ep = brainStore.appendEpisode({
      id: 'ep_m11_snapshot',
      modality: 'dialogue',
      source: 'user_im',
      role: 'user',
      channel: 'im',
      summary: '约定有空提醒练习写作',
      content: '主人说忙完记得提醒练习写作十分钟',
      origin: 'owner_trusted',
      tainted: false,
      createdAt: '2026-12-14T05:00:00.000Z',
    });
    brainStore.upsertMentalStateSlot({
      slotKey: 'relationship.open_loop',
      summaryText: '有空提醒练习写作十分钟',
      items: [
        {
          text: '练习写作十分钟',
          epistemicKind: 'observation',
          confidence: 0.95,
          episodeIds: [ep.id],
          resolved: false,
          updatedAt: clock.nowIso(),
        },
      ],
      provenanceEpisodeIds: [ep.id],
    });
    brainStore.upsertAgentSession(
      makeSession({
        sessionId: 'sess_snapshot_active',
        jobId: 'job_snapshot_active',
        status: 'running',
        summary: '正在敲键盘',
      }),
    );

    const brain = new GovernedBrain({ brainStore, memoryStore, clock });
    brainStore.releaseLease(preStartLease);
    await brain.start();
    try {
      const snapshot = await brain.getSnapshot();
      expect(snapshot.activeAgentSessions?.map((s) => s.sessionId)).toEqual([
        'sess_snapshot_active',
      ]);
      expect(snapshot.somaticPriming?.topOpenLoop).toContain('练习写作');

      const parsedSnapshot = ServerToClientMessageSchema.parse({
        protocolVersion: 1,
        serverEpoch: 'epoch_test',
        seq: 1,
        timestamp: clock.nowIso(),
        type: 'session.snapshot',
        snapshot,
      });
      expect(parsedSnapshot.type).toBe('session.snapshot');

      const projection: ProjectionEvent = {
        seq: 1,
        kind: 'session.started',
        sessionId: 'sess_snapshot_active',
        mode: 'coding',
        status: 'running',
        summary: '正在敲键盘',
        costUsdMicros: 0,
        approvalId: null,
        timestamp: clock.nowIso(),
      };
      const parsedDelta = BrainDeltaEventSchema.parse({
        kind: 'session.projected',
        projection,
        timestamp: clock.nowIso(),
      });
      expect(parsedDelta.kind).toBe('session.projected');
      const parsedMessage = ServerToClientMessageSchema.parse({
        protocolVersion: 1,
        serverEpoch: 'epoch_test',
        seq: 2,
        timestamp: clock.nowIso(),
        type: 'session.projected',
        projection,
      });
      expect(parsedMessage.type).toBe('session.projected');
    } finally {
      await brain.stop();
      brainStore.close();
    }
  });
});
