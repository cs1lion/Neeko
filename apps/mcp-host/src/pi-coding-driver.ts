import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { writeDelivery } from './coding-artifacts.js';
import {
  HybridCodingExecutor,
  LocalPiCodingExecutor,
  type CodingExecutionOptions,
  type CodingExecutor,
  type CodingExecutorKind,
  type CodingExecutorMode,
  type CodingRouteReason,
} from './coding-executor.js';
import { applyCodingPatch, prepareCodingProject } from './coding-project.js';
import {
  MIN_VERIFIER_TOKEN_LENGTH,
  requestVerification,
  type VerificationRequestOptions,
} from './coding-verifier.js';
import {
  DaytonaCodingExecutor,
  isDaytonaConfigured,
  type DaytonaExecutorConfig,
} from './daytona-coding-executor.js';
import {
  openDriverIndexDb,
  type DurableSessionDriver,
  type DurableSessionSnapshot,
} from './durable-driver.js';

export interface PiCodingConfig {
  readonly repoRoot: string;
  readonly stateDir: string;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly verifierUrl: string;
  /** Shared bearer token for coding-verifier (`NEEKO_CODING_VERIFIER_TOKEN`). */
  readonly verifierToken: string;
  readonly pricing: { readonly input: number; readonly output: number };
  readonly maxTokens: number;
  readonly budgetUsd: number;
  /** Optional isolated read-only research intermediary endpoint and shared bearer. */
  readonly research?: { readonly url: string; readonly token: string };
  /** Coding execution strategy: 'local' (default), 'daytona', or 'hybrid'. */
  readonly executorMode?: CodingExecutorMode;
  /** Default remote HTTPS repo URL for cloud executors. */
  readonly repoUrl?: string;
  /** Local concurrent coding slots before `hybrid` mode overflows to Daytona. */
  readonly localMaxConcurrent?: number;
  /** Optional Daytona cloud executor configuration. */
  readonly daytona?: DaytonaExecutorConfig;
  /** Optional prebuilt CodingExecutor (primarily for tests/custom wiring). */
  readonly executor?: CodingExecutor;
  /** Optional retry tuning for HTTP 409 `verifier_busy` responses. */
  readonly verifierRetry?: Omit<VerificationRequestOptions, 'onBusyRetry'>;
  /** Optional structured log hook. */
  readonly onLog?: (line: string) => void;
}

type Snapshot = DurableSessionSnapshot & {
  readonly baseSha?: string;
  readonly executor?: CodingExecutorKind;
  readonly routeReason?: CodingRouteReason;
};
type Active = {
  readonly controller: AbortController;
  steer?: (text: string) => Promise<boolean>;
  done?: Promise<void>;
};

const CODING_JOB_ID_RE = /^job_\d+_[a-f0-9]{8}$/;

function buildCodingExecutor(config: PiCodingConfig): CodingExecutor {
  if (config.executor) return config.executor;
  const executorMode = config.executorMode ?? 'local';
  const localExecutor = new LocalPiCodingExecutor({
    stateDir: config.stateDir,
    baseUrl: config.baseUrl,
    modelId: config.modelId,
    pricing: config.pricing,
    maxTokens: config.maxTokens,
    ...(config.research ? { research: config.research } : {}),
  });
  if (executorMode === 'local') {
    return localExecutor;
  }

  const daytonaConfig: DaytonaExecutorConfig | undefined = config.daytona
    ? {
        ...config.daytona,
        repoUrl: config.daytona.repoUrl ?? config.repoUrl,
        modelId: config.daytona.modelId ?? config.modelId,
        pricing: config.daytona.pricing ?? config.pricing,
        maxTokens: config.daytona.maxTokens ?? config.maxTokens,
        onLog: config.daytona.onLog ?? config.onLog,
      }
    : undefined;
  const daytonaReady = isDaytonaConfigured(daytonaConfig);

  if (executorMode === 'daytona') {
    if (!daytonaReady || !daytonaConfig) {
      throw new Error('daytona_not_configured');
    }
    return new DaytonaCodingExecutor(daytonaConfig);
  }

  const daytonaExecutor =
    daytonaReady && daytonaConfig ? new DaytonaCodingExecutor(daytonaConfig) : undefined;
  return new HybridCodingExecutor({
    local: localExecutor,
    ...(daytonaExecutor ? { daytona: daytonaExecutor } : {}),
    localMaxConcurrent: Math.max(1, config.localMaxConcurrent ?? 2),
    ...(daytonaConfig?.maxConcurrent !== undefined
      ? { daytonaMaxConcurrent: daytonaConfig.maxConcurrent }
      : {}),
    defaultRepoUrl: daytonaConfig?.repoUrl ?? config.repoUrl,
    localResearchEnabled: Boolean(config.research),
    onLog: config.onLog,
  });
}

/** Route ordinary `coding` jobs through pluggable `CodingExecutor` (default local `pi --mode rpc`). Never replay lost processes. */
export function withPiCoding(
  pi: DurableSessionDriver,
  workspace: string,
  config: PiCodingConfig,
): DurableSessionDriver {
  if (
    ![config.budgetUsd, config.pricing.input, config.pricing.output].every(
      (n) => Number.isFinite(n) && n > 0,
    ) ||
    !Number.isSafeInteger(config.maxTokens) ||
    config.maxTokens <= 0
  ) {
    throw new Error('pi_coding requires positive budget, maxTokens, and explicit input/output pricing');
  }
  if (config.verifierToken.trim().length < MIN_VERIFIER_TOKEN_LENGTH) {
    throw new Error('pi_coding requires a verifier token (NEEKO_CODING_VERIFIER_TOKEN, min 16 chars)');
  }
  const executor = buildCodingExecutor(config);
  mkdirSync(config.stateDir, { recursive: true });
  const db = openDriverIndexDb(path.join(config.stateDir, 'coding.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS coding (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL)');
  const read = db.prepare('SELECT snapshot FROM coding WHERE id = ?');
  const write = db.prepare('INSERT OR REPLACE INTO coding VALUES (?, ?)');
  const active = new Map<string, Active>();
  let recovered = false;

  function get(id: string): Snapshot | null {
    const row = read.get(id);
    return row ? (JSON.parse(String(row.snapshot)) as Snapshot) : null;
  }

  function save(s: Snapshot): Snapshot {
    const updatedAt = new Date().toISOString();
    const next: Snapshot = { ...s, updatedAt, endedAt: s.status === 'running' ? null : updatedAt };
    write.run(s.sessionId, JSON.stringify(next));
    return next;
  }

  function fail(s: Snapshot, reason: string): Snapshot {
    return save({
      ...s,
      status: reason === 'cancelled_by_owner' ? 'cancelled' : 'failed',
      error: reason,
      tail: reason,
      summary: reason,
      exitCode: 1,
      artifactRefs: [],
    });
  }

  function recoverInterrupted(): void {
    if (recovered) return;
    recovered = true;
    const rows = db
      .prepare("SELECT snapshot FROM coding WHERE json_extract(snapshot, '$.status') = 'running'")
      .all();
    for (const row of rows) {
      const snap = JSON.parse(String(row.snapshot)) as Snapshot;
      if (!active.has(snap.sessionId)) {
        fail(snap, 'pi_coding_interrupted');
      }
    }
  }

  async function run(
    job: Active,
    initial: Snapshot,
    prompt: string,
    budget: number,
    timeoutMs: number,
    executionOptions?: CodingExecutionOptions,
  ): Promise<void> {
    const { sessionId: jobId, workspaceDir } = initial;
    const { controller } = job;
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort('coding_timeout'), timeoutMs);
    let snapshot = initial;
    const update = (patch: Partial<Snapshot>): void => {
      snapshot = save({ ...snapshot, ...patch });
    };
    const sources: Array<{ url: string; title: string }> = [];
    try {
      const { baseSha } = await prepareCodingProject({ repoRoot: config.repoRoot, workspaceDir, signal });
      update({ baseSha, summary: 'Pi coding 正在编辑独立副本' });
      const result = await executor.execute({
        jobId,
        workspaceDir,
        baseSha,
        prompt,
        budgetUsd: budget,
        timeoutMs,
        signal,
        ...(executionOptions ? { executionOptions } : {}),
        onReady: (steer) => { job.steer = steer; },
        onProgress: (tail) => update({ tail }),
        onUsage: (usage) => update({ usage }),
        onSource: (source) => { sources.push(source); },
        onFatal: (reason) => controller.abort(reason),
      });
      delete job.steer;
      signal.throwIfAborted();
      update({
        executor: result.executor,
        routeReason: result.routeReason,
        usage: {
          inputTokens: Math.max(snapshot.usage.inputTokens, result.usage.inputTokens),
          outputTokens: Math.max(snapshot.usage.outputTokens, result.usage.outputTokens),
          costUsdMicros: Math.max(snapshot.usage.costUsdMicros, result.usage.costUsdMicros),
        },
      });
      config.onLog?.(
        `[pi-coding] job=${jobId} executor=${result.executor} routeReason=${result.routeReason}`,
      );
      if (result.patch !== undefined) {
        update({ summary: '正在本地安全合入云端补丁', tail: '正在本地安全合入云端补丁' });
        await applyCodingPatch({ workspaceDir, patch: result.patch, signal });
      }
      signal.throwIfAborted();
      update({ summary: '正在独立复验补丁', tail: '正在独立复验补丁' });
      const { patch, changedFiles, checks } = await requestVerification(
        config.verifierUrl,
        jobId,
        baseSha,
        signal,
        config.verifierToken,
        {
          ...config.verifierRetry,
          onBusyRetry: ({ attempt, delayMs, elapsedMs }) => {
            config.onLog?.(
              `[pi-coding] job=${jobId} verifier_busy attempt=${attempt} retryInMs=${delayMs} elapsedMs=${elapsedMs}`,
            );
            if (attempt === 1) {
              update({ summary: '正在排队等待独立复验槽位', tail: '正在排队等待独立复验槽位' });
            }
          },
        },
      );
      if (checks.length === 0 || checks.some((check) => check.exitCode !== 0)) {
        throw new Error('verification_failed');
      }
      signal.throwIfAborted();
      const artifactRefs = await writeDelivery(workspace, jobId, patch, {
        jobId,
        baseSha,
        changedFiles,
        checks,
        usage: snapshot.usage,
        sources: result.sources.length > 0 ? [...result.sources] : sources,
        patchSha256: createHash('sha256').update(patch).digest('hex'),
        executor: result.executor,
        routeReason: result.routeReason,
      });
      signal.throwIfAborted();
      update({
        status: 'exited',
        exitCode: 0,
        artifactRefs,
        summary: result.summary.slice(-500),
        tail: result.summary,
      });
    } catch (error) {
      fail(
        snapshot,
        signal.aborted
          ? String(signal.reason)
          : error instanceof Error
            ? error.message.slice(0, 1_000)
            : 'coding_failed',
      );
    } finally {
      delete job.steer;
      clearTimeout(timer);
      active.delete(jobId);
    }
  }

  return {
    async init(): Promise<void> {
      recoverInterrupted();
      await pi.init?.();
    },
    getActiveSessionCount: () => active.size + (pi.getActiveSessionCount?.() ?? 0),
    async getSession(id) {
      recoverInterrupted();
      return get(id) ?? pi.getSession(id);
    },
    async startSession(req) {
      recoverInterrupted();
      const id = req.sessionId;
      const existing = get(id) ?? (await pi.getSession(id)) ?? get(id);
      if (existing) return existing;
      if (req.role !== 'coding') return pi.startSession(req);
      if (!CODING_JOB_ID_RE.test(id)) throw new Error('invalid_coding_job_id');
      const now = new Date().toISOString();
      const snapshot = save({
        sessionId: id,
        role: 'coding',
        status: 'running',
        workspaceMode: 'dir',
        workspaceDir: path.join(workspace, 'projects', id),
        worktreeBranch: null,
        startedAt: now,
        updatedAt: now,
        endedAt: null,
        pendingApproval: null,
        exitCode: null,
        usage: { inputTokens: 0, outputTokens: 0, costUsdMicros: 0 },
        summary: '正在准备独立副本',
        artifactRefs: [],
        tail: '',
      });
      const executionOptions: CodingExecutionOptions | undefined =
        req.executor !== undefined ||
        req.isolation !== undefined ||
        req.repoUrl !== undefined ||
        req.requiresResearch !== undefined
          ? {
              ...(req.executor !== undefined ? { executor: req.executor } : {}),
              ...(req.isolation !== undefined ? { isolation: req.isolation } : {}),
              ...(req.repoUrl !== undefined ? { repoUrl: req.repoUrl } : {}),
              ...(req.requiresResearch !== undefined ? { requiresResearch: req.requiresResearch } : {}),
            }
          : undefined;
      const job: Active = { controller: new AbortController() };
      active.set(id, job);
      job.done = run(
        job,
        snapshot,
        req.prompt,
        Math.min(config.budgetUsd, req.budgetUsd ?? Infinity),
        req.timeoutMs ?? 1_800_000,
        executionOptions,
      );
      return snapshot;
    },
    async sendMessage(id, text, mode) {
      if (!get(id)) return pi.sendMessage(id, text, mode);
      return (await active.get(id)?.steer?.(text)) ?? false;
    },
    async deliverApprovalSignal(id, approval, decision, reason) {
      return get(id) ? false : pi.deliverApprovalSignal(id, approval, decision, reason);
    },
    async cancelSession(id) {
      if (!get(id)) return pi.cancelSession(id);
      const job = active.get(id);
      job?.controller.abort('cancelled_by_owner');
      await job?.done;
      return get(id);
    },
    async close(): Promise<void> {
      for (const job of active.values()) job.controller.abort('pi_coding_interrupted');
      await Promise.all([...active.values()].map((job) => job.done));
      db.close();
      await pi.close();
    },
  };
}