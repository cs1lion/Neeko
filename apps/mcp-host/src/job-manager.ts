import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SpanKind, SpanStatusCode, type Tracer } from '@opentelemetry/api';
import {
  ATTR,
  SPAN_NAMES,
  createSpanLinkFromTraceparent,
  getTracer,
} from '@neeko/telemetry';
import {
  ExecutionGitReceiptSchema,
  ExecutionVerificationReceiptSchema,
  canTransitionRemoteTaskStatus,
  isTerminalRemoteTaskStatus,
  type ApprovalRiskLevel,
  type Clock,
  type ExecutionGitReceipt,
  type ExecutionVerificationReceipt,
  type RemoteTask,
  type RemoteTaskArtifactRef,
  type RemoteTaskControlAck,
  type RemoteTaskEvent,
  type RemoteTaskStatus,
  systemClock,
} from '@neeko/protocol';
import type { CallbackClient } from './callback-client.js';
import type {
  CodingRunnerAdapter,
  CodingRunnerContext,
  CodingRunnerUsage,
} from './coding-runner.js';

/** Synchronous bounded backoff for Windows transient rename locks. */
function sleepSync(ms: number): void {
  const waitArray = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(waitArray, 0, 0, ms);
}

/**
 * Job lifecycle owner for the mcp-host control plane (Phase 4, issue #40).
 *
 * - `requestId` idempotency (never double-launches a coding agent on retries),
 * - transitions guarded by the Phase 1 protocol state machine (cancel/completed
 *   races can never unseat a terminal state),
 * - concurrency cap + per-job TTL abort,
 * - approval parking: `need_approval` suspends the runner on a promise that
 *   `tasks.approve` resolves; owner rejection aborts the job to `cancelled`,
 * - every significant transition pushes a signed callback (best effort — the
 *   Brain reconciles by polling if delivery fails).
 */

export interface HostJob {
  readonly jobId: string;
  readonly requestId: string;
  readonly hostId: string;
  readonly toolName: string;
  readonly domain: RemoteTask['domain'];
  readonly arguments: Record<string, unknown>;
  readonly callbackUrl?: string;
  readonly createdAt: string;
  status: RemoteTaskStatus;
  summary: string;
  artifactRefs: RemoteTaskArtifactRef[];
  costUsdMicros: number;
  inputTokens: number;
  outputTokens: number;
  errorMessage: string | null;
  updatedAt: string;
  expiresAt: string;
  approvalId: string | null;
  pendingSandboxApprovalId?: string | null;
  gitReceipt?: ExecutionGitReceipt | null;
  verificationReceipt?: ExecutionVerificationReceipt | null;
  /** Monotonic execution attempt / checkpoint sequence echoed to Brain (additive). */
  attempt?: number;
  checkpointSeq?: number;
  /** W3C trace context of the originating Brain turn. */
  readonly traceparent?: string;
}

export interface PendingApprovalRequest {
  readonly actionType: string;
  readonly target: string;
  readonly summary: string;
  readonly riskLevel: ApprovalRiskLevel;
  readonly payload?: Record<string, unknown>;
}

export interface JobManagerOptions {
  readonly hostId: string;
  readonly runner: CodingRunnerAdapter;
  /**
   * Phase 5 (#43): browser-domain runner. When absent, `domain: 'browser'`
   * submissions FAIL CLOSED (never routed to the coding runner — that would
   * run social actions against code-agent credentials/tooling).
   */
  readonly browserRunner?: CodingRunnerAdapter | null;
  readonly clock?: Clock;
  readonly callbackClient?: CallbackClient | null;
  readonly defaultCallbackUrl?: string;
  readonly maxConcurrentJobs?: number;
  readonly defaultTtlMs?: number;
  readonly stateDir?: string;
  /**
   * Root for per-job working directories (`<workspaceDir>/<jobId>`). MUST be
   * separate from `stateDir`: the coding CLI must never get a cwd that contains
   * `jobs.json` or other jobs' logs.
   */
  readonly workspaceDir?: string;
  readonly durableReconnect?: boolean;
  readonly onLog?: (line: string) => void;
  /** Optional explicit tracer; falls back to the global provider's tracer. */
  readonly tracer?: Tracer;
}

interface PendingApprovalResult {
  readonly decision: 'approved' | 'rejected';
  readonly note?: string;
}

interface PendingApproval {
  readonly approvalId: string;
  resolve: (result: PendingApprovalResult) => void;
  readonly job: HostJob;
}

interface ReattachApprovalState {
  readonly approvalId: string;
  readonly sandboxApprovalId: string | null;
  readonly promise: Promise<PendingApprovalResult>;
  readonly resolve: (result: PendingApprovalResult) => void;
}

const SUMMARY_MAX_CHARS = 500;

/**
 * AUD-05: terminal jobs retained in the on-disk snapshot. Non-terminal jobs
 * (queued / running / waiting_approval) are always retained regardless of this
 * cap; only the oldest terminal jobs are evicted once the terminal count grows
 * past the limit.
 */
const SNAPSHOT_MAX_TERMINAL_JOBS = 500;

function truncate(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars)}…`;
}

function nowIsoFrom(clock: Clock, ms: number): string {
  return new Date(ms).toISOString();
}

export class JobManager {
  public readonly hostId: string;
  private readonly clock: Clock;
  private readonly runner: CodingRunnerAdapter;
  private readonly browserRunner: CodingRunnerAdapter | null;
  private readonly callbackClient: CallbackClient | null;
  private readonly defaultCallbackUrl?: string;
  private readonly maxConcurrentJobs: number;
  private readonly defaultTtlMs: number;
  private readonly stateDir?: string;
  private readonly workspaceDir?: string;
  private readonly onLog: (line: string) => void;
  private readonly tracer?: Tracer;

  private readonly jobs = new Map<string, HostJob>();
  private readonly jobsByRequestId = new Map<string, string>();
  private readonly queue: string[] = [];
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly abortControllers = new Map<string, AbortController>();
  private readonly ttlTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly deferredReconnectJobIds: string[] = [];
  private readonly durableReconnectEnabled: boolean;
  private runningCount = 0;
  private jobSeq = 0;

  constructor(options: JobManagerOptions) {
    this.hostId = options.hostId;
    this.clock = options.clock ?? systemClock;
    this.runner = options.runner;
    this.browserRunner = options.browserRunner ?? null;
    this.callbackClient = options.callbackClient ?? null;
    this.defaultCallbackUrl = options.defaultCallbackUrl;
    this.maxConcurrentJobs = Math.max(1, options.maxConcurrentJobs ?? 2);
    this.defaultTtlMs = Math.max(1_000, options.defaultTtlMs ?? 30 * 60_000);
    this.stateDir = options.stateDir;
    this.workspaceDir = options.workspaceDir;
    this.durableReconnectEnabled =
      options.durableReconnect ?? Boolean(options.runner.supportsDurableReconnect);
    this.onLog = options.onLog ?? (() => undefined);
    this.tracer = options.tracer;

    if (this.stateDir) {
      fs.mkdirSync(path.join(this.stateDir, 'logs'), { recursive: true });
      this.loadPersistedJobs();
    }
    if (this.workspaceDir) {
      fs.mkdirSync(this.workspaceDir, { recursive: true });
    }
  }

  public getLogPath(jobId: string): string {
    return path.join(this.stateDir ?? path.join(process.cwd(), 'state'), 'logs', `${jobId}.log`);
  }

  // ---------------------------------------------------------------------------
  // Submit (idempotent)
  // ---------------------------------------------------------------------------

  public submit(params: {
    requestId: string;
    toolName: string;
    domain: RemoteTask['domain'];
    arguments: Record<string, unknown>;
    callbackUrl?: string;
    ttlMs?: number;
    traceparent?: string;
    attempt?: number;
  }): { jobId: string; requestId: string; status: RemoteTaskStatus; acceptedAt: string; created: boolean; attempt: number; checkpointSeq: number } {
    // Phase 5 (#43) fail-closed domain routing: a `browser` job must never
    // silently fall back to the coding runner (wrong creds/tooling/egress
    // domain), so refuse the submit outright when no browser runner exists.
    if (params.domain === 'browser' && !this.browserRunner) {
      throw new Error('Browser domain is not enabled on this mcp-host');
    }

    const existingId = this.jobsByRequestId.get(params.requestId);
    if (existingId) {
      const existing = this.jobs.get(existingId);
      if (existing) {
        // Idempotent retry: return the original accept, never re-launch.
        return {
          jobId: existing.jobId,
          requestId: existing.requestId,
          status: existing.status,
          acceptedAt: existing.createdAt,
          created: false,
          attempt: existing.attempt ?? 1,
          checkpointSeq: existing.checkpointSeq ?? 0,
        };
      }
    }

    const nowMs = this.clock.nowMs();
    const ttlMs = Math.max(1_000, params.ttlMs ?? this.defaultTtlMs);
    const jobId = `job_${++this.jobSeq}_${crypto.randomUUID().slice(0, 8)}`;
    const job: HostJob = {
      jobId,
      requestId: params.requestId,
      hostId: this.hostId,
      toolName: params.toolName,
      domain: params.domain,
      arguments: params.arguments ?? {},
      callbackUrl: params.callbackUrl ?? this.defaultCallbackUrl,
      createdAt: nowIsoFrom(this.clock, nowMs),
      status: 'queued',
      summary: '',
      artifactRefs: [],
      costUsdMicros: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorMessage: null,
      updatedAt: nowIsoFrom(this.clock, nowMs),
      expiresAt: nowIsoFrom(this.clock, nowMs + ttlMs),
      approvalId: null,
      attempt:
        Number.isInteger(params.attempt) && (params.attempt ?? 0) > 0
          ? Math.floor(params.attempt!)
          : 1,
      checkpointSeq: 0,
      traceparent: params.traceparent,
    };

    this.jobs.set(jobId, job);
    this.jobsByRequestId.set(params.requestId, jobId);
    this.queue.push(jobId);
    try {
      // T7 fail-closed submit: reject and roll back every in-memory index/queue
      // entry if jobs.json cannot be durably written; never pump the runner.
      this.persistSnapshotOrThrow();
    } catch (err) {
      const queueIndex = this.queue.indexOf(jobId);
      if (queueIndex >= 0) this.queue.splice(queueIndex, 1);
      this.jobsByRequestId.delete(params.requestId);
      this.jobs.delete(jobId);
      throw err;
    }

    // Snapshot the accept payload BEFORE pumping: runJob() transitions to
    // 'running' synchronously up to its first await, and the Brain expects the
    // queued-state receipt from the submit contract.
    const accept = {
      jobId: job.jobId,
      requestId: job.requestId,
      status: job.status,
      acceptedAt: job.createdAt,
      created: true,
      attempt: job.attempt ?? 1,
      checkpointSeq: job.checkpointSeq ?? 0,
    };
    this.pumpQueue();
    return accept;
  }

  // ---------------------------------------------------------------------------
  // Queries & control plane
  // ---------------------------------------------------------------------------

  public getStatus(jobId: string): RemoteTask | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    return {
      jobId: job.jobId,
      requestId: job.requestId,
      hostId: this.hostId,
      toolName: job.toolName,
      domain: job.domain,
      status: job.status,
      summary: job.summary,
      artifactRefs: job.artifactRefs,
      costUsdMicros: job.costUsdMicros,
      inputTokens: job.inputTokens,
      outputTokens: job.outputTokens,
      errorMessage: job.errorMessage,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      expiresAt: job.expiresAt,
      approvalId: job.approvalId,
      attempt: job.attempt ?? 1,
      checkpointSeq: job.checkpointSeq ?? 0,
      ...(job.gitReceipt ? { gitReceipt: job.gitReceipt } : {}),
      ...(job.verificationReceipt ? { verificationReceipt: job.verificationReceipt } : {}),
      traceparent: job.traceparent,
    };
  }

  /**
   * `tasks.status` enrichment for durable sessions: workspaceDir + worktreeBranch
   * let the Brain's SelfEvoExecutionPort prove git_worktree isolation and open
   * the PR against the branch that the sandbox actually created.
   */
  public async getStatusWithWorkspace(
    jobId: string,
  ): Promise<
    (RemoteTask & {
      workspaceDir?: string;
      worktreeBranch?: string;
    }) | null
  > {
    const base = this.getStatus(jobId);
    if (!base) return null;
    const rawJob = this.jobs.get(jobId);

    const runner = this.runnerFor(base.domain);
    if (!runner.inspectDurableSession) {
      return {
        ...base,
        ...(rawJob?.gitReceipt ? { gitReceipt: rawJob.gitReceipt } : {}),
        ...(rawJob?.verificationReceipt
          ? { verificationReceipt: rawJob.verificationReceipt }
          : {}),
      };
    }

    const inspection = await runner.inspectDurableSession(jobId).catch(() => null);
    if (!inspection) {
      return {
        ...base,
        ...(rawJob?.gitReceipt ? { gitReceipt: rawJob.gitReceipt } : {}),
        ...(rawJob?.verificationReceipt
          ? { verificationReceipt: rawJob.verificationReceipt }
          : {}),
      };
    }

    const boundReceipt =
      rawJob?.gitReceipt ??
      (rawJob ? this.bindJobGitReceipt(rawJob, inspection.gitReceipt) : null);
    const boundVerification =
      rawJob?.verificationReceipt ??
      (rawJob
        ? this.bindJobVerificationReceipt(rawJob, inspection.verificationReceipt, boundReceipt)
        : null);

    return {
      ...base,
      ...(inspection.workspaceDir ? { workspaceDir: inspection.workspaceDir } : {}),
      ...(inspection.worktreeBranch ? { worktreeBranch: inspection.worktreeBranch } : {}),
      // Only publish references committed by the Host; merge monotonic usage.
      ...(inspection.usage
        ? {
            costUsdMicros: Math.max(base.costUsdMicros ?? 0, inspection.usage.costUsdMicros),
            inputTokens: Math.max(base.inputTokens ?? 0, inspection.usage.inputTokens),
            outputTokens: Math.max(base.outputTokens ?? 0, inspection.usage.outputTokens),
          }
        : {}),
      ...(boundReceipt ? { gitReceipt: boundReceipt } : {}),
      ...(boundVerification ? { verificationReceipt: boundVerification } : {}),
    };
  }

  public listJobs(): readonly HostJob[] {
    return [...this.jobs.values()];
  }

  public approve(jobId: string, approvalId: string, decision: 'approved' | 'rejected', note?: string): RemoteTaskControlAck {
    const job = this.jobs.get(jobId);
    if (!job) {
      return { jobId, accepted: false, status: 'failed', message: `unknown job ${jobId}` };
    }
    const pending = this.pendingApprovals.get(jobId);
    if (job.status !== 'waiting_approval' || !pending || pending.approvalId !== approvalId) {
      return {
        jobId,
        accepted: false,
        status: job.status,
        message: 'job is not waiting for this approval',
      };
    }
    this.pendingApprovals.delete(jobId);
    job.approvalId = null;
    job.pendingSandboxApprovalId = null;
    this.touch(job);

    if (decision === 'approved') {
      pending.resolve({ decision: 'approved', ...(note ? { note } : {}) });
      this.transition(job, 'running', { summary: note ? `已批准：${note}` : '已批准，继续执行' });
      void this.pushCallback(job, { kind: 'progress', summary: job.summary });
    } else {
      // Rejection settles the job to `cancelled` deterministically (the Brain's
      // forwardApprovalDecision syncs on the ack). For durable runners, let the
      // runner deliver `{ decision: 'rejected', note }` to POST /sessions/:id/signal
      // instead of racing ahead with an immediate abort/cancel; non-durable
      // runners still receive an immediate abort.
      pending.resolve({ decision: 'rejected', ...(note ? { note } : {}) });
      if (!this.runnerFor(job.domain).supportsDurableReconnect) {
        this.abortControllers.get(jobId)?.abort(new Error('approval_rejected'));
      }
      this.transition(job, 'cancelled', { summary: note ? `主人拒绝：${note}` : '主人拒绝了审批，任务已取消' });
      void this.pushCallback(job, { kind: 'cancelled', reason: job.summary });
    }
    this.persistSnapshot();
    return { jobId, accepted: true, status: job.status };
  }

  public async cancel(jobId: string, reason?: string): Promise<RemoteTaskControlAck> {
    const job = this.jobs.get(jobId);
    if (!job) {
      // Unknown job (e.g. host restarted): the Brain may settle its local row.
      return { jobId, accepted: true, status: 'cancelled', message: 'job not tracked (already gone)' };
    }
    if (isTerminalRemoteTaskStatus(job.status)) {
      return {
        jobId,
        accepted: true,
        status: job.status,
        ...this.currentUsage(job),
        message: 'already terminal',
      };
    }
    const pending = this.pendingApprovals.get(jobId);
    if (pending) {
      this.pendingApprovals.delete(jobId);
      pending.resolve({ decision: 'rejected' });
    }
    job.approvalId = null;
    job.pendingSandboxApprovalId = null;
    this.abortControllers.get(jobId)?.abort(new Error('cancelled_by_owner'));
    this.transition(job, 'cancelled', { summary: reason ? `已取消：${reason}` : '已取消' });
    // Stop first, then settle any metered turn since the last progress poll.
    const runner = this.runnerFor(job.domain);
    const final = await runner.inspectDurableSession?.(jobId).catch(() => null);
    if (final?.usage) {
      const usage = this.usagePatch(final.usage);
      job.costUsdMicros = Math.max(job.costUsdMicros, usage.costUsdMicros);
      job.inputTokens = Math.max(job.inputTokens, usage.inputTokens);
      job.outputTokens = Math.max(job.outputTokens, usage.outputTokens);
    }
    void this.pushCallback(job, { kind: 'cancelled', reason: reason ?? '' });
    this.persistSnapshot();
    return { jobId, accepted: true, status: 'cancelled', ...this.currentUsage(job) };
  }

  public async steer(jobId: string, instruction: string): Promise<RemoteTaskControlAck> {
    const job = this.jobs.get(jobId);
    if (!job) {
      return { jobId, accepted: false, status: 'failed', message: `unknown job ${jobId}` };
    }
    if (isTerminalRemoteTaskStatus(job.status)) {
      return { jobId, accepted: false, status: job.status, message: 'job already terminal' };
    }
    const forwarded = (await this.runnerFor(job.domain).steer?.(jobId, instruction)) ?? false;
    if (job.status === 'running' && !forwarded) {
      return { jobId, accepted: false, status: 'running', message: 'runner does not accept steering' };
    }
    this.touch(job);
    return { jobId, accepted: true, status: job.status, message: forwarded ? 'instruction forwarded' : 'queued for resume' };
  }

  public resolveApproval(
    jobId: string,
    approvalId: string,
    decision: 'approved' | 'rejected',
    note?: string,
  ): RemoteTaskControlAck {
    return this.approve(jobId, approvalId, decision, note);
  }

  public async reconcileOnStartup(): Promise<{ reconnected: number; failed: number }> {
    const pendingIds = this.deferredReconnectJobIds.splice(0);
    let reconnected = 0;
    let failed = 0;

    for (const jobId of pendingIds) {
      const job = this.jobs.get(jobId);
      if (!job || isTerminalRemoteTaskStatus(job.status)) continue;

      const runner = this.runnerFor(job.domain);
      const inspection = runner.inspectDurableSession
        ? await runner.inspectDurableSession(job.jobId).catch(() => null)
        : null;

      if (!inspection) {
        this.transition(job, 'failed', {
          errorMessage: 'interrupted_during_host_restart',
          summary: '任务失败：宿主重启后未找到沙箱会话',
        });
        void this.pushCallback(job, {
          kind: 'failed',
          errorMessage: 'interrupted_during_host_restart',
          summary: job.summary,
        });
        failed += 1;
        continue;
      }

      if (inspection.status === 'exited' || inspection.status === 'idle') {
        const artifactRefs = [...inspection.artifactRefs];
        const gitReceipt = this.bindJobGitReceipt(job, inspection.gitReceipt);
        const verificationReceipt = this.bindJobVerificationReceipt(
          job,
          inspection.verificationReceipt,
          gitReceipt,
        );
        this.transition(job, 'completed', {
          summary: truncate(inspection.summary || '任务完成', SUMMARY_MAX_CHARS),
          artifactRefs,
          ...(inspection.usage ? this.usagePatch(inspection.usage) : {}),
          errorMessage: null,
          approvalId: null,
          ...(gitReceipt ? { gitReceipt } : {}),
          ...(verificationReceipt ? { verificationReceipt } : {}),
        });
        void this.pushCallback(job, {
          kind: 'completed',
          summary: job.summary,
          artifactRefs,
          ...this.currentUsage(job),
          ...(gitReceipt ? { gitReceipt } : {}),
          ...(verificationReceipt ? { verificationReceipt } : {}),
        });
        reconnected += 1;
        continue;
      }

      if (inspection.status === 'cancelled') {
        this.transition(job, 'cancelled', {
          summary: truncate(inspection.summary || '任务已取消', SUMMARY_MAX_CHARS),
          artifactRefs: [...inspection.artifactRefs],
          ...(inspection.usage ? this.usagePatch(inspection.usage) : {}),
          approvalId: null,
        });
        void this.pushCallback(job, {
          kind: 'cancelled',
          reason: job.summary,
          artifactRefs: job.artifactRefs,
          ...this.currentUsage(job),
        });
        failed += 1;
        continue;
      }

      if (inspection.status === 'failed') {
        const msg = truncate(inspection.summary || 'durable session failed', SUMMARY_MAX_CHARS);
        this.transition(job, 'failed', {
          errorMessage: msg,
          summary: `任务失败：${msg}`,
          artifactRefs: [...inspection.artifactRefs],
          ...(inspection.usage ? this.usagePatch(inspection.usage) : {}),
        });
        void this.pushCallback(job, {
          kind: 'failed',
          errorMessage: msg,
          summary: job.summary,
          artifactRefs: job.artifactRefs,
          ...this.currentUsage(job),
        });
        failed += 1;
        continue;
      }

      if (runner.attachToDurableSession) {
        let reattachApproval: ReattachApprovalState | undefined;
        if (
          job.status === 'waiting_approval' &&
          job.approvalId &&
          inspection.status === 'waiting_approval' &&
          inspection.pendingApproval &&
          (!job.pendingSandboxApprovalId ||
            job.pendingSandboxApprovalId === inspection.pendingApproval.approvalId)
        ) {
          // Preserve the original approvalId across host restarts so existing
          // Brain / Owner approval cards remain actionable immediately after
          // reconcileOnStartup() without a race window.
          const preservedApprovalId = job.approvalId;
          const sandboxApprovalId = inspection.pendingApproval.approvalId;
          job.pendingSandboxApprovalId = sandboxApprovalId;
          let resolveReattach!: (result: PendingApprovalResult) => void;
          const promise = new Promise<PendingApprovalResult>((resolve) => {
            resolveReattach = resolve;
          });
          this.pendingApprovals.set(job.jobId, {
            approvalId: preservedApprovalId,
            resolve: resolveReattach,
            job,
          });
          reattachApproval = {
            approvalId: preservedApprovalId,
            sandboxApprovalId,
            promise,
            resolve: resolveReattach,
          };
        } else if (job.status === 'waiting_approval') {
          job.status = 'running';
          job.approvalId = null;
          job.pendingSandboxApprovalId = null;
        }
        this.runningCount += 1;
        void this.runJob(job, {
          attachOnly: true,
          ...(reattachApproval ? { reattachApproval } : {}),
        });
        reconnected += 1;
      } else {
        this.transition(job, 'failed', {
          errorMessage: 'interrupted_during_host_restart',
          summary: '任务失败：执行器不支持断点重连',
        });
        failed += 1;
      }
    }

    this.persistSnapshot();
    return { reconnected, failed };
  }

  public async close(): Promise<void> {
    await this.runner.waitForPendingStarts?.();
    this.abortAll('host_detach');
    this.persistSnapshot();
  }

  /** Shutdown hook: abort everything currently running/queued. */
  public abortAll(reason = 'host_shutdown'): void {
    for (const controller of this.abortControllers.values()) {
      controller.abort(new Error(reason));
    }
    for (const timer of this.ttlTimers.values()) {
      clearTimeout(timer);
    }
    this.ttlTimers.clear();
    this.queue.length = 0;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  private runnerFor(domain: RemoteTask['domain']): CodingRunnerAdapter {
    return domain === 'browser' && this.browserRunner ? this.browserRunner : this.runner;
  }

  private pumpQueue(): void {
    while (this.runningCount < this.maxConcurrentJobs && this.queue.length > 0) {
      const jobId = this.queue.shift();
      if (!jobId) break;
      const job = this.jobs.get(jobId);
      if (!job || job.status !== 'queued') continue;
      this.runningCount += 1;
      void this.runJob(job);
    }
  }

  private async runJob(
    job: HostJob,
    opts: { attachOnly?: boolean; reattachApproval?: ReattachApprovalState } = {},
  ): Promise<void> {
    const tracer = this.tracer ?? getTracer('neeko-mcp-host');
    const link = createSpanLinkFromTraceparent(job.traceparent, {
      [ATTR.NEEKO_REMOTE_TASK_ID]: job.jobId,
    });
    await tracer.startActiveSpan(
      SPAN_NAMES.MCP_EXECUTE,
      {
        kind: SpanKind.SERVER,
        root: true,
        // Async queue handoff: the submit trace is preserved as a Link, not a
        // parent, so a delayed job keeps its own trace while staying causally
        // connected to the Gateway/Brain turn that submitted it.
        links: link ? [link] : [],
        attributes: {
          [ATTR.GEN_AI_TOOL_NAME]: job.toolName,
          [ATTR.NEEKO_REMOTE_TASK_ID]: job.jobId,
          'neeko.remote_task.domain': job.domain,
        },
      },
      async (span) => {
        try {
          await this.runJobInner(job, opts);
        } catch (err) {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }

  private async runJobInner(
    job: HostJob,
    opts: { attachOnly?: boolean; reattachApproval?: ReattachApprovalState } = {},
  ): Promise<void> {
    const abortController = new AbortController();
    this.abortControllers.set(job.jobId, abortController);
    let pendingReattachApproval = opts.reattachApproval ?? null;
    let onReattachAbort: (() => void) | undefined;
    if (pendingReattachApproval) {
      const reattached = pendingReattachApproval;
      onReattachAbort = () => reattached.resolve({ decision: 'rejected' });
      abortController.signal.addEventListener('abort', onReattachAbort, { once: true });
    }

    const remainingTtlMs = Math.max(1_000, Date.parse(job.expiresAt) - this.clock.nowMs());
    const requestedTimeoutMs =
      typeof job.arguments.timeoutMs === 'number' &&
      Number.isFinite(job.arguments.timeoutMs) &&
      job.arguments.timeoutMs > 0
        ? Math.floor(job.arguments.timeoutMs)
        : undefined;
    const timeoutMs = Math.max(
      1_000,
      requestedTimeoutMs === undefined
        ? remainingTtlMs
        : Math.min(remainingTtlMs, requestedTimeoutMs),
    );
    const ttlMs = remainingTtlMs;
    const ttlTimer = setTimeout(() => {
      abortController.abort(new Error('ttl_expired'));
    }, ttlMs);
    ttlTimer.unref?.();
    this.ttlTimers.set(job.jobId, ttlTimer);

    const logFilePath = this.getLogPath(job.jobId);
    // Per-job cwd, deliberately OUTSIDE stateDir. Falling back to stateDir only
    // for legacy single-container runs, and even then under a jobs/ subtree.
    const jobWorkspace = path.join(
      this.workspaceDir ?? path.join(this.stateDir ?? process.cwd(), 'jobs'),
      job.jobId,
    );
    try {
      fs.mkdirSync(jobWorkspace, { recursive: true });
    } catch (err) {
      this.onLog(
        `[jobs] workspace mkdir failed for ${job.jobId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    try {
      // The coding CLI may run in another container/UID (coding-sandbox), so the
      // directory must stay group-writable. umask strips that from mkdir's mode,
      // hence the explicit chmod; on Windows this is a harmless no-op.
      fs.chmodSync(jobWorkspace, 0o2775);
    } catch {
      // non-POSIX filesystem or not the owner — the local runner still works
    }
    const ctx: CodingRunnerContext = {
      jobId: job.jobId,
      requestId: job.requestId,
      workspaceDir: jobWorkspace,
      logFilePath,
      arguments: job.arguments,
      signal: abortController.signal,
      ...(job.domain === 'general' ? { role: 'research' as const } : {}),
      timeoutMs,
      emitProgress: async (summary, artifactRefs, usage) => {
        if (abortController.signal.aborted || isTerminalRemoteTaskStatus(job.status)) return;
        // A usage snapshot after reconnect must not invalidate an approval card.
        if (job.status === 'waiting_approval') {
          if (usage) this.transition(job, job.status, this.usagePatch(usage));
          return;
        }
        this.transition(job, 'running', {
          summary: truncate(summary, SUMMARY_MAX_CHARS),
          ...(artifactRefs && artifactRefs.length > 0 ? { artifactRefs } : {}),
          ...(usage ? this.usagePatch(usage) : {}),
        });
        void this.pushCallback(job, {
          kind: 'progress',
          summary: job.summary,
          ...(artifactRefs && artifactRefs.length > 0 ? { artifactRefs } : {}),
          ...(usage ? this.usagePatch(usage) : {}),
        });
      },
      requestApproval: async (req) => {
        const sandboxApprovalId =
          typeof req.payload?.sandboxApprovalId === 'string'
            ? req.payload.sandboxApprovalId
            : null;
        if (
          pendingReattachApproval &&
          (!pendingReattachApproval.sandboxApprovalId ||
            !sandboxApprovalId ||
            pendingReattachApproval.sandboxApprovalId === sandboxApprovalId)
        ) {
          const reattached = pendingReattachApproval;
          pendingReattachApproval = null;
          if (abortController.signal.aborted) {
            return { decision: 'rejected' };
          }
          const res = await reattached.promise;
          if (this.pendingApprovals.get(job.jobId)?.approvalId === reattached.approvalId) {
            this.pendingApprovals.delete(job.jobId);
          }
          if (res.decision === 'rejected') {
            return res;
          }
          job.approvalId = null;
          job.pendingSandboxApprovalId = null;
          if (job.status === 'waiting_approval') {
            this.transition(job, 'running', { summary: res.note ? `已批准：${res.note}` : '审批通过，继续执行' });
          }
          return res;
        }
        if (abortController.signal.aborted || job.status !== 'running') {
          throw new Error('job is not running');
        }
        const approvalId = `appr_${crypto.randomUUID()}`;
        job.approvalId = approvalId;
        job.pendingSandboxApprovalId = sandboxApprovalId;
        this.transition(job, 'waiting_approval', { summary: truncate(req.summary, SUMMARY_MAX_CHARS) });
        this.persistSnapshot();
        void this.pushCallback(job, {
          kind: 'need_approval',
          // Round-trip contract: the Brain must echo THIS id back via
          // `tasks.approve`; it is the only id the parked promise accepts.
          approvalId,
          actionType: req.actionType,
          target: req.target,
          summary: req.summary,
          riskLevel: req.riskLevel,
          expiresAt: job.expiresAt,
          ...(req.payload ? { payload: req.payload } : {}),
        });

        let onAbort: (() => void) | undefined;
        const res = await new Promise<PendingApprovalResult>((resolve) => {
          this.pendingApprovals.set(job.jobId, { approvalId, resolve, job });
          onAbort = () => resolve({ decision: 'rejected' });
          abortController.signal.addEventListener('abort', onAbort, { once: true });
        });
        if (onAbort) {
          abortController.signal.removeEventListener('abort', onAbort);
        }

        if (this.pendingApprovals.get(job.jobId)?.approvalId === approvalId) {
          this.pendingApprovals.delete(job.jobId);
        }
        if (res.decision === 'rejected') {
          return res;
        }
        job.approvalId = null;
        job.pendingSandboxApprovalId = null;
        if ((job.status as RemoteTaskStatus) === 'waiting_approval') {
          this.transition(job, 'running', { summary: res.note ? `已批准：${res.note}` : '审批通过，继续执行' });
        }
        return res;
      },
    };

    try {
      if (!opts.attachOnly) {
        if (!this.transition(job, 'running', { summary: '任务已启动' })) {
          return; // cancel raced ahead of the pump
        }
        this.persistSnapshot();
      }
      const runner = this.runnerFor(job.domain);
      const result =
        opts.attachOnly && runner.attachToDurableSession
          ? await runner.attachToDurableSession(ctx)
          : await runner.run(ctx);
      if (isTerminalRemoteTaskStatus(job.status)) {
        return; // cancel / rejection already settled the terminal
      }
      const artifactRefs = runner.supportsDurableReconnect
        ? [...result.artifactRefs]
        : [
            ...result.artifactRefs,
            {
              kind: 'log' as const,
              label: 'Execution Log',
              uri: `file://${logFilePath.replace(/\\/g, '/')}`,
            },
          ].slice(0, 12);
      const gitReceipt = this.bindJobGitReceipt(job, result.gitReceipt);
      const verificationReceipt = this.bindJobVerificationReceipt(
        job,
        result.verificationReceipt,
        gitReceipt,
      );
      this.transition(job, 'completed', {
        summary: truncate(result.summary || '任务完成', SUMMARY_MAX_CHARS),
        artifactRefs,
        ...(result.usage ? this.usagePatch(result.usage) : {}),
        errorMessage: null,
        ...(gitReceipt ? { gitReceipt } : {}),
        ...(verificationReceipt ? { verificationReceipt } : {}),
      });
      void this.pushCallback(job, {
        kind: 'completed',
        summary: job.summary,
        artifactRefs,
        ...this.currentUsage(job),
        ...(gitReceipt ? { gitReceipt } : {}),
        ...(verificationReceipt ? { verificationReceipt } : {}),
      });
    } catch (err) {
      if (isTerminalRemoteTaskStatus(job.status)) {
        return;
      }
      const message = truncate(
        err instanceof Error ? err.message : String(err),
        SUMMARY_MAX_CHARS,
      );
      if (message === 'host_detach' || message === 'host_shutdown') {
        return;
      }
      this.transition(job, 'failed', { errorMessage: message, summary: `任务失败：${message}` });
      void this.pushCallback(job, {
        kind: 'failed',
        errorMessage: message,
        summary: job.summary,
        artifactRefs: job.artifactRefs,
        ...this.currentUsage(job),
      });
    } finally {
      if (onReattachAbort) {
        abortController.signal.removeEventListener('abort', onReattachAbort);
      }
      if (
        opts.reattachApproval &&
        this.pendingApprovals.get(job.jobId)?.approvalId === opts.reattachApproval.approvalId
      ) {
        this.pendingApprovals.delete(job.jobId);
      }
      const timer = this.ttlTimers.get(job.jobId);
      if (timer) clearTimeout(timer);
      this.ttlTimers.delete(job.jobId);
      this.abortControllers.delete(job.jobId);
      this.runningCount = Math.max(0, this.runningCount - 1);
      this.persistSnapshot();
      this.pumpQueue();
    }
  }

  /**
   * Bind and validate an execution-domain Git receipt against this HostJob's
   * exact jobId and requestId. Drops malformed or cross-job receipts fail-closed.
   */
  private bindJobGitReceipt(
    job: HostJob,
    receipt: ExecutionGitReceipt | null | undefined,
  ): ExecutionGitReceipt | null {
    if (!receipt) return null;
    const parsed = ExecutionGitReceiptSchema.safeParse(receipt);
    if (!parsed.success) return null;
    if (parsed.data.jobId !== job.jobId) return null;
    if (parsed.data.requestId !== undefined && parsed.data.requestId !== job.requestId) {
      return null;
    }
    return {
      ...parsed.data,
      requestId: job.requestId,
    };
  }

  /**
   * Bind and validate an execution-domain verification receipt against this
   * HostJob's jobId, requestId, and bound gitReceipt (when present). Drops
   * malformed, cross-job, or commit-mismatched receipts fail-closed.
   */
  private bindJobVerificationReceipt(
    job: HostJob,
    receipt: ExecutionVerificationReceipt | null | undefined,
    gitReceipt: ExecutionGitReceipt | null,
  ): ExecutionVerificationReceipt | null {
    if (!receipt) return null;
    const parsed = ExecutionVerificationReceiptSchema.safeParse(receipt);
    if (!parsed.success) return null;
    if (parsed.data.jobId !== job.jobId) return null;
    if (parsed.data.requestId !== undefined && parsed.data.requestId !== job.requestId) {
      return null;
    }
    if (gitReceipt) {
      if (parsed.data.headCommit.toLowerCase() !== gitReceipt.headCommit.toLowerCase()) {
        return null;
      }
      if (parsed.data.branchName !== gitReceipt.branchName) {
        return null;
      }
      if (parsed.data.workspaceDir.trim() !== gitReceipt.workspaceDir.trim()) {
        return null;
      }
    }
    return {
      ...parsed.data,
      requestId: job.requestId,
    };
  }

  /**
   * State-machine-guarded local transition. Returns false (no write, no
   * callback) when the target state is illegal from the current one.
   */
  private transition(
    job: HostJob,
    next: RemoteTaskStatus,
    patch: Partial<
      Pick<
        HostJob,
        | 'summary'
        | 'artifactRefs'
        | 'errorMessage'
        | 'approvalId'
        | 'costUsdMicros'
        | 'inputTokens'
        | 'outputTokens'
        | 'gitReceipt'
        | 'verificationReceipt'
      >
    > = {},
  ): boolean {
    if (!canTransitionRemoteTaskStatus(job.status, next)) {
      return false;
    }
    job.status = next;
    if (patch.summary !== undefined) job.summary = patch.summary;
    if (patch.artifactRefs !== undefined) job.artifactRefs = patch.artifactRefs;
    if (patch.errorMessage !== undefined) job.errorMessage = patch.errorMessage;
    if (patch.approvalId !== undefined) job.approvalId = patch.approvalId;
    if (patch.costUsdMicros !== undefined) {
      job.costUsdMicros = Math.max(job.costUsdMicros, patch.costUsdMicros);
    }
    if (patch.inputTokens !== undefined) {
      job.inputTokens = Math.max(job.inputTokens, patch.inputTokens);
    }
    if (patch.outputTokens !== undefined) {
      job.outputTokens = Math.max(job.outputTokens, patch.outputTokens);
    }
    if (patch.gitReceipt !== undefined) job.gitReceipt = patch.gitReceipt;
    if (patch.verificationReceipt !== undefined) {
      job.verificationReceipt = patch.verificationReceipt;
    }
    this.touch(job);
    return true;
  }

  private touch(job: HostJob): void {
    job.updatedAt = this.clock.nowIso();
    job.checkpointSeq = Math.max(job.checkpointSeq ?? 0, 0) + 1;
  }

  private usagePatch(
    usage: CodingRunnerUsage,
  ): Pick<HostJob, 'costUsdMicros' | 'inputTokens' | 'outputTokens'> {
    return {
      costUsdMicros: Math.max(0, Math.floor(usage.costUsdMicros)),
      inputTokens: Math.max(0, Math.floor(usage.inputTokens)),
      outputTokens: Math.max(0, Math.floor(usage.outputTokens)),
    };
  }

  private currentUsage(
    job: HostJob,
  ): Pick<HostJob, 'costUsdMicros' | 'inputTokens' | 'outputTokens'> {
    return {
      costUsdMicros: job.costUsdMicros,
      inputTokens: job.inputTokens,
      outputTokens: job.outputTokens,
    };
  }

  private async pushCallback(
    job: HostJob,
    // Per-kind required fields come from the discriminated union arms.
    fields: Partial<RemoteTaskEvent> & { kind: RemoteTaskEvent['kind'] },
  ): Promise<void> {
    if (!this.callbackClient || !job.callbackUrl) return;
    const event = {
      eventId: `evt_${crypto.randomUUID()}`,
      jobId: job.jobId,
      requestId: job.requestId,
      hostId: this.hostId,
      timestamp: this.clock.nowIso(),
      attempt: job.attempt ?? 1,
      checkpointSeq: job.checkpointSeq ?? 0,
      traceparent: job.traceparent,
      ...this.currentUsage(job),
      ...fields,
    } as unknown as RemoteTaskEvent;

    try {
      const result = await this.callbackClient.send(job.callbackUrl, event);
      if (!result.delivered) {
        this.onLog(
          `[jobs] callback ${fields.kind} for ${job.jobId} undelivered (${result.error ?? 'unknown'}) — Brain polling will reconcile`,
        );
      }
    } catch (err) {
      this.onLog(
        `[jobs] callback push threw for ${job.jobId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Optional JSON persistence (survives host restarts without a database)
  // ---------------------------------------------------------------------------

  /**
   * AUD-05: select jobs for the on-disk snapshot. Every non-terminal job
   * survives the cap; only terminal jobs are evicted, oldest first, once their
   * count exceeds {@link SNAPSHOT_MAX_TERMINAL_JOBS}. The requestId index is
   * rebuilt on load from exactly this retained snapshot, so evicted terminal
   * jobs never leak back into `jobsByRequestId`.
   */
  private selectSnapshotJobs(): HostJob[] {
    const all = [...this.jobs.values()];
    const nonTerminal: HostJob[] = [];
    const terminal: HostJob[] = [];
    for (const job of all) {
      if (isTerminalRemoteTaskStatus(job.status)) terminal.push(job);
      else nonTerminal.push(job);
    }
    const retainedTerminal = terminal.slice(-SNAPSHOT_MAX_TERMINAL_JOBS);
    return [...nonTerminal, ...retainedTerminal];
  }

  private persistSnapshot(): void {
    try {
      this.persistSnapshotOrThrow();
    } catch {
      // persistSnapshotOrThrow already logged the failure; non-submit callers
      // keep their pre-existing best-effort persistence behavior.
    }
  }

  private persistSnapshotOrThrow(): void {
    if (!this.stateDir) return;
    const file = path.join(this.stateDir, 'jobs.json');
    // Unique per-write temp name: no stale fixed `.tmp` to collide with or
    // leave behind after a crash mid-write.
    const tmp = path.join(
      this.stateDir,
      `jobs.json.${process.pid}.${crypto.randomUUID()}.tmp`,
    );
    const snapshot = this.selectSnapshotJobs();
    let fd: number | null = null;
    try {
      fd = fs.openSync(tmp, 'w');
      fs.writeFileSync(fd, JSON.stringify(snapshot, null, 2), 'utf8');
      // fsync the file before the atomic rename so a crash cannot leave a
      // zero-length or half-written snapshot behind.
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      this.renameSyncWithRetry(tmp, file);
      // Best-effort directory fsync: persists the rename on platforms/filesystems
      // that support it; ignored where unsupported (the rename itself is atomic).
      const dirFd = fs.openSync(this.stateDir, 'r');
      try {
        fs.fsyncSync(dirFd);
      } catch {
        // Directory fsync unsupported on some platforms/filesystems.
      } finally {
        fs.closeSync(dirFd);
      }
    } catch (err) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Already closed.
        }
      }
      // Clean up the temp file on failure so no partial write lingers.
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // Cleanup best-effort.
      }
      this.onLog(`[jobs] persist failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * Windows AV/indexer/backup scans can transiently hold `jobs.json` during
   * rename (EPERM/EBUSY/EACCES). Retry those codes briefly before failing.
   */
  private renameSyncWithRetry(from: string, to: string): void {
    const retryCodes = new Set(['EPERM', 'EBUSY', 'EACCES']);
    const delaysMs = [10, 25, 50, 100, 200];
    for (let attempt = 0; ; attempt += 1) {
      try {
        fs.renameSync(from, to);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (!code || !retryCodes.has(code) || attempt >= delaysMs.length) throw err;
        sleepSync(delaysMs[attempt]!);
      }
    }
  }

  /**
   * Quarantine a corrupt snapshot: rename `jobs.json` to a unique
   * `jobs.json.corrupt[.N]` backup so the operator can inspect it. Falls back
   * to a copy if the rename cannot be performed. Returns the truthful outcome
   * so callers never claim "quarantined" when preservation failed.
   */
  private quarantineCorruptSnapshot(file: string): {
    readonly ok: boolean;
    readonly method: 'rename' | 'copy' | 'none';
    readonly backup?: string;
    readonly error?: string;
  } {
    const stateDir = this.stateDir!;
    let backup = path.join(stateDir, 'jobs.json.corrupt');
    let n = 1;
    while (fs.existsSync(backup)) {
      backup = path.join(stateDir, `jobs.json.corrupt.${n}`);
      n += 1;
    }
    try {
      this.renameSyncWithRetry(file, backup);
      return { ok: true, method: 'rename', backup };
    } catch (renameErr) {
      try {
        fs.copyFileSync(file, backup);
        return {
          ok: true,
          method: 'copy',
          backup,
          error: renameErr instanceof Error ? renameErr.message : String(renameErr),
        };
      } catch (copyErr) {
        return {
          ok: false,
          method: 'none',
          error:
            `rename: ${renameErr instanceof Error ? renameErr.message : String(renameErr)}; ` +
            `copy: ${copyErr instanceof Error ? copyErr.message : String(copyErr)}`,
        };
      }
    }
  }

  private describeQuarantine(
    result: ReturnType<JobManager['quarantineCorruptSnapshot']>,
  ): string {
    if (result.ok && result.method === 'rename') {
      return `quarantined to ${result.backup}`;
    }
    if (result.ok && result.method === 'copy') {
      return `quarantined by copy at ${result.backup}; original left in place`;
    }
    return `quarantine failed (${result.error ?? 'unknown error'}); original left in place`;
  }

  private loadPersistedJobs(): void {
    const file = path.join(this.stateDir!, 'jobs.json');
    if (!fs.existsSync(file)) return;

    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      // AUD-05 / R2-NEW-03: an I/O error (EACCES/EBUSY/EIO) is NOT corruption.
      // Fail closed without quarantining or moving the original snapshot.
      const message =
        `[jobs] failed to read jobs.json; refusing to start without modifying it ` +
        `(${err instanceof Error ? err.message : String(err)})`;
      this.onLog(message);
      throw new Error(message);
    }

    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) {
        const message =
          `[jobs] failed to parse jobs.json; refusing to start without modifying it ` +
          `(${err instanceof Error ? err.message : String(err)})`;
        this.onLog(message);
        throw new Error(message);
      }
      // AUD-05: do NOT silently clear both Maps and start fresh — that drops
      // every idempotency key without an operator-visible signal. Quarantine the
      // corrupt file and fail closed: the constructor propagates this error so
      // the host refuses to boot instead of running with an empty idempotency map.
      const quarantine = this.quarantineCorruptSnapshot(file);
      const message =
        `[jobs] jobs.json is corrupt and ${this.describeQuarantine(quarantine)}; ` +
        `refusing to start with an empty idempotency map (${err.message})`;
      this.onLog(message);
      throw new Error(message);
    }

    if (!Array.isArray(raw)) {
      const quarantine = this.quarantineCorruptSnapshot(file);
      const message =
        `[jobs] jobs.json is not a job array; ${this.describeQuarantine(quarantine)}; ` +
        'refusing to start with an empty idempotency map';
      this.onLog(message);
      throw new Error(message);
    }

    for (const job of raw as HostJob[]) {
      if (
        !job ||
        typeof job.jobId !== 'string' ||
        typeof job.requestId !== 'string' ||
        job.requestId.trim().length === 0
      ) {
        continue;
      }
      job.costUsdMicros = Number.isFinite(job.costUsdMicros)
        ? Math.max(0, Math.floor(job.costUsdMicros))
        : 0;
      job.inputTokens = Number.isFinite(job.inputTokens)
        ? Math.max(0, Math.floor(job.inputTokens))
        : 0;
      job.outputTokens = Number.isFinite(job.outputTokens)
        ? Math.max(0, Math.floor(job.outputTokens))
        : 0;
      job.artifactRefs = Array.isArray(job.artifactRefs) ? job.artifactRefs : [];
      const rawAttempt: unknown = job.attempt;
      job.attempt =
        typeof rawAttempt === 'number' && Number.isInteger(rawAttempt) && rawAttempt > 0
          ? Math.floor(rawAttempt)
          : 1;
      const rawCheckpointSeq: unknown = job.checkpointSeq;
      job.checkpointSeq =
        typeof rawCheckpointSeq === 'number' &&
        Number.isInteger(rawCheckpointSeq) &&
        rawCheckpointSeq >= 0
          ? Math.floor(rawCheckpointSeq)
          : 0;
      if (!isTerminalRemoteTaskStatus(job.status)) {
        if (this.durableReconnectEnabled && job.domain !== 'browser') {
          this.deferredReconnectJobIds.push(job.jobId);
        } else {
          // Never auto-replay a legacy coding CLI after restart; settle it as failed
          // so the Brain reports it and the owner can resubmit deliberately.
          job.status = 'failed';
          job.errorMessage = 'interrupted_during_host_restart';
          job.updatedAt = this.clock.nowIso();
        }
      }
      this.jobs.set(job.jobId, job);
      this.jobsByRequestId.set(job.requestId, job.jobId);
      const seq = Number(/^job_(\d+)_/.exec(job.jobId)?.[1]);
      if (Number.isFinite(seq) && seq > this.jobSeq) this.jobSeq = seq;
    }
    this.persistSnapshot();
  }
}
