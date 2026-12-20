import {
  REMOTE_TASK_JOB_NOT_FOUND,
  RemoteTaskStatusOutputSchema,
  isTerminalAgentSessionStatus,
  systemClock,
  type AgentSessionRecord,
  type AgentSessionStatus,
  type Clock,
  type ProjectionEvent,
  type UnifiedProjectionBusPort,
} from '@neeko/protocol';
import type { SqliteBrainStore } from './brain-store.js';
import type { HostRegistry } from './host-registry.js';
import { parseControlPayload } from './http-utils.js';
import { projectSessionUpdate } from './projection-bus.js';
import type { McpActionCaller } from './remote-task-coordinator.js';

export type SessionMilestoneKind =
  | 'waiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'budget_exceeded';

export interface SessionMilestoneEvent {
  readonly kind: SessionMilestoneKind;
  readonly session: AgentSessionRecord;
  readonly projectionEvent: ProjectionEvent | null;
}

export type SessionMonitorStore = Pick<
  SqliteBrainStore,
  | 'listAgentSessions'
  | 'getAgentSession'
  | 'updateAgentSessionFastPath'
  | 'usageDate'
  | 'recordSessionUsage'
  | 'getDailyUsdUsage'
>;

export interface SessionMonitorOptions {
  readonly brainStore: SessionMonitorStore;
  /** Multi-host registry (Slice M-1): strictly routes each session to `session.hostId` (INV-01). */
  readonly hostRegistry?: HostRegistry;
  /** Legacy single-host caller (kept for backward compatibility when `hostRegistry` is omitted). */
  readonly mcpCaller?: McpActionCaller | null;
  readonly projectionBus?: UnifiedProjectionBusPort;
  readonly clock?: Clock;
  readonly pollIntervalMs?: number;
  readonly dailyUsdBudgetMicros?: number | null;
  readonly getLocalDateStr?: () => string;
  readonly onMilestone?: (milestone: SessionMilestoneEvent) => void | Promise<void>;
  readonly onLog?: (line: string) => void;
}

export interface SessionPollResult {
  readonly polled: number;
  readonly updated: number;
  readonly fuseTripped: number;
}

const ACTIVE_SESSION_STATUSES: readonly AgentSessionStatus[] = [
  'queued',
  'running',
  'durable_sleep',
  'waiting_approval',
];

const DEFAULT_POLL_INTERVAL_MS = 5_000;

function isHighSignalMilestoneStatus(
  status: AgentSessionStatus,
): status is Exclude<SessionMilestoneKind, 'budget_exceeded'> {
  return (
    status === 'waiting_approval' ||
    status === 'completed' ||
    status === 'failed' ||
    status === 'cancelled'
  );
}


function readOptionalNonNegativeInt(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key];
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  return undefined;
}

export class SessionMonitor {
  private readonly brainStore: SessionMonitorStore;
  private readonly hostRegistry: HostRegistry | null;
  private readonly mcpCaller: McpActionCaller | null;
  private readonly projectionBus: UnifiedProjectionBusPort | null;
  private readonly clock: Clock;
  private readonly pollIntervalMs: number;
  private readonly dailyUsdBudgetMicros: number | null;
  private readonly getLocalDateStr: () => string;
  private readonly onMilestone?: (milestone: SessionMilestoneEvent) => void | Promise<void>;
  private readonly onLog?: (line: string) => void;

  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private unsubscribeProjectionBus: (() => void) | null = null;

  constructor(options: SessionMonitorOptions) {
    this.brainStore = options.brainStore;
    this.hostRegistry = options.hostRegistry ?? null;
    this.mcpCaller = options.mcpCaller ?? null;
    this.projectionBus = options.projectionBus ?? null;
    this.clock = options.clock ?? systemClock;
    this.pollIntervalMs = Math.max(100, Math.floor(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS));
    this.dailyUsdBudgetMicros =
      options.dailyUsdBudgetMicros != null &&
      Number.isFinite(options.dailyUsdBudgetMicros) &&
      options.dailyUsdBudgetMicros > 0
        ? Math.floor(options.dailyUsdBudgetMicros)
        : null;
    this.getLocalDateStr =
      options.getLocalDateStr ?? (() => this.brainStore.usageDate());
    this.onMilestone = options.onMilestone;
    this.onLog = options.onLog;

    // On-demand polling: any projection event re-evaluates whether active
    // sessions exist, so `session.started` wakes the monitor and terminal
    // events / drained polls put it back to sleep (InstaBox 30-min idle safe).
    if (this.projectionBus) {
      this.unsubscribeProjectionBus = this.projectionBus.subscribe(() => {
        this.syncRunningState();
      });
    }
  }

  public start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  /** Start polling only when at least one non-terminal session exists; stop when drained. */
  public syncRunningState(): boolean {
    const hasActiveSessions =
      this.brainStore.listAgentSessions({
        statuses: ACTIVE_SESSION_STATUSES,
        limit: 1,
      }).length > 0;
    if (hasActiveSessions) {
      this.start();
    } else {
      this.stop();
    }
    return this.timer !== null;
  }

  /** Stop timer and detach bus subscription (process shutdown / test teardown). */
  public dispose(): void {
    this.stop();
    this.unsubscribeProjectionBus?.();
    this.unsubscribeProjectionBus = null;
  }

  public async pollOnce(): Promise<SessionPollResult> {
    if (this.polling) {
      return { polled: 0, updated: 0, fuseTripped: 0 };
    }
    this.polling = true;
    let polled = 0;
    let updated = 0;
    let fuseTripped = 0;

    try {
      if (this.hostRegistry === null && this.mcpCaller === null) {
        return { polled, updated, fuseTripped };
      }

      const activeSessions = this.brainStore.listAgentSessions({
        statuses: ACTIVE_SESSION_STATUSES,
      });

      for (const pending of activeSessions) {
        if (!pending.jobId) continue;

        let caller: McpActionCaller | null = this.mcpCaller;
        if (this.hostRegistry !== null) {
          const host = this.hostRegistry.getHost(pending.hostId);
          if (!host || host.driver !== 'mcp_task_host') {
            // INV-01 sticky routing: fail closed if the session's hostId is unknown.
            this.onLog?.(
              `[session-monitor] unknown or non-task host "${pending.hostId}" for job ${pending.jobId}; skipping poll (fail-closed)`,
            );
            continue;
          }
          caller = host.plugin;
        }
        if (caller === null) {
          continue;
        }

        try {
          polled += 1;
          const exec = await caller.invokeControlTool('tasks.status', {
            jobId: pending.jobId,
          });
          // A signed callback may have settled usage while status was in flight.
          const session = this.brainStore.getAgentSession(pending.sessionId);
          if (!session?.jobId || isTerminalAgentSessionStatus(session.status)) continue;
          if (exec.isError) {
            this.onLog?.(
              `[session-monitor] tasks.status error for ${session.jobId}: ${exec.text}`,
            );
            continue;
          }

          const raw = parseControlPayload(
            exec as {
              readonly structured?: Record<string, unknown>;
              readonly structuredContent?: Record<string, unknown>;
              readonly text: string;
            },
          );
          const isDurableSleepPayload =
            raw['status'] === 'durable_sleep' ||
            raw['sessionStatus'] === 'durable_sleep' ||
            raw['durableSleep'] === true;

          const schemaInput =
            raw['status'] === 'durable_sleep' ? { ...raw, status: 'running' } : raw;
          const parsed = RemoteTaskStatusOutputSchema.safeParse(schemaInput);
          if (!parsed.success) {
            this.onLog?.(
              `[session-monitor] invalid tasks.status payload for ${session.jobId}: ${parsed.error.message}`,
            );
            continue;
          }

          const output = parsed.data;
          if (output.jobId !== session.jobId || output.errorMessage === REMOTE_TASK_JOB_NOT_FOUND) {
            continue;
          }

          const mappedStatus: AgentSessionStatus = isDurableSleepPayload
            ? 'durable_sleep'
            : output.status;

          const reportedCostUsdMicros = readOptionalNonNegativeInt(raw, 'costUsdMicros');
          const reportedInputTokens = readOptionalNonNegativeInt(raw, 'inputTokens');
          const reportedOutputTokens = readOptionalNonNegativeInt(raw, 'outputTokens');

          const nextCostUsdMicros =
            reportedCostUsdMicros !== undefined
              ? Math.max(session.costUsdMicros, reportedCostUsdMicros)
              : session.costUsdMicros;
          const nextInputTokens =
            reportedInputTokens !== undefined
              ? Math.max(session.inputTokens, reportedInputTokens)
              : session.inputTokens;
          const nextOutputTokens =
            reportedOutputTokens !== undefined
              ? Math.max(session.outputTokens, reportedOutputTokens)
              : session.outputTokens;

          const dateStr = this.getLocalDateStr();
          this.brainStore.recordSessionUsage(
            session.jobId,
            {
              costUsdMicros: nextCostUsdMicros,
              inputTokens: nextInputTokens,
              outputTokens: nextOutputTokens,
            },
            dateStr,
          );

          const sessionBudgetExceeded =
            session.budgetUsdMicros !== null && nextCostUsdMicros >= session.budgetUsdMicros;
          const dailyBudgetExceeded =
            this.dailyUsdBudgetMicros !== null &&
            this.dailyUsdBudgetMicros > 0 &&
            this.brainStore.getDailyUsdUsage(dateStr).costUsdMicros >= this.dailyUsdBudgetMicros;

          if (sessionBudgetExceeded || dailyBudgetExceeded) {
            await caller
              .invokeControlTool('tasks.cancel', {
                jobId: session.jobId,
                reason: 'budget_exceeded',
              })
              .catch((err: unknown) => {
                this.onLog?.(
                  `[session-monitor] tasks.cancel failed for ${session.jobId}: ${err instanceof Error ? err.message : String(err)}`,
                );
              });

            const nowIso = this.clock.nowIso();
            const { session: failedSession, event: projectionEvent } = projectSessionUpdate(
              this.brainStore,
              this.projectionBus,
              session.sessionId,
              {
                status: 'failed',
                errorMessage: 'budget_exceeded',
                summary: '预算熔断：超出 USD 上限',
                endedAt: nowIso,
                updatedAt: nowIso,
              },
            );

            fuseTripped += 1;
            if (failedSession) {
              updated += 1;
              await this.emitMilestone({
                kind: 'budget_exceeded',
                session: failedSession,
                projectionEvent,
              });
            }
            continue;
          }

          const nextSummary = output.summary.length > 0 ? output.summary : session.summary;
          const nextApprovalId =
            output.approvalId !== undefined ? output.approvalId : session.approvalId;
          const nextErrorMessage =
            output.errorMessage !== undefined ? output.errorMessage : session.errorMessage;
          const nextArtifactRefs =
            output.artifactRefs.length > 0 ? output.artifactRefs : session.artifactRefs;
          const reportedWorktreePath = output.workspaceDir?.trim();
          const nextWorktreePath = reportedWorktreePath || session.worktreePath;

          const hasChanged =
            mappedStatus !== session.status ||
            nextSummary !== session.summary ||
            nextWorktreePath !== session.worktreePath ||
            nextApprovalId !== session.approvalId ||
            nextCostUsdMicros !== session.costUsdMicros ||
            nextInputTokens !== session.inputTokens ||
            nextOutputTokens !== session.outputTokens ||
            nextErrorMessage !== session.errorMessage ||
            output.artifactRefs.length > 0;

          if (!hasChanged) {
            continue;
          }

          const nowIso = this.clock.nowIso();
          const { session: updatedSession, event: projectionEvent } = projectSessionUpdate(
            this.brainStore,
            this.projectionBus,
            session.sessionId,
            {
              status: mappedStatus,
              summary: nextSummary,
              worktreePath: nextWorktreePath,
              approvalId: nextApprovalId,
              costUsdMicros: nextCostUsdMicros,
              inputTokens: nextInputTokens,
              outputTokens: nextOutputTokens,
              artifactRefs: nextArtifactRefs,
              errorMessage: nextErrorMessage,
              updatedAt: nowIso,
              ...(isTerminalAgentSessionStatus(mappedStatus) ? { endedAt: nowIso } : {}),
            },
          );

          if (updatedSession) {
            updated += 1;
            if (mappedStatus !== session.status && isHighSignalMilestoneStatus(mappedStatus)) {
              await this.emitMilestone({
                kind: mappedStatus,
                session: updatedSession,
                projectionEvent,
              });
            }
          }
        } catch (err: unknown) {
          this.onLog?.(
            `[session-monitor] poll failed for ${pending.jobId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      return { polled, updated, fuseTripped };
    } finally {
      this.polling = false;
      // If polling was running and the last active session just settled,
      // stop the timer even without a projection-bus subscriber.
      if (
        this.timer !== null &&
        this.brainStore.listAgentSessions({
          statuses: ACTIVE_SESSION_STATUSES,
          limit: 1,
        }).length === 0
      ) {
        this.stop();
      }
    }
  }

  private async emitMilestone(milestone: SessionMilestoneEvent): Promise<void> {
    if (!this.onMilestone) return;
    try {
      await this.onMilestone(milestone);
    } catch (err: unknown) {
      this.onLog?.(
        `[session-monitor] onMilestone error for ${milestone.session.sessionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
