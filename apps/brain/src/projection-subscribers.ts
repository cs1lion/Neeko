import {
  createIdleAmbientState,
  isTerminalAgentSessionStatus,
  systemClock,
  type AgentSessionMode,
  type AgentSessionRecord,
  type AgentSessionStatus,
  type BrainDeltaEvent,
  type Clock,
  type ProjectionEvent,
  type RemoteTaskArtifactRef,
  type RoomAmbientState,
  type ToolActivityCategory,
  type ToolActivityState,
  type UnifiedProjectionBusPort,
} from '@neeko/protocol';
import type { BrainStore } from './brain-store.js';

/**
 * M1.2 — production read-side projection subscribers.
 *
 * Four independent, idempotent subscribers hang off the UnifiedProjectionBus:
 *  - RoomAmbientSubscriber: active sessions keep Neeko seated at the workstation
 *    (`ambientState.activeTool.status = 'running'`), releasing `task_focus` when
 *    every session is sleeping or terminal.
 *  - HudBridgeSubscriber: fans ProjectionEvents into BrainDeltaEvents so the
 *    zero-heartbeat SerialReversePusher reaches `/ws` and active `/ws/voice`.
 *  - CollaborativeMemorySubscriber: records clean owner approval episodes and
 *    sanitized remote-task terminal episodes (modeAffinity: 'work').
 *  - Milestone narration hooks are layered in M1.3.
 */

export interface ProjectionSubscriberDeps {
  readonly brainStore: BrainStore;
  readonly projectionBus: UnifiedProjectionBusPort;
  readonly publishDeltas: (events: readonly BrainDeltaEvent[]) => void | Promise<void>;
  readonly clock?: Clock;
  readonly onLog?: (line: string) => void;
}

const ROOM_AMBIENT_OWNER_STATE_KEY = 'projection_room_ambient_owner' as const;

/** Sessions that occupy the 3D workstation / `task_focus` layer. */
const WORKSTATION_FOCUS_STATUSES: readonly AgentSessionStatus[] = [
  'queued',
  'running',
  'waiting_approval',
];

/** Sessions that still require SessionMonitor polling (non-terminal). */
export const ACTIVE_AGENT_SESSION_STATUSES: readonly AgentSessionStatus[] = [
  'queued',
  'running',
  'durable_sleep',
  'waiting_approval',
];

interface RoomAmbientOwnerState {
  readonly active: boolean;
  readonly sessionId: string | null;
  readonly toolName: string;
  readonly label: string;
  readonly startedAt: string;
}

function categorizeSessionTool(toolName: string): ToolActivityCategory {
  if (toolName.startsWith('env.')) return 'weather';
  if (toolName.includes('search') || toolName.startsWith('browser.')) return 'search';
  if (toolName.startsWith('github.')) return 'github';
  if (toolName.startsWith('email.')) return 'email';
  if (toolName.startsWith('notes.') || toolName.startsWith('workspace.')) return 'notes';
  if (toolName.startsWith('media.')) return 'media';
  return 'custom';
}

function publishSafely(
  publishDeltas: ProjectionSubscriberDeps['publishDeltas'],
  events: readonly BrainDeltaEvent[],
  onLog?: (line: string) => void,
): void {
  try {
    const result = publishDeltas(events);
    if (result && typeof (result as Promise<void>).catch === 'function') {
      void (result as Promise<void>).catch((err: unknown) => {
        onLog?.(`projection subscriber publish failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }
  } catch (err: unknown) {
    onLog?.(`projection subscriber publish threw: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export class RoomAmbientSubscriber {
  private readonly brainStore: BrainStore;
  private readonly publishDeltas: ProjectionSubscriberDeps['publishDeltas'];
  private readonly clock: Clock;
  private readonly onLog?: (line: string) => void;
  private readonly unsubscribe: () => void;

  constructor(deps: ProjectionSubscriberDeps) {
    this.brainStore = deps.brainStore;
    this.publishDeltas = deps.publishDeltas;
    this.clock = deps.clock ?? systemClock;
    this.onLog = deps.onLog;
    this.unsubscribe = deps.projectionBus.subscribe(() => {
      this.sync();
    });
  }

  public sync(): void {
    try {
      const nowIso = this.clock.nowIso();
      const focusSessions = this.brainStore.listAgentSessions({
        statuses: WORKSTATION_FOCUS_STATUSES,
        limit: 5,
      });
      const currentAmbient = this.brainStore.getAmbientState();
      const owner = this.brainStore.getSystemState<RoomAmbientOwnerState>(
        ROOM_AMBIENT_OWNER_STATE_KEY,
      );

      if (focusSessions.length > 0) {
        const primary = focusSessions[0]!;
        const toolName = primary.title.length > 0 ? primary.title : `agent.${primary.mode}`;
        const label = `正在执行 ${toolName}`;
        const startedAt = primary.createdAt;
        const activeTool: ToolActivityState = {
          toolName,
          category: categorizeSessionTool(toolName),
          label,
          status: 'running',
          startedAt,
        };
        const base = currentAmbient ?? createIdleAmbientState(nowIso);
        const unchanged =
          base.activeTool?.toolName === activeTool.toolName &&
          base.activeTool?.label === activeTool.label &&
          base.activeTool?.status === 'running' &&
          base.activeTool?.startedAt === activeTool.startedAt;
        if (!owner || owner.sessionId !== primary.sessionId || !owner.active) {
          this.brainStore.setSystemState(ROOM_AMBIENT_OWNER_STATE_KEY, {
            active: true,
            sessionId: primary.sessionId,
            toolName,
            label,
            startedAt,
          } satisfies RoomAmbientOwnerState);
        }
        if (unchanged) return;

        const next: RoomAmbientState = {
          ...base,
          activeTool,
          updatedAt: nowIso,
        };
        this.brainStore.setAmbientState(next);
        this.brainStore.setSystemState(ROOM_AMBIENT_OWNER_STATE_KEY, {
          active: true,
          sessionId: primary.sessionId,
          toolName,
          label,
          startedAt,
        } satisfies RoomAmbientOwnerState);
        publishSafely(
          this.publishDeltas,
          [{ kind: 'ambient.updated', ambientState: next, timestamp: nowIso }],
          this.onLog,
        );
        return;
      }

      // No workstation-focus sessions: release our activeTool without clobbering
      // alert ambient state or a local tool that may have overwritten it.
      if (owner?.active) {
        const ownsCurrentTool =
          currentAmbient?.activeTool?.toolName === owner.toolName &&
          currentAmbient?.activeTool?.startedAt === owner.startedAt;
        this.brainStore.setSystemState(ROOM_AMBIENT_OWNER_STATE_KEY, {
          active: false,
          sessionId: null,
          toolName: '',
          label: '',
          startedAt: '',
        } satisfies RoomAmbientOwnerState);
        if (ownsCurrentTool && currentAmbient) {
          const next: RoomAmbientState = {
            ...currentAmbient,
            activeTool: null,
            updatedAt: nowIso,
          };
          this.brainStore.setAmbientState(next);
          publishSafely(
            this.publishDeltas,
            [{ kind: 'ambient.updated', ambientState: next, timestamp: nowIso }],
            this.onLog,
          );
        }
      }
    } catch (err: unknown) {
      this.onLog?.(
        `room-ambient subscriber error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  public dispose(): void {
    this.unsubscribe();
  }
}

export class HudBridgeSubscriber {
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: ProjectionSubscriberDeps) {
    this.unsubscribe = deps.projectionBus.subscribe((projection: ProjectionEvent) => {
      const delta: BrainDeltaEvent = {
        kind: 'session.projected',
        projection,
        timestamp: projection.timestamp,
      };
      publishSafely(deps.publishDeltas, [delta], deps.onLog);
    });
  }

  public dispose(): void {
    this.unsubscribe();
  }
}

// -----------------------------------------------------------------------------
// Collaborative memory episodes
// -----------------------------------------------------------------------------

export interface ApprovalDecisionEpisodeInput {
  readonly approvalId: string;
  readonly actionType: string;
  readonly target: string;
  readonly summary: string;
  readonly decision: 'approved' | 'rejected';
  readonly executionSummary?: string;
  readonly executionError?: string;
  readonly sourceEventId?: string | null;
  readonly timestamp: string;
  readonly characterId?: string;
}

export interface ExternalRawPayloadEpisodeInput {
  readonly eventId: string;
  readonly kind: string;
  readonly jobId?: string | null;
  readonly hostId?: string | null;
  readonly wrappedPayload: string;
  readonly timestamp: string;
  readonly sourceEventId?: string | null;
}

export interface RemoteTaskTerminalEpisodeInput {
  readonly sessionId?: string | null;
  readonly jobId: string;
  readonly toolName: string;
  readonly mode: AgentSessionMode;
  readonly status: AgentSessionStatus;
  readonly summary: string;
  readonly artifactRefs: readonly RemoteTaskArtifactRef[];
  readonly errorMessage?: string | null;
  readonly costUsdMicros?: number;
  readonly timestamp: string;
  readonly sourceEventId?: string | null;
}

export function sanitizeMemoryText(value: string, maxLen = 300): string {
  const cleaned = value
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function sanitizeEpisodeIdPart(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_.:-]/g, '_');
  return cleaned.length > 96 ? cleaned.slice(0, 96) : cleaned;
}

function terminalStatusLabel(status: AgentSessionStatus): string {
  switch (status) {
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'cancelled':
      return '已取消';
    default:
      return status;
  }
}

export function appendApprovalDecisionEpisode(
  brainStore: BrainStore,
  input: ApprovalDecisionEpisodeInput,
): void {
  const decisionLabel = input.decision === 'approved' ? '批准' : '拒绝';
  const summaryBase = sanitizeMemoryText(input.summary, 160);
  const summary = `主人${decisionLabel}审批：${summaryBase.length > 0 ? summaryBase : sanitizeEpisodeIdPart(input.approvalId)}`;
  const contentLines = [
    `decision=${input.decision}`,
    `actionType=${sanitizeMemoryText(input.actionType, 80)}`,
    `target=${sanitizeMemoryText(input.target, 120)}`,
    `summary=${summaryBase}`,
  ];
  if (input.executionSummary) {
    contentLines.push(`executionSummary=${sanitizeMemoryText(input.executionSummary, 240)}`);
  }
  if (input.executionError) {
    contentLines.push(`executionError=${sanitizeMemoryText(input.executionError, 240)}`);
  }
  brainStore.appendEpisode({
    id: `ep_collab_approval_${sanitizeEpisodeIdPart(input.approvalId)}`,
    modality: 'agency_event',
    source: 'approval_decision',
    role: 'user',
    channel: 'work',
    summary,
    content: contentLines.join('\n'),
    origin: 'owner_trusted',
    tainted: false,
    modeAffinity: 'work',
    sourceEventId: input.sourceEventId ?? null,
    metadata: {
      approvalId: input.approvalId,
      actionType: input.actionType,
      target: input.target,
      decision: input.decision,
    },
    createdAt: input.timestamp,
    ...(input.characterId ? { characterId: input.characterId } : {}),
  });
}

export function appendExternalPayloadEpisode(
  brainStore: BrainStore,
  input: ExternalRawPayloadEpisodeInput,
): void {
  const kind = sanitizeMemoryText(input.kind, 32) || 'callback';
  const jobId = input.jobId ? sanitizeEpisodeIdPart(input.jobId) : '';
  brainStore.appendEpisode({
    id: `ep_collab_raw_${sanitizeEpisodeIdPart(input.eventId)}`,
    modality: 'agency_event',
    source: 'mcp_host',
    role: 'external',
    channel: 'mcp_host',
    summary: `外部任务原始载荷（${kind}）${jobId ? ` · ${jobId}` : ''}`,
    content: input.wrappedPayload.slice(0, 1500),
    origin: 'external_untrusted',
    tainted: true,
    modeAffinity: 'work',
    sourceEventId: input.sourceEventId ?? null,
    metadata: {
      kind,
      jobId: jobId || null,
      hostId: input.hostId ?? null,
      raw: true,
    },
    createdAt: input.timestamp,
  });
}

export function appendRemoteTaskTerminalEpisode(
  brainStore: BrainStore,
  input: RemoteTaskTerminalEpisodeInput,
): void {
  const statusLabel = terminalStatusLabel(input.status);
  const toolName = sanitizeMemoryText(input.toolName, 80) || 'remote_task';
  const summaryText = sanitizeMemoryText(input.summary, 240);
  const errorText = input.errorMessage ? sanitizeMemoryText(input.errorMessage, 200) : '';
  const artifacts = input.artifactRefs.slice(0, 8).map((ref) => ({
    kind: ref.kind,
    label: sanitizeMemoryText(ref.label, 80),
  }));
  const contentLines = [
    `status=${input.status}`,
    `mode=${input.mode}`,
    `toolName=${toolName}`,
    `summary=${summaryText}`,
  ];
  if (errorText) contentLines.push(`errorMessage=${errorText}`);
  if (artifacts.length > 0) {
    contentLines.push(
      `artifacts=${artifacts.map((a) => `${a.kind}:${a.label}`).join('; ')}`,
    );
  }
  const jobKey = sanitizeEpisodeIdPart(input.jobId);
  brainStore.appendEpisode({
    id: `ep_collab_task_${jobKey}_${input.status}`,
    modality: 'agency_event',
    source: 'mcp_host',
    role: 'system',
    channel: 'work',
    summary: `远程任务${statusLabel}：${toolName}${summaryText ? ` · ${summaryText.slice(0, 120)}` : ''}`,
    content: contentLines.join('\n'),
    origin: 'agent_inferred',
    tainted: false,
    modeAffinity: 'work',
    sourceEventId: input.sourceEventId ?? null,
    metadata: {
      jobId: input.jobId,
      sessionId: input.sessionId ?? null,
      mode: input.mode,
      status: input.status,
      costUsdMicros: input.costUsdMicros ?? 0,
      artifactCount: artifacts.length,
      sanitized: true,
    },
    createdAt: input.timestamp,
  });
}

export class CollaborativeMemorySubscriber {
  private readonly brainStore: BrainStore;
  private readonly clock: Clock;
  private readonly onLog?: (line: string) => void;
  private readonly unsubscribe: () => void;

  constructor(deps: ProjectionSubscriberDeps) {
    this.brainStore = deps.brainStore;
    this.clock = deps.clock ?? systemClock;
    this.onLog = deps.onLog;
    this.unsubscribe = deps.projectionBus.subscribe((event) => {
      if (!isTerminalAgentSessionStatus(event.status)) return;
      try {
        const session = this.brainStore.getAgentSession(event.sessionId);
        if (session) {
          this.recordRemoteTaskTerminalFromSession(session, event.timestamp);
        } else {
          appendRemoteTaskTerminalEpisode(this.brainStore, {
            jobId: event.sessionId,
            toolName: event.summary || `agent.${event.mode}`,
            mode: event.mode,
            status: event.status,
            summary: event.summary,
            artifactRefs: [],
            timestamp: event.timestamp,
          });
        }
      } catch (err: unknown) {
        this.onLog?.(
          `collaborative-memory terminal episode error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }

  public recordRemoteTaskTerminalFromSession(
    session: AgentSessionRecord,
    timestamp?: string,
  ): void {
    const at = timestamp ?? this.clock.nowIso();
    appendRemoteTaskTerminalEpisode(this.brainStore, {
      sessionId: session.sessionId,
      jobId: session.jobId ?? session.sessionId,
      toolName: session.title || `agent.${session.mode}`,
      mode: session.mode,
      status: session.status,
      summary: session.summary,
      artifactRefs: session.artifactRefs,
      errorMessage: session.errorMessage,
      costUsdMicros: session.costUsdMicros,
      timestamp: session.endedAt ?? at,
    });
  }

  public recordApprovalDecision(input: ApprovalDecisionEpisodeInput): void {
    appendApprovalDecisionEpisode(this.brainStore, input);
  }

  public recordExternalRawPayload(input: ExternalRawPayloadEpisodeInput): void {
    appendExternalPayloadEpisode(this.brainStore, input);
  }

  public dispose(): void {
    this.unsubscribe();
  }
}

export interface ProjectionSubscriberBundle {
  readonly roomAmbient: RoomAmbientSubscriber;
  readonly hudBridge: HudBridgeSubscriber;
  readonly collaborativeMemory: CollaborativeMemorySubscriber;
  sync(): void;
  dispose(): void;
}

export function attachProjectionSubscribers(
  deps: ProjectionSubscriberDeps,
): ProjectionSubscriberBundle {
  const roomAmbient = new RoomAmbientSubscriber(deps);
  const hudBridge = new HudBridgeSubscriber(deps);
  const collaborativeMemory = new CollaborativeMemorySubscriber(deps);
  roomAmbient.sync();
  return {
    roomAmbient,
    hudBridge,
    collaborativeMemory,
    sync: () => {
      roomAmbient.sync();
    },
    dispose: () => {
      collaborativeMemory.dispose();
      hudBridge.dispose();
      roomAmbient.dispose();
    },
  };
}
