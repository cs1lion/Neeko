import type {
  ApprovalRiskLevel,
  ExecutionGitReceipt,
  ExecutionVerificationReceipt,
  RemoteTaskArtifactRef,
} from '@neeko/protocol';
import {
  extractPrompt,
  tailLines,
  type CodingRunnerAdapter,
  type CodingRunnerContext,
  type CodingRunnerResult,
  type CodingRunnerUsage,
  type DurableSessionInspection,
} from './coding-runner.js';

/**
 * `RemoteSandboxCodingRunner` — control-plane side of the coding domain split.
 *
 * The CLI / durable runtime is NOT spawned here. This runner dispatches to the
 * `coding-sandbox` worker over `coding_net` and polls it for progress,
 * steering, and `beforeTool` approval wakeups; the only credentials it carries
 * are the sandbox worker token (never the MCP host auth token or the callback
 * HMAC secret).
 */

export interface RemoteSandboxCodingRunnerOptions {
  readonly baseUrl: string;
  readonly token: string;
  readonly requestTimeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly progressIntervalMs?: number;
  readonly useDurableSessions?: boolean;
  /** Injectable for tests / local hosts. */
  readonly fetchImpl?: typeof fetch;
}

interface SandboxSnapshot {
  jobId: string;
  status: 'running' | 'exited' | 'failed' | 'cancelled';
  exitCode: number | null;
  tail: string;
  startedAt: string;
  endedAt: string | null;
}

interface DurableSandboxSnapshot {
  sessionId: string;
  status:
    | 'running'
    | 'waiting_approval'
    | 'waiting_input'
    | 'idle'
    | 'exited'
    | 'failed'
    | 'cancelled';
  tail: string;
  summary: string;
  artifactRefs: RemoteTaskArtifactRef[];
  usage?: CodingRunnerUsage;
  workspaceDir?: string;
  worktreeBranch?: string | null;
  gitReceipt?: ExecutionGitReceipt | null;
  verificationReceipt?: ExecutionVerificationReceipt | null;
  pendingApproval: {
    approvalId: string;
    actionType: string;
    target: string;
    summary: string;
    riskLevel: ApprovalRiskLevel;
  } | null;
  exitCode: number | null;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
}

const MAX_POLL_FAILURES = 3;

export class RemoteSandboxCodingRunner implements CodingRunnerAdapter {
  public readonly runnerId = 'remote-sandbox-coding-runner';
  public readonly supportsDurableReconnect: boolean;
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly progressIntervalMs: number;
  private readonly useDurableSessions: boolean;
  private readonly pendingStarts = new Map<string, Promise<unknown>>();

  constructor(options: RemoteSandboxCodingRunnerOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 1_500;
    this.progressIntervalMs = options.progressIntervalMs ?? 5_000;
    this.useDurableSessions = options.useDurableSessions ?? false;
    this.supportsDurableReconnect = this.useDurableSessions;
  }

  private async request(pathname: string, init: RequestInit = {}): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      return await this.fetchImpl(`${this.baseUrl}${pathname}`, {
        ...init,
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
          ...(init.headers ?? {}),
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private isDetachAbort(signal: AbortSignal): boolean {
    const reason = (signal as AbortSignal & { reason?: unknown }).reason;
    const msg = reason instanceof Error ? reason.message : String(reason ?? '');
    return msg === 'host_detach' || msg === 'host_shutdown';
  }

  async run(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    if (this.useDurableSessions) {
      const prompt = extractPrompt(ctx.arguments);
      const role =
        ctx.role ??
        (ctx.arguments.role === 'research' || ctx.arguments.role === 'self_dev'
          ? ctx.arguments.role
          : 'coding');
      const workspaceMode =
        ctx.workspaceMode ??
        (ctx.arguments.workspaceMode === 'git_worktree' ? 'git_worktree' : 'dir');
      const rawBudgetUsd = ctx.budgetUsd ?? ctx.arguments.budgetUsd;
      const rawTimeoutMs = ctx.timeoutMs ?? ctx.arguments.timeoutMs;
      const rawVerificationProfile = ctx.arguments.verificationProfile;
      const verificationProfile =
        rawVerificationProfile === 'L1' ||
        rawVerificationProfile === 'L2' ||
        rawVerificationProfile === 'L3'
          ? rawVerificationProfile
          : undefined;
      let executor: 'local' | 'daytona' | undefined;
      if (ctx.arguments.executor !== undefined) {
        if (ctx.arguments.executor !== 'local' && ctx.arguments.executor !== 'daytona') {
          throw new Error(`invalid_coding_executor_option: ${String(ctx.arguments.executor)}`);
        }
        executor = ctx.arguments.executor;
      }
      let isolation: 'local' | 'cloud' | undefined;
      if (ctx.arguments.isolation !== undefined) {
        if (ctx.arguments.isolation !== 'local' && ctx.arguments.isolation !== 'cloud') {
          throw new Error(`invalid_coding_isolation_option: ${String(ctx.arguments.isolation)}`);
        }
        isolation = ctx.arguments.isolation;
      }
      let repoUrl: string | undefined;
      if (ctx.arguments.repoUrl !== undefined) {
        if (
          typeof ctx.arguments.repoUrl !== 'string' ||
          ctx.arguments.repoUrl.trim().length === 0 ||
          ctx.arguments.repoUrl.trim().length > 2048
        ) {
          throw new Error('invalid_coding_repo_url_option');
        }
        repoUrl = ctx.arguments.repoUrl.trim();
      }
      let requiresResearch: boolean | undefined;
      if (ctx.arguments.requiresResearch !== undefined) {
        if (typeof ctx.arguments.requiresResearch !== 'boolean') {
          throw new Error('invalid_coding_requires_research_option');
        }
        requiresResearch = ctx.arguments.requiresResearch;
      }
      const startPromise = this.request('/sessions', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: ctx.jobId,
          requestId: ctx.requestId,
          prompt,
          role,
          workspaceMode,
          ...(verificationProfile ? { verificationProfile } : {}),
          ...(rawBudgetUsd !== undefined ? { budgetUsd: rawBudgetUsd } : {}),
          ...(rawTimeoutMs !== undefined ? { timeoutMs: rawTimeoutMs } : {}),
          ...(executor !== undefined ? { executor } : {}),
          ...(isolation !== undefined ? { isolation } : {}),
          ...(repoUrl !== undefined ? { repoUrl } : {}),
          ...(requiresResearch !== undefined ? { requiresResearch } : {}),
        }),
      });
      this.pendingStarts.set(ctx.jobId, startPromise);
      let created: Response;
      try {
        created = await startPromise;
      } finally {
        if (this.pendingStarts.get(ctx.jobId) === startPromise) {
          this.pendingStarts.delete(ctx.jobId);
        }
      }
      if (!created.ok) {
        const detail = await created.text().catch(() => '');
        throw new Error(
          `sandbox rejected session ${ctx.jobId} (HTTP ${created.status}): ${detail.slice(0, 300)}`,
        );
      }
      return this.pollDurableSession(ctx);
    }

    const prompt = extractPrompt(ctx.arguments);

    const created = await this.request('/jobs', {
      method: 'POST',
      body: JSON.stringify({ jobId: ctx.jobId, prompt }),
    });
    if (!created.ok) {
      const detail = await created.text().catch(() => '');
      throw new Error(`sandbox rejected job ${ctx.jobId} (HTTP ${created.status}): ${detail.slice(0, 300)}`);
    }

    let cancelRequested = false;
    const onAbort = (): void => {
      cancelRequested = true;
      void this.request(`/jobs/${encodeURIComponent(ctx.jobId)}/cancel`, { method: 'POST' }).catch(
        () => undefined,
      );
    };
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });

    let lastProgressAtMs = 0;
    let lastTail = '';
    let pollFailures = 0;

    try {
      for (;;) {
        if (ctx.signal.aborted || cancelRequested) {
          throw new Error('cancelled_by_owner');
        }
        await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));

        let response: Response;
        try {
          response = await this.request(`/jobs/${encodeURIComponent(ctx.jobId)}`);
        } catch (err) {
          pollFailures += 1;
          if (pollFailures >= MAX_POLL_FAILURES) {
            throw new Error(
              `sandbox worker unreachable for job ${ctx.jobId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          continue;
        }
        if (response.status === 404) {
          throw new Error(`sandbox lost job ${ctx.jobId} (worker restarted)`);
        }
        if (!response.ok) {
          pollFailures += 1;
          if (pollFailures >= MAX_POLL_FAILURES) {
            throw new Error(`sandbox status failed for job ${ctx.jobId} (HTTP ${response.status})`);
          }
          continue;
        }
        pollFailures = 0;
        const snapshot = (await response.json()) as SandboxSnapshot;

        if (snapshot.status === 'running' && snapshot.tail !== lastTail) {
          lastTail = snapshot.tail;
          const now = Date.now();
          if (now - lastProgressAtMs >= this.progressIntervalMs) {
            lastProgressAtMs = now;
            const line = tailLines(snapshot.tail, 2);
            if (line.length > 0) {
              void ctx.emitProgress(`沙箱运行中… ${line}`).catch(() => undefined);
            }
          }
          continue;
        }

        if (snapshot.status === 'cancelled') {
          throw new Error('cancelled_by_owner');
        }

        const tail = tailLines(snapshot.tail, 12);
        if (snapshot.status === 'failed' || (snapshot.exitCode !== null && snapshot.exitCode !== 0)) {
          throw new Error(
            `coding CLI exited with code ${snapshot.exitCode ?? 'null'}: ${tail.slice(0, 400)}`,
          );
        }
        if (snapshot.status === 'exited') {
          return {
            summary: tail.length > 0 ? tail.slice(0, 500) : `sandbox job ${ctx.jobId} finished`,
            artifactRefs: [] as readonly RemoteTaskArtifactRef[],
          };
        }
      }
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
  }

  async waitForPendingStarts(): Promise<void> {
    if (this.pendingStarts.size === 0) return;
    await Promise.allSettled([...this.pendingStarts.values()]);
  }

  async attachToDurableSession(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    return this.pollDurableSession(ctx);
  }

  async inspectDurableSession(jobId: string): Promise<DurableSessionInspection | null> {
    if (!this.useDurableSessions) return null;
    try {
      const response = await this.request(`/sessions/${encodeURIComponent(jobId)}`);
      if (!response.ok) return null;
      const snap = (await response.json()) as DurableSandboxSnapshot;
      return {
        status: snap.status,
        summary: snap.summary,
        tail: snap.tail,
        exitCode: snap.exitCode,
        artifactRefs: snap.artifactRefs ?? [],
        ...(snap.usage ? { usage: snap.usage } : {}),
        pendingApproval: snap.pendingApproval ?? null,
        ...(snap.workspaceDir ? { workspaceDir: snap.workspaceDir } : {}),
        ...(snap.worktreeBranch !== undefined
          ? { worktreeBranch: snap.worktreeBranch }
          : {}),
        ...(snap.gitReceipt !== undefined ? { gitReceipt: snap.gitReceipt } : {}),
        ...(snap.verificationReceipt !== undefined
          ? { verificationReceipt: snap.verificationReceipt }
          : {}),
      };
    } catch {
      return null;
    }
  }

  private async pollDurableSession(ctx: CodingRunnerContext): Promise<CodingRunnerResult> {
    let cancelRequested = false;
    const onAbort = (): void => {
      if (this.isDetachAbort(ctx.signal)) return;
      cancelRequested = true;
      void this.request(`/sessions/${encodeURIComponent(ctx.jobId)}/cancel`, {
        method: 'POST',
      }).catch(() => undefined);
    };
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });

    let lastProgressAtMs = 0;
    let lastTail = '';
    let lastUsage: CodingRunnerUsage | undefined;
    let pollFailures = 0;
    const handledApprovals = new Set<string>();

    try {
      for (;;) {
        if (ctx.signal.aborted) {
          if (this.isDetachAbort(ctx.signal)) {
            throw new Error('host_detach');
          }
          throw new Error('cancelled_by_owner');
        }
        if (cancelRequested) {
          throw new Error('cancelled_by_owner');
        }

        let response: Response;
        try {
          response = await this.request(`/sessions/${encodeURIComponent(ctx.jobId)}`);
        } catch (err) {
          pollFailures += 1;
          if (pollFailures >= MAX_POLL_FAILURES) {
            throw new Error(
              `sandbox worker unreachable for session ${ctx.jobId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
          continue;
        }
        if (response.status === 404) {
          throw new Error(`sandbox lost session ${ctx.jobId} (worker restarted)`);
        }
        if (!response.ok) {
          pollFailures += 1;
          if (pollFailures >= MAX_POLL_FAILURES) {
            throw new Error(
              `sandbox session status failed for ${ctx.jobId} (HTTP ${response.status})`,
            );
          }
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
          continue;
        }
        pollFailures = 0;
        const snapshot = (await response.json()) as DurableSandboxSnapshot;

        const usage = snapshot.usage;
        const usageChanged =
          usage !== undefined &&
          (usage.inputTokens !== lastUsage?.inputTokens ||
            usage.outputTokens !== lastUsage?.outputTokens ||
            usage.costUsdMicros !== lastUsage?.costUsdMicros);
        if (usageChanged) {
          lastUsage = usage;
          void ctx
            .emitProgress(
              snapshot.summary.trim().length > 0 ? snapshot.summary : '沙箱用量已更新',
              snapshot.artifactRefs,
              usage,
            )
            .catch(() => undefined);
        }

        if (
          snapshot.status === 'waiting_approval' &&
          snapshot.pendingApproval &&
          !handledApprovals.has(snapshot.pendingApproval.approvalId)
        ) {
          const pending = snapshot.pendingApproval;
          handledApprovals.add(pending.approvalId);
          let decision: 'approved' | 'rejected' = 'rejected';
          let note: string | undefined;
          try {
            const res = await ctx.requestApproval({
              actionType: pending.actionType,
              target: pending.target,
              summary: pending.summary,
              riskLevel: pending.riskLevel,
              payload: { sandboxApprovalId: pending.approvalId },
            });
            decision = res.decision;
            note = res.note;
            if (this.isDetachAbort(ctx.signal)) {
              const reason = (ctx.signal as AbortSignal & { reason?: unknown }).reason;
              throw reason instanceof Error
                ? reason
                : new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'host_detach');
            }
            if (cancelRequested || ctx.signal.aborted) {
              throw new Error('cancelled_by_owner');
            }
          } catch (err) {
            if (this.isDetachAbort(ctx.signal)) {
              throw new Error('host_detach');
            }
            if (cancelRequested || ctx.signal.aborted) {
              throw new Error('cancelled_by_owner');
            }
            await this.request(`/sessions/${encodeURIComponent(ctx.jobId)}/signal`, {
              method: 'POST',
              body: JSON.stringify({
                approvalId: pending.approvalId,
                decision: 'rejected',
                reason: err instanceof Error ? err.message : 'approval_rejected',
              }),
            }).catch(() => undefined);
            throw err;
          }

          if (decision === 'rejected') {
            let signalDelivered = false;
            try {
              const signalRes = await this.request(
                `/sessions/${encodeURIComponent(ctx.jobId)}/signal`,
                {
                  method: 'POST',
                  body: JSON.stringify({
                    approvalId: pending.approvalId,
                    decision: 'rejected',
                    ...(note ? { reason: note } : {}),
                  }),
                },
              );
              signalDelivered = signalRes.ok;
            } catch {
              signalDelivered = false;
            }
            if (!signalDelivered) {
              await this.request(`/sessions/${encodeURIComponent(ctx.jobId)}/cancel`, {
                method: 'POST',
              }).catch(() => undefined);
            }
            throw new Error('approval_rejected');
          }

          try {
            const signalRes = await this.request(
              `/sessions/${encodeURIComponent(ctx.jobId)}/signal`,
              {
                method: 'POST',
                body: JSON.stringify({
                  approvalId: pending.approvalId,
                  decision,
                  ...(note ? { reason: note } : {}),
                }),
              },
            );
            if (!signalRes.ok) {
              if (signalRes.status >= 500 || signalRes.status === 408 || signalRes.status === 429) {
                handledApprovals.delete(pending.approvalId);
              }
              console.error(
                `[sandbox-runner] failed to deliver approval signal ${pending.approvalId} for session ${ctx.jobId} (HTTP ${signalRes.status})`,
              );
              await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
              continue;
            }
          } catch (err) {
            handledApprovals.delete(pending.approvalId);
            console.error(
              `[sandbox-runner] network error delivering approval signal ${pending.approvalId} for session ${ctx.jobId}: ${err instanceof Error ? err.message : String(err)}`,
            );
            await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
            continue;
          }
          await new Promise((resolve) => setTimeout(resolve, Math.min(20, this.pollIntervalMs)));
          continue;
        }

        if (snapshot.status === 'running') {
          if (snapshot.tail !== lastTail) {
            lastTail = snapshot.tail;
            const now = Date.now();
            if (now - lastProgressAtMs >= this.progressIntervalMs) {
              lastProgressAtMs = now;
              const line = tailLines(snapshot.tail, 2);
              if (line.length > 0) {
                void ctx
                  .emitProgress(`沙箱运行中… ${line}`, snapshot.artifactRefs, snapshot.usage)
                  .catch(() => undefined);
              }
            }
          }
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
          continue;
        }

        if (snapshot.status === 'waiting_approval' || snapshot.status === 'waiting_input') {
          await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
          continue;
        }

        if (snapshot.status === 'cancelled') {
          throw new Error('cancelled_by_owner');
        }

        const tail = tailLines(snapshot.tail, 12);
        if (snapshot.status === 'failed' || (snapshot.exitCode !== null && snapshot.exitCode !== 0)) {
          throw new Error(
            `durable session exited with code ${snapshot.exitCode ?? 'null'}: ${tail.slice(0, 400)}`,
          );
        }
        if (snapshot.status === 'exited' || snapshot.status === 'idle') {
          return {
            summary:
              snapshot.summary.trim().length > 0
                ? snapshot.summary.slice(0, 500)
                : tail.length > 0
                  ? tail.slice(0, 500)
                  : `sandbox session ${ctx.jobId} finished`,
            artifactRefs: snapshot.artifactRefs ?? [],
            ...(snapshot.usage ? { usage: snapshot.usage } : {}),
            ...(snapshot.gitReceipt ? { gitReceipt: snapshot.gitReceipt } : {}),
            ...(snapshot.verificationReceipt
              ? { verificationReceipt: snapshot.verificationReceipt }
              : {}),
          };
        }
      }
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
    }
  }

  async steer(jobId: string, instruction: string): Promise<boolean> {
    if (!this.useDurableSessions) {
      return false;
    }
    try {
      // T10 / RR-17: JobManager reports `running` before POST /sessions has created the
      // durable session in the sandbox worker. A steer issued in that window used to hit
      // POST /send first and fail with `session_not_found`, which JobManager surfaced as
      // `runner does not accept steering`. Wait for the in-flight start so the steer lands
      // on the created session instead of being dropped.
      const pendingStart = this.pendingStarts.get(jobId);
      if (pendingStart) {
        await pendingStart.catch(() => undefined);
      }
      const response = await this.request(`/sessions/${encodeURIComponent(jobId)}/send`, {
        method: 'POST',
        body: JSON.stringify({ instruction, mode: 'steer' }),
      });
      if (!response.ok) return false;
      const body = (await response.json()) as { accepted?: boolean };
      return body.accepted === true;
    } catch {
      return false;
    }
  }
}
