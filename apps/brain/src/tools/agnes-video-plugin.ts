import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { getLocalDateParts } from '../cron.js';
import {
  systemClock,
  type ActionDescriptor,
  type ActionExecutionResult,
  type ActionInvocation,
  type ActionPlugin,
  type Clock,
  type RemoteTask,
} from '@neeko/protocol';
import { injectTraceparent } from '@neeko/telemetry';
import type { SqliteBrainStore, StoredExternalAsyncJob } from '../brain-store.js';
import type {
  ExternalAsyncJobDriver,
  ExternalAsyncJobPollResult,
  RemoteTaskCoordinator,
} from '../remote-task-coordinator.js';
import { assertUrlSafe } from './ssrf-guard.js';

export const AGNES_VIDEO_HOST_ID = 'external:agnes-video';
export const AGNES_VIDEO_MODEL = 'agnes-video-2.5-flash';
export const AGNES_VIDEO_DEFAULT_INTL_ORIGIN = 'https://apihub.agnes-ai.com';
export const AGNES_VIDEO_DEFAULT_CN_ORIGIN = 'https://api.agnes-ai.cn';
export const DEFAULT_VIDEO_DAILY_SECONDS_LIMIT = 60;
export const DEFAULT_VIDEO_MAX_BYTES = 100 * 1024 * 1024; // 100 MiB
export const DEFAULT_VIDEO_TTL_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_VIDEO_DOWNLOAD_REDIRECTS = 3;
const POLL_INTERVAL_MS = 10_000;
const TRANSIENT_POLL_BACKOFF_MS = 15_000;
const SAFE_JOB_ID_RE = /^job_\d+_[a-f0-9]{8}$/;
const VIDEO_FILE_NAME = 'video.mp4';

export type AgnesVideoRegionName = 'intl' | 'cn';
export type AgnesVideoAspectRatio = '16:9' | '9:16' | '1:1';

export interface AgnesVideoRegionConfig {
  readonly name: AgnesVideoRegionName;
  readonly baseUrl: string;
  readonly apiKey: string;
}

interface AgnesVideoJobPayload {
  readonly prompt: string;
  readonly seconds: number;
  readonly aspectRatio: AgnesVideoAspectRatio;
  readonly dateStr: string;
  readonly usageRecorded: boolean;
  readonly costUsdMicros: number;
}

export type AgnesVideoStore = Pick<
  SqliteBrainStore,
  | 'upsertExternalAsyncJob'
  | 'getExternalAsyncJob'
  | 'listActiveExternalAsyncJobs'
  | 'getDailyMediaUsage'
  | 'addDailyMediaUsage'
  | 'getRemoteTask'
>;

export interface AgnesVideo25FlashDriverOptions {
  readonly brainStore: AgnesVideoStore;
  readonly regions: readonly AgnesVideoRegionConfig[];
  /** Root artifacts dir (videos land in `<artifactsRoot>/media/<jobId>/video.mp4`). */
  readonly artifactsRoot: string;
  readonly clock?: Clock;
  readonly timezone?: string;
  readonly dailySecondsLimit?: number;
  readonly usdMicrosPerSecond?: number;
  readonly maxVideoBytes?: number;
  readonly fetchFn?: typeof fetch;
  /** Optional download URL validator override for offline unit tests. */
  readonly validateDownloadUrl?: (url: string) => Promise<void>;
  /** Optional backoff overrides for unit tests. */
  readonly pollIntervalMs?: number;
  readonly createRetryBaseMs?: number;
}

export function normalizeAgnesOrigin(raw: string): string {
  return raw.trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
}

export function resolveAgnesVideoRegionsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): AgnesVideoRegionConfig[] {
  const intlKey = (env.NEEKO_AGNES_API_KEY_INTL ?? env.NEEKO_AGNES_API_KEY ?? '').trim();
  const intlBase = normalizeAgnesOrigin(
    env.NEEKO_AGNES_BASE_URL_INTL ?? env.NEEKO_AGNES_BASE_URL ?? AGNES_VIDEO_DEFAULT_INTL_ORIGIN,
  );
  const cnKey = (env.NEEKO_AGNES_API_KEY_CN ?? env.NEEKO_AGNES_API_KEY ?? '').trim();
  const cnKeyExplicit = (env.NEEKO_AGNES_API_KEY_CN ?? '').trim().length > 0;
  const cnBaseExplicit = (env.NEEKO_AGNES_BASE_URL_CN ?? '').trim().length > 0;
  const cnBase = normalizeAgnesOrigin(
    env.NEEKO_AGNES_BASE_URL_CN ?? AGNES_VIDEO_DEFAULT_CN_ORIGIN,
  );

  const candidates: AgnesVideoRegionConfig[] = [];
  if (intlKey.length > 0 && intlBase.length > 0) {
    candidates.push({ name: 'intl', baseUrl: intlBase, apiKey: intlKey });
  }
  if (
    (cnKeyExplicit || cnBaseExplicit) &&
    cnKey.length > 0 &&
    cnBase.length > 0 &&
    !candidates.some((item) => item.baseUrl === cnBase)
  ) {
    candidates.push({ name: 'cn', baseUrl: cnBase, apiKey: cnKey });
  }
  return candidates;
}

const BEARER_TOKEN_RE = /Bearer\s+[A-Za-z0-9._-]+/gi;
// Critical signed query parameters that may appear in provider error/log text.
// The parameter name is preserved for diagnostics; only the value is redacted.
// A parameter must follow a `?` or `&`, so plain prose like "token=abc" without
// a query-string context is left untouched.
const SECRET_QUERY_PARAM_RE =
  /([?&])(sig|signature|token|key|api_key|apikey|access_key|secret_key|secret|x-amz-signature|x-amz-credential|x-amz-security-token|expires)=([^&\s"'<>}\])]*)/gi;

function redactSecrets(text: string, regions: readonly AgnesVideoRegionConfig[]): string {
  let out = text;
  for (const region of regions) {
    if (region.apiKey.length >= 4) {
      out = out.split(region.apiKey).join('[REDACTED]');
    }
  }
  out = out.replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]');
  out = out.replace(SECRET_QUERY_PARAM_RE, (_match, prefix: string, name: string) => {
    return `${prefix}${name}=[REDACTED]`;
  });
  return out.slice(0, 300);
}

function getLocalDateStr(clock: Clock, timezone: string): string {
  const parts = getLocalDateParts(clock.now(), timezone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function parseJobPayload(raw: string): AgnesVideoJobPayload | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof parsed.prompt !== 'string' ||
      typeof parsed.seconds !== 'number' ||
      !Number.isFinite(parsed.seconds) ||
      typeof parsed.dateStr !== 'string'
    ) {
      return null;
    }
    const aspectRatio: AgnesVideoAspectRatio =
      parsed.aspectRatio === '9:16' || parsed.aspectRatio === '1:1' ? parsed.aspectRatio : '16:9';
    return {
      prompt: parsed.prompt,
      seconds: parsed.seconds,
      aspectRatio,
      dateStr: parsed.dateStr,
      usageRecorded: parsed.usageRecorded === true,
      costUsdMicros:
        typeof parsed.costUsdMicros === 'number' && Number.isFinite(parsed.costUsdMicros)
          ? Math.max(0, Math.floor(parsed.costUsdMicros))
          : 0,
    };
  } catch {
    return null;
  }
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(30_000, Math.max(1_000, Math.round(sec * 1_000)));
  }
  return null;
}

interface CreateAttemptOutcome {
  readonly kind: 'created' | 'retryable' | 'fatal';
  readonly providerTaskId?: string;
  readonly region?: AgnesVideoRegionName;
  readonly message?: string;
  readonly retryAfterMs?: number;
}

export class AgnesVideo25FlashDriver implements ExternalAsyncJobDriver {
  public readonly hostId = AGNES_VIDEO_HOST_ID;
  public readonly domain = 'media' as const;

  private readonly brainStore: AgnesVideoStore;
  private readonly regions: readonly AgnesVideoRegionConfig[];
  private readonly artifactsRoot: string;
  private readonly clock: Clock;
  private readonly timezone: string;
  private readonly dailySecondsLimit: number;
  private readonly usdMicrosPerSecond: number;
  private readonly maxVideoBytes: number;
  private readonly fetchFn: typeof fetch;
  private readonly validateDownloadUrl: (url: string) => Promise<void>;
  private readonly pollIntervalMs: number;
  private readonly createRetryBaseMs: number;

  constructor(options: AgnesVideo25FlashDriverOptions) {
    this.brainStore = options.brainStore;
    this.regions = [...options.regions];
    this.artifactsRoot = path.resolve(options.artifactsRoot);
    this.clock = options.clock ?? systemClock;
    this.timezone = options.timezone ?? 'Asia/Shanghai';
    this.dailySecondsLimit =
      options.dailySecondsLimit !== undefined && Number.isFinite(options.dailySecondsLimit)
        ? Math.max(0, Math.floor(options.dailySecondsLimit))
        : DEFAULT_VIDEO_DAILY_SECONDS_LIMIT;
    this.usdMicrosPerSecond =
      options.usdMicrosPerSecond !== undefined && Number.isFinite(options.usdMicrosPerSecond)
        ? Math.max(0, Math.floor(options.usdMicrosPerSecond))
        : 0;
    this.maxVideoBytes = Math.max(
      1_024,
      Math.floor(options.maxVideoBytes ?? DEFAULT_VIDEO_MAX_BYTES),
    );
    this.fetchFn = options.fetchFn ?? fetch;
    this.validateDownloadUrl =
      options.validateDownloadUrl ??
      (async (rawUrl: string) => {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
          throw new Error('Video download URL must be a clean https:// URL');
        }
        await assertUrlSafe(parsed, async (hostname) =>
          dns.lookup(hostname, { all: true, verbatim: true }),
        );
      });
    this.pollIntervalMs = Math.max(50, Math.floor(options.pollIntervalMs ?? POLL_INTERVAL_MS));
    this.createRetryBaseMs = Math.max(50, Math.floor(options.createRetryBaseMs ?? 15_000));
  }

  public getCurrentDateStr(): string {
    return getLocalDateStr(this.clock, this.timezone);
  }

  public getRemainingDailySeconds(dateStr: string): number | null {
    if (this.dailySecondsLimit <= 0) return null;
    const used = this.brainStore.getDailyMediaUsage(dateStr, 'video').seconds;
    const pending = this.brainStore
      .listActiveExternalAsyncJobs(this.hostId)
      .reduce((sum, job) => {
        const payload = parseJobPayload(job.payloadJson);
        if (!payload || payload.usageRecorded || payload.dateStr !== dateStr) return sum;
        return sum + payload.seconds;
      }, 0);
    return Math.max(0, this.dailySecondsLimit - used - pending);
  }

  public checkQuotaForSeconds(seconds: number): { ok: true; dateStr: string } | { ok: false; error: string } {
    const dateStr = this.getCurrentDateStr();
    if (this.dailySecondsLimit <= 0) {
      return { ok: true, dateStr };
    }
    const remaining = this.getRemainingDailySeconds(dateStr) ?? 0;
    if (seconds > remaining) {
      return {
        ok: false,
        error: `今日视频生成秒数配额已达上限（剩余 ${remaining}s，请求 ${seconds}s，日限额 ${this.dailySecondsLimit}s）。`,
      };
    }
    return { ok: true, dateStr };
  }

  private recordUsageOnce(jobId: string, payload: AgnesVideoJobPayload): AgnesVideoJobPayload {
    if (payload.usageRecorded) return payload;
    this.brainStore.addDailyMediaUsage(payload.dateStr, 'video', {
      seconds: payload.seconds,
      count: 1,
      costUsdMicros: payload.costUsdMicros,
    });
    return { ...payload, usageRecorded: true };
  }

  private redact(text: string): string {
    return redactSecrets(text, this.regions);
  }

  private async tryCreateAcrossRegions(
    payload: AgnesVideoJobPayload,
    startIndex = 0,
  ): Promise<CreateAttemptOutcome> {
    if (this.regions.length === 0) {
      return { kind: 'fatal', message: 'No Agnes video region configured' };
    }

    let retryableCount = 0;
    let maxRetryAfterMs = 0;
    const errors: string[] = [];

    for (let i = 0; i < this.regions.length; i += 1) {
      const region = this.regions[(startIndex + i) % this.regions.length]!;
      try {
        const res = await this.fetchFn(`${region.baseUrl}/v1/videos`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${region.apiKey}`,
          },
          body: JSON.stringify({
            model: AGNES_VIDEO_MODEL,
            prompt: payload.prompt,
            seconds: String(payload.seconds),
            size: '720P',
            aspect_ratio: payload.aspectRatio,
            n: 1,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const bodyText = await res.text();
        if (res.ok) {
          let parsed: Record<string, unknown> = {};
          try {
            parsed = JSON.parse(bodyText) as Record<string, unknown>;
          } catch {
            return { kind: 'retryable', message: `${region.name}: invalid JSON response` };
          }
          const taskIdRaw = parsed.id ?? parsed.video_id ?? parsed.task_id;
          const providerTaskId = typeof taskIdRaw === 'string' ? taskIdRaw.trim() : '';
          if (!providerTaskId) {
            return { kind: 'retryable', message: `${region.name}: missing task id` };
          }
          return { kind: 'created', providerTaskId, region: region.name };
        }

        const safeSnippet = this.redact(bodyText.replace(/\s+/g, ' ').slice(0, 160));
        if (res.status === 400 || res.status === 422) {
          return {
            kind: 'fatal',
            message: `${region.name} HTTP ${res.status}: ${safeSnippet}`,
          };
        }
        if (res.status === 401 || res.status === 403) {
          errors.push(`${region.name} HTTP ${res.status}: ${safeSnippet}`);
          continue;
        }
        if (res.status === 503 || res.status === 429 || res.status === 408 || res.status >= 500) {
          retryableCount += 1;
          const ra = parseRetryAfterMs(res.headers.get('retry-after'));
          if (ra && ra > maxRetryAfterMs) maxRetryAfterMs = ra;
          errors.push(`${region.name} HTTP ${res.status}: ${safeSnippet}`);
          continue;
        }
        return {
          kind: 'fatal',
          message: `${region.name} HTTP ${res.status}: ${safeSnippet}`,
        };
      } catch (err) {
        retryableCount += 1;
        const msg = this.redact(err instanceof Error ? err.message : String(err));
        errors.push(`${region.name} network error: ${msg}`);
      }
    }

    if (retryableCount > 0) {
      return {
        kind: 'retryable',
        message: errors.join('; '),
        ...(maxRetryAfterMs > 0 ? { retryAfterMs: maxRetryAfterMs } : {}),
      };
    }
    return { kind: 'fatal', message: errors.join('; ') || 'video create failed' };
  }

  public async initiateSubmission(input: {
    readonly jobId: string;
    readonly prompt: string;
    readonly seconds: number;
    readonly aspectRatio: AgnesVideoAspectRatio;
    readonly dateStr: string;
  }): Promise<{
    readonly ok: boolean;
    readonly providerTaskId?: string;
    readonly region?: AgnesVideoRegionName;
    readonly retryingCreation?: boolean;
    readonly error?: string;
  }> {
    const nowMs = this.clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    const payload: AgnesVideoJobPayload = {
      prompt: input.prompt,
      seconds: input.seconds,
      aspectRatio: input.aspectRatio,
      dateStr: input.dateStr,
      usageRecorded: false,
      costUsdMicros: input.seconds * this.usdMicrosPerSecond,
    };

    const outcome = await this.tryCreateAcrossRegions(payload, 0);
    if (outcome.kind === 'created' && outcome.providerTaskId && outcome.region) {
      const recordedPayload = this.recordUsageOnce(input.jobId, payload);
      this.brainStore.upsertExternalAsyncJob({
        jobId: input.jobId,
        driverId: this.hostId,
        phase: 'polling',
        providerTaskId: outcome.providerTaskId,
        region: outcome.region,
        payloadJson: JSON.stringify(recordedPayload),
        resultJson: null,
        attempts: 1,
        nextPollAtMs: nowMs + this.pollIntervalMs,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return {
        ok: true,
        providerTaskId: outcome.providerTaskId,
        region: outcome.region,
      };
    }

    if (outcome.kind === 'retryable') {
      const retryDelay = outcome.retryAfterMs ?? this.createRetryBaseMs;
      this.brainStore.upsertExternalAsyncJob({
        jobId: input.jobId,
        driverId: this.hostId,
        phase: 'creating',
        providerTaskId: null,
        region: null,
        payloadJson: JSON.stringify(payload),
        resultJson: null,
        attempts: 1,
        nextPollAtMs: nowMs + retryDelay,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      return { ok: true, retryingCreation: true };
    }

    this.brainStore.upsertExternalAsyncJob({
      jobId: input.jobId,
      driverId: this.hostId,
      phase: 'failed',
      providerTaskId: null,
      region: null,
      payloadJson: JSON.stringify(payload),
      resultJson: JSON.stringify({ error: outcome.message ?? 'create_failed' }),
      attempts: 1,
      nextPollAtMs: nowMs,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    return { ok: false, error: this.redact(outcome.message ?? 'Agnes video creation failed') };
  }

  private async downloadVideoToArtifacts(
    jobId: string,
    rawUrl: string,
  ): Promise<{ readonly fileName: string; readonly sha256: string; readonly byteLength: number }> {
    if (!SAFE_JOB_ID_RE.test(jobId)) {
      throw new Error('Invalid jobId format for media artifact path');
    }

    let currentUrl = rawUrl;
    let res: Response | null = null;
    for (let hop = 0; hop <= MAX_VIDEO_DOWNLOAD_REDIRECTS; hop += 1) {
      await this.validateDownloadUrl(currentUrl);
      const hopRes = await this.fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (![301, 302, 303, 307, 308].includes(hopRes.status)) {
        res = hopRes;
        break;
      }
      const location = hopRes.headers.get('location');
      if (!location) {
        await hopRes.body?.cancel().catch(() => {});
        throw new Error('Video download redirect missing location header');
      }
      if (hop >= MAX_VIDEO_DOWNLOAD_REDIRECTS) {
        await hopRes.body?.cancel().catch(() => {});
        throw new Error('Video download exceeded max redirects (3)');
      }
      const nextUrl = new URL(location, currentUrl).toString();
      await hopRes.body?.cancel().catch(() => {});
      currentUrl = nextUrl;
    }
    if (!res) {
      throw new Error('Video download failed to initialize');
    }

    // Release the underlying connection on every failure path so an aborted
    // download cannot pin the socket/stream. The body may already be locked by
    // the web-stream reader created below; cancel() then rejects and that
    // rejection is swallowed.
    const resBody = res.body;
    const releaseBody = async (): Promise<void> => {
      await resBody?.cancel().catch(() => {});
    };

    if (!res.ok) {
      await releaseBody();
      throw new Error(`Video download failed with HTTP ${res.status}`);
    }
    const contentLengthHeader = res.headers.get('content-length');
    if (contentLengthHeader) {
      const parsedLen = Number(contentLengthHeader);
      if (Number.isFinite(parsedLen) && parsedLen > this.maxVideoBytes) {
        await releaseBody();
        throw new Error(`Video exceeds maxBytes (${this.maxVideoBytes})`);
      }
    }
    if (!res.body) {
      throw new Error('Video download response has empty body');
    }

    const jobDir = path.join(this.artifactsRoot, 'media', jobId);
    await fsPromises.mkdir(jobDir, { recursive: true });
    const tmpPath = path.join(jobDir, `${VIDEO_FILE_NAME}.tmp`);
    const finalPath = path.join(jobDir, VIDEO_FILE_NAME);
    const hasher = crypto.createHash('sha256');
    let byteLength = 0;

    const writeStream = fs.createWriteStream(tmpPath);
    const readable = Readable.fromWeb(res.body as unknown as NodeReadableStream);
    try {
      for await (const chunk of readable) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        byteLength += buf.byteLength;
        if (byteLength > this.maxVideoBytes) {
          throw new Error(`Video download exceeded maxBytes (${this.maxVideoBytes})`);
        }
        hasher.update(buf);
        const canContinue = writeStream.write(buf);
        if (!canContinue) {
          await new Promise<void>((resolve, reject) => {
            writeStream.once('drain', resolve);
            writeStream.once('error', reject);
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        writeStream.end((err?: Error | null) => {
          if (err) reject(err);
          else resolve();
        });
      });
      if (byteLength < 1) {
        throw new Error('Downloaded video file is empty');
      }
      await fsPromises.rename(tmpPath, finalPath);
    } catch (err) {
      readable.destroy();
      writeStream.destroy();
      await releaseBody();
      await fsPromises.rm(tmpPath, { force: true }).catch(() => {});
      throw err;
    }

    return {
      fileName: VIDEO_FILE_NAME,
      sha256: hasher.digest('hex'),
      byteLength,
    };
  }

  public async pollJob(task: RemoteTask): Promise<ExternalAsyncJobPollResult> {
    const row = this.brainStore.getExternalAsyncJob(task.jobId);
    if (!row) {
      return {
        status: 'failed',
        summary: '缺少外部视频任务元数据',
        errorMessage: 'missing_external_job_record',
      };
    }

    const nowMs = this.clock.nowMs();
    const nowIso = new Date(nowMs).toISOString();
    if (nowMs < row.nextPollAtMs) {
      return { status: task.status, summary: task.summary };
    }

    const payload = parseJobPayload(row.payloadJson);
    if (!payload) {
      return {
        status: 'failed',
        summary: '外部视频任务参数损坏',
        errorMessage: 'invalid_external_job_payload',
      };
    }

    if (row.phase === 'failed') {
      return {
        status: 'failed',
        summary: '视频生成任务失败',
        errorMessage: row.resultJson ?? 'video_failed',
      };
    }
    if (row.phase === 'cancelled') {
      return { status: 'cancelled', summary: '视频生成任务已取消' };
    }

    if (row.phase === 'creating') {
      const outcome = await this.tryCreateAcrossRegions(payload, row.attempts);
      const nextAttempts = row.attempts + 1;
      if (outcome.kind === 'created' && outcome.providerTaskId && outcome.region) {
        const recordedPayload = this.recordUsageOnce(task.jobId, payload);
        this.brainStore.upsertExternalAsyncJob({
          ...row,
          phase: 'polling',
          providerTaskId: outcome.providerTaskId,
          region: outcome.region,
          payloadJson: JSON.stringify(recordedPayload),
          attempts: nextAttempts,
          nextPollAtMs: nowMs + this.pollIntervalMs,
          updatedAt: nowIso,
        });
        return {
          status: 'running',
          summary: `视频已进入 ${outcome.region} 队列生成中（${payload.seconds}s 720P）`,
        };
      }
      if (outcome.kind === 'retryable') {
        const delayMs =
          outcome.retryAfterMs ??
          Math.min(30_000, this.createRetryBaseMs + row.attempts * 5_000);
        this.brainStore.upsertExternalAsyncJob({
          ...row,
          attempts: nextAttempts,
          nextPollAtMs: nowMs + delayMs,
          updatedAt: nowIso,
        });
        return {
          status: 'queued',
          summary: `上游视频队列繁忙，后台第 ${nextAttempts} 次退避重试建单中`,
        };
      }
      const errMsg = this.redact(outcome.message ?? 'video_create_failed');
      this.brainStore.upsertExternalAsyncJob({
        ...row,
        phase: 'failed',
        resultJson: JSON.stringify({ error: errMsg }),
        attempts: nextAttempts,
        updatedAt: nowIso,
      });
      return {
        status: 'failed',
        summary: `视频建单失败：${errMsg}`,
        errorMessage: errMsg,
      };
    }

    // phase === 'polling'
    const region =
      this.regions.find((item) => item.name === row.region) ?? this.regions[0];
    if (!region || !row.providerTaskId) {
      return {
        status: 'failed',
        summary: '视频任务缺少区域或上游 task_id',
        errorMessage: 'missing_provider_task_id',
      };
    }

    try {
      const pollUrl = `${region.baseUrl}/agnesapi?task_id=${encodeURIComponent(row.providerTaskId)}&model_name=${encodeURIComponent(AGNES_VIDEO_MODEL)}`;
      const res = await this.fetchFn(pollUrl, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${region.apiKey}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        if (res.status === 429 || res.status === 503 || res.status >= 500) {
          const delayMs = parseRetryAfterMs(res.headers.get('retry-after')) ?? TRANSIENT_POLL_BACKOFF_MS;
          this.brainStore.upsertExternalAsyncJob({
            ...row,
            nextPollAtMs: nowMs + delayMs,
            updatedAt: nowIso,
          });
          return { status: task.status, summary: task.summary };
        }
        const safeErr = this.redact(`HTTP ${res.status}: ${await res.text()}`);
        this.brainStore.upsertExternalAsyncJob({
          ...row,
          phase: 'failed',
          resultJson: JSON.stringify({ error: safeErr }),
          updatedAt: nowIso,
        });
        return {
          status: 'failed',
          summary: `视频轮询失败：${safeErr}`,
          errorMessage: safeErr,
        };
      }

      const data = (await res.json()) as Record<string, unknown>;
      const status = typeof data.status === 'string' ? data.status.toLowerCase() : 'queued';
      const progress =
        typeof data.progress === 'number' && Number.isFinite(data.progress)
          ? Math.max(0, Math.min(100, Math.round(data.progress)))
          : null;

      if (status === 'failed' || status === 'error' || status === 'cancelled') {
        const rawErr =
          typeof data.error === 'string'
            ? data.error
            : data.error && typeof data.error === 'object'
              ? JSON.stringify(data.error)
              : `upstream_${status}`;
        const safeErr = this.redact(rawErr);
        this.brainStore.upsertExternalAsyncJob({
          ...row,
          phase: 'failed',
          resultJson: JSON.stringify({ error: safeErr }),
          updatedAt: nowIso,
        });
        return {
          status: 'failed',
          summary: `视频生成失败：${safeErr}`,
          errorMessage: safeErr,
        };
      }

      if (status === 'completed' && typeof data.url === 'string' && data.url.trim().length > 0) {
        const artifact = await this.downloadVideoToArtifacts(task.jobId, data.url.trim());
        const sizeMb = (artifact.byteLength / (1024 * 1024)).toFixed(2);
        this.brainStore.upsertExternalAsyncJob({
          ...row,
          phase: 'completed',
          resultJson: JSON.stringify({
            fileName: artifact.fileName,
            sha256: artifact.sha256,
            byteLength: artifact.byteLength,
            durationSec: payload.seconds,
          }),
          updatedAt: nowIso,
        });
        return {
          status: 'completed',
          summary: `视频已生成并落盘（720P，${payload.seconds}s，${sizeMb} MB）`,
          artifactRefs: [
            {
              kind: 'file',
              label: artifact.fileName,
              uri: `/artifacts/media/${task.jobId}/${artifact.fileName}#sha256=${artifact.sha256}`,
            },
          ],
          outboxMedia: {
            kind: 'video',
            jobId: task.jobId,
            fileName: artifact.fileName,
            sha256: artifact.sha256,
            byteLength: artifact.byteLength,
            durationSec: payload.seconds,
          },
        };
      }

      this.brainStore.upsertExternalAsyncJob({
        ...row,
        nextPollAtMs: nowMs + this.pollIntervalMs,
        updatedAt: nowIso,
      });
      return {
        status: status === 'queued' ? 'queued' : 'running',
        summary:
          progress !== null
            ? `视频生成中（进度 ${progress}%，${payload.seconds}s 720P）`
            : `视频${status === 'queued' ? '排队' : '生成'}中（${payload.seconds}s 720P）`,
      };
    } catch (err) {
      const safeErr = this.redact(err instanceof Error ? err.message : String(err));
      this.brainStore.upsertExternalAsyncJob({
        ...row,
        nextPollAtMs: nowMs + TRANSIENT_POLL_BACKOFF_MS,
        updatedAt: nowIso,
      });
      console.warn(`[brain][media] transient poll error for ${task.jobId}: ${safeErr}`);
      return { status: task.status, summary: task.summary };
    }
  }

  public async cancelJob(task: RemoteTask): Promise<void> {
    const existing = this.brainStore.getExternalAsyncJob(task.jobId);
    if (!existing) return;
    this.brainStore.upsertExternalAsyncJob({
      ...existing,
      phase: 'cancelled',
      updatedAt: this.clock.nowIso(),
    });
  }
}

export interface MediaVideoActionPluginOptions {
  readonly driver: AgnesVideo25FlashDriver;
  readonly coordinator: RemoteTaskCoordinator;
  readonly brainStore: Pick<SqliteBrainStore, 'getRemoteTask' | 'getRemoteTaskByRequestId'>;
  readonly requireApproval?: boolean;
}

export class MediaVideoActionPlugin implements ActionPlugin {
  public readonly pluginId = 'media-agnes-video';
  public readonly name = 'Agnes Video 2.5 Flash';
  public readonly description =
    'Asynchronous 720P text-to-video generation backed by Neeko durable external async job ledger.';
  public readonly actions: readonly ActionDescriptor[];

  private readonly driver: AgnesVideo25FlashDriver;
  private readonly coordinator: RemoteTaskCoordinator;
  private readonly brainStore: Pick<SqliteBrainStore, 'getRemoteTask' | 'getRemoteTaskByRequestId'>;

  constructor(options: MediaVideoActionPluginOptions) {
    this.driver = options.driver;
    this.coordinator = options.coordinator;
    this.brainStore = options.brainStore;
    const requireApproval = options.requireApproval ?? true;

    this.actions = [
      {
        name: 'media.generate_video',
        description:
          'Queue an asynchronous 720P text-to-video job via Agnes Video 2.5 Flash (4-12s, n=1). Returns jobId immediately; completion delivers an IM notification and MP4 artifact.',
        requiresApproval: requireApproval,
        inputSchema: {
          type: 'object',
          properties: {
            prompt: {
              type: 'string',
              minLength: 1,
              maxLength: 2000,
              description: 'Visual prompt describing the video clip (1..2000 chars).',
            },
            seconds: {
              type: 'integer',
              minimum: 4,
              maximum: 12,
              description: 'Clip duration in seconds (4..12, default 5).',
            },
            aspect_ratio: {
              type: 'string',
              enum: ['16:9', '9:16', '1:1'],
              description: 'Aspect ratio (default 16:9).',
            },
            request_id: {
              type: 'string',
              description: 'Optional idempotency key to prevent duplicate provider jobs.',
            },
          },
          required: ['prompt'],
        },
      },
      {
        name: 'media.video_status',
        description: 'Check current status and artifact refs of a queued media video job.',
        requiresApproval: false,
        inputSchema: {
          type: 'object',
          properties: {
            jobId: { type: 'string', description: 'Job ID returned by media.generate_video.' },
          },
          required: ['jobId'],
        },
      },
    ];
  }

  public async execute(invocation: ActionInvocation): Promise<ActionExecutionResult> {
    if (invocation.actionName === 'media.video_status') {
      const jobId =
        typeof invocation.arguments.jobId === 'string' ? invocation.arguments.jobId.trim() : '';
      if (!jobId) {
        return { success: false, error: 'jobId is required' };
      }
      const task = this.brainStore.getRemoteTask(jobId);
      if (!task) {
        return { success: false, error: 'job_not_found' };
      }
      return {
        success: true,
        data: {
          summary: `视频任务 ${task.jobId} 状态：${task.status}（${task.summary}）`,
          jobId: task.jobId,
          status: task.status,
          taskSummary: task.summary,
          artifactRefs: task.artifactRefs,
          errorMessage: task.errorMessage ?? null,
        },
      };
    }

    if (invocation.actionName !== 'media.generate_video') {
      return {
        success: false,
        error: `unknown action ${invocation.actionName}`,
      };
    }

    const prompt =
      typeof invocation.arguments.prompt === 'string' ? invocation.arguments.prompt.trim() : '';
    if (prompt.length === 0 || prompt.length > 2_000) {
      return {
        success: false,
        error: 'invalid_prompt',
      };
    }
    const rawSeconds = invocation.arguments.seconds;
    const seconds =
      rawSeconds === undefined || rawSeconds === null ? 5 : Number(rawSeconds);
    if (!Number.isInteger(seconds) || seconds < 4 || seconds > 12) {
      return {
        success: false,
        error: 'invalid_seconds',
      };
    }
    const rawRatio = invocation.arguments.aspect_ratio;
    const aspectRatio: AgnesVideoAspectRatio =
      rawRatio === undefined || rawRatio === null || rawRatio === ''
        ? '16:9'
        : rawRatio === '16:9' || rawRatio === '9:16' || rawRatio === '1:1'
          ? rawRatio
          : '16:9';
    if (
      rawRatio !== undefined &&
      rawRatio !== null &&
      rawRatio !== '' &&
      rawRatio !== '16:9' &&
      rawRatio !== '9:16' &&
      rawRatio !== '1:1'
    ) {
      return {
        success: false,
        error: 'invalid_aspect_ratio',
      };
    }

    const dateStr = this.driver.getCurrentDateStr();
    const rawReqId =
      typeof invocation.arguments.request_id === 'string'
        ? invocation.arguments.request_id.trim()
        : '';
    const requestId =
      rawReqId ||
      `media_video:${crypto
        .createHash('sha256')
        .update(`${prompt}|${seconds}|${aspectRatio}|${dateStr}`)
        .digest('hex')
        .slice(0, 16)}`;

    // Skip quota deduction when request_id already maps to an existing job (idempotent replay).
    const existing = this.brainStore.getRemoteTaskByRequestId(requestId);
    if (!existing) {
      const quota = this.driver.checkQuotaForSeconds(seconds);
      if (!quota.ok) {
        return { success: false, error: 'video_daily_quota_exceeded', data: { message: quota.error } };
      }
    }

    const registered = this.coordinator.registerExternalTask({
      requestId,
      hostId: AGNES_VIDEO_HOST_ID,
      toolName: 'media.generate_video',
      domain: 'media',
      summary: `视频生成任务排队中（720P，${seconds}s，${aspectRatio}）`,
      ttlMs: DEFAULT_VIDEO_TTL_MS,
      traceparent: injectTraceparent(),
    });

    if (!registered.created) {
      return {
        success: true,
        data: {
          summary: `已复用既有视频任务 ${registered.jobId}（状态：${registered.status}）`,
          jobId: registered.jobId,
          requestId: registered.requestId,
          status: registered.status,
          reused: true,
        },
      };
    }

    const initRes = await this.driver.initiateSubmission({
      jobId: registered.jobId,
      prompt,
      seconds,
      aspectRatio,
      dateStr,
    });

    if (!initRes.ok) {
      const errMsg = initRes.error ?? 'video_create_failed';
      this.coordinator.failExternalTask(
        registered.jobId,
        `视频任务提交失败：${errMsg}`,
        errMsg,
      );
      return {
        success: false,
        error: errMsg,
      };
    }

    return {
      success: true,
      data: {
        summary: initRes.retryingCreation
          ? `上游视频队列繁忙，已登记异步任务 ${registered.jobId}，后台将自动退避重试建单。`
          : `视频任务 ${registered.jobId} 已提交至 ${initRes.region}，完成后将推送通知。`,
        jobId: registered.jobId,
        requestId: registered.requestId,
        status: 'queued',
        ...(initRes.providerTaskId ? { providerTaskId: initRes.providerTaskId } : {}),
        ...(initRes.region ? { region: initRes.region } : {}),
        ...(initRes.retryingCreation ? { retryingCreation: true } : {}),
      },
    };
  }
}
