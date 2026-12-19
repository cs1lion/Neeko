import crypto from 'node:crypto';
import {
  remoteTaskEventKindToStatus,
  REMOTE_TASK_JOB_NOT_FOUND,
  RemoteTaskApproveInputSchema,
  RemoteTaskCancelInputSchema,
  RemoteTaskControlAckSchema,
  RemoteTaskEventSchema,
  RemoteTaskSchema,
  RemoteTaskStatusOutputSchema,
  RemoteTaskSteerInputSchema,
  RemoteTaskSubmitInputSchema,
  RemoteTaskSubmitOutputSchema,
  RemoteTaskUsageSchema,
  systemClock,
  type AgentSessionMode,
  type AgentSessionRecord,
  type Clock,
  type RemoteTask,
  type RemoteTaskArtifactRef,
  type RemoteTaskControlAck,
  type RemoteTaskEvent,
  type UnifiedProjectionBusPort,
} from '@neeko/protocol';
import type { SqliteBrainStore, StoredApprovalRecord } from './brain-store.js';
import { parseControlPayload } from './http-utils.js';
import type { McpActionPlugin } from './tools/mcp-plugin.js';

/**
 * `RemoteTaskCoordinator` (Phase 3, issue #37): the async remote-task loop
 * between Neeko's Brain and the physically isolated `apps/mcp-host`.
 *
 * - Non-blocking dispatch: `submitTask()` returns within milliseconds so
 *   GovernedBrain can keep chatting (`tasks.submit` short-commit contract).
 * - Callback consumption: `handleTaskEvent()` applies protocol state-machine
 *   transitions, `need_approval` fans into the existing `DeferredApproval` CAS
 *   flow, terminal states emit a `ToolFact` + Outbox report.
 * - Reconciliation: `reconcileActiveTasks()` runs inside `GovernedBrain.tick()`
 *   — sweeps expired zombie tasks and polls `tasks.status` for active tasks
 *   whose callbacks went missing.
 */

/**
 * The complete storage surface used by the remote-task coordinator. Keeping it
 * as an explicit `Pick` makes the production SplitBrainStore delegation
 * contract compiler-checked instead of relying on a cast to SqliteBrainStore.
 */
export type RemoteTaskStore = Pick<
  SqliteBrainStore,
  | 'createRemoteTaskWithSession'
  | 'getAgentSessionByJobId'
  | 'upsertAgentSession'
  | 'transitionRemoteTaskStatus'
  | 'transitionRemoteTaskToWaitingApproval'
  | 'getRemoteTask'
  | 'expireStaleRemoteTasks'
  | 'listActiveRemoteTasks'
>;

export interface RemoteTaskCoordinatorOptions {
  readonly brainStore: RemoteTaskStore;
  readonly mcpPlugin: McpActionCaller | null;
  readonly clock?: Clock;
  readonly hostId: string;
  readonly callbackUrl?: string;
  readonly defaultTtlMs?: number;
  readonly stalePollAfterMs?: number;
  /** Progress notifications are throttled to at most one Outbox message per interval. */
  readonly progressNotifyIntervalMs?: number;
  /** Optional unified projection bus; `submitTask()` emits `session.started` into it. */
  readonly projectionBus?: UnifiedProjectionBusPort;
}

export interface SubmitRemoteTaskParams {
  readonly requestId?: string;
  readonly toolName: string;
  readonly domain: RemoteTask['domain'];
  readonly arguments?: Record<string, unknown>;
  readonly ttlMs?: number;
  readonly traceparent?: string;
}

export interface SubmitRemoteTaskResult {
  readonly jobId: string;
  readonly requestId: string;
  readonly status: RemoteTask['status'];
  readonly summary: string;
  readonly created: boolean;
}

export type McpActionCaller = Pick<
  McpActionPlugin,
  'invokeControlTool'
>;

export type RemoteTaskNotifyKind =
  | 'progress'
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled';

/**
 * Structured milestone notification (no mechanical prose template). Hosts
 * personalize it via Deferred Stage B expressWithGuardrails().
 */
export interface RemoteTaskNotifyMessage {
  readonly kind: RemoteTaskNotifyKind;
  readonly jobId: string;
  readonly summary: string;
  readonly priority: 'low' | 'normal' | 'high';
  readonly approvalId?: string | null;
  readonly artifactRefs?: readonly RemoteTaskArtifactRef[];
  readonly errorMessage?: string | null;
}

export type RemoteTaskNotify = (message: RemoteTaskNotifyMessage) => void;

const APPROVAL_ACTION_TYPE = 'mcp_host.approve' as const;

export class RemoteTaskCoordinator {
  private readonly brainStore: RemoteTaskStore;
  private readonly mcpPlugin: McpActionCaller | null;
  private readonly clock: Clock;
  public readonly hostId: string;
  private readonly callbackUrl?: string;
  private readonly defaultTtlMs: number;
  private readonly stalePollAfterMs: number;
  private readonly progressNotifyIntervalMs: number;
  private readonly projectionBus: UnifiedProjectionBusPort | null;
  private lastProgressNotifyAtMs = new Map<string, number>();

  constructor(options: RemoteTaskCoordinatorOptions) {
    this.brainStore = options.brainStore;
    this.mcpPlugin = options.mcpPlugin;
    this.clock = options.clock ?? systemClock;
    this.hostId = options.hostId;
    this.callbackUrl = options.callbackUrl;
    this.defaultTtlMs = options.defaultTtlMs ?? 30 * 60_000;
    this.stalePollAfterMs = options.stalePollAfterMs ?? 60_000;
    this.progressNotifyIntervalMs = options.progressNotifyIntervalMs ?? 120_000;
    this.projectionBus = options.projectionBus ?? null;
  }

  // ---------------------------------------------------------------------------
  // Dispatch — non-blocking submit
  // ---------------------------------------------------------------------------

  /**
   * Fire a remote task and persist it idempotently. Returns immediately with
   * the `jobId` so the caller can answer the user without waiting for the
   * long-running remote work.
   */
  public async submitTask(params: SubmitRemoteTaskParams): Promise<SubmitRemoteTaskResult> {
    const input = RemoteTaskSubmitInputSchema.parse({
      requestId: params.requestId ?? crypto.randomUUID(),
      toolName: params.toolName,
      domain: params.domain,
      arguments: params.arguments ?? {},
      ...(this.callbackUrl ? { callbackUrl: this.callbackUrl } : {}),
      ttlMs: params.ttlMs ?? this.defaultTtlMs,
      ...(params.traceparent ? { traceparent: params.traceparent } : {}),
    });

    if (!this.mcpPlugin) {
      throw new Error('Remote MCP host is not configured (cannot submit tasks.submit)');
    }
    const exec = await this.mcpPlugin.invokeControlTool('tasks.submit', {
      requestId: input.requestId,
      toolName: input.toolName,
      domain: input.domain,
      arguments: input.arguments,
      ttlMs: input.ttlMs,
      ...(input.callbackUrl ? { callbackUrl: input.callbackUrl } : {}),
      ...(input.traceparent ? { traceparent: input.traceparent } : {}),
    }, {
      ...(input.traceparent ? { traceparent: input.traceparent } : {}),
    });
    if (exec.isError) {
      throw new Error(exec.text || 'Remote host rejected tasks.submit');
    }

    // Control-plane payloads are small JSON objects: prefer structuredContent,
    // fall back to the JSON text block.
    const output = RemoteTaskSubmitOutputSchema.parse(parseControlPayload(exec));
    const nowIso = this.clock.nowIso();
    const task = RemoteTaskSchema.parse({
      jobId: output.jobId,
      requestId: input.requestId,
      hostId: this.hostId,
      toolName: input.toolName,
      domain: input.domain,
      status: output.status,
      summary: '',
      artifactRefs: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: new Date(this.clock.nowMs() + (input.ttlMs ?? this.defaultTtlMs)).toISOString(),
      traceparent: input.traceparent,
    });
    // Idempotency + atomicity: persist `remote_tasks` and its 1:1 `agent_sessions`
    // row in a single SQLite transaction so a crash cannot leave an orphan task.
    const { task: persisted, session, created, sessionCreated } =
      this.brainStore.createRemoteTaskWithSession(task, (savedTask, existingSession) =>
        this.buildAgentSessionRecord(savedTask, input.arguments, existingSession),
      );
    if (sessionCreated) {
      this.emitSessionStarted(session);
    }

    return {
      jobId: persisted.jobId,
      requestId: persisted.requestId,
      status: persisted.status,
      summary: persisted.summary,
      created,
    };
  }

  /**
   * Every persisted remote task gets a 1:1 `agent_sessions` row so callbacks,
   * SessionMonitor polling and HUD projection can resolve it by `jobId`.
   * Emits `session.started` synchronously (<2ms) so SessionMonitor can wake
   * on demand and the 3D desk reflects the running task.
   */
  private buildAgentSessionRecord(
    task: RemoteTask,
    args: Record<string, unknown>,
    existing: AgentSessionRecord | null,
  ): AgentSessionRecord {
    const nowIso = this.clock.nowIso();
    const sessionId = existing?.sessionId ?? `sess_${task.jobId}`;
    const rawBudget = args.budgetUsd;
    const budgetUsdMicros =
      typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget >= 0
        ? Math.floor(rawBudget * 1_000_000)
        : null;
    return {
      sessionId,
      jobId: task.jobId,
      requestId: task.requestId,
      hostId: task.hostId,
      mode: mapRemoteTaskToSessionMode(task, args),
      status: task.status,
      title: task.toolName,
      summary: task.summary,
      worktreePath: existing?.worktreePath ?? null,
      approvalId: task.approvalId ?? null,
      costUsdMicros: existing?.costUsdMicros ?? 0,
      budgetUsdMicros: existing?.budgetUsdMicros ?? budgetUsdMicros,
      inputTokens: existing?.inputTokens ?? 0,
      outputTokens: existing?.outputTokens ?? 0,
      artifactRefs: task.artifactRefs,
      errorMessage: task.errorMessage ?? null,
      createdAt: existing?.createdAt ?? task.createdAt,
      updatedAt: nowIso,
      endedAt: existing?.endedAt ?? null,
    };
  }

  private emitSessionStarted(session: AgentSessionRecord): void {
    this.projectionBus?.emit({
      kind: 'session.started',
      sessionId: session.sessionId,
      mode: session.mode,
      status: session.status,
      summary: session.summary.length > 0 ? session.summary : `${session.title} 已提交`,
      costUsdMicros: session.costUsdMicros,
      approvalId: session.approvalId,
      timestamp: session.updatedAt,
    });
  }

  private ensureAgentSession(
    task: RemoteTask,
    args: Record<string, unknown>,
    created: boolean,
  ): AgentSessionRecord {
    const existing = created ? null : this.brainStore.getAgentSessionByJobId(task.jobId);
    if (existing && !created) {
      return existing;
    }
    const session = this.brainStore.upsertAgentSession(
      this.buildAgentSessionRecord(task, args, existing),
    );
    this.emitSessionStarted(session);
    return session;
  }

  // ---------------------------------------------------------------------------
  // Callback consumption
  // ---------------------------------------------------------------------------

  /**
   * Entry point for `source: 'mcp_host'` inbox events (webhook payloads or
   * reconciliation snapshots — same code path, same terminal protection).
   */
  public async handleTaskEvent(
    rawEvent: unknown,
    notify?: RemoteTaskNotify,
  ): Promise<{ applied: boolean; task: RemoteTask | null }> {
    const event = RemoteTaskEventSchema.parse(rawEvent);
    const nextStatus = remoteTaskEventKindToStatus(event.kind);

    if (event.kind === 'need_approval') {
      return this.handleNeedApprovalEvent(event, notify);
    }

    const patch: Parameters<RemoteTaskStore['transitionRemoteTaskStatus']>[2] = {};
    Object.assign(patch, RemoteTaskUsageSchema.partial().parse(event));
    if (event.kind === 'progress') {
      patch.summary = event.summary;
      if (event.artifactRefs.length > 0) patch.artifactRefs = event.artifactRefs;
    } else if (event.kind === 'completed') {
      patch.summary = event.summary;
      patch.artifactRefs = event.artifactRefs;
      patch.errorMessage = null;
      if (event.gitReceipt) {
        const existingTask = this.brainStore.getRemoteTask(event.jobId);
        const receiptJobMatches = event.gitReceipt.jobId === event.jobId;
        const receiptReqMatches =
          event.gitReceipt.requestId === undefined ||
          (event.gitReceipt.requestId === event.requestId &&
            (!existingTask || event.gitReceipt.requestId === existingTask.requestId));
        if (receiptJobMatches && receiptReqMatches) {
          patch.gitReceipt = event.gitReceipt;
        }
      }
      if (event.verificationReceipt) {
        const existingTask = this.brainStore.getRemoteTask(event.jobId);
        const vJobMatches = event.verificationReceipt.jobId === event.jobId;
        const vReqMatches =
          event.verificationReceipt.requestId === undefined ||
          (event.verificationReceipt.requestId === event.requestId &&
            (!existingTask || event.verificationReceipt.requestId === existingTask.requestId));
        const boundGit = patch.gitReceipt ?? existingTask?.gitReceipt ?? null;
        const vCommitMatches =
          !boundGit ||
          event.verificationReceipt.headCommit.toLowerCase() ===
            boundGit.headCommit.toLowerCase();
        if (vJobMatches && vReqMatches && vCommitMatches) {
          patch.verificationReceipt = event.verificationReceipt;
        }
      }
    } else if (event.kind === 'failed') {
      patch.summary = event.summary.length > 0 ? event.summary : '远程任务失败';
      if (event.artifactRefs.length > 0) patch.artifactRefs = event.artifactRefs;
      patch.errorMessage = event.errorMessage;
    } else {
      patch.summary = event.reason.length > 0 ? `已取消：${event.reason}` : '已取消';
      if (event.artifactRefs.length > 0) patch.artifactRefs = event.artifactRefs;
    }

    const { applied, task } = this.brainStore.transitionRemoteTaskStatus(
      event.jobId,
      nextStatus,
      patch,
    );

    if (!applied) {
      // Out-of-order / duplicate callbacks must never overwrite terminal state
      // or re-notify the owner — silently acknowledge.
      return { applied: false, task };
    }

    if (event.kind === 'progress') {
      this.maybeNotifyProgress(event, notify);
    } else {
      const summary =
        event.kind === 'completed'
          ? event.summary
          : event.kind === 'failed'
            ? event.summary.length > 0
              ? event.summary
              : `远程任务失败：${event.errorMessage}`
            : `远程任务已取消${event.reason ? `：${event.reason}` : ''}`;
      notify?.({
        kind: event.kind,
        jobId: event.jobId,
        summary,
        priority: event.kind === 'failed' ? 'high' : 'normal',
        approvalId: null,
        artifactRefs:
          event.artifactRefs.length > 0 ? event.artifactRefs : (task?.artifactRefs ?? []),
        errorMessage: event.kind === 'failed' ? event.errorMessage : null,
      });
    }

    return { applied: true, task };
  }

  private handleNeedApprovalEvent(
    event: Extract<RemoteTaskEvent, { kind: 'need_approval' }>,
    notify?: RemoteTaskNotify,
  ): { applied: boolean; task: RemoteTask | null } {
    const nowIso = this.clock.nowIso();
    const approval: StoredApprovalRecord = {
      id: `appr_${crypto.randomUUID()}`,
      actionType: APPROVAL_ACTION_TYPE,
      target: event.target,
      summary: event.summary,
      riskLevel: event.riskLevel,
      status: 'pending',
      requestedAt: nowIso,
      expiresAt: event.expiresAt ?? new Date(this.clock.nowMs() + 24 * 60 * 60_000).toISOString(),
      actionInvocation: {
        actionName: APPROVAL_ACTION_TYPE,
        arguments: {
          jobId: event.jobId,
          hostId: event.hostId,
          remoteActionType: event.actionType,
          // Host-side id wins over the locally minted `approval.id`: the host's
          // parked promise only accepts the id it generated.
          ...(event.approvalId ? { remoteApprovalId: event.approvalId } : {}),
        },
      },
      taskProgressId: event.jobId,
      sourceEventId: event.eventId,
    };

    // Atomic single-transaction transition: validate state -> insert approval -> bind approvalId.
    const result = this.brainStore.transitionRemoteTaskToWaitingApproval(
      event.jobId,
      event.summary,
      approval,
    );
    if (!result.applied) {
      return result;
    }

    notify?.({
      kind: 'waiting_approval',
      jobId: event.jobId,
      summary: event.summary,
      priority: 'high',
      approvalId: approval.id,
      artifactRefs: [],
    });
    return result;
  }

  private maybeNotifyProgress(
    event: Extract<RemoteTaskEvent, { kind: 'progress' }>,
    notify?: RemoteTaskNotify,
  ): void {
    const nowMs = this.clock.nowMs();
    const last = this.lastProgressNotifyAtMs.get(event.jobId) ?? 0;
    if (nowMs - last < this.progressNotifyIntervalMs) {
      return;
    }
    this.lastProgressNotifyAtMs.set(event.jobId, nowMs);
    notify?.({
      kind: 'progress',
      jobId: event.jobId,
      summary: event.summary,
      priority: 'low',
    });
  }

  // ---------------------------------------------------------------------------
  // Approval round-trip
  // ---------------------------------------------------------------------------

  /**
   * Forward an owner decision on a `mcp_host.approve` DeferredApproval back to
   * the remote host, then sync the local state machine from the ack.
   */
  public async forwardApprovalDecision(
    approval: StoredApprovalRecord,
    decision: 'approved' | 'rejected',
    note?: string,
  ): Promise<{ forwarded: boolean; task: RemoteTask | null }> {
    if (approval.actionType !== APPROVAL_ACTION_TYPE) {
      return { forwarded: false, task: null };
    }
    const jobId = approval.taskProgressId;
    if (!jobId) {
      return { forwarded: false, task: null };
    }

    const input = RemoteTaskApproveInputSchema.parse({
      jobId,
      approvalId: this.resolveRemoteApprovalId(approval),
      decision,
      note,
    });
    let ack: { accepted: boolean; status: RemoteTask['status']; message?: string };
    try {
      ack = await this.callControlAction('tasks.approve', input);
    } catch (err) {
      console.warn(
        `[brain] tasks.approve forward failed for ${jobId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { forwarded: false, task: this.brainStore.getRemoteTask(jobId) };
    }
    if (!ack.accepted) {
      // Remote did not take the decision (e.g. task already terminal there).
      return { forwarded: false, task: this.brainStore.getRemoteTask(jobId) };
    }

    let task: RemoteTask | null;
    if (decision === 'approved') {
      task = this.brainStore.transitionRemoteTaskStatus(jobId, 'running', {
        approvalId: null,
        summary: '审批通过，远程任务继续执行',
      }).task;
    } else {
      // Rejection settles into whatever terminal the host acked; a non-terminal
      // ack (host still winding down) is coerced to 'cancelled'.
      const settled =
        ack.status === 'completed' || ack.status === 'failed' ? ack.status : 'cancelled';
      task = this.brainStore.transitionRemoteTaskStatus(jobId, settled, {
        summary: settled === 'cancelled' ? '主人拒绝了审批，任务已取消' : `主人拒绝了审批（远端状态：${ack.status}）`,
        errorMessage: settled === 'failed' ? 'remote_reported_failed_on_reject' : undefined,
      }).task;
    }
    return { forwarded: true, task };
  }

  public static isMcpHostApproval(approval: StoredApprovalRecord): boolean {
    return approval.actionType === APPROVAL_ACTION_TYPE;
  }

  /**
   * The id the remote host is actually waiting on. `need_approval` carries it
   * (and `tasks.status` can recover it after a lost callback); older hosts that
   * never send it keep working through the local `approval.id` fallback.
   */
  private resolveRemoteApprovalId(approval: StoredApprovalRecord): string {
    const remoteId = approval.actionInvocation.arguments['remoteApprovalId'];
    return typeof remoteId === 'string' && remoteId.length > 0 ? remoteId : approval.id;
  }

  // ---------------------------------------------------------------------------
  // Mid-flight control
  // ---------------------------------------------------------------------------

  public async cancelTask(jobId: string, reason?: string): Promise<{ cancelled: boolean; task: RemoteTask | null }> {
    const input = RemoteTaskCancelInputSchema.parse({ jobId, reason });
    const ack = await this.callControlAction('tasks.cancel', input);
    if (!ack.accepted || (ack.status !== 'cancelled' && ack.status !== 'failed')) {
      // Host kept the task alive (or is still winding down); later callbacks
      // or the tick reconciliation will settle it. Don't fake a terminal here.
      return { cancelled: false, task: this.brainStore.getRemoteTask(jobId) };
    }
    if (ack.status === 'failed') {
      const { applied, task } = this.brainStore.transitionRemoteTaskStatus(jobId, 'failed', {
        ...RemoteTaskUsageSchema.partial().parse(ack),
        errorMessage: reason ?? 'cancel_reported_failure',
        summary: '取消时远端报告任务已失败',
      });
      return { cancelled: applied, task };
    }
    const { applied, task } = this.brainStore.transitionRemoteTaskStatus(jobId, 'cancelled', {
      ...RemoteTaskUsageSchema.partial().parse(ack),
      summary: reason ? `主人取消了任务：${reason}` : '主人取消了任务',
    });
    return { cancelled: applied, task };
  }

  public async steerTask(jobId: string, instruction: string): Promise<{ steered: boolean; task: RemoteTask | null }> {
    const input = RemoteTaskSteerInputSchema.parse({ jobId, instruction });
    const ack = await this.callControlAction('tasks.steer', input);
    if (!ack.accepted) {
      return { steered: false, task: this.brainStore.getRemoteTask(jobId) };
    }
    const { applied, task } = this.brainStore.transitionRemoteTaskStatus(jobId, 'running', {
      summary: `已纠偏：${instruction}`,
    });
    return { steered: applied, task };
  }

  // ---------------------------------------------------------------------------
  // Reconciliation (Timers / tick() sweep)
  // ---------------------------------------------------------------------------

  /**
   * Zombie sweep + connectivity catch-up. Runs inside `GovernedBrain.tick()`;
   * without an MCP plugin it is a cheap no-op.
   */
  public async reconcileActiveTasks(
    notify?: RemoteTaskNotify,
  ): Promise<{ expired: RemoteTask[]; reconciled: number }> {
    if (!this.mcpPlugin) {
      return { expired: [], reconciled: 0 };
    }

    const activeTasks = this.brainStore.listActiveRemoteTasks();
    for (const task of activeTasks) {
      if (!this.brainStore.getAgentSessionByJobId(task.jobId)) {
        this.ensureAgentSession(task, {}, false);
      }
    }

    const nowMs = this.clock.nowMs();
    const stale = activeTasks.filter(
      (task) =>
        (task.expiresAt && Date.parse(task.expiresAt) <= nowMs) ||
        nowMs - Date.parse(task.updatedAt) >= this.stalePollAfterMs,
    );

    let reconciled = 0;
    for (const task of stale) {
      try {
        const ack = await this.callControlActionRaw('tasks.status', { jobId: task.jobId });
        const output = RemoteTaskStatusOutputSchema.parse(ack.raw);
        if (output.errorMessage === REMOTE_TASK_JOB_NOT_FOUND) {
          // Host restarted or lost its jobs.json snapshot. A missing snapshot is
          // NOT proof the work failed: leave the local row active and let
          // `expiresAt` (TTL) settle it instead of killing a live task.
          console.warn(
            `[brain] remote task ${task.jobId} is unknown on host ${task.hostId}; keeping it active until TTL`,
          );
          continue;
        }
        if (output.jobId !== task.jobId) {
          throw new Error('status_job_mismatch');
        }
        if (output.status === task.status) {
          // Still in the same state; refresh updatedAt so the next poll waits
          // a full stalePollAfterMs window instead of hammering the host.
          this.brainStore.transitionRemoteTaskStatus(task.jobId, task.status, {
            summary: output.summary.length > 0 ? output.summary : task.summary,
            ...RemoteTaskUsageSchema.partial().parse(output),
          });
          continue;
        }
        // Synthesize the callback event so terminal protection and notifications
        // flow through the exact same path as webhook deliveries. A lost
        // need_approval webhook has no action detail in tasks.status; rebuild a
        // conservative fallback (high risk, owner must see it before approval).
        await this.handleTaskEvent(
          output.status === 'waiting_approval'
            ? {
                eventId: `reconcile_${crypto.randomUUID()}`,
                jobId: task.jobId,
                requestId: task.requestId,
                hostId: task.hostId,
                timestamp: this.clock.nowIso(),
                kind: 'need_approval',
                ...(output.approvalId ? { approvalId: output.approvalId } : {}),
                actionType: 'mcp_host.unknown_action',
                target: task.toolName,
                summary:
                  output.summary.length > 0
                    ? output.summary
                    : `远程任务 ${task.jobId} 等待审批（回调丢失，由巡检补建）`,
                riskLevel: 'high',
              }
            : {
                eventId: `reconcile_${crypto.randomUUID()}`,
                jobId: task.jobId,
                requestId: task.requestId,
                hostId: task.hostId,
                timestamp: this.clock.nowIso(),
                kind: statusToEventKind(output.status),
                summary: output.summary.length > 0 ? output.summary : '状态由 tasks.status 巡检追平',
                artifactRefs: output.artifactRefs,
                ...RemoteTaskUsageSchema.partial().parse(output),
                ...(output.status === 'completed' && output.gitReceipt
                  ? { gitReceipt: output.gitReceipt }
                  : {}),
                ...(output.status === 'completed' && output.verificationReceipt
                  ? { verificationReceipt: output.verificationReceipt }
                  : {}),
                errorMessage: output.errorMessage ?? '远程任务在断联期间失败',
              },
          notify,
        );
        reconciled += 1;
      } catch (err) {
        // Single-host flakiness must not break the rest of the sweep.
        console.warn(
          `[brain] remote task reconcile failed for ${task.jobId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Recover completions during Brain sleep before expiring local rows.
    const expired = this.brainStore.expireStaleRemoteTasks();
    for (const task of expired) {
      notify?.({
        kind: 'failed',
        jobId: task.jobId,
        summary: `远程任务 ${task.jobId} 超时未完成（${task.toolName}）`,
        priority: 'high',
        artifactRefs: task.artifactRefs,
        errorMessage: 'expired',
      });
    }

    return { expired, reconciled };
  }

  // ---------------------------------------------------------------------------
  // Remote action plumbing
  // ---------------------------------------------------------------------------

  private async callControlAction(
    action: 'tasks.approve' | 'tasks.cancel' | 'tasks.steer',
    args: Record<string, unknown>,
  ): Promise<RemoteTaskControlAck> {
    const { ack } = await this.callControlActionRaw(action, args);
    return ack;
  }

  private async callControlActionRaw(
    action: 'tasks.approve' | 'tasks.cancel' | 'tasks.steer' | 'tasks.status',
    args: Record<string, unknown>,
  ): Promise<{
    ack: RemoteTaskControlAck;
    raw: Record<string, unknown>;
  }> {
    if (!this.mcpPlugin) {
      throw new Error(`Remote MCP host is not configured (cannot call ${action})`);
    }
    const exec = await this.mcpPlugin.invokeControlTool(action, args);
    if (exec.isError) {
      throw new Error(exec.text || `Remote host call ${action} failed`);
    }
    const raw = parseControlPayload(exec);
    const ack = RemoteTaskControlAckSchema.parse({
      jobId: String(raw.jobId ?? ''),
      accepted: raw.accepted === undefined ? true : raw.accepted,
      status: raw.status,
      ...RemoteTaskUsageSchema.partial().parse(raw),
      ...(raw.message !== undefined ? { message: raw.message } : {}),
    });
    return { ack, raw };
  }
}


function mapRemoteTaskToSessionMode(
  task: Pick<RemoteTask, 'domain' | 'requestId'>,
  args: Record<string, unknown>,
): AgentSessionMode {
  // Crash recovery has no submit arguments. The durable requestId is the only
  // recovery signal for Self-Dev; the model-facing plugin reserves this prefix.
  // It affects presentation only, never task status, approval or permissions.
  if (
    task.domain === 'coding' &&
    (args['role'] === 'self_dev' || task.requestId.startsWith('self_dev:'))
  ) {
    return 'self_dev';
  }
  switch (task.domain) {
    case 'coding':
      return 'coding';
    case 'browser':
      return 'browser';
    case 'general':
      return 'research';
  }
}

function statusToEventKind(
  status: RemoteTask['status'],
): 'progress' | 'need_approval' | 'completed' | 'failed' | 'cancelled' {
  switch (status) {
    case 'queued':
    case 'running':
      return 'progress';
    case 'waiting_approval':
      return 'need_approval';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
  }
}

export interface RemoteTaskReconcileSchedulerOptions {
  readonly hasActiveTasks: () => boolean;
  readonly reconcile: () => Promise<unknown>;
  readonly intervalMs: number;
  readonly projectionBus?: UnifiedProjectionBusPort;
  readonly onError?: (err: unknown) => void;
}

/**
 * On-demand remote-task reconcile timer (InstaBox 30-min idle sleep safe).
 * Runs an interval ONLY while at least one non-terminal remote task exists,
 * and stops immediately once all tasks drain so idle Brain performs zero
 * periodic SQLite wakeups.
 */
export class RemoteTaskReconcileScheduler {
  private readonly hasActiveTasks: () => boolean;
  private readonly reconcile: () => Promise<unknown>;
  private readonly intervalMs: number;
  private readonly onError?: (err: unknown) => void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private runningTick = false;
  private disposed = false;
  private unsubscribeBus: (() => void) | null = null;

  constructor(options: RemoteTaskReconcileSchedulerOptions) {
    this.hasActiveTasks = options.hasActiveTasks;
    this.reconcile = options.reconcile;
    this.intervalMs = Math.max(50, Math.floor(options.intervalMs));
    this.onError = options.onError;
    if (options.projectionBus) {
      this.unsubscribeBus = options.projectionBus.subscribe(() => {
        this.syncRunningState();
      });
    }
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  public syncRunningState(): boolean {
    if (this.disposed) {
      this.stop();
      return false;
    }
    if (this.hasActiveTasks()) {
      this.start();
    } else {
      this.stop();
    }
    return this.timer !== null;
  }

  private start(): void {
    if (this.timer !== null || this.disposed) return;
    this.timer = setInterval(() => {
      void this.tickOnce();
    }, this.intervalMs);
    this.timer.unref?.();
  }

  private stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  public async tickOnce(): Promise<void> {
    if (this.disposed || this.runningTick) return;
    if (!this.hasActiveTasks()) {
      this.stop();
      return;
    }
    this.runningTick = true;
    try {
      await this.reconcile();
    } catch (err) {
      this.onError?.(err);
    } finally {
      this.runningTick = false;
      this.syncRunningState();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stop();
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
  }
}
