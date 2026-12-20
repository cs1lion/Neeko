import {
  PROTOCOL_VERSION,
  ServerToClientMessageSchema,
  isTerminalAgentSessionStatus,
  type ActiveCallInvite,
  type AgentSessionRecord,
  type ApprovalDecision,
  type AvatarCommand,
  type ClientToServerMessage,
  type DeferredApproval,
  type EmotionState,
  type MemorySummary,
  type OutboxMessage,
  type PreVerbalSomaticPriming,
  type ProjectionEvent,
  type RoomAmbientState,
  type RoomInteractionPayload,
  type RoomWeatherState,
  type ServerToClientMessage,
  type SessionSnapshot,
  type SomaticBiasProfile,
} from '@neeko/protocol';
import { createW3CTraceparent } from './traceparent.js';

export type ConnectionMode = 'offline' | 'connecting' | 'online' | 'reconnecting';

export interface SocketCloseEventLike {
  readonly code?: number;
  readonly reason?: string;
}

export interface SocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onclose: ((ev?: SocketCloseEventLike) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface TimerSchedulerLike {
  setTimeout(fn: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
}

export interface LiveConnectionState {
  readonly mode: ConnectionMode;
  readonly serverEpoch: string | null;
  readonly lastSeq: number;
  readonly emotionState: EmotionState | null;
  readonly avatarCommand: AvatarCommand | null;
  readonly ambientState: RoomAmbientState | null;
  readonly weatherState: RoomWeatherState | null;
  readonly pendingApprovals: readonly DeferredApproval[];
  readonly submittingApprovalIds: ReadonlySet<string>;
  readonly activeCallInvite: ActiveCallInvite | null;
  readonly recentOutbox: readonly OutboxMessage[];
  readonly memorySummary: MemorySummary | null;
  readonly lastOutboxMessage: OutboxMessage | null;
  readonly activeAgentSessions: readonly AgentSessionRecord[];
  readonly somaticPriming: PreVerbalSomaticPriming | null;
  readonly somaticBias: SomaticBiasProfile | null;
  readonly latestProjectionEvent: ProjectionEvent | null;
  readonly selfAwarenessSignal: SelfAwarenessSignal | null;
}

export interface SelfAwarenessSignal {
  readonly profileRevision: number;
  readonly generatedAt: string;
  readonly ideaCount: number;
  readonly gateAllowed: boolean;
}

export interface LiveConnectionMachineOptions {
  readonly wsUrl: string;
  readonly createSocket: (url: string) => SocketLike;
  readonly timers?: TimerSchedulerLike;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  /** Grace period (ms) before disconnecting `/ws` while page is hidden (default 30s). */
  readonly hiddenDisconnectMs?: number;
  readonly onBeforeOnlineTakeover?: () => void;
  readonly onOutboxMessage?: (message: OutboxMessage) => void;
}

const DEFAULT_TIMERS: TimerSchedulerLike = {
  setTimeout: (fn, delayMs) => globalThis.setTimeout(fn, delayMs) as unknown as number,
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

function upsertPendingApproval(
  current: readonly DeferredApproval[],
  updated: DeferredApproval,
): DeferredApproval[] {
  const isActive = updated.status === 'pending' || updated.status === 'executing';
  const filtered = current.filter((item) => item.id !== updated.id);
  if (isActive) {
    filtered.push(updated);
  }
  return filtered;
}

function applyProjectionToActiveSessions(
  current: readonly AgentSessionRecord[],
  event: ProjectionEvent,
): readonly AgentSessionRecord[] {
  if (isTerminalAgentSessionStatus(event.status)) {
    return current.filter((session) => session.sessionId !== event.sessionId);
  }
  const existing = current.find((session) => session.sessionId === event.sessionId);
  if (existing) {
    return current.map((session) =>
      session.sessionId === event.sessionId
        ? {
            ...session,
            mode: event.mode,
            status: event.status,
            summary: event.summary,
            costUsdMicros: event.costUsdMicros,
            approvalId: event.approvalId ?? null,
            updatedAt: event.timestamp,
          }
        : session,
    );
  }
  const synthetic: AgentSessionRecord = {
    sessionId: event.sessionId,
    jobId: null,
    requestId: '',
    hostId: '',
    mode: event.mode,
    status: event.status,
    title: event.summary.slice(0, 80) || event.sessionId,
    summary: event.summary,
    worktreePath: null,
    approvalId: event.approvalId ?? null,
    costUsdMicros: event.costUsdMicros,
    budgetUsdMicros: null,
    inputTokens: 0,
    outputTokens: 0,
    artifactRefs: [],
    errorMessage: null,
    createdAt: event.timestamp,
    updatedAt: event.timestamp,
    endedAt: null,
  };
  return [synthetic, ...current].slice(0, 20);
}

/**
 * Pure headless dual-mode connection state machine (zero React/DOM dependencies).
 * - Silently falls back to `'offline'` on initial connect failure.
 * - Caps exponential reconnect backoff at 30s and pauses when backgrounded.
 * - Detects `serverEpoch` changes and `seq` gaps to trigger `snapshot.request`.
 * - Clears `submittingApprovalIds` immediately on disconnect so UI cards never stay wedged.
 */
export class LiveConnectionMachine {
  private readonly wsUrl: string;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly timers: TimerSchedulerLike;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly hiddenDisconnectMs: number;
  private readonly onBeforeOnlineTakeover?: () => void;
  private readonly onOutboxMessage?: (message: OutboxMessage) => void;

  private state: LiveConnectionState = {
    mode: 'offline',
    serverEpoch: null,
    lastSeq: 0,
    emotionState: null,
    avatarCommand: null,
    ambientState: null,
    weatherState: null,
    pendingApprovals: [],
    submittingApprovalIds: new Set<string>(),
    activeCallInvite: null,
    recentOutbox: [],
    memorySummary: null,
    lastOutboxMessage: null,
    activeAgentSessions: [],
    somaticPriming: null,
    somaticBias: null,
    latestProjectionEvent: null,
    selfAwarenessSignal: null,
  };

  private readonly listeners = new Set<(state: LiveConnectionState) => void>();
  private socket: SocketLike | null = null;
  private reconnectTimerId: number | null = null;
  private hiddenDisconnectTimerId: number | null = null;
  private reconnectAttempt = 0;
  private hasEverBeenOnline = false;
  private running = false;
  private hidden = false;

  constructor(options: LiveConnectionMachineOptions) {
    this.wsUrl = options.wsUrl;
    this.createSocket = options.createSocket;
    this.timers = options.timers ?? DEFAULT_TIMERS;
    this.baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = options.maxBackoffMs ?? 30_000;
    this.hiddenDisconnectMs = Math.max(0, options.hiddenDisconnectMs ?? 30_000);
    this.onBeforeOnlineTakeover = options.onBeforeOnlineTakeover;
    this.onOutboxMessage = options.onOutboxMessage;
  }

  public getState(): LiveConnectionState {
    return this.state;
  }

  public subscribe(listener: (state: LiveConnectionState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(partial: Partial<LiveConnectionState>): void {
    this.state = {
      ...this.state,
      ...partial,
    };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  public stop(): void {
    this.running = false;
    this.clearReconnectTimer();
    this.clearHiddenDisconnectTimer();
    this.closeSocketSilently();
    this.setState({
      mode: 'offline',
      submittingApprovalIds: new Set<string>(),
    });
  }

  public setHidden(hidden: boolean): void {
    if (this.hidden === hidden) return;
    this.hidden = hidden;

    if (hidden) {
      this.clearReconnectTimer();
      if (this.socket) {
        if (this.hiddenDisconnectMs === 0) {
          this.disconnectForBackground();
        } else if (this.hiddenDisconnectTimerId === null) {
          this.hiddenDisconnectTimerId = this.timers.setTimeout(() => {
            this.hiddenDisconnectTimerId = null;
            if (this.hidden && this.socket) {
              this.disconnectForBackground();
            }
          }, this.hiddenDisconnectMs);
        }
      }
      return;
    }

    this.clearHiddenDisconnectTimer();
    if (!this.running) return;
    if (this.socket && this.socket.readyState === 1) {
      this.sendClientMessage({
        protocolVersion: PROTOCOL_VERSION,
        type: 'ping',
        clientTimeMs: Date.now(),
      });
      this.requestSnapshot();
    } else if (!this.socket) {
      this.clearReconnectTimer();
      this.connect();
    }
  }

  private closeSocketSilently(): void {
    if (!this.socket) return;
    const s = this.socket;
    this.socket = null;
    s.onopen = null;
    s.onmessage = null;
    s.onclose = null;
    s.onerror = null;
    s.close();
  }

  private disconnectForBackground(): void {
    this.closeSocketSilently();
    this.setState({
      mode: 'offline',
      submittingApprovalIds: new Set<string>(),
    });
  }

  private clearHiddenDisconnectTimer(): void {
    if (this.hiddenDisconnectTimerId !== null) {
      this.timers.clearTimeout(this.hiddenDisconnectTimerId);
      this.hiddenDisconnectTimerId = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimerId !== null) {
      this.timers.clearTimeout(this.reconnectTimerId);
      this.reconnectTimerId = null;
    }
  }

  private connect(): void {
    if (!this.running || this.hidden || this.socket) return;

    this.setState({
      mode: this.hasEverBeenOnline ? 'reconnecting' : 'connecting',
    });

    const sock = this.createSocket(this.wsUrl);
    this.socket = sock;

    sock.onopen = () => {
      if (this.socket !== sock) return;
      this.reconnectAttempt = 0;
    };

    sock.onmessage = (ev) => {
      if (this.socket !== sock) return;
      this.handleRawMessage(ev.data);
    };

    sock.onerror = () => {
      // Handled by onclose
    };

    sock.onclose = (ev) => {
      if (this.socket !== sock) return;
      this.socket = null;
      this.clearHiddenDisconnectTimer();
      const isServerIdleClose = ev?.code === 1000 && ev?.reason === 'Idle timeout';
      this.setState({
        mode: isServerIdleClose ? 'offline' : this.hasEverBeenOnline ? 'reconnecting' : 'offline',
        submittingApprovalIds: new Set<string>(),
      });
      if (!isServerIdleClose) {
        this.scheduleReconnect();
      }
    };
  }

  private scheduleReconnect(): void {
    if (!this.running || this.hidden || this.reconnectTimerId !== null) return;
    const delayMs = Math.min(
      this.maxBackoffMs,
      this.baseBackoffMs * Math.pow(2, this.reconnectAttempt),
    );
    this.reconnectAttempt += 1;
    this.reconnectTimerId = this.timers.setTimeout(() => {
      this.reconnectTimerId = null;
      this.connect();
    }, delayMs);
  }

  private sendClientMessage(msg: ClientToServerMessage): boolean {
    if (!this.socket || this.socket.readyState !== 1) {
      return false;
    }
    this.socket.send(JSON.stringify(msg));
    return true;
  }

  public requestSnapshot(): boolean {
    return this.sendClientMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: 'snapshot.request',
    });
  }

  public submitApprovalDecision(
    approvalId: string,
    decision: ApprovalDecision,
    clientRequestId: string,
  ): boolean {
    if (this.state.mode !== 'online') return false;
    const nextSubmitting = new Set(this.state.submittingApprovalIds);
    nextSubmitting.add(approvalId);
    this.setState({ submittingApprovalIds: nextSubmitting });

    const sent = this.sendClientMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: 'approval.decide',
      approvalId,
      decision,
      clientRequestId,
      traceparent: createW3CTraceparent(),
    });
    if (!sent) {
      const rollback = new Set(this.state.submittingApprovalIds);
      rollback.delete(approvalId);
      this.setState({ submittingApprovalIds: rollback });
    }
    return sent;
  }

  public sendCallResponse(
    callId: string,
    outcome: 'accepted' | 'declined',
    options?: { readonly voiceTakeover?: boolean },
  ): boolean {
    if (this.state.mode !== 'online') return false;
    return this.sendClientMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: 'call.response',
      callId,
      outcome,
      traceparent: createW3CTraceparent(),
      ...(options?.voiceTakeover !== undefined ? { voiceTakeover: options.voiceTakeover } : {}),
    });
  }

  public sendRoomInteraction(interaction: RoomInteractionPayload): boolean {
    if (this.state.mode !== 'online') return false;
    return this.sendClientMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: 'room.interaction',
      interaction,
      traceparent: createW3CTraceparent(),
    });
  }

  public sendRoomChat(
    text: string,
    clientMessageId?: string,
  ): { readonly sent: boolean; readonly clientMessageId: string } {
    const id =
      clientMessageId && clientMessageId.trim().length > 0
        ? clientMessageId.trim()
        : `rchat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const trimmed = text.trim();
    if (this.state.mode !== 'online' || trimmed.length === 0 || trimmed.length > 2000) {
      return { sent: false, clientMessageId: id };
    }
    const sent = this.sendClientMessage({
      protocolVersion: PROTOCOL_VERSION,
      type: 'room.chat',
      text: trimmed,
      clientMessageId: id,
      traceparent: createW3CTraceparent(),
    });
    return { sent, clientMessageId: id };
  }

  private handleRawMessage(rawText: string): void {
    let msg: ServerToClientMessage;
    try {
      msg = ServerToClientMessageSchema.parse(JSON.parse(rawText));
    } catch {
      return;
    }

    if (msg.type === 'session.snapshot') {
      this.applySnapshot(msg.serverEpoch, msg.seq, msg.snapshot);
      return;
    }

    if (msg.type === 'pong') {
      return;
    }

    // Detect server restart (epoch change) or seq gap -> re-align via snapshot.request
    if (
      this.state.serverEpoch !== null &&
      (msg.serverEpoch !== this.state.serverEpoch || msg.seq > this.state.lastSeq + 1)
    ) {
      this.requestSnapshot();
    }

    const baseUpdate: Partial<LiveConnectionState> = {
      serverEpoch: msg.serverEpoch,
      lastSeq: Math.max(this.state.lastSeq, msg.seq),
    };

    switch (msg.type) {
      case 'emotion.updated':
        this.setState({ ...baseUpdate, emotionState: msg.emotionState });
        break;
      case 'avatar.command':
        this.setState({ ...baseUpdate, avatarCommand: msg.avatarCommand });
        break;
      case 'ambient.updated':
        this.setState({ ...baseUpdate, ambientState: msg.ambientState });
        break;
      case 'outbox.message':
        this.setState({
          ...baseUpdate,
          lastOutboxMessage: msg.message,
          recentOutbox: [...this.state.recentOutbox.slice(-19), msg.message],
        });
        this.onOutboxMessage?.(msg.message);
        break;
      case 'approval.updated': {
        const nextSubmitting = new Set(this.state.submittingApprovalIds);
        nextSubmitting.delete(msg.approval.id);
        this.setState({
          ...baseUpdate,
          submittingApprovalIds: nextSubmitting,
          pendingApprovals: upsertPendingApproval(this.state.pendingApprovals, msg.approval),
        });
        break;
      }
      case 'call.invited':
        this.setState({ ...baseUpdate, activeCallInvite: msg.invite });
        break;
      case 'call.resolved':
        this.setState({
          ...baseUpdate,
          activeCallInvite:
            this.state.activeCallInvite?.callId === msg.callId ? null : this.state.activeCallInvite,
        });
        break;
      case 'memory.updated':
        this.setState({
          ...baseUpdate,
          memorySummary: msg.memorySummary,
          ...(msg.somaticPriming !== undefined ? { somaticPriming: msg.somaticPriming } : {}),
          ...(msg.somaticBias !== undefined ? { somaticBias: msg.somaticBias } : {}),
        });
        break;
      case 'self_awareness.updated':
        this.setState({
          ...baseUpdate,
          selfAwarenessSignal: {
            profileRevision: msg.profileRevision,
            generatedAt: msg.generatedAt,
            ideaCount: msg.ideaCount,
            gateAllowed: msg.gateAllowed,
          },
        });
        break;
      case 'weather.updated':
        this.setState({ ...baseUpdate, weatherState: msg.weatherState });
        break;
      case 'session.projected':
        this.setState({
          ...baseUpdate,
          latestProjectionEvent: msg.projection,
          activeAgentSessions: applyProjectionToActiveSessions(
            this.state.activeAgentSessions,
            msg.projection,
          ),
        });
        break;
    }
  }

  private applySnapshot(serverEpoch: string, seq: number, snapshot: SessionSnapshot): void {
    // Reject stale snapshots from the same server epoch so out-of-order
    // responses can never roll back newer already-applied deltas (P0-4).
    if (this.state.serverEpoch === serverEpoch && seq < this.state.lastSeq) {
      return;
    }
    const enteringOnline = this.state.mode !== 'online';
    this.hasEverBeenOnline = true;
    if (enteringOnline) {
      this.onBeforeOnlineTakeover?.();
    }

    this.setState({
      mode: 'online',
      serverEpoch,
      lastSeq: seq,
      emotionState: snapshot.emotionState,
      avatarCommand: snapshot.avatarCommand,
      ambientState: snapshot.ambientState,
      weatherState: snapshot.weatherState ?? null,
      pendingApprovals: snapshot.pendingApprovals,
      submittingApprovalIds: new Set<string>(),
      activeCallInvite: snapshot.activeCallInvite,
      recentOutbox: snapshot.recentOutbox,
      memorySummary: snapshot.memorySummary,
      activeAgentSessions: snapshot.activeAgentSessions ?? [],
      somaticPriming: snapshot.somaticPriming ?? null,
      somaticBias: snapshot.somaticBias ?? null,
    });
  }
}
