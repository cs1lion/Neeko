/**
 * Single source of truth for frontend voice turn fencing (Actor-Pipeline #29).
 *
 * Sovereignty: the gateway `VoiceSessionCoordinator` is the ONLY authority that
 * increments `activeOutputTurnId`. The client must never guess a next turn id on
 * its own (the old `assistantTurnId += 1` pattern could run ahead of the gateway
 * after rapid barge-ins or a recoverable `voice.error`, silently mutating away
 * the server's next legitimate turn).
 *
 * Instead, a client-initiated interrupt only SEALS the current turn via
 * `abortedUpToTurnId` (monotonic fence); `currentTurnId` advances only when the
 * server confirms a newer turn (packet arrival or `voice.turn_aborted`).
 */
export type InterruptReason = 'barge_in' | 'server_aborted' | 'error' | 'disconnect';

export interface TurnInterruptEvent {
  /** The highest turnId that has been invalidated by this interrupt. */
  readonly abortedTurnId: number;
  /** Authoritative next turnId when known (e.g. from server abort), omitted on local barge-in. */
  readonly nextTurnId?: number;
  /** Minimum turnId acceptable to downstream playback rings (always `abortedTurnId + 1` or `nextTurnId`). */
  readonly minValidTurnId: number;
  readonly reason: InterruptReason;
}

export interface TurnResetEvent {
  readonly activeTurnId: number;
}

export type TurnInterruptListener = (event: TurnInterruptEvent) => void;
export type TurnResetListener = (event: TurnResetEvent) => void;

export interface TurnInterruptBus {
  /** Latest server-confirmed active turnId. */
  getCurrentTurnId(): number;
  /** Highest turnId sealed as aborted (-1 when none). */
  getAbortedUpToTurnId(): number;
  /** Returns true if packets/directives for `turnId` must be dropped. */
  isStale(turnId: number): boolean;
  /** Advances the active turnId monotonically when a valid newer server turn arrives. */
  advanceTurn(nextTurnId: number): boolean;
  /** Resets both turn cursors on a fresh `voice.ready` session handshake. */
  resetSessionTurn(activeTurnId: number): void;
  /**
   * Seals the current turn and broadcasts an interrupt event to all subscribers.
   * On local `barge_in`, omit `nextTurnId` so the client does not guess ahead of the gateway.
   */
  abortCurrentTurn(reason: InterruptReason, nextTurnId?: number): TurnInterruptEvent;
  /** Subscribes to turn interrupt broadcasts. Returns an unsubscribe function. */
  subscribe(listener: TurnInterruptListener): () => void;
  /** Subscribes to session turn resets (`voice.ready`). Returns an unsubscribe function. */
  subscribeReset(listener: TurnResetListener): () => void;
  /** Clears all listeners on teardown. */
  dispose(): void;
}

export class DefaultTurnInterruptBus implements TurnInterruptBus {
  private currentTurnId: number;
  private abortedUpToTurnId = -1;
  private readonly listeners = new Set<TurnInterruptListener>();
  private readonly resetListeners = new Set<TurnResetListener>();

  constructor(initialTurnId = 0) {
    this.currentTurnId = initialTurnId;
  }

  public getCurrentTurnId(): number {
    return this.currentTurnId;
  }

  public getAbortedUpToTurnId(): number {
    return this.abortedUpToTurnId;
  }

  public isStale(turnId: number): boolean {
    return turnId < this.currentTurnId || turnId <= this.abortedUpToTurnId;
  }

  public advanceTurn(nextTurnId: number): boolean {
    if (this.isStale(nextTurnId)) {
      return false;
    }
    if (nextTurnId > this.currentTurnId) {
      this.currentTurnId = nextTurnId;
    }
    return true;
  }

  public resetSessionTurn(activeTurnId: number): void {
    this.currentTurnId = activeTurnId;
    this.abortedUpToTurnId = activeTurnId - 1;
    const event: TurnResetEvent = { activeTurnId };
    for (const listener of this.resetListeners) {
      listener(event);
    }
  }

  public abortCurrentTurn(reason: InterruptReason, nextTurnId?: number): TurnInterruptEvent {
    // Seal up to at least currentTurnId; if server provided nextTurnId, seal everything below it.
    const sealedTurnId =
      nextTurnId !== undefined
        ? Math.max(this.abortedUpToTurnId, this.currentTurnId, nextTurnId - 1)
        : Math.max(this.abortedUpToTurnId, this.currentTurnId);

    this.abortedUpToTurnId = sealedTurnId;

    if (nextTurnId !== undefined && nextTurnId > this.currentTurnId) {
      this.currentTurnId = nextTurnId;
    }

    const minValidTurnId =
      nextTurnId !== undefined
        ? Math.max(nextTurnId, this.abortedUpToTurnId + 1)
        : this.abortedUpToTurnId + 1;

    const event: TurnInterruptEvent = {
      abortedTurnId: sealedTurnId,
      ...(nextTurnId !== undefined ? { nextTurnId } : {}),
      minValidTurnId,
      reason,
    };

    for (const listener of this.listeners) {
      listener(event);
    }
    return event;
  }

  public subscribe(listener: TurnInterruptListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public subscribeReset(listener: TurnResetListener): () => void {
    this.resetListeners.add(listener);
    return () => {
      this.resetListeners.delete(listener);
    };
  }

  public dispose(): void {
    this.listeners.clear();
    this.resetListeners.clear();
  }
}
