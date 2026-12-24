import { acquireTestLease } from './test-lease.js';
import crypto from 'node:crypto';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileMemoryStore } from '@neeko/memory';
import type { BrainDeltaEvent, Clock, RemoteTask } from '@neeko/protocol';
import { SqliteBrainStore } from '../brain-store.js';
import { GovernedBrain } from '../governed-brain.js';
import { UnifiedProjectionBus } from '../projection-bus.js';
import { RemoteTaskCoordinator } from '../remote-task-coordinator.js';
import {
  AGNES_VIDEO_DEFAULT_CN_ORIGIN,
  AGNES_VIDEO_DEFAULT_INTL_ORIGIN,
  AGNES_VIDEO_HOST_ID,
  AGNES_VIDEO_MODEL,
  AgnesVideo25FlashDriver,
  MediaVideoActionPlugin,
  resolveAgnesVideoRegionsFromEnv,
  type AgnesVideoRegionName,
} from '../tools/agnes-video-plugin.js';
import { assertUrlSafe } from '../tools/ssrf-guard.js';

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

const TEST_JOB_ID = 'job_1700000000000_abcd1234';

/**
 * Offline-safe download validator: reuses the real `assertUrlSafe` policy
 * (protocol, embedded credentials, private/loopback/metadata IP ranges) but
 * stubs DNS so hostnames do not perform real network lookups in unit tests.
 */
async function offlineValidateDownloadUrl(url: string): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    throw new Error('Video download URL must be a clean https:// URL');
  }
  await assertUrlSafe(parsed, async () => [{ address: '203.0.113.10', family: 4 }]);
}

function hasAuthorizationHeader(headers: Record<string, string> | undefined): boolean {
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === 'authorization');
}

function seedPollingJob(
  store: SqliteBrainStore,
  clock: Clock,
  jobId: string,
  providerTaskId: string,
  region: AgnesVideoRegionName,
): void {
  const nowIso = clock.nowIso();
  store.upsertExternalAsyncJob({
    jobId,
    driverId: AGNES_VIDEO_HOST_ID,
    phase: 'polling',
    providerTaskId,
    region,
    payloadJson: JSON.stringify({
      prompt: 'seeded clip',
      seconds: 5,
      aspectRatio: '16:9',
      dateStr: nowIso.slice(0, 10),
      usageRecorded: true,
      costUsdMicros: 0,
    }),
    resultJson: null,
    attempts: 1,
    nextPollAtMs: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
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

  it('registers only the intl region when only the shared API key is configured', () => {
    const regions = resolveAgnesVideoRegionsFromEnv({
      NEEKO_AGNES_API_KEY: 'key-shared',
    });
    expect(regions).toEqual([
      { name: 'intl', baseUrl: AGNES_VIDEO_DEFAULT_INTL_ORIGIN, apiKey: 'key-shared' },
    ]);
  });

  it('registers cn when an explicit CN key or CN base URL is provided', () => {
    const byKey = resolveAgnesVideoRegionsFromEnv({
      NEEKO_AGNES_API_KEY: 'key-shared',
      NEEKO_AGNES_API_KEY_CN: 'key-cn-only',
    });
    expect(byKey).toEqual([
      { name: 'intl', baseUrl: AGNES_VIDEO_DEFAULT_INTL_ORIGIN, apiKey: 'key-shared' },
      { name: 'cn', baseUrl: AGNES_VIDEO_DEFAULT_CN_ORIGIN, apiKey: 'key-cn-only' },
    ]);

    const byBase = resolveAgnesVideoRegionsFromEnv({
      NEEKO_AGNES_API_KEY: 'key-shared',
      NEEKO_AGNES_BASE_URL_CN: 'https://api.agnes-ai.cn/v1',
    });
    expect(byBase).toEqual([
      { name: 'intl', baseUrl: AGNES_VIDEO_DEFAULT_INTL_ORIGIN, apiKey: 'key-shared' },
      { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: 'key-shared' },
    ]);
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
      acquireTestLease(store1);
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
      acquireTestLease(store2);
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

  it('keeps retrying on intl 503 + cn 401, then creates on the next round and downloads MP4', async () => {
    const clock = createClock();
    const mp4Bytes = makeFakeMp4Bytes();
    const expectedSha = crypto.createHash('sha256').update(mp4Bytes).digest('hex');
    const intlSecret = 'sk-intl-leaked-retry-001';
    const cnSecret = 'sk-cn-leaked-retry-002';
    let createCalls = 0;

    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/v1/videos')) {
        createCalls += 1;
        if (createCalls === 1) {
          return new Response(`queue full Bearer ${intlSecret}`, { status: 503 });
        }
        if (createCalls === 2) {
          expect(url).toBe('https://api.agnes-ai.cn/v1/videos');
          return new Response(`invalid token Bearer ${cnSecret}`, { status: 401 });
        }
        if (createCalls === 3) {
          // Round-2 retry starts at cn (attempts=1): cn still rejected with 401.
          expect(url).toBe('https://api.agnes-ai.cn/v1/videos');
          return new Response(`invalid token Bearer ${cnSecret}`, { status: 401 });
        }
        expect(url).toBe('https://apihub.agnes-ai.com/v1/videos');
        return new Response(JSON.stringify({ id: 'task_retry_ok' }), { status: 200 });
      }
      if (url.includes('/agnesapi?')) {
        return new Response(
          JSON.stringify({ id: 'task_retry_ok', status: 'completed', url: 'https://cdn.example.test/ok.mp4' }),
          { status: 200 },
        );
      }
      if (url === 'https://cdn.example.test/ok.mp4') {
        return new Response(mp4Bytes, {
          status: 200,
          headers: { 'content-length': String(mp4Bytes.byteLength) },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'retry.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const artifactsRoot = path.join(tmpDir, 'artifacts-retry');
    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [
        { name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: intlSecret },
        { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: cnSecret },
      ],
      artifactsRoot,
      clock,
      fetchFn,
      validateDownloadUrl: async () => {},
      pollIntervalMs: 1_000,
      createRetryBaseMs: 1_000,
    });

    try {
    const first = await driver.initiateSubmission({
      jobId: TEST_JOB_ID,
      prompt: 'sunset B-roll',
      seconds: 5,
      aspectRatio: '16:9',
      dateStr: clock.nowIso().slice(0, 10),
    });
    expect(first.ok).toBe(true);
    expect(first.retryingCreation).toBe(true);
    expect(first.providerTaskId).toBeUndefined();
    let row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('creating');

    // Before backoff expires, reconcile stays idle.
    await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);
    expect(createCalls).toBe(2);

    // Backoff elapsed: second round fails over cn 401 -> intl 200 created.
    clock.advance(1_100);
    const second = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);
    expect(createCalls).toBe(4);
    expect(second.status).toBe('running');
    row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('polling');
    expect(row.providerTaskId).toBe('task_retry_ok');
    expect(row.region).toBe('intl');

    // Completed poll downloads and verifies the MP4 artifact.
    clock.advance(1_100);
    const third = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'running', summary: '' } as unknown as RemoteTask);
    expect(third.status).toBe('completed');
    const diskBytes = await fsPromises.readFile(path.join(artifactsRoot, 'media', TEST_JOB_ID, 'video.mp4'));
    expect(diskBytes.byteLength).toBe(mp4Bytes.byteLength);
    expect(crypto.createHash('sha256').update(diskBytes).digest('hex')).toBe(expectedSha);
    } finally {
      brainStore.close();
    }
  });

  it('fails fatally on 401/403 from every region and redacts bearer tokens', async () => {
    const clock = createClock();
    const intlSecret = 'sk-intl-leaked-401';
    const cnSecret = 'sk-cn-leaked-403';
    const calls: string[] = [];

    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === 'https://apihub.agnes-ai.com/v1/videos') {
        return new Response(`unauthorized Bearer ${intlSecret}`, { status: 401 });
      }
      if (url === 'https://api.agnes-ai.cn/v1/videos') {
        return new Response(`forbidden Bearer ${cnSecret}`, { status: 403 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'fail.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [
        { name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: intlSecret },
        { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: cnSecret },
      ],
      artifactsRoot: path.join(tmpDir, 'artifacts-fail'),
      clock,
      fetchFn,
      validateDownloadUrl: async () => {},
    });

    try {
    const res = await driver.initiateSubmission({
      jobId: TEST_JOB_ID,
      prompt: 'clip',
      seconds: 5,
      aspectRatio: '16:9',
      dateStr: clock.nowIso().slice(0, 10),
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('401');
    expect(res.error).toContain('403');
    expect(res.error ?? '').not.toContain(intlSecret);
    expect(res.error ?? '').not.toContain(cnSecret);

    const row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('failed');
    expect(JSON.stringify(row)).not.toContain(intlSecret);
    expect(JSON.stringify(row)).not.toContain(cnSecret);
    } finally {
      brainStore.close();
    }
  });

  it('returns fatal immediately on 400 without probing the cn region', async () => {
    const clock = createClock();
    const intlSecret = 'sk-intl-leaked-400';
    const calls: string[] = [];

    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === 'https://apihub.agnes-ai.com/v1/videos') {
        return new Response(`bad request Bearer ${intlSecret}`, { status: 400 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'bad.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [
        { name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: intlSecret },
        { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: 'sk-cn-unused' },
      ],
      artifactsRoot: path.join(tmpDir, 'artifacts-bad'),
      clock,
      fetchFn,
      validateDownloadUrl: async () => {},
    });

    try {
    const res = await driver.initiateSubmission({
      jobId: TEST_JOB_ID,
      prompt: 'clip',
      seconds: 5,
      aspectRatio: '16:9',
      dateStr: clock.nowIso().slice(0, 10),
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('400');
    expect(calls.some((c) => c.includes('api.agnes-ai.cn'))).toBe(false);
    const row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('failed');
    } finally {
      brainStore.close();
    }
  });

  it('returns fatal immediately on 422 without probing the cn region', async () => {
    const clock = createClock();
    const intlSecret = 'sk-intl-leaked-422';
    const calls: string[] = [];

    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      if (url === 'https://apihub.agnes-ai.com/v1/videos') {
        return new Response(`unprocessable entity Bearer ${intlSecret}`, { status: 422 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'unprocessable.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [
        { name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: intlSecret },
        { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: 'sk-cn-unused-422' },
      ],
      artifactsRoot: path.join(tmpDir, 'artifacts-422'),
      clock,
      fetchFn,
      validateDownloadUrl: async () => {},
    });

    try {
    const res = await driver.initiateSubmission({
      jobId: TEST_JOB_ID,
      prompt: 'clip',
      seconds: 5,
      aspectRatio: '16:9',
      dateStr: clock.nowIso().slice(0, 10),
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('422');
    expect(calls.some((c) => c.includes('api.agnes-ai.cn'))).toBe(false);
    const row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('failed');
    } finally {
      brainStore.close();
    }
  });

  it('redacts signed query params, Bearer tokens, and region keys from create-failure errors and stored resultJson', async () => {
    const clock = createClock();
    const intlSecret = 'sk-intl-redact-secret';
    const cnSecret = 'sk-cn-redact-secret';

    const signedUrl =
      'https://cdn.example.test/clip.mp4?sig=secret-sig-123&Expires=12345&X-Amz-Signature=amz-secret&token=tok-secret-999';
    const leakyBody = `Bad request: ${signedUrl} Bearer ${intlSecret}`;

    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://apihub.agnes-ai.com/v1/videos') {
        return new Response(leakyBody, { status: 400 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'redact-create.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [
        { name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: intlSecret },
        { name: 'cn', baseUrl: 'https://api.agnes-ai.cn', apiKey: cnSecret },
      ],
      artifactsRoot: path.join(tmpDir, 'artifacts-redact-create'),
      clock,
      fetchFn,
      validateDownloadUrl: async () => {},
    });

    try {
    const res = await driver.initiateSubmission({
      jobId: TEST_JOB_ID,
      prompt: 'clip',
      seconds: 5,
      aspectRatio: '16:9',
      dateStr: clock.nowIso().slice(0, 10),
    });
    expect(res.ok).toBe(false);

    const leaked = ['secret-sig-123', 'amz-secret', 'tok-secret-999', intlSecret, cnSecret];
    for (const secret of leaked) {
      expect(res.error ?? '').not.toContain(secret);
    }
    expect(res.error ?? '').toContain('[REDACTED]');
    expect(res.error ?? '').toContain('sig=');
    expect(res.error ?? '').not.toContain('Expires=12345');

    const row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('failed');
    const stored = row.resultJson ?? '';
    for (const secret of leaked) {
      expect(stored).not.toContain(secret);
    }
    expect(stored).toContain('[REDACTED]');
    } finally {
      brainStore.close();
    }
  });

  it('redacts signed URLs from poll-failure resultJson', async () => {
    const clock = createClock();
    const intlSecret = 'sk-intl-redact-poll';
    const signedUrl =
      'https://cdn.example.test/clip.mp4?sig=secret-sig-123&Expires=12345&X-Amz-Signature=amz-secret';

    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/agnesapi?')) {
        return new Response(`poll rejected: ${signedUrl} Bearer ${intlSecret}`, { status: 400 });
      }
      throw new Error(`Unexpected URL ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'redact-poll.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [{ name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: intlSecret }],
      artifactsRoot: path.join(tmpDir, 'artifacts-redact-poll'),
      clock,
      fetchFn,
      validateDownloadUrl: async () => {},
    });

    try {
    seedPollingJob(brainStore, clock, TEST_JOB_ID, 'task_redact_poll', 'intl');
    const result = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);
    expect(result.status).toBe('failed');
    expect(result.errorMessage ?? '').not.toContain('secret-sig-123');
    expect(result.errorMessage ?? '').not.toContain('amz-secret');
    expect(result.errorMessage ?? '').not.toContain(intlSecret);
    expect(result.errorMessage ?? '').toContain('[REDACTED]');

    const row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('failed');
    const stored = row.resultJson ?? '';
    expect(stored).not.toContain('secret-sig-123');
    expect(stored).not.toContain('amz-secret');
    expect(stored).not.toContain(intlSecret);
    expect(stored).toContain('[REDACTED]');
    } finally {
      brainStore.close();
    }
  });

  it('redacts secrets from transient download failure warnings', async () => {
    const clock = createClock();
    const intlSecret = 'sk-intl-redact-dl';
    const warnings: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '));
    });
    let brainStore: SqliteBrainStore | undefined;
    try {
      const fetchFn = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/agnesapi?')) {
          return new Response(
            JSON.stringify({ id: 'task_dl_redact', status: 'completed', url: 'https://cdn.example.test/v.mp4' }),
            { status: 200 },
          );
        }
        if (url === 'https://cdn.example.test/v.mp4') {
          throw new Error(
            `download aborted: https://cdn.example.test/v.mp4?sig=secret-sig-123&X-Amz-Signature=amz-secret`,
          );
        }
        throw new Error(`Unexpected URL ${url}`);
      }) as typeof fetch;

      brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'redact-warn.sqlite'), clock });
      brainStore.init();
      acquireTestLease(brainStore);
      const driver = new AgnesVideo25FlashDriver({
        brainStore,
        regions: [{ name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: intlSecret }],
        artifactsRoot: path.join(tmpDir, 'artifacts-redact-warn'),
        clock,
        fetchFn,
        validateDownloadUrl: async () => {},
      });

      seedPollingJob(brainStore, clock, TEST_JOB_ID, 'task_dl_redact', 'intl');
      const result = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);
      expect(result.status).toBe('queued');
      expect(warnings.length).toBeGreaterThanOrEqual(1);
      const joined = warnings.join('\n');
      expect(joined).not.toContain('secret-sig-123');
      expect(joined).not.toContain('amz-secret');
      expect(joined).not.toContain(intlSecret);
      expect(joined).toContain('[REDACTED]');
    } finally {
      warnSpy.mockRestore();
      brainStore?.close();
    }
  });

  it('follows two valid https 302 redirects, verifies SHA-256/byte length, and sends no Authorization header', async () => {
    const clock = createClock();
    const mp4Bytes = makeFakeMp4Bytes();
    const expectedSha = crypto.createHash('sha256').update(mp4Bytes).digest('hex');
    const hops = [
      'https://cdn.example.test/a',
      'https://cdn2.example.test/b',
      'https://cdn3.example.test/video.mp4',
    ];
    const visitedUrls: string[] = [];
    const downloadCalls: Array<{ url: string; headers?: Record<string, string> }> = [];

    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/agnesapi?')) {
        return new Response(
          JSON.stringify({ id: 'task_dl', status: 'completed', url: hops[0] }),
          { status: 200 },
        );
      }
      downloadCalls.push({ url, headers: init?.headers as Record<string, string> | undefined });
      if (url === hops[0]) {
        return new Response(null, { status: 302, headers: { location: hops[1]! } });
      }
      if (url === hops[1]) {
        return new Response(null, { status: 302, headers: { location: hops[2]! } });
      }
      if (url === hops[2]) {
        return new Response(mp4Bytes, {
          status: 200,
          headers: { 'content-length': String(mp4Bytes.byteLength) },
        });
      }
      throw new Error(`Unexpected download URL: ${url}`);
    }) as typeof fetch;

    const brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'dl.sqlite'), clock });
    brainStore.init();
    acquireTestLease(brainStore);
    const artifactsRoot = path.join(tmpDir, 'artifacts-dl');
    const driver = new AgnesVideo25FlashDriver({
      brainStore,
      regions: [{ name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: 'sk-dl-test' }],
      artifactsRoot,
      clock,
      fetchFn,
      validateDownloadUrl: async (url) => {
        visitedUrls.push(url);
      },
    });

    try {
    seedPollingJob(brainStore, clock, TEST_JOB_ID, 'task_dl', 'intl');
    const result = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);

    expect(result.status).toBe('completed');
    expect(visitedUrls).toEqual(hops);
    expect(downloadCalls).toHaveLength(3);
    for (const call of downloadCalls) {
      expect(hasAuthorizationHeader(call.headers)).toBe(false);
    }
    const diskBytes = await fsPromises.readFile(path.join(artifactsRoot, 'media', TEST_JOB_ID, 'video.mp4'));
    expect(diskBytes.byteLength).toBe(mp4Bytes.byteLength);
    expect(crypto.createHash('sha256').update(diskBytes).digest('hex')).toBe(expectedSha);
    const row = brainStore.getExternalAsyncJob(TEST_JOB_ID)!;
    expect(row.phase).toBe('completed');
    expect(row.resultJson).toContain(expectedSha);
    } finally {
      brainStore.close();
    }
  });

  it('blocks a 302 redirect to http:// before issuing the cleartext request', async () => {
    const clock = createClock();
    const warnings: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '));
    });
    let brainStore: SqliteBrainStore | undefined;
    try {
      const downloadCalls: string[] = [];
      const fetchFn = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/agnesapi?')) {
          return new Response(
            JSON.stringify({ id: 'task_http', status: 'completed', url: 'https://cdn.example.test/a' }),
            { status: 200 },
          );
        }
        downloadCalls.push(url);
        if (url === 'https://cdn.example.test/a') {
          return new Response(null, { status: 302, headers: { location: 'http://cdn.example.test/b.mp4' } });
        }
        throw new Error(`Unexpected download URL: ${url}`);
      }) as typeof fetch;

      brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'http.sqlite'), clock });
      brainStore.init();
      acquireTestLease(brainStore);
      const driver = new AgnesVideo25FlashDriver({
        brainStore,
        regions: [{ name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: 'sk-http-test' }],
        artifactsRoot: path.join(tmpDir, 'artifacts-http'),
        clock,
        fetchFn,
        validateDownloadUrl: offlineValidateDownloadUrl,
      });

      seedPollingJob(brainStore, clock, TEST_JOB_ID, 'task_http', 'intl');
      const result = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);

      expect(result.status).toBe('queued');
      expect(downloadCalls).toEqual(['https://cdn.example.test/a']);
      expect(downloadCalls.some((u) => u.startsWith('http://'))).toBe(false);
      expect(warnings.join('\n')).toContain('clean https');
    } finally {
      warnSpy.mockRestore();
      brainStore?.close();
    }
  });

  it('blocks a 302 redirect to a private loopback IP and never fetches it', async () => {
    const clock = createClock();
    const warnings: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '));
    });
    let brainStore: SqliteBrainStore | undefined;
    try {
      const downloadCalls: string[] = [];
      const fetchFn = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/agnesapi?')) {
          return new Response(
            JSON.stringify({ id: 'task_ip', status: 'completed', url: 'https://cdn.example.test/a' }),
            { status: 200 },
          );
        }
        downloadCalls.push(url);
        if (url === 'https://cdn.example.test/a') {
          return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/a.mp4' } });
        }
        throw new Error(`Unexpected download URL: ${url}`);
      }) as typeof fetch;

      brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'ip.sqlite'), clock });
      brainStore.init();
      acquireTestLease(brainStore);
      const driver = new AgnesVideo25FlashDriver({
        brainStore,
        regions: [{ name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: 'sk-ip-test' }],
        artifactsRoot: path.join(tmpDir, 'artifacts-ip'),
        clock,
        fetchFn,
        validateDownloadUrl: offlineValidateDownloadUrl,
      });

      seedPollingJob(brainStore, clock, TEST_JOB_ID, 'task_ip', 'intl');
      const result = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);

      expect(result.status).toBe('queued');
      expect(downloadCalls).toEqual(['https://cdn.example.test/a']);
      expect(downloadCalls).not.toContain('https://127.0.0.1/a.mp4');
      expect(warnings.join('\n')).toContain('127.0.0.1');
    } finally {
      warnSpy.mockRestore();
      brainStore?.close();
    }
  });

  it('fails after four redirects and stops fetching once the redirect cap (3) is reached', async () => {
    const clock = createClock();
    const warnings: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '));
    });
    let brainStore: SqliteBrainStore | undefined;
    try {
      const chain = [
        'https://cdn1.example.test/1',
        'https://cdn2.example.test/2',
        'https://cdn3.example.test/3',
        'https://cdn4.example.test/4',
      ];
      const downloadCalls: string[] = [];
      const fetchFn = (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('/agnesapi?')) {
          return new Response(
            JSON.stringify({ id: 'task_loop', status: 'completed', url: chain[0] }),
            { status: 200 },
          );
        }
        downloadCalls.push(url);
        const idx = chain.indexOf(url);
        if (idx >= 0) {
          const next = chain[Math.min(idx + 1, chain.length - 1)]!;
          return new Response(null, { status: 302, headers: { location: next } });
        }
        throw new Error(`Unexpected download URL: ${url}`);
      }) as typeof fetch;

      brainStore = new SqliteBrainStore({ dbPath: path.join(tmpDir, 'loop.sqlite'), clock });
      brainStore.init();
      acquireTestLease(brainStore);
      const driver = new AgnesVideo25FlashDriver({
        brainStore,
        regions: [{ name: 'intl', baseUrl: 'https://apihub.agnes-ai.com', apiKey: 'sk-loop-test' }],
        artifactsRoot: path.join(tmpDir, 'artifacts-loop'),
        clock,
        fetchFn,
        validateDownloadUrl: async () => {},
      });

      seedPollingJob(brainStore, clock, TEST_JOB_ID, 'task_loop', 'intl');
      const result = await driver.pollJob({ jobId: TEST_JOB_ID, status: 'queued', summary: '' } as unknown as RemoteTask);

      expect(result.status).toBe('queued');
      expect(downloadCalls).toHaveLength(4);
      expect(warnings.join('\n')).toContain('Video download exceeded max redirects (3)');
    } finally {
      warnSpy.mockRestore();
      brainStore?.close();
    }
  });
});
