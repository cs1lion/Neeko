import {
  guardPerformanceCue,
  type ActiveCallInvite,
  type ApprovalDecision,
  type AuthStatus,
  type OutboxMessage,
  type PerformanceCue,
  type PerformanceGuardCapabilities,
  type PreVerbalSomaticPriming,
  type SomaticBiasProfile,
  type VoiceBodyOutfit,
  type VoiceBodyPosture,
  type VoiceBodyState,
} from '@neeko/protocol';
import {
  INITIAL_VOICE_TELEMETRY,
  VoiceSessionController,
  type VoiceDirectiveEvent,
  type VoiceSessionControllerOptions,
  type VoiceSessionUiState,
} from '../audio/voice-session-controller.js';
import { DefaultTurnInterruptBus, type TurnInterruptBus } from '../audio/turn-interrupt-bus.js';
import { resolveInitialAuthGate } from '../live/auth-state.js';
import {
  LiveConnectionMachine,
  type LiveConnectionState,
  type SocketLike,
  type TimerSchedulerLike,
} from '../live/connection-machine.js';
import {
  buildRelativeWsUrl,
  createBrowserSocket,
  fetchAuthStatus as browserFetchAuthStatus,
} from '../live/gateway-client.js';
import {
  RoomInteractionAggregator,
  type AggregatorInteractionInput,
} from '../live/room-interaction-aggregator.js';
import { applyRoomEntrySomaticPriming } from '../live/room-entry-priming.js';
import type { BinarySocketLike } from '../live/voice-ws-client.js';
import type { BodyRealizer } from './body-realizer.js';

export interface SessionDirectiveOutcome {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly clientGuardFlags: readonly string[];
}

export interface SessionAlignmentSnapshot {
  readonly appliedTimeScale: number;
  readonly endOverflowMs: number;
}

export interface SessionAnticipationOutcome {
  readonly accepted?: boolean;
  readonly foleyCue?: string | null;
}

export interface SessionSegmentTiming {
  readonly estDurationMs?: number;
  readonly actualDurationMs?: number | null;
}

/**
 * Narrow port between the headless session orchestrator and the 3D scene bridge.
 * Keeps the orchestrator DOM/React/three-free and testable with a fake port.
 */
export interface SessionScenePort {
  getBodyState(): VoiceBodyState;
  applyVoiceDirective(event: VoiceDirectiveEvent): SessionDirectiveOutcome;
  applySegmentAnticipation(
    turnId: number,
    segmentId: number,
    leadMs: number,
  ): SessionAnticipationOutcome | null;
  onSegmentStart(
    turnId: number,
    segmentId: number,
    timing: SessionSegmentTiming,
  ): SessionDirectiveOutcome | null;
  onSegmentTimingUpdate(turnId: number, segmentId: number, actualDurationMs: number): void;
  onSegmentEnd(turnId: number, segmentId: number): SessionAlignmentSnapshot | null;
  setWaitingForTts(waiting: boolean): void;
  applySomaticPriming(priming: PreVerbalSomaticPriming): void;
  attachTurnBus(bus: TurnInterruptBus): () => void;
  attachVoiceController(controller: VoiceSessionController | null): void;
  markActivity(): void;
  triggerMomentLipSyncBurst?(durationSec: number): void;
  clearMomentLipSyncBurst?(): void;
  applySomaticBias?(bias: SomaticBiasProfile | null): void;
  applyImPerformanceCue?(cue: PerformanceCue): SessionDirectiveOutcome;
  getBodyRealizer?(): BodyRealizer;
  setBodyRealizer?(realizer: BodyRealizer): void;
}

export interface ClientSessionOrchestratorOptions {
  readonly scene: SessionScenePort;
  readonly wsUrl?: string;
  readonly voiceWsUrl?: string;
  readonly createSocket?: (url: string) => SocketLike;
  readonly createVoiceSocket?: (url: string) => BinarySocketLike;
  readonly createVoiceController?: (
    options: VoiceSessionControllerOptions,
  ) => VoiceSessionController;
  /** Opt-in Causal V3 lip-sync profile; default `false` keeps the MFCC path. */
  readonly enableCausalViseme?: boolean;
  readonly fetchAuthStatus?: () => Promise<AuthStatus | null>;
  readonly timers?: TimerSchedulerLike;
  readonly nowMs?: () => number;
  readonly isDocumentHidden?: () => boolean;
  readonly getPerformanceGuardCapabilities?: () => PerformanceGuardCapabilities | undefined;
  readonly onConnectionState?: (state: LiveConnectionState) => void;
  readonly onVoiceState?: (state: VoiceSessionUiState) => void;
  readonly onInstantCommand?: VoiceSessionControllerOptions['onInstantCommand'];
  readonly onAuthGateChange?: (locked: boolean) => void;
  readonly onVoiceEnabledChange?: (enabled: boolean) => void;
  readonly onBeforeOnlineTakeover?: () => void;
  readonly onOutboxMessage?: (message: OutboxMessage) => void;
  readonly onRoomEntryPrimingApplied?: (generatedAt: string | null) => void;
  readonly onErrorToast?: (message: string) => void;
  readonly onNotice?: (message: string, kind?: 'info' | 'success') => void;
  readonly onReplaced?: () => void;
}

const INITIAL_VOICE_STATE: VoiceSessionUiState = {
  status: 'idle',
  muted: false,
  vadProfile: 'headset',
  inputMode: 'vad',
  cameraActive: false,
  visionPreviewUrl: null,
  visionHint: null,
  activeToolLabel: null,
  lastCaption: null,
  waitingForTts: false,
  budgetRemainingCny: null,
  errorMessage: null,
  telemetry: INITIAL_VOICE_TELEMETRY,
};

export const ROOM_INTERACTION_FLUSH_INTERVAL_MS = 15_000;

const DEFAULT_TIMERS: TimerSchedulerLike = {
  setTimeout: (fn, delayMs) => globalThis.setTimeout(fn, delayMs) as unknown as number,
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

function resolveWsUrl(path: '/ws' | '/ws/voice', explicit?: string): string {
  if (explicit) return explicit;
  if (typeof window !== 'undefined') {
    return buildRelativeWsUrl(path);
  }
  return `ws://127.0.0.1:4100${path}`;
}

function collectArbiterFlags(flags: readonly string[]): string[] {
  return flags.filter(
    (f) => f.includes('arbiter_') || f.includes('mutex') || f.includes('dropped'),
  );
}

/**
 * M4.3 — Pure headless (zero DOM / React / three) session hub owning:
 * - `/ws` `LiveConnectionMachine` and `/ws/voice` `VoiceSessionController` as two
 *   physically separate sockets/urls (never multiplexed)
 * - shared `TurnInterruptBus` fencing (controller + choreography via scene port)
 * - `RoomInteractionAggregator` activity/drain/flush
 * - SceneBridge session callbacks: voice directives/directives telemetry, segment
 *   anticipation/start/timing/end, waiting-TTS, somatic priming/bias, outbox IM
 *   `performanceCue` guard -> 5-channel orchestration/Foley, room-entry priming.
 */
export class ClientSessionOrchestrator {
  private readonly scene: SessionScenePort;
  private readonly options: ClientSessionOrchestratorOptions;
  private readonly timers: TimerSchedulerLike;
  private readonly machine: LiveConnectionMachine;
  private readonly aggregator: RoomInteractionAggregator;
  private readonly turnBus: TurnInterruptBus;
  private readonly voiceController: VoiceSessionController;
  private readonly unsubscribeMachine: () => void;
  private readonly detachTurnBus: () => void;
  private connectionState: LiveConnectionState;
  private voiceState: VoiceSessionUiState = INITIAL_VOICE_STATE;
  private lastRoomEntryPrimingAt: string | null = null;
  private lastSomaticBias: SomaticBiasProfile | null = null;
  private roomFlushTimerId: number | null = null;
  private started = false;
  private disposed = false;

  constructor(options: ClientSessionOrchestratorOptions) {
    this.options = options;
    this.scene = options.scene;
    this.timers = options.timers ?? DEFAULT_TIMERS;
    const nowMs = options.nowMs ?? (() => Date.now());
    this.aggregator = new RoomInteractionAggregator({ nowMs });
    this.turnBus = new DefaultTurnInterruptBus(0);

    const wsUrl = resolveWsUrl('/ws', options.wsUrl);
    const voiceWsUrl = resolveWsUrl('/ws/voice', options.voiceWsUrl);

    this.machine = new LiveConnectionMachine({
      wsUrl,
      createSocket: options.createSocket ?? createBrowserSocket,
      ...(options.timers ? { timers: options.timers } : {}),
      onBeforeOnlineTakeover: () => {
        this.scene.clearMomentLipSyncBurst?.();
        options.onBeforeOnlineTakeover?.();
      },
      onOutboxMessage: (message) => this.handleOutboxMessage(message),
    });
    this.connectionState = this.machine.getState();
    this.unsubscribeMachine = this.machine.subscribe((state) =>
      this.handleConnectionState(state),
    );

    const voiceOptions: VoiceSessionControllerOptions = {
      wsUrl: voiceWsUrl,
      enableCausalViseme: options.enableCausalViseme === true,
      ...(options.createVoiceSocket ? { createVoiceSocket: options.createVoiceSocket } : {}),
      ...(options.nowMs ? { nowMs: options.nowMs } : {}),
      turnBus: this.turnBus,
      getBodyState: () => this.scene.getBodyState(),
      onDirective: (event) => this.handleVoiceDirective(event),
      ...(options.onInstantCommand ? { onInstantCommand: options.onInstantCommand } : {}),
      onSegmentAnticipation: (turnId, segmentId, leadMs) => {
        const anticipation = this.scene.applySegmentAnticipation(turnId, segmentId, leadMs);
        if (anticipation?.accepted && anticipation.foleyCue === 'breath_inhale') {
          void this.voiceController.playFoley(
            'breath_inhale',
            this.scene.getBodyState().outfit,
            { cooldownMs: 8_000, allowDuringTts: true },
          );
        }
        this.scene.markActivity();
      },
      onSegmentStart: (turnId, segmentId, timing) => {
        const res = this.scene.onSegmentStart(turnId, segmentId, {
          estDurationMs: timing.estDurationMs ?? undefined,
          actualDurationMs: timing.actualDurationMs,
        });
        if (res && (res.clientGuardFlags.length > 0 || !res.accepted)) {
          const arbiterFlags = collectArbiterFlags(res.clientGuardFlags);
          this.voiceController.reportClientTelemetry({
            turnId,
            eventKind: arbiterFlags.length > 0 ? 'arbiter_downgrade' : 'directive_applied',
            segmentId,
            guardFlags: [...res.clientGuardFlags],
            ...(arbiterFlags.length > 0 ? { arbiterFlags } : {}),
          });
        }
        this.scene.markActivity();
      },
      onSegmentTimingUpdate: (turnId, segmentId, actualDurationMs) => {
        this.scene.onSegmentTimingUpdate(turnId, segmentId, actualDurationMs);
      },
      onSegmentEnd: (turnId, segmentId) => {
        const snap = this.scene.onSegmentEnd(turnId, segmentId);
        if (snap) {
          this.voiceController.reportClientTelemetry({
            turnId,
            eventKind: 'segment_aligned',
            segmentId,
            appliedTimeScale: snap.appliedTimeScale,
            endOverflowMs: snap.endOverflowMs,
          });
        }
        this.scene.markActivity();
      },
      onWaitingTtsChange: (waiting) => {
        this.scene.setWaitingForTts(waiting);
        this.scene.markActivity();
      },
      onSomaticPriming: (priming) => {
        this.scene.applySomaticPriming(priming);
        this.scene.markActivity();
      },
      onStateChange: (next) => {
        this.voiceState = next;
        options.onVoiceState?.(next);
      },
      onErrorToast: (message) => options.onErrorToast?.(message),
      onNotice: (message, kind) => options.onNotice?.(message, kind),
      onReplaced: () => options.onReplaced?.(),
    };
    this.voiceController = options.createVoiceController
      ? options.createVoiceController(voiceOptions)
      : new VoiceSessionController(voiceOptions);

    this.scene.attachVoiceController(this.voiceController);
    this.detachTurnBus = this.scene.attachTurnBus(this.turnBus);
  }

  public getConnectionState(): LiveConnectionState {
    return this.connectionState;
  }

  public getVoiceState(): VoiceSessionUiState {
    return this.voiceState;
  }

  public getVoiceController(): VoiceSessionController {
    return this.voiceController;
  }

  public getTurnBus(): TurnInterruptBus {
    return this.turnBus;
  }

  public getAggregator(): RoomInteractionAggregator {
    return this.aggregator;
  }

  public getBodyRealizer(): BodyRealizer | null {
    return this.scene.getBodyRealizer?.() ?? null;
  }

  public setBodyRealizer(realizer: BodyRealizer): void {
    this.scene.setBodyRealizer?.(realizer);
  }

  public isOnline(): boolean {
    return this.connectionState.mode === 'online';
  }

  /**
   * Starts the `/ws` connection after resolving the auth gate (mirrors the prior
   * App mount flow: voiceEnabled capability + locked gate do not open sockets).
   */
  public async start(): Promise<void> {
    if (this.disposed || this.started) return;
    this.started = true;
    const fetchStatus = this.options.fetchAuthStatus ?? browserFetchAuthStatus;
    const status = await fetchStatus();
    if (this.disposed) return;
    if (typeof status?.voiceEnabled === 'boolean') {
      this.options.onVoiceEnabledChange?.(status.voiceEnabled);
    }
    const gate = resolveInitialAuthGate(status);
    if (gate.gateLocked) {
      this.options.onAuthGateChange?.(true);
      return;
    }
    this.options.onAuthGateChange?.(false);
    this.machine.start();
  }

  public async authenticateAndStart(): Promise<void> {
    if (this.disposed) return;
    this.options.onAuthGateChange?.(false);
    this.machine.start();
    const fetchStatus = this.options.fetchAuthStatus ?? browserFetchAuthStatus;
    const status = await fetchStatus();
    if (this.disposed) return;
    if (typeof status?.voiceEnabled === 'boolean') {
      this.options.onVoiceEnabledChange?.(status.voiceEnabled);
    }
  }

  public requestSnapshot(): boolean {
    return this.machine.requestSnapshot();
  }

  public submitApprovalDecision(
    approvalId: string,
    decision: ApprovalDecision,
    clientRequestId: string,
  ): boolean {
    return this.machine.submitApprovalDecision(approvalId, decision, clientRequestId);
  }

  public sendCallResponse(
    callId: string,
    outcome: 'accepted' | 'declined',
    options?: { readonly voiceTakeover?: boolean },
  ): boolean {
    return this.machine.sendCallResponse(callId, outcome, options);
  }

  public sendCallAccepted(invite: ActiveCallInvite, options?: { voiceTakeover?: boolean }): boolean {
    return this.machine.sendCallResponse(invite.callId, 'accepted', options);
  }

  public sendCallDeclined(invite: ActiveCallInvite): boolean {
    return this.machine.sendCallResponse(invite.callId, 'declined');
  }

  public recordActivity(timestampMs?: number): void {
    this.aggregator.recordActivity(timestampMs);
    this.scene.markActivity();
    if (this.roomFlushTimerId === null && this.aggregator.hasPending()) {
      this.scheduleRoomFlushIfPending();
    }
  }

  public enqueueRoomInteraction(
    input: AggregatorInteractionInput,
    timestampMs?: number,
  ): void {
    if (this.disposed) return;
    this.aggregator.enqueue(input, timestampMs);
    if (input.deliveryMode === 'reply_in_room') {
      this.flushReadyRoomInteractions();
      return;
    }
    this.scheduleRoomFlushIfPending();
  }

  public hasPendingRoomInteractions(): boolean {
    return this.aggregator.hasPending();
  }

  public sendRoomChat(
    text: string,
    clientMessageId?: string,
  ): { readonly sent: boolean; readonly clientMessageId: string } {
    const result = this.machine.sendRoomChat(text, clientMessageId);
    if (result.sent) {
      this.scene.markActivity();
    }
    return result;
  }

  public flushReadyRoomInteractions(): void {
    if (this.disposed) return;
    const isHidden =
      this.options.isDocumentHidden ??
      (() => typeof document !== 'undefined' && document.hidden);
    if (isHidden()) {
      this.scheduleRoomFlushIfPending();
      return;
    }
    const machine = this.machine;
    if (machine.getState().mode !== 'online') {
      this.scheduleRoomFlushIfPending();
      return;
    }
    const ready = this.aggregator.drainReady();
    for (const payload of ready) {
      machine.sendRoomInteraction(payload);
    }
    this.scheduleRoomFlushIfPending();
  }

  private stopRoomFlushTimer(): void {
    if (this.roomFlushTimerId !== null) {
      this.timers.clearTimeout(this.roomFlushTimerId);
      this.roomFlushTimerId = null;
    }
  }

  private scheduleRoomFlushIfPending(): void {
    if (this.disposed) return;
    if (!this.aggregator.hasPending() || this.aggregator.isUserIdleSilent()) {
      this.stopRoomFlushTimer();
      return;
    }
    if (this.roomFlushTimerId !== null) return;
    this.roomFlushTimerId = this.timers.setTimeout(() => {
      this.roomFlushTimerId = null;
      this.flushReadyRoomInteractions();
    }, ROOM_INTERACTION_FLUSH_INTERVAL_MS);
  }

  public setHidden(hidden: boolean): void {
    this.machine.setHidden(hidden);
    if (!hidden && this.aggregator.hasPending()) {
      this.flushReadyRoomInteractions();
    }
  }

  public releaseHardwareOnBackground(): void {
    this.voiceController.releaseHardwareOnBackground();
  }

  public updateBodyState(partial: Partial<VoiceBodyState>): void {
    this.voiceController.updateBodyState(partial);
  }

  public syncOutfitFromChoreography(outfit: VoiceBodyOutfit): void {
    this.voiceController.syncOutfitFromChoreography(outfit);
  }

  public handleBodyPostureChange(posture: VoiceBodyPosture): void {
    this.voiceController.updateBodyState({ posture });
  }

  public handleOutfitChange(outfit: VoiceBodyOutfit): void {
    this.voiceController.updateBodyState({ outfit });
  }

  /**
   * Guards an IM Stage B `performanceCue` payload then drives scene orchestration.
   * Returns null when the cue is missing/invalid or no scene cue port exists.
   */
  public applyImPerformanceCue(
    rawCue: unknown,
    guardFlags?: readonly string[],
  ): SessionDirectiveOutcome | null {
    if (!this.scene.applyImPerformanceCue) return null;
    const guarded = guardPerformanceCue(rawCue, {
      source: 'im_stage_b',
      ...(this.options.getPerformanceGuardCapabilities
        ? { capabilities: this.options.getPerformanceGuardCapabilities() }
        : {}),
    });
    if (!guarded.cue) return null;
    const outcome = this.scene.applyImPerformanceCue(guarded.cue);
    const flags = [...(guardFlags ?? []), ...guarded.guardFlags];
    if (flags.length > 0 || !outcome.accepted) {
      const arbiterFlags = collectArbiterFlags([...flags, ...outcome.clientGuardFlags]);
      this.voiceController.reportClientTelemetry({
        turnId: this.turnBus.getCurrentTurnId(),
        eventKind: arbiterFlags.length > 0 ? 'arbiter_downgrade' : 'directive_applied',
        guardFlags: [...flags, ...outcome.clientGuardFlags],
        ...(arbiterFlags.length > 0 ? { arbiterFlags } : {}),
      });
    }
    this.scene.markActivity();
    return outcome;
  }

  private handleVoiceDirective(event: VoiceDirectiveEvent): void {
    const res = this.scene.applyVoiceDirective(event);
    if (res.clientGuardFlags.length > 0 || !res.accepted) {
      const arbiterFlags = collectArbiterFlags(res.clientGuardFlags);
      this.voiceController.reportClientTelemetry({
        turnId: event.turnId,
        eventKind: arbiterFlags.length > 0 ? 'arbiter_downgrade' : 'directive_applied',
        ...(event.segmentId !== undefined ? { segmentId: event.segmentId } : {}),
        guardFlags: [...res.clientGuardFlags],
        ...(arbiterFlags.length > 0 ? { arbiterFlags } : {}),
        ...(event.directive.motion ? { motionSlot: event.directive.motion } : {}),
      });
    }
    this.scene.markActivity();
  }

  private handleOutboxMessage(message: OutboxMessage): void {
    if (message.channel === 'silent_log') return;
    const burstSec = computeAdaptiveImLipSyncDurationSec(message.content);
    if (burstSec > 0) {
      this.scene.triggerMomentLipSyncBurst?.(burstSec);
    }
    this.scene.markActivity();
    this.options.onOutboxMessage?.(message);

    const rawCue = message.metadata?.performanceCue;
    if (rawCue !== undefined) {
      this.applyImPerformanceCue(rawCue);
    }
  }

  private handleConnectionState(state: LiveConnectionState): void {
    const prevMode = this.connectionState.mode;
    this.connectionState = state;
    const onlineBias = state.mode === 'online' ? state.somaticBias : null;
    if (onlineBias !== this.lastSomaticBias) {
      this.lastSomaticBias = onlineBias;
      this.scene.applySomaticBias?.(onlineBias);
    }

    if (state.mode === 'online' && state.somaticPriming) {
      const next = applyRoomEntrySomaticPriming({
        priming: state.somaticPriming,
        lastAppliedGeneratedAt: this.lastRoomEntryPrimingAt,
        choreography: {
          applySomaticPriming: (priming) => {
            this.scene.applySomaticPriming(priming);
          },
        },
        bodyState: this.scene.getBodyState(),
      });
      if (next !== this.lastRoomEntryPrimingAt) {
        this.lastRoomEntryPrimingAt = next;
        this.scene.markActivity();
        this.options.onRoomEntryPrimingApplied?.(next);
      }
    }
    this.options.onConnectionState?.(state);
    if (prevMode !== 'online' && state.mode === 'online' && this.aggregator.hasPending()) {
      this.flushReadyRoomInteractions();
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopRoomFlushTimer();
    this.unsubscribeMachine();
    this.machine.stop();
    this.detachTurnBus();
    this.scene.attachVoiceController(null);
    this.voiceController.dispose();
    this.turnBus.dispose();
  }
}

/**
 * Computes text-adaptive IM lip-sync burst duration (seconds) from spoken character
 * count (~4.8 chars/sec, clamped to `[0.8, 4.5]`). Pure punctuation/whitespace returns `0`.
 */
export function computeAdaptiveImLipSyncDurationSec(content: string): number {
  const clean = content
    .replace(/[\s\p{P}\p{S}]/gu, '')
    .trim();
  const charCount = Array.from(clean).length;
  if (charCount === 0) return 0;
  const rawSec = charCount / 4.8;
  return Math.round(Math.min(4.5, Math.max(0.8, rawSec)) * 100) / 100;
}
