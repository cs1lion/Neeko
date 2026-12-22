import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileMemoryStore } from '@neeko/memory';
import type { BrainDeltaEvent, Clock } from '@neeko/protocol';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { UnifiedProjectionBus } from '../projection-bus.js';
import { RemoteTaskCoordinator } from '../remote-task-coordinator.js';
import {
  AGNES_VIDEO_HOST_ID,
  AGNES_VIDEO_MODEL,
  AgnesVideo25FlashDriver,
  MediaVideoActionPlugin,
  resolveAgnesVideoRegionsFromEnv,
} from '../tools/agnes-video-plugin.js';

function createClock(iso = '2026-12-22T02:00:00.000Z'): Clock & { advance(ms: number): void } {
  let ms = Date.parse(iso);
  return {
    nowMs: () => ms,
    now: () => new Date(ms),
    nowIso: () => new Date(ms).toISOString(),
    advance: (delta: number) => {
      ms += delta;
    },
  };
}

function makeFakeMp4Bytes(): Uint8Array {
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypmp42', 'ascii'),
    crypto.randomBytes(256),
  ]);
}

describe('AgnesVideo25FlashDriver & external async job coordinator', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'neeko-agnes-video-'));
  });

  afterEach(async () => {
    await fsPromises.rm(tmpDir, { recursive: true, force: true });
  });

  it('normalizes trailing /v1 and deduplicates identical region origins', () => {
    const regions = resolveAgnesVideoRegionsFromEnv({
      NEEKO_AGNES_API_KEY: 'key-shared',
      NEEKO_AGNES_BASE_URL_INTL: 'https://apihub.agnes-ai.com/v1/',
      NEEKO_AGNES_BASE_URL_CN: 'https://api.agnes-ai.cn/v1',
    });
    expect(regions).toEqual([
      { name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: 'key-shared' },
      { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: 'key-shared' },
    ]);

    const deduped = resolveAgnesVideoRegionsFromEnv({
      NEEKO_AGNES_API_KEY: 'key-shared',
      NEEKO_AGNES_BASE_URL_INTL: 'https://api.agnes-ai.cn/v1',
      NEEKO_AGNES_BASE_URL_CN: 'https://api.agnes-ai.cn/',
    });
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.baseUrl).toBe('https://api.agnes-ai.cn');
  });

  it('falls back intl 503 -> cn, polls, downloads verified MP4, and emits terminal IM outbox card+media', async () => {
    const clock = createClock();
    const mp4Bytes = makeFakeMp4Bytes();
    const expectedSha = crypto.createHash('sha256').update(mp4Bytes).digest('hex');
    const calls: string[] = [];
    let pollCount = 0;

    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);

      if (url === 'https://apihub.agnes-ai.com/v1/videos') {
        return new Response(
          JSON.stringify({ code: 'video_queue_full', message: 'queue is full' }),
          { status: 503, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://api.agnes-ai.cn/v1/videos') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        expect(body).toEqual({
          model: AGNES_VIDEO_MODEL,
          prompt: 'sunset loft studio B-roll',
          seconds: '5',
          size: '720P',
          aspect_ratio: '16:9',
          n: 1,
        });
        return new Response(
          JSON.stringify({ id: 'task_cn_001', status: 'queued' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('https://api.agnes-ai.cn/agnesapi?')) {
        expect(url).toContain('task_id=task_cn_001');
        expect(url).toContain(`model_name=${AGNES_VIDEO_MODEL}`);
        pollCount += 1;
        if (pollCount === 1) {
          return new Response(
            JSON.stringify({ id: 'task_cn_001', status: 'in_progress', progress: 42 }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({
            id: 'task_cn_001',
            status: 'completed',
            progress: 100,
            url: 'https://cdn.agnes-ai.cn/videos/task_cn_001.mp4',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === 'https://cdn.agnes-ai.cn/videos/task_cn_001.mp4') {
        return new Response(mp4Bytes, {
          status: 200,
          headers: {
            'content-type': 'video/mp4',
            'content-length': String(mp4Bytes.byteLength),
          },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'brain.sqlite'), clock });
    const memoryStore = new FileMemoryStore({ rootDir: path.join(tmpDir, 'memory'), clock });
    const projectionBus = new UnifiedProjectionBus({ maxHistory: 50 });
    const artifactsRoot = path.join(tmpDir, 'artifacts');

    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [
        { name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: 'secret-intl-key' },
        { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: 'secret-cn-key' },
      ],
      artifactsRoot,
      clock,
      fetchFn: fakeFetch,
      validateDownloadUrl: async () => {},
      pollIntervalMs: 1_000,
    });
    const coordinator = new RemoteTaskCoordinator({
      brainStore,
      externalDrivers: [driver],
      clock,
      projectionBus,
    });
    const plugin = new MediaVideoActionPlugin({
      driver,
      coordinator,
      brainStore,
    });

    // Approval required by default.
    const genDescriptor = plugin.actions.find((a) => a.name === 'media.generate_video')!;
    expect(genDescriptor.requiresApproval).toBe(true);

    const brain = new GovernedBrain({
      brainStore,
      memoryStore,
      clock,
      workerId: 'video-test',
      remoteTaskCoordinator: coordinator,
      projectionBus,
      mindStrategy: 'fast_only',
    });
    const deltas: BrainDeltaEvent[] = [];
    brain.onDelta((events) => {
      deltas.push(...events);
    });

    await brain.start();
    try {
      const exec = await plugin.execute({
        actionName: 'media.generate_video',
        arguments: { prompt: 'sunset loft studio B-roll', seconds: 5, aspect_ratio: '16:9', request_id: 'req_vid_1' },
        approvalId: 'appr_1',
      });
      expect(exec.success).toBe(true);
      const jobId = String((exec.data as Record<string, unknown>).jobId);
      expect((exec.data as Record<string, unknown>).region).toBe('cn');

      // Idempotent replay: same request_id returns same jobId without extra upstream POST.
      const replay = await plugin.execute({
        actionName: 'media.generate_video',
        arguments: { prompt: 'sunset loft studio B-roll', seconds: 5, aspect_ratio: '16:9', request_id: 'req_vid_1' },
        approvalId: 'appr_2',
      });
      expect(replay.success).toBe(true);
      expect((replay.data as Record<string, unknown>).jobId).toBe(jobId);
      expect((replay.data as Record<string, unknown>).reused).toBe(true);
      expect(calls.filter((c) => c.startsWith('POST '))).toHaveLength(2); // 1 intl + 1 cn

      // Usage recorded once.
      expect(brainStore.getDailyMediaUsage(driver.getCurrentDateStr(), 'video').seconds).toBe(5);

      // Before nextPollAtMs, reconcile is a no-op.
      await brain.reconcileRemoteTasks();
      expect(pollCount).toBe(0);

      // First poll: in_progress (42%) -> running.
      clock.advance(1_100);
      await brain.reconcileRemoteTasks();
      expect(pollCount).toBe(1);
      expect(brainStore.getRemoteTask(jobId)?.status).toBe('running');

      // Second poll: completed -> downloads MP4 -> terminal IM outbox with feishuCard + feishuMedia.
      clock.advance(1_100);
      await brain.reconcileRemoteTasks();
      expect(pollCount).toBe(2);

      const finalTask = brainStore.getRemoteTask(jobId)!;
      expect(finalTask.status).toBe('completed');
      expect(finalTask.artifactRefs[0]?.uri).toBe(
        `/artifacts/media/${jobId}/video.mp4#sha256=${expectedSha}`,
      );
      expect(brainStore.getAgentSessionByJobId(jobId)?.status).toBe('completed');
      expect(brainStore.getAgentSessionByJobId(jobId)?.mode).toBe('media');

      const diskBytes = await fsPromises.readFile(path.join(artifactsRoot, 'media', jobId, 'video.mp4'));
      expect(crypto.createHash('sha256').update(diskBytes).digest('hex')).toBe(expectedSha);

      const outboxEvents = deltas.filter((d) => d.kind === 'outbox.message');
      expect(outboxEvents.length).toBeGreaterThanOrEqual(1);
      const terminalOutbox = outboxEvents.at(-1);
      expect(terminalOutbox?.kind).toBe('outbox.message');
      if (terminalOutbox?.kind === 'outbox.message') {
        expect(terminalOutbox.message.metadata?.feishuCard).toBeDefined();
        expect(terminalOutbox.message.metadata?.feishuMedia).toEqual({
          kind: 'video',
          jobId,
          fileName: 'video.mp4',
          sha256: expectedSha,
          byteLength: mp4Bytes.byteLength,
          durationSec: 5,
        });
      }
    } finally {
      await brain.stop();
    }
  });

  it('persists queued creation retry across Brain restart and enforces daily quota, cancel, and redaction', async () => {
    const clock = createClock();
    const dbPath = path.join(tmpDir, 'restart.sqlite');
    const artifactsRoot = path.join(tmpDir, 'artifacts-restart');
    const mp4Bytes = makeFakeMp4Bytes();
    const secret = 'sk-agnes-super-secret-token';
    let createCalls = 0;

    const createDriver = (store: SqliteBrainStore) =>
      new AgnesVideo25FlashDriver({
        brainStore: store,
        regions: [{ name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: secret }],
        artifactsRoot,
        clock,
        dailySecondsLimit: 10,
        pollIntervalMs: 500,
        createRetryBaseMs: 1_000,
        validateDownloadUrl: async () => {},
        fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          if (init?.method === 'POST' && url.endsWith('/v1/videos')) {
            createCalls += 1;
            if (createCalls === 1) {
              return new Response(`queue full for ${secret}`, { status: 503 });
            }
            return new Response(JSON.stringify({ id: 'task_retry_ok' }), { status: 200 });
          }
          if (url.includes('/agnesapi?')) {
            return new Response(
              JSON.stringify({
                id: 'task_retry_ok',
                status: 'completed',
                url: 'https://cdn.agnes-ai.com/ok.mp4',
              }),
              { status: 200 },
            );
          }
          if (url === 'https://cdn.agnes-ai.com/ok.mp4') {
            return new Response(mp4Bytes, { status: 200 });
          }
          throw new Error(`Unexpected URL ${url}`);
        }) as typeof fetch,
      });

    // Boot #1: initial submit hits 503 -> returns queued immediately (retryingCreation: true).
    const store1 = new SqliteBrainStore({ dbPath, clock });
    let jobId1 = '';
    try {
      store1.init();
      expect(store1.inspectPragmas().userVersion).toBeGreaterThanOrEqual(12);
      const driver1 = createDriver(store1);
      const coord1 = new RemoteTaskCoordinator({ brainStore: store1, externalDrivers: [driver1], clock });
      const plugin1 = new MediaVideoActionPlugin({ driver: driver1, coordinator: coord1, brainStore: store1 });

      const res1 = await plugin1.execute({
        actionName: 'media.generate_video',
        arguments: { prompt: 'clip 1', seconds: 6, request_id: 'req_r1' },
        approvalId: 'appr_r1',
      });
      expect(res1.success).toBe(true);
      expect((res1.data as Record<string, unknown>).retryingCreation).toBe(true);
      jobId1 = String((res1.data as Record<string, unknown>).jobId);

      // Pending uncreated job reserves 6s of the 10s quota -> a second 6s clip must be rejected!
      const overQuota = await plugin1.execute({
        actionName: 'media.generate_video',
        arguments: { prompt: 'clip 2', seconds: 6, request_id: 'req_r2' },
        approvalId: 'appr_r2',
      });
      expect(overQuota.success).toBe(false);
      expect(overQuota.error).toBe('video_daily_quota_exceeded');
      expect(createCalls).toBe(1);

      // Secret must never appear in SQLite rows.
      const storedJob = store1.getExternalAsyncJob(jobId1)!;
      expect(JSON.stringify(storedJob)).not.toContain(secret);
    } finally {
      store1.close();
    }

    // Boot #2 (simulated restart): driver resumes creating -> polling -> completed.
    const store2 = new SqliteBrainStore({ dbPath, clock });
    try {
      store2.init();
      const driver2 = createDriver(store2);
      const coord2 = new RemoteTaskCoordinator({ brainStore: store2, externalDrivers: [driver2], clock });

      // Before backoff expires, create is not retried.
      await coord2.reconcileActiveTasks();
      expect(createCalls).toBe(1);

      // After backoff expires, create succeeds -> status running -> usage recorded once (6s).
      clock.advance(1_100);
      await coord2.reconcileActiveTasks();
      expect(createCalls).toBe(2);
      expect(store2.getRemoteTask(jobId1)?.status).toBe('running');
      expect(store2.getDailyMediaUsage(driver2.getCurrentDateStr(), 'video').seconds).toBe(6);

      // After pollIntervalMs, completes & downloads MP4.
      clock.advance(600);
      await coord2.reconcileActiveTasks();
      expect(store2.getRemoteTask(jobId1)?.status).toBe('completed');

      // Cancellation path for a queued external job (4s remaining quota).
      const plugin2 = new MediaVideoActionPlugin({ driver: driver2, coordinator: coord2, brainStore: store2 });
      const resCancel = await plugin2.execute({
        actionName: 'media.generate_video',
        arguments: { prompt: 'cancel me', seconds: 4, request_id: 'req_cancel' },
        approvalId: 'appr_cancel',
      });
      expect(resCancel.success).toBe(true);
      const cancelJobId = String((resCancel.data as Record<string, unknown>).jobId);
      expect(store2.getRemoteTask(cancelJobId)?.hostId).toBe(AGNES_VIDEO_HOST_ID);
      const cancelOut = await coord2.cancelTask(cancelJobId, '不要了');
      expect(cancelOut.cancelled).toBe(true);
      expect(store2.getRemoteTask(cancelJobId)?.status).toBe('cancelled');
      expect(store2.getExternalAsyncJob(cancelJobId)?.phase).toBe('cancelled');
      expect(store2.getAgentSessionByJobId(cancelJobId)?.status).toBe('cancelled');
    } finally {
      store2.close();
    }
  });
});
