import {
  isTerminalAgentSessionStatus,
  type AgentSessionRecord,
  type AgentSessionStatus,
  type ProjectionEvent,
  type ProjectionEventKind,
  type UnifiedProjectionBusPort,
} from '@neeko/protocol';
import type { SqliteBrainStore } from './brain-store.js';

export interface UnifiedProjectionBusOptions {
  readonly maxHistory?: number;
}

export class UnifiedProjectionBus implements UnifiedProjectionBusPort {
  private readonly maxHistory: number;
  private readonly buffer: Array<ProjectionEvent | undefined>;
  private head = 0;
  private size = 0;
  private seq = 0;
  private readonly listeners = new Set<(event: ProjectionEvent) => void>();

  constructor(options?: UnifiedProjectionBusOptions) {
    this.maxHistory = Math.max(1, Math.floor(options?.maxHistory ?? 200));
    this.buffer = new Array<ProjectionEvent | undefined>(this.maxHistory);
  }

  public emit(event: Omit<ProjectionEvent, 'seq'>): ProjectionEvent {
    this.seq += 1;
    const fullEvent: ProjectionEvent = {
      ...event,
      seq: this.seq,
    };

    const writeIdx = (this.head + this.size) % this.maxHistory;
    this.buffer[writeIdx] = fullEvent;
    if (this.size < this.maxHistory) {
      this.size += 1;
    } else {
      this.head = (this.head + 1) % this.maxHistory;
    }

    for (const listener of this.listeners) {
      try {
        listener(fullEvent);
      } catch {
        // Fault isolation: a throwing subscriber must never break Brain or sibling listeners.
      }
    }

    return fullEvent;
  }

  public subscribe(listener: (event: ProjectionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public listRecent(limit?: number): readonly ProjectionEvent[] {
    if (this.size === 0) return [];
    const count =
      limit === undefined ? this.size : Math.max(0, Math.min(this.size, Math.floor(limit)));
    if (count === 0) return [];

    const startOffset = this.size - count;
    const out: ProjectionEvent[] = [];
    for (let i = startOffset; i < this.size; i += 1) {
      const item = this.buffer[(this.head + i) % this.maxHistory];
      if (item) {
        out.push(item);
      }
    }
    return out;
  }

  public latestSeq(): number {
    return this.seq;
  }
}

export function statusToProjectionKind(
  status: AgentSessionStatus,
  isNew = false,
): ProjectionEventKind {
  if (isNew && (status === 'queued' || status === 'running')) {
    return 'session.started';
  }
  switch (status) {
    case 'queued':
      return 'session.started';
    case 'running':
      return 'session.progress';
    case 'durable_sleep':
      return 'session.sleeping';
    case 'waiting_approval':
      return 'session.waiting_approval';
    case 'completed':
      return 'session.completed';
    case 'failed':
      return 'session.failed';
    case 'cancelled':
      return 'session.cancelled';
  }
}

export function emitSessionProjection(
  bus: UnifiedProjectionBusPort | null | undefined,
  session: AgentSessionRecord,
  options?: {
    readonly kind?: ProjectionEventKind;
    readonly timestamp?: string;
    readonly payload?: Record<string, unknown>;
  },
): ProjectionEvent | null {
  if (!bus) return null;
  return bus.emit({
    kind: options?.kind ?? statusToProjectionKind(session.status),
    sessionId: session.sessionId,
    mode: session.mode,
    status: session.status,
    summary: session.summary,
    costUsdMicros: session.costUsdMicros,
    approvalId: session.approvalId,
    timestamp: options?.timestamp ?? session.updatedAt,
    ...(options?.payload !== undefined ? { payload: options.payload } : {}),
  });
}

export function projectSessionUpdate(
  store: Pick<SqliteBrainStore, 'getAgentSession' | 'updateAgentSessionFastPath'>,
  bus: UnifiedProjectionBusPort | null | undefined,
  sessionId: string,
  patch: Parameters<SqliteBrainStore['updateAgentSessionFastPath']>[1] & {
    readonly kind?: ProjectionEventKind;
    readonly timestamp?: string;
    readonly payload?: Record<string, unknown>;
  },
): {
  readonly session: AgentSessionRecord | null;
  readonly event: ProjectionEvent | null;
} {
  const before = store.getAgentSession(sessionId);
  if (!before || isTerminalAgentSessionStatus(before.status)) {
    return { session: before, event: null };
  }

  const { kind, timestamp, payload, ...storePatch } = patch;
  const updated = store.updateAgentSessionFastPath(sessionId, storePatch);
  if (!updated) {
    return { session: null, event: null };
  }

  const resolvedKind =
    kind ??
    statusToProjectionKind(
      updated.status,
      before.status === 'queued' && updated.status === 'running',
    );
  const event = emitSessionProjection(bus, updated, {
    kind: resolvedKind,
    timestamp,
    payload,
  });

  return { session: updated, event };
}
