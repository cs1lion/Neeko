import {
  applyAffectiveAppraisal,
  createIdleAmbientState,
  emotionToAvatarHint,
  evaluateEmotionMoment,
  guardPerformanceCue,
  isTerminalAgentSessionStatus,
  systemClock,
  type AgentSessionMode,
  type AgentSessionRecord,
  type AgentSessionStatus,
  type BrainDeltaEvent,
  type Clock,
  type EmotionState,
  type InboxEventSource,
  type PerformanceCue,
  type ProjectionEvent,
  type RemoteTaskArtifactRef,
  type RoomAmbientState,
  type SessionMilestoneKind,
  type ToolActivityCategory,
  type ToolActivityState,
  type ToolFact,
  type UnifiedProjectionBusPort,
} from '@neeko/protocol';
import type { FileMemoryStore } from '@neeko/memory';
import type { BrainStore } from './brain-store.js';
import { scanPromptInjection } from './security.js';

/**
 * M1.2 — production read-side projection subscribers.
 *
 * Subscribers hang off the UnifiedProjectionBus:
 *  - RoomAmbientSubscriber: active sessions keep Neeko seated at the workstation
 *    (`ambientState.activeTool.status = 'running'`), releasing `task_focus` when
 *    every session is sleeping or terminal.
 *  - HudBridgeSubscriber: fans ProjectionEvents into BrainDeltaEvents so the
 *    zero-heartbeat SerialReversePusher reaches `/ws` and active `/ws/voice`.
 *  - CollaborativeMemorySubscriber: records clean owner approval episodes and
 *    sanitized remote-task terminal episodes (modeAffinity: 'work').
 */

export interface ProjectionSubscriberDeps {
  readonly brainStore: BrainStore;
  readonly projectionBus: UnifiedProjectionBusPort;
  readonly publishDeltas: (events: readonly BrainDeltaEvent[]) => void | Promise<void>;
  /** Optional durable memory store; enables affective appraisal on remote milestones. */
  readonly memoryStore?: FileMemoryStore;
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
        onLog?.(
          `projection subscriber publish failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  } catch (err: unknown) {
    onLog?.(
      `projection subscriber publish threw: ${err instanceof Error ? err.message : String(err)}`,
    );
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
    contentLines.push(`artifacts=${artifacts.map((a) => `${a.kind}:${a.label}`).join('; ')}`);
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
    tainted: true,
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

  // B5: Emit a strictly structured, zero-external-prose control-plane fact episode
  // (`tainted: false`) so Mind/FTS5 can recall that a remote task completed/failed
  // and which artifact labels exist without ever admitting untrusted summary/error prose.
  const safeToolName = scanPromptInjection(toolName).suspected
    ? `agent.${input.mode}`
    : toolName.slice(0, 64);
  const safeArtifacts = artifacts.filter(
    (a) => a.label.length > 0 && !scanPromptInjection(a.label).suspected,
  );
  const factLines = [
    `jobId=${jobKey}`,
    `mode=${input.mode}`,
    `status=${input.status}`,
    `toolName=${safeToolName}`,
  ];
  if (safeArtifacts.length > 0) {
    factLines.push(
      `artifacts=${safeArtifacts.map((a) => `${a.kind}:${a.label}`).join('; ')}`,
    );
  }
  const artifactHeadline =
    safeArtifacts.length > 0
      ? ` · ${safeArtifacts.map((a) => a.label).join('、').slice(0, 80)}`
      : '';
  brainStore.appendEpisode({
    id: `ep_collab_fact_${jobKey}_${input.status}`,
    modality: 'agency_event',
    source: 'remote_task_control_plane',
    role: 'system',
    channel: 'work',
    summary: `后台任务${statusLabel}：${safeToolName} (${jobKey})${artifactHeadline}`,
    content: factLines.join('\n'),
    origin: 'agent_inferred',
    tainted: false,
    modeAffinity: 'work',
    sourceEventId: input.sourceEventId ?? null,
    metadata: {
      jobId: input.jobId,
      sessionId: input.sessionId ?? null,
      mode: input.mode,
      status: input.status,
      artifactCount: safeArtifacts.length,
      controlPlaneFact: true,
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

export interface AffectiveResidueInput {
  readonly before: EmotionState;
  readonly after: EmotionState;
  readonly source: string;
  readonly sourceEventId?: string | null;
  readonly nowIso: string;
}

/**
 * M2.2 — persist high-signal affective swings (|Δvalence| >= 0.15 or a fresh
 * ActiveMoment) as internal `agent_inferred` episodes so Dreaming / recall can
 * carry relationship emotional residue across time scales.
 */
export function appendAffectiveResidueEpisode(
  brainStore: BrainStore,
  input: AffectiveResidueInput,
): boolean {
  const dValence = Math.abs(input.after.current.valence - input.before.current.valence);
  const moment = input.after.activeMoment;
  const previousMoment = input.before.activeMoment;
  const freshMoment =
    moment !== null &&
    (previousMoment === null ||
      previousMoment.type !== moment.type ||
      previousMoment.triggeredAt !== moment.triggeredAt ||
      previousMoment.expiresAt !== moment.expiresAt);
  if (dValence < 0.15 && !freshMoment) return false;

  const id = `ep_affect_${sanitizeEpisodeIdPart(input.source)}_${sanitizeEpisodeIdPart(
    input.sourceEventId ?? input.nowIso,
  )}`;
  if (brainStore.getEpisodesByIds([id]).length > 0) return true;

  const tags = ['emotion_residue', ...(moment ? [moment.type] : [])];
  brainStore.appendEpisode({
    id,
    modality: 'room_somatic',
    source: 'affect_appraisal',
    role: 'system',
    channel: 'internal',
    summary: `情绪波动（${input.source}）：valence ${input.before.current.valence.toFixed(2)} → ${input.after.current.valence.toFixed(2)}`,
    content: [
      `source=${input.source}`,
      `valence: ${input.before.current.valence.toFixed(3)} -> ${input.after.current.valence.toFixed(3)}`,
      `arousal: ${input.before.current.arousal.toFixed(3)} -> ${input.after.current.arousal.toFixed(3)}`,
      `affection: ${input.before.current.affection.toFixed(3)} -> ${input.after.current.affection.toFixed(3)}`,
      moment ? `activeMoment=${moment.type} (${moment.reason})` : 'activeMoment=none',
    ].join('\n'),
    origin: 'agent_inferred',
    tainted: false,
    modeAffinity: 'companion',
    sourceEventId: input.sourceEventId ?? null,
    metadata: {
      tags,
      dValence: Number(dValence.toFixed(4)),
      before: input.before.current,
      after: input.after.current,
      activeMoment: moment?.type ?? null,
    },
    createdAt: input.nowIso,
  });
  return true;
}

export interface ProjectionSubscriberBundle {
  readonly roomAmbient: RoomAmbientSubscriber;
  readonly hudBridge: HudBridgeSubscriber;
  readonly collaborativeMemory: CollaborativeMemorySubscriber;
  readonly affective: AffectiveProjectionSubscriber | null;
  sync(): void;
  dispose(): void;
}

/**
 * M2.1/M2.2 — remote task terminal events feed the 0ms deterministic affective
 * appraisal: coding/high-importance success triggers milestone_celebration
 * (significance 0.72), routine success adds (+0.12,+0.08,+0.04), failure /
 * budget_exceeded adds (-0.08,+0.10,0). Significant swings also persist
 * `relationship.emotional_residue` internal episodes.
 */
export class AffectiveProjectionSubscriber {
  private readonly brainStore: BrainStore;
  private readonly memoryStore: FileMemoryStore | null;
  private readonly publishDeltas: ProjectionSubscriberDeps['publishDeltas'];
  private readonly clock: Clock;
  private readonly onLog?: (line: string) => void;
  private readonly unsubscribe: () => void;
  private readonly processedKeys = new Set<string>();
  private chain: Promise<void> = Promise.resolve();

  constructor(deps: ProjectionSubscriberDeps) {
    this.brainStore = deps.brainStore;
    this.memoryStore = deps.memoryStore ?? null;
    this.publishDeltas = deps.publishDeltas;
    this.clock = deps.clock ?? systemClock;
    this.onLog = deps.onLog;
    this.unsubscribe = deps.projectionBus.subscribe((event) => {
      if (event.kind !== 'session.completed' && event.kind !== 'session.failed') return;
      const key = `${event.sessionId}:${event.kind}:${event.timestamp}`;
      if (this.processedKeys.has(key)) return;
      this.processedKeys.add(key);
      if (this.processedKeys.size > 500) {
        const oldest = this.processedKeys.values().next().value;
        if (oldest !== undefined) this.processedKeys.delete(oldest);
      }
      this.chain = this.chain
        .then(() => this.handleEvent(event, key))
        .catch((err: unknown) => {
          this.onLog?.(
            `affective projection error: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    });
  }

  private async handleEvent(event: ProjectionEvent, key: string): Promise<void> {
    if (!this.memoryStore) return;
    const session = this.brainStore.getAgentSession(event.sessionId);
    if (!session) return;
    const nowIso = event.timestamp || this.clock.nowIso();
    const before = (await this.memoryStore.loadLiveMoodState(this.clock)).state;

    let after: EmotionState;
    if (event.kind === 'session.completed') {
      const highImportance =
        session.mode === 'coding' ||
        session.mode === 'research' ||
        session.mode === 'self_dev' ||
        session.title.startsWith('coding.') ||
        session.artifactRefs.some((ref) => ref.kind === 'pr');
      if (highImportance) {
        after = evaluateEmotionMoment(before, {
          kind: 'milestone_celebration',
          milestoneTitle: session.title || `agent.${session.mode}`,
          significance: 0.72,
          nowIso,
        });
      } else {
        const appraised = applyAffectiveAppraisal(before, {
          affectDelta: { dValence: 0.12, dArousal: 0.08, dAffection: 0.04 },
          turnTainted: false,
        });
        after = { ...appraised, updatedAt: nowIso };
      }
    } else {
      const appraised = applyAffectiveAppraisal(before, {
        affectDelta: { dValence: -0.08, dArousal: 0.1, dAffection: 0 },
        turnTainted: false,
      });
      after = { ...appraised, updatedAt: nowIso };
    }

    await this.memoryStore.saveMoodState(after, `projection_${key}`);
    appendAffectiveResidueEpisode(this.brainStore, {
      before,
      after,
      source: `remote_task_${event.kind === 'session.completed' ? 'completed' : 'failed'}`,
      sourceEventId: session.sessionId,
      nowIso,
    });
    await this.publishDeltas([
      { kind: 'emotion.updated', emotionState: after, timestamp: nowIso },
      {
        kind: 'avatar.command',
        avatarCommand: emotionToAvatarHint(after, this.clock.nowMs()),
        timestamp: nowIso,
      },
    ]);
  }

  public async flush(): Promise<void> {
    await this.chain;
  }

  public dispose(): void {
    this.unsubscribe();
  }
}

// -----------------------------------------------------------------------------
// M1.3 — Deferred Stage B milestone narration
// -----------------------------------------------------------------------------

const MILESTONE_NARRATION_KEYS_STATE_KEY = 'milestone_narration_keys' as const;
const MAX_MILESTONE_NARRATION_KEYS = 500;

export interface MilestoneNarrationRequest {
  readonly kind: SessionMilestoneKind;
  readonly sessionId: string;
  readonly jobId?: string | null;
  readonly approvalId?: string | null;
  readonly status?: string | null;
  readonly mode?: AgentSessionMode;
  readonly toolName?: string;
  readonly summary: string;
  readonly artifactRefs?: readonly RemoteTaskArtifactRef[];
  readonly errorMessage?: string | null;
  readonly source?: InboxEventSource;
  readonly untrusted?: boolean;
  readonly traceparent?: string;
  readonly sourceEventId?: string | null;
  readonly timestamp: string;
}

export interface MilestoneNarrationOutput {
  readonly utterance: string;
  readonly priority?: 'low' | 'normal' | 'high' | 'urgent';
  readonly performanceCue?: unknown;
}

/**
 * Default embodied performance cue for remote-task milestones when Stage B
 * omits an explicit `performanceCue` (M8.3).
 */
export function defaultMilestonePerformanceCue(kind: SessionMilestoneKind): PerformanceCue {
  switch (kind) {
    case 'completed':
      return {
        source: 'im_stage_b',
        mood: 'happy',
        eye: 'star_eyes',
        motion: 'eureka_point',
        foleyCategory: 'aha_found',
        fitPolicy: 'auto',
      };
    case 'waiting_approval':
      return {
        source: 'im_stage_b',
        mood: 'surprised',
        vfx: 'vfx_question',
        gaze: 'camera',
        fitPolicy: 'auto',
      };
    case 'failed':
    case 'budget_exceeded':
      return {
        source: 'im_stage_b',
        mood: 'pout',
        foleyCategory: 'sigh_pout',
        ear: 'droop',
        fitPolicy: 'auto',
      };
    case 'cancelled':
      return {
        source: 'im_stage_b',
        mood: 'relaxed',
        gaze: 'camera',
        fitPolicy: 'auto',
      };
  }
}

export type MilestoneNarrator = (
  fact: ToolFact,
  request: MilestoneNarrationRequest,
) => Promise<MilestoneNarrationOutput> | MilestoneNarrationOutput;

export interface MilestoneNarrationQueueOptions {
  readonly brainStore: BrainStore;
  readonly clock: Clock;
  readonly publishDeltas: (events: readonly BrainDeltaEvent[]) => void | Promise<void>;
  readonly narrate: MilestoneNarrator;
  readonly onLog?: (line: string) => void;
}

export function buildMilestoneIdempotencyKey(request: MilestoneNarrationRequest): string {
  const suffix = request.approvalId ?? request.status ?? request.kind;
  return `${request.sessionId}:${request.kind}:${suffix}`;
}

function buildMilestoneFactSummary(request: MilestoneNarrationRequest): string {
  const base = sanitizeMemoryText(request.summary, 360) || '远程任务状态更新';
  const artifactText = (request.artifactRefs ?? [])
    .slice(0, 8)
    .map((ref) => `${sanitizeMemoryText(ref.label, 80)}: ${ref.uri}`)
    .join('；');
  const errorText = request.errorMessage ? sanitizeMemoryText(request.errorMessage, 160) : '';
  const parts = [base];
  if (artifactText) parts.push(`产物：${artifactText}`);
  if (errorText) parts.push(`原因：${errorText}`);
  return parts.join('；').slice(0, 600) || '远程任务状态更新';
}

export function buildMilestoneToolFact(request: MilestoneNarrationRequest): ToolFact {
  const factSummary = buildMilestoneFactSummary(request);
  const scan = scanPromptInjection({
    summary: factSummary,
    errorMessage: request.errorMessage ?? '',
    toolName: request.toolName ?? '',
  });
  const severity: ToolFact['severity'] =
    request.kind === 'failed' || request.kind === 'budget_exceeded' ? 'warning' : 'info';
  const artifactRefs = request.artifactRefs ?? [];
  return {
    factId: `fact_milestone_${sanitizeEpisodeIdPart(request.sessionId)}_${request.kind}_${sanitizeEpisodeIdPart(
      request.approvalId ?? request.status ?? 'state',
    )}`,
    source: request.source ?? 'mcp_host',
    category: `remote_task_${request.kind}`,
    summary: factSummary,
    severity,
    details: {
      milestoneKind: request.kind,
      sessionId: request.sessionId,
      jobId: request.jobId ?? null,
      approvalId: request.approvalId ?? null,
      status: request.status ?? null,
      mode: request.mode ?? null,
      toolName: request.toolName ?? null,
      artifactRefs,
      errorMessage: request.errorMessage ?? null,
      sourceEventId: request.sourceEventId ?? null,
    },
    untrusted: request.untrusted ?? true,
    injectionSuspected: scan.suspected,
    timestamp: request.timestamp,
  };
}

export class MilestoneNarrationQueue {
  private readonly brainStore: BrainStore;
  private readonly publishDeltas: MilestoneNarrationQueueOptions['publishDeltas'];
  private readonly narrate: MilestoneNarrator;
  private readonly onLog?: (line: string) => void;
  private readonly processedKeys: string[];
  private readonly processedSet = new Set<string>();
  private readonly inFlight = new Set<string>();
  private keysLoaded = false;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: MilestoneNarrationQueueOptions) {
    this.brainStore = options.brainStore;
    this.publishDeltas = options.publishDeltas;
    this.narrate = options.narrate;
    this.onLog = options.onLog;
    try {
      const stored = options.brainStore.getSystemState<unknown>(
        MILESTONE_NARRATION_KEYS_STATE_KEY,
      );
      this.processedKeys = Array.isArray(stored)
        ? stored.filter((v): v is string => typeof v === 'string').slice(-MAX_MILESTONE_NARRATION_KEYS)
        : [];
      this.keysLoaded = true;
    } catch {
      // Store may not be initialized yet when GovernedBrain is constructed in tests/tools;
      // persisted keys will lazily load on the first enqueue after init.
      this.processedKeys = [];
    }
    for (const key of this.processedKeys) this.processedSet.add(key);
  }

  private ensureKeysLoaded(): void {
    if (this.keysLoaded) return;
    try {
      const stored = this.brainStore.getSystemState<unknown>(
        MILESTONE_NARRATION_KEYS_STATE_KEY,
      );
      const loaded = Array.isArray(stored)
        ? stored
            .filter((v): v is string => typeof v === 'string')
            .slice(-MAX_MILESTONE_NARRATION_KEYS)
        : [];
      for (const key of loaded) {
        if (!this.processedSet.has(key)) {
          this.processedSet.add(key);
          this.processedKeys.push(key);
        }
      }
      this.keysLoaded = true;
    } catch {
      // Keep retrying next enqueue until the store is initialized.
    }
  }

  private rememberKey(key: string): void {
    this.processedSet.add(key);
    this.processedKeys.push(key);
    if (this.processedKeys.length > MAX_MILESTONE_NARRATION_KEYS) {
      const dropped = this.processedKeys.splice(
        0,
        this.processedKeys.length - MAX_MILESTONE_NARRATION_KEYS,
      );
      for (const old of dropped) this.processedSet.delete(old);
    }
    try {
      this.brainStore.setSystemState(MILESTONE_NARRATION_KEYS_STATE_KEY, this.processedKeys);
    } catch {
      // Best-effort persistence: store may already be closed during shutdown.
    }
  }

  private forgetKey(key: string): void {
    this.processedSet.delete(key);
    const idx = this.processedKeys.lastIndexOf(key);
    if (idx >= 0) this.processedKeys.splice(idx, 1);
    try {
      this.brainStore.setSystemState(MILESTONE_NARRATION_KEYS_STATE_KEY, this.processedKeys);
    } catch {
      // Best-effort persistence: store may already be closed during shutdown.
    }
  }

  /**
   * Enqueue a high-signal milestone for off-hot-path Deferred Stage B
   * personalization. Returns false when the same key is already in flight or
   * was already announced (webhook vs SessionMonitor race protection).
   */
  public enqueue(request: MilestoneNarrationRequest): Promise<boolean> {
    this.ensureKeysLoaded();
    const key = buildMilestoneIdempotencyKey(request);
    if (this.inFlight.has(key) || this.processedSet.has(key)) {
      return Promise.resolve(false);
    }
    this.inFlight.add(key);

    let result = false;
    const task: Promise<boolean> = this.chain.then(async (): Promise<boolean> => {
      try {
        const fact = buildMilestoneToolFact(request);
        const out = await this.narrate(fact, request);
        const utterance =
          out.utterance.trim() || `远程任务${request.kind}：${fact.summary}`.slice(0, 200);
        const resolvedPriority: 'low' | 'normal' | 'high' =
          out.priority === 'urgent' || out.priority === 'high'
            ? 'high'
            : request.kind === 'failed' ||
                request.kind === 'budget_exceeded' ||
                request.kind === 'waiting_approval'
              ? 'high'
              : (out.priority ?? 'normal');
        const guardedCue =
          out.performanceCue !== undefined
            ? guardPerformanceCue(out.performanceCue, { source: 'im_stage_b' }).cue
            : null;
        const resolvedPerformanceCue = guardedCue ?? defaultMilestonePerformanceCue(request.kind);
        const delta: BrainDeltaEvent = {
          kind: 'session.milestone',
          milestoneKind: request.kind,
          sessionId: request.sessionId,
          jobId: request.jobId ?? null,
          approvalId: request.approvalId ?? null,
          summary: request.summary,
          utterance,
          fallbackText: utterance,
          priority: resolvedPriority,
          performanceCue: resolvedPerformanceCue,
          untrusted: request.untrusted ?? true,
          idempotencyKey: key,
          ...(request.traceparent ? { traceparent: request.traceparent } : {}),
          timestamp: request.timestamp,
        };
        await this.publishDeltas([delta]);
        // Record the idempotency key only after the narration delta has been
        // published successfully; a failed publish must not suppress retries of
        // the same milestone.
        this.rememberKey(key);
        result = true;
      } catch (err: unknown) {
        this.forgetKey(key);
        this.onLog?.(
          `milestone narration failed for ${key}: ${err instanceof Error ? err.message : String(err)}`,
        );
        result = false;
      } finally {
        this.inFlight.delete(key);
      }
      return result;
    });
    this.chain = task.then(() => undefined);
    return task;
  }

  /** Await all queued narrations (tests and graceful shutdown). */
  public async flush(): Promise<void> {
    await this.chain;
  }
}

export function attachProjectionSubscribers(
  deps: ProjectionSubscriberDeps,
): ProjectionSubscriberBundle {
  const roomAmbient = new RoomAmbientSubscriber(deps);
  const hudBridge = new HudBridgeSubscriber(deps);
  const collaborativeMemory = new CollaborativeMemorySubscriber(deps);
  const affective = deps.memoryStore ? new AffectiveProjectionSubscriber(deps) : null;
  roomAmbient.sync();
  return {
    roomAmbient,
    hudBridge,
    collaborativeMemory,
    affective,
    sync: () => {
      roomAmbient.sync();
    },
    dispose: () => {
      affective?.dispose();
      collaborativeMemory.dispose();
      hudBridge.dispose();
      roomAmbient.dispose();
    },
  };
}
