import {
  PROTOCOL_VERSION,
  VOICE_CLOSE_CODE_REPLACED,
  type FastReaction,
  type FillerRouteReason,
  type PreVerbalSomaticPriming,
  type ProjectionEvent,
  type VoiceBodyOutfit,
  type VoiceBodyState,
  type VoiceClientMessage,
  type VoiceDirectivePayload,
  type VoiceInputMode,
  type VoiceServerMessage,
  type VoiceVadProfile,
} from '@neeko/protocol';
import { buildRelativeWsUrl } from '../live/gateway-client.js';
import { createW3CTraceparent } from '../live/traceparent.js';
import { VoiceWsClient, type BinarySocketLike, type VoiceServerEnvelope } from '../live/voice-ws-client.js';
import { AudioLipSyncSampler, type LipSyncSampleMutable } from './audio-lipsync.js';
import { VisemeCausalLipSyncAdapter } from './viseme-causal-adapter.js';
import { loadVisemeCausalV3Weights } from './viseme-causal-loader.js';
import {
  DEFAULT_NEEKO_VOICE_PROFILE_URL,
  loadNeekoVoiceProfile,
  type NeekoVoiceProfile,
} from './neeko-voice-profile.js';
import { FoleySoundBank, isFoleyCategory, type FoleyCategory } from './foley-bank.js';
import { FoleyDirector } from './foley-director.js';
import {
  VisionFrameChangeGate,
  captureVisionFrameDetailed,
  describeCameraError,
  describeVisionFailure,
  isCameraConstraintFailure,
  waitForVideoReady,
} from './vision-capture.js';
import {
  VoiceAudioStitcher,
  type FillerPlaybackReason,
  type SegmentStartDriftSample,
  type SegmentStartTiming,
  type WarmupProgress,
  type WarmupState,
} from './voice-audio-stitcher.js';
import { AdaptiveVadEngine } from './voice-vad.js';
import {
  DefaultTurnInterruptBus,
  type InterruptReason,
  type TurnInterruptBus,
  type TurnInterruptEvent,
} from './turn-interrupt-bus.js';

export type VoiceCallStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'error';

export interface VoiceOrchestrationTelemetry {
  readonly turnId: number;
  readonly fillerTriggered: boolean;
  readonly fillerId: string | null;
  readonly fillerText: string | null;
  readonly directive: VoiceDirectivePayload | null;
  readonly directiveSource: 'filler' | 'llm' | null;
  readonly guardFlags: readonly string[];
  readonly fillerFirstSoundMs: number | null;
  readonly ttsFirstPacketMs: number | null;
  readonly insertedPauseMs: number | null;
  /** Gateway-side routing decision (telemetry protocol field is optional/backward compatible). */
  readonly fillerRouteReason: FillerRouteReason | null;
  /** Client-side playback outcome for the emitted filler. */
  readonly fillerPlaybackReason: FillerPlaybackReason | null;
  readonly warmupCachedCount: number;
  readonly warmupTotalCount: number;
  readonly warmupState: WarmupState;
  readonly segmentStartDriftMs: number | null;
}

export const INITIAL_VOICE_TELEMETRY: VoiceOrchestrationTelemetry = {
  turnId: 0,
  fillerTriggered: false,
  fillerId: null,
  fillerText: null,
  directive: null,
  directiveSource: null,
  guardFlags: [],
  fillerFirstSoundMs: null,
  ttsFirstPacketMs: null,
  insertedPauseMs: null,
  fillerRouteReason: null,
  fillerPlaybackReason: null,
  warmupCachedCount: 0,
  warmupTotalCount: 0,
  warmupState: 'idle',
  segmentStartDriftMs: null,
};

export interface VoiceSessionUiState {
  readonly status: VoiceCallStatus;
  readonly muted: boolean;
  readonly vadProfile: VoiceVadProfile;
  readonly inputMode: VoiceInputMode;
  readonly cameraActive: boolean;
  readonly visionPreviewUrl: string | null;
  readonly visionHint: string | null;
  readonly activeToolLabel: string | null;
  readonly lastCaption: string | null;
  readonly waitingForTts: boolean;
  readonly budgetRemainingCny: number | null;
  readonly errorMessage: string | null;
  readonly telemetry: VoiceOrchestrationTelemetry;
}

export interface VoiceDirectiveEvent {
  readonly turnId: number;
  readonly source: 'filler' | 'llm';
  readonly priority: 1 | 2;
  readonly directive: VoiceDirectivePayload;
  readonly guardFlags?: readonly string[];
  readonly bodyState: VoiceBodyState;
  /**
   * TTS sentence segment this cue belongs to (Actor-Pipeline #31). When present the
   * cue should be queued until that segment's audio actually starts playing.
   */
  readonly segmentId?: number;
}

export interface VoiceInstantCommandEvent {
  readonly turnId: number;
  readonly command: 'toggle_mute' | 'toggle_camera' | 'switch_body_mode' | 'switch_outfit';
  readonly muted?: boolean;
  readonly cameraEnabled?: boolean;
  readonly bodyMode?: 'vrm3d' | 'live2d';
  readonly outfit?: VoiceBodyOutfit;
}

export interface VoiceSessionControllerOptions {
  readonly wsUrl?: string;
  readonly createVoiceSocket?: (url: string) => BinarySocketLike;
  readonly workletVersionTag?: string;
  readonly readyTimeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  /**
   * Opt-in: attach the Causal V3 (R10/B2) lip-sync profile after lazy weight
   * load. Default `false` keeps the released MFCC spectral classifier active.
   * On load failure / timeout / low-confidence the sampler falls back to MFCC.
   */
  readonly enableCausalViseme?: boolean;
  readonly causalVisemeUrl?: string;
  readonly causalVisemeTimeoutMs?: number;
  readonly nowMs?: () => number;
  readonly getBodyState?: () => VoiceBodyState;
  readonly onStateChange?: (state: VoiceSessionUiState) => void;
  readonly onErrorToast?: (message: string) => void;
  readonly onNotice?: (message: string, kind?: 'info' | 'success') => void;
  readonly onReplaced?: () => void;
  readonly onDirective?: (event: VoiceDirectiveEvent) => void;
  /** Fired when a 0ms voice instant command requests an app-level switch (bodyMode/outfit). */
  readonly onInstantCommand?: (event: VoiceInstantCommandEvent) => void;
  readonly onWaitingTtsChange?: (waiting: boolean) => void;
  readonly onBargeInChoreography?: (nextTurnId: number) => void;
  readonly onSessionReady?: (activeTurnId: number) => void;
  readonly onSomaticPriming?: (priming: PreVerbalSomaticPriming) => void;
  /** Fired when the gateway relays an active work-session projection on `/ws/voice`. */
  readonly onSessionProjected?: (projection: ProjectionEvent) => void;
  /**
   * Optional shared turn fence. Defaults to a controller-owned
   * `DefaultTurnInterruptBus`; inject in tests or when several subsystems must
   * share one fencing source of truth.
   */
  readonly turnBus?: TurnInterruptBus;
  /**
   * Fires when a timeline-aligned TTS segment's audio reaches the speaker (#31),
   * forwarded from `VoiceAudioStitcher`. `segmentId` is 0-based within the turn.
   */
  readonly onSegmentStart?: (
    turnId: number,
    segmentId: number,
    timing: SegmentStartTiming,
  ) => void;
  /** Fires slightly before segment speech starts (default 100ms lead) so 3D can pre-wake. */
  readonly onSegmentAnticipation?: (turnId: number, segmentId: number, leadMs: number) => void;
  /** Fires when authoritative PCM `voice.assistant.segment_timing` refines actual duration. */
  readonly onSegmentTimingUpdate?: (
    turnId: number,
    segmentId: number,
    actualDurationMs: number,
  ) => void;
  /** Fires when a segment finishes speaking so choreography releases hold & reports alignment. */
  readonly onSegmentEnd?: (turnId: number, segmentId: number) => void;
  /**
   * Telemetry callback invoked with `actualStartMs - estStartMs` drift when a segment starts.
   */
  readonly onSegmentStartDrift?: (sample: SegmentStartDriftSample) => void;
  /**
   * When true, local VAD `speech_start` immediately triggers client-side barge-in.
   * Defaults to false for true full-duplex: uplink streams concurrently while the
   * gateway FastDecisionProvider arbitrates backchannel vs barge-in.
   */
  readonly bargeInOnSpeechStart?: boolean;
  /**
   * Optional VAD silence hangover duration (ms) before emitting `speech_end`.
   * Passed through to `AdaptiveVadEngine` (defaults to 550ms).
   */
  readonly vadHangoverMs?: number;
  /**
   * Auto-pause periodic 3s camera capture after this many ms without voice
   * interaction so idle camera streams cannot burn bandwidth or block sleep (P0-3).
   * Defaults to 300_000 (5 minutes).
   */
  readonly visionIdleStopMs?: number;
  /**
   * Enables the 96x60 grayscale MAD change-gate before 512px JPEG encoding on
   * periodic 3s camera captures (manual snaps always bypass). Defaults to true.
   */
  readonly visionChangeGateEnabled?: boolean;
  /** Optional injected change-gate instance (for custom thresholds or unit tests). */
  readonly visionChangeGate?: VisionFrameChangeGate;
  /**
   * Optional calibrated Neeko TTS MFCC voice profile applied strictly to
   * assistant playback lip-sync (never microphone input). Falls back to default
   * MFCC formant centroids when omitted or invalid.
   */
  readonly voiceProfile?: NeekoVoiceProfile | null;
  /**
   * Optional URL to fetch `neeko-voice-profile.json` asynchronously without
   * delaying TTS playback. Set to `false` to disable automatic browser fetch.
   */
  readonly voiceProfileUrl?: string | false;
}

const PRE_ROLL_CHUNK_LIMIT = 13; // ~260ms @ 20ms/chunk
const WORKLET_VERSION_DEFAULT = '5a-2';

function formatVoiceErrorMessage(
  msg: Extract<VoiceServerMessage, { type: 'voice.error' }>,
): string {
  const isTtsQuotaOrStreamError =
    msg.code === 'TTS_STREAM_ERROR' ||
    /\b402\b|quota|insufficient|payment\s*required|credit|balance|额度/i.test(msg.message);
  if (isTtsQuotaOrStreamError) {
    return '语音合成额度已用尽或暂不可用，已保留文字回复';
  }
  return msg.message;
}

function bytesToJpegDataUrl(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:image/jpeg;base64,${btoa(binary)}`;
}

/**
 * Browser orchestrator for Step 5A live voice + on-demand vision + filler stitching:
 * - Unlocks native-rate `AudioContext` synchronously inside user click gesture.
 * - Loads cache-busted static AudioWorklets (`/worklets/*.js?v=...`).
 * - Coordinates `VoiceAudioStitcher` for on-demand filler prefetch, idle warmup,
 *   dynamic 180ms breath-pause stitching, and unified 24kHz AnalyserNode lip-sync.
 * - Syncs `VoiceBodyState` (`posture`/`outfit`/`lastInteractionSec`) and 3D directives.
 */
export class VoiceSessionController {
  private readonly wsUrl: string;
  private readonly createVoiceSocket?: (url: string) => BinarySocketLike;
  private readonly workletVersionTag: string;
  private readonly readyTimeoutMs: number;
  private readonly visionIdleStopMs: number;
  private readonly visionChangeGate: VisionFrameChangeGate | null;
  private readonly nowMs: () => number;
  private readonly getBodyState?: () => VoiceBodyState;
  private readonly onStateChange?: (state: VoiceSessionUiState) => void;
  private readonly onErrorToast?: (message: string) => void;
  private readonly onNotice?: (message: string, kind?: 'info' | 'success') => void;
  private readonly onReplaced?: () => void;
  private readonly onDirective?: (event: VoiceDirectiveEvent) => void;
  private readonly onInstantCommand?: (event: VoiceInstantCommandEvent) => void;
  private readonly onWaitingTtsChange?: (waiting: boolean) => void;
  private readonly onBargeInChoreography?: (nextTurnId: number) => void;
  private readonly onSessionReady?: (activeTurnId: number) => void;
  private readonly onSomaticPriming?: (priming: PreVerbalSomaticPriming) => void;
  private readonly onSessionProjected?: (projection: ProjectionEvent) => void;
  private latestProjectionEvent: ProjectionEvent | null = null;
  private readonly onSegmentStartDrift?: (sample: SegmentStartDriftSample) => void;
  private readonly onSegmentTimingUpdate?: (
    turnId: number,
    segmentId: number,
    actualDurationMs: number,
  ) => void;
  private readonly bargeInOnSpeechStart: boolean;

  private readonly vad: AdaptiveVadEngine;
  private readonly playbackSampler: AudioLipSyncSampler;
  private playbackCausalAdapter: VisemeCausalLipSyncAdapter | null = null;
  private appliedVoiceProfile: NeekoVoiceProfile | null = null;
  public readonly stitcher: VoiceAudioStitcher;
  public readonly foleyBank: FoleySoundBank;
  public readonly foleyDirector: FoleyDirector;
  /**
   * Single source of truth for assistant turn fencing. The client never guesses a
   * next turnId: local interrupts only seal the live turn, and `currentTurnId`
   * advances strictly on server-confirmed turns (packet arrival / `voice.turn_aborted`).
   */
  public readonly turnBus: TurnInterruptBus;
  /** Only a controller-owned bus gets disposed with the controller (injected ones stay external). */
  private readonly ownsTurnBus: boolean;

  private audioContext: AudioContext | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private captureNode: AudioWorkletNode | null = null;
  private playbackNode: AudioWorkletNode | null = null;
  private playbackAnalyser: AnalyserNode | null = null;
  private masterGainNode: GainNode | null = null;
  private masterGainContext: AudioContext | null = null;
  private outputGain = 1;
  private wakeLock: WakeLockSentinel | null = null;
  private wsClient: VoiceWsClient | null = null;

  private videoStream: MediaStream | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private visionTimer: ReturnType<typeof setInterval> | null = null;
  private visibilityListener: (() => void) | null = null;
  private pagehideListener: (() => void) | null = null;

  private callSessionId = 0;
  private lastVoiceActivityMs = 0;
  private readonly lastSomaticEventAtMs = new Map<string, number>();
  private cameraOpId = 0;
  private cameraStarting = false;
  private playbackEpoch = 0;
  private captionTurnId: number | null = null;

  private inputTurnId = 0;
  private inputTurnTraceparent: string | undefined;
  private assistantPlaying = false;
  private turnEndPendingDrain = false;
  private currentPlayedMs = 0;
  private currentTurnFillerText = '';
  private currentTurnAnchorMs: number | null = null;
  private lastSentBodyState: VoiceBodyState | null = null;
  private pttPressed = false;
  private readonly preRollChunks: Uint8Array[] = [];
  private readyWaiter: ((res: { ok: boolean; error?: string }) => void) | null = null;
  private thinkingFoleyTimer: ReturnType<typeof setTimeout> | null = null;
  private thinkingHumTimer: ReturnType<typeof setTimeout> | null = null;
  private interruptedFoleyTimer: ReturnType<typeof setTimeout> | null = null;
  private offDutyIdleTimer: ReturnType<typeof setInterval> | null = null;
  private offDutyFoleyAlternate = false;
  private vadSpeechStartMs: number | null = null;
  private vadQuietMsInTurn = 0;
  private pendingToolAha = false;
  private segmentFoleyTurnId = -1;
  private readonly pendingSegmentFoley = new Map<
    number,
    { readonly category: FoleyCategory; readonly outfit: VoiceBodyOutfit; readonly cooldownMs?: number }
  >();
  private readonly startedSegmentFoleyIds = new Set<number>();

  private state: VoiceSessionUiState = {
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

  constructor(options: VoiceSessionControllerOptions = {}) {
    this.wsUrl =
      options.wsUrl ??
      (typeof window !== 'undefined' ? buildRelativeWsUrl('/ws/voice') : 'ws://127.0.0.1:4100/ws/voice');
    this.createVoiceSocket = options.createVoiceSocket;
    this.workletVersionTag = options.workletVersionTag ?? WORKLET_VERSION_DEFAULT;
    this.readyTimeoutMs = options.readyTimeoutMs ?? 6_000;
    this.visionIdleStopMs = Math.max(0, options.visionIdleStopMs ?? 300_000);
    this.visionChangeGate =
      options.visionChangeGate ??
      (options.visionChangeGateEnabled === false ? null : new VisionFrameChangeGate());
    this.nowMs =
      options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.getBodyState = options.getBodyState;
    this.onStateChange = options.onStateChange;
    this.onErrorToast = options.onErrorToast;
    this.onNotice = options.onNotice;
    this.onReplaced = options.onReplaced;
    this.onDirective = options.onDirective;
    this.onInstantCommand = options.onInstantCommand;
    this.onWaitingTtsChange = options.onWaitingTtsChange;
    this.onBargeInChoreography = options.onBargeInChoreography;
    this.onSessionReady = options.onSessionReady;
    this.onSomaticPriming = options.onSomaticPriming;
    this.onSessionProjected = options.onSessionProjected;
    this.onSegmentStartDrift = options.onSegmentStartDrift;
    this.onSegmentTimingUpdate = options.onSegmentTimingUpdate;
    this.bargeInOnSpeechStart = options.bargeInOnSpeechStart ?? false;
    this.appliedVoiceProfile = options.voiceProfile ?? null;
    this.playbackSampler = new AudioLipSyncSampler({
      noiseFloor: 0.012,
      gainScale: 5.5,
    });
    if (options.enableCausalViseme === true) {
      void loadVisemeCausalV3Weights({
        url: options.causalVisemeUrl,
        fetchFn: options.fetchFn,
        timeoutMs: options.causalVisemeTimeoutMs,
      })
        .then((weights) => {
          this.playbackCausalAdapter = new VisemeCausalLipSyncAdapter(weights);
          this.playbackSampler.attachCausalAdapter(this.playbackCausalAdapter);
        })
        .catch((err: unknown) => {
          this.playbackCausalAdapter = null;
          this.playbackSampler.detachCausalAdapter();
          console.error('[voice] Causal V3 adapter disabled (fallback MFCC):', err);
        });
    }
    if (this.appliedVoiceProfile) {
      // Applied to the playback analyser only once attached, so the sample-rate
      // compatibility check runs against the real AudioContext rate.
      this.playbackSampler.setVoiceProfile(this.appliedVoiceProfile);
    }
    if (!this.appliedVoiceProfile && options.voiceProfileUrl !== false) {
      const profileUrl =
        options.voiceProfileUrl ??
        (typeof window !== 'undefined' ? DEFAULT_NEEKO_VOICE_PROFILE_URL : '');
      if (profileUrl) {
        void loadNeekoVoiceProfile(profileUrl, options.fetchFn).then((profile) => {
          if (profile && !this.appliedVoiceProfile) {
            this.appliedVoiceProfile = profile;
            this.playbackSampler.setVoiceProfile(profile);
          }
        });
      }
    }
    this.vad = new AdaptiveVadEngine({
      profile: 'headset',
      ...(options.vadHangoverMs !== undefined ? { hangoverMs: options.vadHangoverMs } : {}),
    });
    this.turnBus = options.turnBus ?? new DefaultTurnInterruptBus(0);
    this.ownsTurnBus = options.turnBus === undefined;

    this.stitcher = new VoiceAudioStitcher({
      fetchFn: options.fetchFn,
      nowMs: this.nowMs,
      enqueuePcm24: (turnId, pcm24Le) => this.enqueueWorkletPcm24(turnId, pcm24Le),
      clearPlayback: (nextTurnId) => this.clearPlaybackRing(nextTurnId),
      onWaitingTtsChange: (waiting) => {
        this.onWaitingTtsChange?.(waiting);
        this.updateState({ waitingForTts: waiting });
      },
      onWarmupProgress: (progress) => this.applyWarmupTelemetry(progress),
      turnBus: this.turnBus,
      onSegmentAnticipation: (turnId, segmentId, leadMs) => {
        options.onSegmentAnticipation?.(turnId, segmentId, leadMs);
      },
      onSegmentStart: (turnId, segmentId, timing) => {
        options.onSegmentStart?.(turnId, segmentId, timing);
        this.handleSegmentStartFoley(turnId, segmentId);
      },
      onSegmentEnd: (turnId, segmentId) => {
        options.onSegmentEnd?.(turnId, segmentId);
      },
      onSegmentStartDrift: (sample) => {
        this.updateState({
          telemetry: {
            ...this.state.telemetry,
            segmentStartDriftMs: sample.driftMs,
          },
        });
        this.onSegmentStartDrift?.(sample);
        this.reportClientTelemetry({
          turnId: sample.turnId,
          eventKind: 'segment_drift',
          segmentId: sample.segmentId,
          segmentStartDriftMs: sample.driftMs,
          ...(sample.textChars !== undefined ? { segmentTextChars: sample.textChars } : {}),
        });
      },
    });
    this.foleyBank = new FoleySoundBank({
      fetchFn: options.fetchFn,
      nowMs: this.nowMs,
      cooldownMs: 2_500,
      getOutputNode: () => {
        if (this.playbackAnalyser) return this.playbackAnalyser;
        if (this.audioContext) return this.ensureMasterOutputNode(this.audioContext);
        return null;
      },
    });
    this.foleyDirector = new FoleyDirector({
      bank: this.foleyBank,
      nowMs: this.nowMs,
      isTtsSpeaking: () => this.assistantPlaying || this.stitcher.getTurnPhase() !== 'idle',
      getAudioContext: () => this.audioContext,
      getOutfit: () => this.getCurrentBodyState().outfit,
    });
  }

  private ensureMasterOutputNode(ctx: AudioContext): AudioNode {
    if (this.masterGainNode && this.masterGainContext === ctx) {
      return this.masterGainNode;
    }
    if (typeof ctx.createGain === 'function') {
      try {
        const gain = ctx.createGain();
        gain.gain.value = this.outputGain;
        gain.connect(ctx.destination);
        this.masterGainNode = gain;
        this.masterGainContext = ctx;
        return gain;
      } catch {
        // Fall back safely to destination if mocked/restricted AudioContext cannot create a GainNode
      }
    }
    return ctx.destination;
  }

  public setOutputGain(gain: number): void {
    const clamped = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 1;
    this.outputGain = clamped;
    if (this.masterGainNode) {
      try {
        this.masterGainNode.gain.value = clamped;
      } catch {
        // Ignore AudioParam writes on closing contexts
      }
    }
  }

  public getOutputGain(): number {
    return this.outputGain;
  }

  public reportClientTelemetry(
    payload: Omit<Extract<VoiceClientMessage, { type: 'voice.client_telemetry' }>, 'type'>,
  ): void {
    try {
      this.wsClient?.sendControl({
        type: 'voice.client_telemetry',
        ...payload,
      });
    } catch {
      // Telemetry forwarding is strictly non-fatal
    }
  }

  public async playFoley(
    category: FoleyCategory,
    outfit?: VoiceBodyOutfit,
    options: {
      readonly cooldownMs?: number;
      readonly bypassGlobalCooldown?: boolean;
      readonly allowDuringTts?: boolean;
    } = {},
  ): Promise<boolean> {
    const ctx = this.unlockAudioContextOnGesture();
    if (ctx && ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    const outcome = await this.foleyDirector.triggerWithOutcome(category, {
      outfit: outfit ?? this.getCurrentBodyState().outfit,
      categoryCooldownMs: options.cooldownMs,
      bypassGlobalCooldown: options.bypassGlobalCooldown,
      allowDuringTts: options.allowDuringTts,
      audioContext: ctx,
    });
    this.reportClientTelemetry({
      turnId: this.turnBus.getCurrentTurnId(),
      eventKind: 'foley_outcome',
      foleyCategory: category,
      foleyPlayed: outcome.played,
      foleyReason: outcome.reason,
    });
    return outcome.played;
  }

  private clearSegmentFoleyState(): void {
    this.segmentFoleyTurnId = -1;
    this.pendingSegmentFoley.clear();
    this.startedSegmentFoleyIds.clear();
  }

  private ensureSegmentFoleyTurn(turnId: number): void {
    if (this.segmentFoleyTurnId !== turnId) {
      this.clearSegmentFoleyState();
      this.segmentFoleyTurnId = turnId;
    }
  }

  private handleSegmentStartFoley(turnId: number, segmentId: number): void {
    if (this.turnBus.isStale(turnId)) return;
    this.ensureSegmentFoleyTurn(turnId);
    this.startedSegmentFoleyIds.add(segmentId);

    const queued = this.pendingSegmentFoley.get(segmentId);
    if (queued) {
      this.pendingSegmentFoley.delete(segmentId);
      void this.playFoley(queued.category, queued.outfit, {
        cooldownMs: queued.cooldownMs,
      });
      return;
    }

    // Gentle breath cadence on multi-sentence turns (>= segment 2) when no explicit foley queued
    if (segmentId >= 2 && segmentId % 2 === 0) {
      void this.playFoley('breath_inhale', this.getCurrentBodyState().outfit, {
        cooldownMs: 8_000,
        allowDuringTts: true,
      });
    }
  }

  private resolveDirectiveFoleyCandidate(
    msg: Extract<VoiceServerEnvelope, { type: 'voice.assistant.directive' }>,
    outfit: VoiceBodyOutfit,
  ): { readonly category: FoleyCategory; readonly outfit: VoiceBodyOutfit; readonly cooldownMs?: number } | null {
    const reactionFoley =
      msg.fastReaction?.foleyCategory ??
      msg.foleyCategory ??
      (msg.directive as { foleyCategory?: string }).foleyCategory;
    if (isFoleyCategory(reactionFoley)) {
      return { category: reactionFoley, outfit };
    }
    if (this.pendingToolAha && (msg.directive.vfx === 'vfx_bulb' || msg.source === 'llm')) {
      this.pendingToolAha = false;
      return { category: 'aha_found', outfit, cooldownMs: 4_000 };
    }
    if (msg.directive.mood === 'surprised') {
      return { category: 'emotion_gasp', outfit, cooldownMs: 6_000 };
    }
    if (msg.directive.mood === 'pout') {
      return { category: 'emotion_pout', outfit, cooldownMs: 6_000 };
    }
    if (msg.directive.blush === true) {
      return { category: 'emotion_shy', outfit, cooldownMs: 6_000 };
    }
    return null;
  }

  private clearThinkingFoleyTimers(): void {
    if (this.thinkingFoleyTimer !== null) {
      clearTimeout(this.thinkingFoleyTimer);
      this.thinkingFoleyTimer = null;
    }
    if (this.thinkingHumTimer !== null) {
      clearTimeout(this.thinkingHumTimer);
      this.thinkingHumTimer = null;
    }
  }

  private clearInterruptedFoleyTimer(): void {
    if (this.interruptedFoleyTimer !== null) {
      clearTimeout(this.interruptedFoleyTimer);
      this.interruptedFoleyTimer = null;
    }
  }

  private clearAllFoleyTimers(): void {
    this.clearThinkingFoleyTimers();
    this.clearInterruptedFoleyTimer();
    if (this.offDutyIdleTimer !== null) {
      clearInterval(this.offDutyIdleTimer);
      this.offDutyIdleTimer = null;
    }
  }

  private scheduleThinkingFoley(expectedSessionId: number): void {
    this.clearThinkingFoleyTimers();
    this.thinkingFoleyTimer = setTimeout(() => {
      this.thinkingFoleyTimer = null;
      if (
        expectedSessionId !== this.callSessionId ||
        this.state.status !== 'thinking' ||
        this.assistantPlaying
      ) {
        return;
      }
      void this.playFoley('breath_inhale', undefined, { cooldownMs: 7_000 });
    }, 220);

    this.thinkingHumTimer = setTimeout(() => {
      this.thinkingHumTimer = null;
      if (
        expectedSessionId !== this.callSessionId ||
        this.state.status !== 'thinking' ||
        this.assistantPlaying
      ) {
        return;
      }
      void this.playFoley('thinking_hum', undefined, { cooldownMs: 8_000 });
    }, 1_100);
  }

  private scheduleInterruptedFoley(expectedSessionId: number): void {
    this.clearInterruptedFoleyTimer();
    this.interruptedFoleyTimer = setTimeout(() => {
      this.interruptedFoleyTimer = null;
      if (
        expectedSessionId !== this.callSessionId ||
        this.assistantPlaying ||
        this.vad.isSpeaking() ||
        this.pttPressed ||
        this.state.status === 'idle' ||
        this.state.status === 'error'
      ) {
        return;
      }
      void this.playFoley('interrupted_oh', undefined, { cooldownMs: 7_000 });
    }, 240);
  }

  private startOffDutyIdleMonitor(expectedSessionId: number): void {
    if (this.offDutyIdleTimer !== null) {
      clearInterval(this.offDutyIdleTimer);
    }
    this.offDutyIdleTimer = setInterval(() => {
      if (
        expectedSessionId !== this.callSessionId ||
        this.state.status !== 'listening' ||
        this.assistantPlaying ||
        this.vad.isSpeaking() ||
        this.pttPressed
      ) {
        return;
      }
      const body = this.getCurrentBodyState();
      if (body.outfit !== 'off_duty' || body.lastInteractionSec < 25) {
        return;
      }
      const category: FoleyCategory = this.offDutyFoleyAlternate
        ? 'off_duty_whisper'
        : 'off_duty_yawn';
      this.offDutyFoleyAlternate = !this.offDutyFoleyAlternate;
      void this.playFoley(category, body.outfit, { cooldownMs: 35_000 });
    }, 15_000);
  }

  /**
   * Fencing helper for server-originated turn payloads: drops sealed/stale turns
   * and adopts a newer authoritative turn, resetting per-turn playback scratch state.
   * Returns false when the payload must be discarded.
   */
  private acceptIncomingTurn(turnId: number, resetFillerText = true): boolean {
    if (this.turnBus.isStale(turnId)) return false;
    if (turnId > this.turnBus.getCurrentTurnId()) {
      this.turnBus.advanceTurn(turnId);
      this.currentPlayedMs = 0;
      if (resetFillerText) {
        this.currentTurnFillerText = '';
      }
    }
    return true;
  }

  /** True while `turnId` is still the live, unsealed turn (late async callbacks). */
  private isLiveTurn(turnId: number): boolean {
    return !this.turnBus.isStale(turnId) && turnId === this.turnBus.getCurrentTurnId();
  }

  private resetTransientTurnState(preserveCaption: boolean): void {
    this.assistantPlaying = false;
    this.turnEndPendingDrain = false;
    this.currentTurnFillerText = '';
    this.currentTurnAnchorMs = null;
    this.currentPlayedMs = 0;
    this.clearSegmentFoleyState();
    if (!preserveCaption) {
      this.captionTurnId = null;
    }
  }

  /**
   * The one and only interrupt funnel (replaces three duplicated cleanup sites).
   * Seals the live turn on the shared bus; downstream stitcher/choreography clean up
   * through their own subscriptions, so no subsystem has to guess the next turnId.
   */
  private abortCurrentTurnInternal(
    reason: InterruptReason,
    options: {
      nextTurnId?: number;
      /** Recoverable `voice.error` keeps the streamed caption text visible. */
      preserveCaption?: boolean;
      /** Push the canonical listening-state update + aborted-filler telemetry stamping. */
      markFillerAborted?: boolean;
    } = {},
  ): TurnInterruptEvent {
    this.resetTransientTurnState(Boolean(options.preserveCaption));

    const event = this.turnBus.abortCurrentTurn(reason, options.nextTurnId);
    this.onWaitingTtsChange?.(false);
    // Legacy glue for call sites not yet migrated to `attachTurnBus` (App.tsx passes none).
    this.onBargeInChoreography?.(event.minValidTurnId);

    if (options.markFillerAborted) {
      this.updateState({
        status: 'listening',
        waitingForTts: false,
        activeToolLabel: null,
        telemetry: {
          ...this.state.telemetry,
          fillerPlaybackReason:
            this.state.telemetry.fillerPlaybackReason === null &&
            this.state.telemetry.fillerTriggered
              ? 'aborted_by_barge_in'
              : this.state.telemetry.fillerPlaybackReason,
        },
      });
    }
    return event;
  }

  public getState(): VoiceSessionUiState {
    return { ...this.state };
  }

  public isPlaybackLipSyncActive(): boolean {
    return this.playbackSampler.isAttached() && (this.state.status === 'speaking' || this.assistantPlaying);
  }

  public samplePlaybackLipSyncInto(out: LipSyncSampleMutable): void {
    if (!this.isPlaybackLipSyncActive()) {
      out.amplitude = 0;
      out.viseme = 'aa';
      if (out.weights) {
        out.weights.aa = 0;
        out.weights.ih = 0;
        out.weights.ou = 0;
        out.weights.ee = 0;
        out.weights.oh = 0;
      }
      return;
    }
    this.playbackSampler.sampleInto(out);
  }

  public getCurrentBodyState(): VoiceBodyState {
    return (
      this.getBodyState?.() ?? {
        posture: 'stand',
        outfit: 'work',
        lastInteractionSec: 0,
      }
    );
  }

  public updateBodyState(partial?: Partial<VoiceBodyState>): void {
    const base = this.getCurrentBodyState();
    const next: VoiceBodyState = {
      posture: partial?.posture ?? base.posture,
      outfit: partial?.outfit ?? base.outfit,
      lastInteractionSec: partial?.lastInteractionSec ?? base.lastInteractionSec,
    };
    this.stitcher.updateWarmupOutfit(next.outfit);

    if (!this.wsClient?.isConnected()) return;
    if (
      this.lastSentBodyState &&
      this.lastSentBodyState.posture === next.posture &&
      this.lastSentBodyState.outfit === next.outfit
    ) {
      return;
    }
    this.lastSentBodyState = next;
    this.wsClient.sendControl({
      type: 'voice.body_state',
      // Sealed turn (barge-in / disconnect) falls back to the user's input turn so
      // body-state sync never gets fenced away on the gateway side.
      turnId: Math.max(
        this.inputTurnId,
        this.turnBus.isStale(this.turnBus.getCurrentTurnId())
          ? 0
          : this.turnBus.getCurrentTurnId(),
      ),
      bodyState: next,
    });
  }

  public syncOutfitFromChoreography(outfit: VoiceBodyOutfit): void {
    this.stitcher.updateWarmupOutfit(outfit);
  }

  /**
   * MUST be invoked synchronously inside a user click/tap handler on iOS Safari
   * so the native-sample-rate `AudioContext` is unlocked immediately.
   */
  public unlockAudioContextSync(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioContext) {
      const CtxCtor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!CtxCtor) return null;
      // Preserve device native sample rate (typically 48kHz on iOS)
      this.audioContext = new CtxCtor();
    }
    if (this.audioContext.state === 'suspended') {
      void this.audioContext.resume().catch(() => {});
    }
    return this.audioContext;
  }

  /**
   * Lazy AudioContext unlock for non-call user tap/click interactions (e.g. pokes, props,
   * creator drawer triggers), warming foley manifest in the background.
   */
  public unlockAudioContextOnGesture(): AudioContext | null {
    const ctx = this.unlockAudioContextSync();
    if (ctx) {
      void this.foleyBank.prefetchManifest();
    }
    return ctx;
  }

  public async startCall(options: { callId?: string; inviteReason?: string } = {}): Promise<{
    ok: boolean;
    error?: string;
  }> {
    if (this.state.status !== 'idle' && this.state.status !== 'error') {
      return { ok: true };
    }

    if (typeof window === 'undefined' || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      const msg = 'iOS Safari 需在 HTTPS 或 localhost 下才能开启语音连麦，已保留文字频道。';
      this.updateState({ status: 'error', errorMessage: msg });
      this.onErrorToast?.(msg);
      return { ok: false, error: msg };
    }

    const ctx = this.unlockAudioContextSync();
    if (!ctx || !ctx.audioWorklet) {
      const msg = '当前浏览器不支持 AudioWorklet 实时音频管线，已退回文字互动。';
      this.updateState({ status: 'error', errorMessage: msg });
      this.onErrorToast?.(msg);
      return { ok: false, error: msg };
    }

    const sessionId = ++this.callSessionId;
    this.updateState({ status: 'connecting', errorMessage: null });

    let stream: MediaStream | null = null;
    let micSource: MediaStreamAudioSourceNode | null = null;
    let captureNode: AudioWorkletNode | null = null;
    let playbackNode: AudioWorkletNode | null = null;
    let playbackAnalyser: AnalyserNode | null = null;

    const cleanupLocalAttempt = () => {
      this.cleanupAudioGraph(
        { micSource, captureNode, playbackNode, playbackAnalyser },
        stream,
        this.audioContext === ctx ? ctx : null,
      );
      if (this.micStream === stream) this.micStream = null;
      if (this.micSource === micSource) this.micSource = null;
      if (this.captureNode === captureNode) this.captureNode = null;
      if (this.playbackNode === playbackNode) this.playbackNode = null;
      if (this.playbackAnalyser === playbackAnalyser) this.playbackAnalyser = null;
      if (this.audioContext === ctx) {
        try {
          this.masterGainNode?.disconnect();
        } catch {
          // ignore
        }
        this.masterGainNode = null;
        this.masterGainContext = null;
        this.audioContext = null;
      } else if (ctx.state !== 'closed') {
        void ctx.close().catch(() => {});
      }
    };

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      if (sessionId !== this.callSessionId) {
        cleanupLocalAttempt();
        return { ok: false, error: '通话已取消' };
      }
      this.micStream = stream;

      if (ctx.state === 'suspended') {
        await ctx.resume();
        if (sessionId !== this.callSessionId) {
          cleanupLocalAttempt();
          return { ok: false, error: '通话已取消' };
        }
      }

      const v = encodeURIComponent(this.workletVersionTag);
      await Promise.all([
        ctx.audioWorklet.addModule(`/worklets/voice-capture-processor.js?v=${v}`),
        ctx.audioWorklet.addModule(`/worklets/voice-playback-processor.js?v=${v}`),
      ]);
      if (sessionId !== this.callSessionId) {
        cleanupLocalAttempt();
        return { ok: false, error: '通话已取消' };
      }

      captureNode = new AudioWorkletNode(ctx, 'voice-capture-processor');
      playbackNode = new AudioWorkletNode(ctx, 'voice-playback-processor');
      playbackAnalyser = ctx.createAnalyser();
      playbackAnalyser.fftSize = 512;
      playbackAnalyser.smoothingTimeConstant = 0.65;

      micSource = ctx.createMediaStreamSource(stream);
      micSource.connect(captureNode);
      // Do NOT route captureNode to destination (prevents local acoustic feedback)
      playbackNode.connect(playbackAnalyser);
      playbackAnalyser.connect(this.ensureMasterOutputNode(ctx));

      this.micSource = micSource;
      this.captureNode = captureNode;
      this.playbackNode = playbackNode;
      this.playbackAnalyser = playbackAnalyser;
      this.playbackSampler.attach(playbackAnalyser);

      captureNode.port.onmessage = (ev: MessageEvent) => {
        const data = ev.data as { type?: string; rms?: number; durationMs?: number; pcm16Buffer?: ArrayBuffer };
        if (data?.type !== 'chunk' || !data.pcm16Buffer) return;
        this.handleCapturedChunk(new Uint8Array(data.pcm16Buffer), data.rms ?? 0, data.durationMs ?? 20);
      };

      playbackNode.port.onmessage = (ev: MessageEvent) => {
        const data = ev.data as {
          type?: string;
          turnId?: number;
          epoch?: number;
          playedMs?: number;
          playing?: boolean;
        };
        if (data?.type !== 'progress') return;
        this.handleWorkletPlaybackProgress(
          data.turnId ?? 0,
          data.playedMs ?? this.currentPlayedMs,
          Boolean(data.playing),
          data.epoch,
        );
      };

      await this.requestWakeLock(sessionId);
      if (sessionId !== this.callSessionId) {
        this.playbackSampler.detach();
        cleanupLocalAttempt();
        return { ok: false, error: '通话已取消' };
      }
      this.bindLifecycleListeners();

      const readyPromise = new Promise<{ ok: boolean; error?: string }>((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          this.readyWaiter = null;
          const timeoutMsg = '实时语音握手超时，已保留文字频道。';
          this.onErrorToast?.(timeoutMsg);
          this.stopCall({ skipBye: true, reasonText: timeoutMsg, asError: true });
          resolve({ ok: false, error: timeoutMsg });
        }, this.readyTimeoutMs);

        this.readyWaiter = (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.readyWaiter = null;
          resolve(res);
        };
      });

      const buildHelloPayload = () => {
        const bodyState = this.getCurrentBodyState();
        this.lastSentBodyState = bodyState;
        return {
          type: 'voice.hello' as const,
          protocolVersion: PROTOCOL_VERSION,
          clientSampleRateHz: ctx.sampleRate,
          vadProfile: this.state.vadProfile,
          mode: this.state.inputMode,
          bodyState,
          ...(options.callId ? { callId: options.callId } : {}),
          ...(options.inviteReason ? { inviteReason: options.inviteReason } : {}),
        };
      };

      const wsClient = new VoiceWsClient({
        wsUrl: this.wsUrl,
        createSocket: this.createVoiceSocket,
        getHelloPayload: buildHelloPayload,
        onOpen: () => {
          if (this.state.muted) {
            this.wsClient?.sendControl({ type: 'voice.mode.update', muted: true });
          }
        },
        onServerMessage: (msg) => this.handleServerMessage(msg),
        onAudioDown: (turnId, _seq, pcm24Le) => this.handleDownlinkAudio(turnId, pcm24Le),
        onClose: (code, reason) => {
          if (code === VOICE_CLOSE_CODE_REPLACED) {
            this.onReplaced?.();
            this.resolveReadyWaiter({ ok: false, error: '已在其他设备接管语音通话' });
            this.stopCall({ skipBye: true, reasonText: '已在其他设备接管语音通话' });
            return;
          }
          if (code === 1000 || code === 1001 || code === 1008) {
            const msg = reason || '实时语音通话已结束';
            this.resolveReadyWaiter({ ok: false, error: msg });
            this.stopCall({
              skipBye: true,
              reasonText: code === 1000 ? undefined : msg,
              asError: code !== 1000,
            });
          }
        },
        onReconnectExhausted: () => {
          const msg = '实时语音连接已断开，请稍后重试';
          this.onErrorToast?.(msg);
          this.resolveReadyWaiter({ ok: false, error: msg });
          this.stopCall({ skipBye: true, reasonText: msg, asError: true });
        },
      });
      this.wsClient = wsClient;

      wsClient.connect(buildHelloPayload());

      return await readyPromise;
    } catch {
      if (sessionId !== this.callSessionId) {
        cleanupLocalAttempt();
        return { ok: false, error: '通话已取消' };
      }
      cleanupLocalAttempt();
      const msg = '麦克风授权被拒绝或实时通道启动失败，已保留文字对话通道。';
      this.resolveReadyWaiter({ ok: false, error: msg });
      this.stopCall({ skipBye: true });
      this.updateState({ status: 'error', errorMessage: msg });
      this.onErrorToast?.(msg);
      return { ok: false, error: msg };
    }
  }

  private resolveReadyWaiter(res: { ok: boolean; error?: string }): void {
    const waiter = this.readyWaiter;
    this.readyWaiter = null;
    waiter?.(res);
  }

  private enqueueWorkletPcm24(turnId: number, pcm24Le: Uint8Array): void {
    if (!this.playbackNode || pcm24Le.byteLength === 0) return;
    const copy = new Uint8Array(pcm24Le);
    this.playbackNode.port.postMessage(
      {
        type: 'enqueue',
        turnId,
        epoch: this.playbackEpoch,
        pcm24Buffer: copy.buffer,
      },
      [copy.buffer],
    );
  }

  private handleWorkletPlaybackProgress(
    turnId: number,
    playedMs: number,
    playing: boolean,
    epoch?: number,
  ): void {
    if (this.state.status === 'idle' || this.state.status === 'error') return;
    if (typeof epoch === 'number' && epoch !== this.playbackEpoch) return;
    if (turnId <= 0 || this.turnBus.isStale(turnId)) return;
    if (turnId > this.turnBus.getCurrentTurnId()) {
      if (!playing) return;
      this.turnBus.advanceTurn(turnId);
    }
    this.currentPlayedMs = playedMs;
    this.assistantPlaying = playing;
    // Drive the segment playback clock with the actual consumed position so queued
    // emotion cues fire when their sentence audio reaches the speaker (#31).
    this.stitcher.advancePlaybackClock(turnId, playedMs);
    if (playing) {
      this.wsClient?.sendControl({
        type: 'voice.playback.progress',
        turnId: this.turnBus.getCurrentTurnId(),
        playedMs: this.currentPlayedMs,
      });
      return;
    }

    if (this.turnEndPendingDrain) {
      const longTurnMs = this.currentPlayedMs;
      this.turnEndPendingDrain = false;
      this.stitcher.completeTurn(turnId);
      if (this.state.status === 'speaking' || this.state.waitingForTts) {
        this.updateState({ status: 'listening', waitingForTts: false });
      }
      if (longTurnMs >= 4_500) {
        void this.playFoley('breath_exhale', undefined, { cooldownMs: 9_000 });
      }
      return;
    }

    const enteredSilentThinking = this.stitcher.notifyPlaybackDrained(turnId);
    if (enteredSilentThinking) {
      this.updateState({ status: 'thinking', waitingForTts: true });
    }
  }

  private handleCapturedChunk(pcm16Bytes: Uint8Array, rms: number, durationMs: number): void {
    if (this.state.muted || !this.wsClient?.isConnected()) {
      return;
    }

    if (this.state.inputMode === 'ptt') {
      if (this.pttPressed && this.inputTurnId > 0) {
        this.lastVoiceActivityMs = this.nowMs();
        this.wsClient.sendAudioUp(this.inputTurnId, pcm16Bytes);
      }
      return;
    }

    this.preRollChunks.push(pcm16Bytes);
    if (this.preRollChunks.length > PRE_ROLL_CHUNK_LIMIT) {
      this.preRollChunks.shift();
    }

    const foleyGuardActive = this.foleyDirector.shouldSuppressVad(
      this.state.vadProfile,
      this.vad.isSpeaking(),
    );
    const effectiveRms = foleyGuardActive ? 0 : rms;
    const transition = this.vad.step(effectiveRms, durationMs, {
      assistantPlaying:
        this.assistantPlaying ||
        this.state.status === 'speaking' ||
        this.foleyDirector.isVadGuardActive(),
    });

    if (transition === 'speech_start') {
      this.lastVoiceActivityMs = this.nowMs();
      this.clearInterruptedFoleyTimer();
      this.vadSpeechStartMs = this.nowMs();
      this.vadQuietMsInTurn = 0;
      if (
        this.bargeInOnSpeechStart &&
        (this.assistantPlaying ||
          this.state.status === 'speaking' ||
          this.state.waitingForTts ||
          this.state.status === 'thinking')
      ) {
        this.triggerBargeIn();
      }
      this.inputTurnId += 1;
      this.inputTurnTraceparent = createW3CTraceparent();
      this.wsClient.sendControl({
        type: 'voice.utterance.start',
        turnId: this.inputTurnId,
        traceparent: this.inputTurnTraceparent,
      });
      for (const chunk of this.preRollChunks) {
        this.wsClient.sendAudioUp(this.inputTurnId, chunk);
      }
      this.preRollChunks.length = 0;
      return;
    }

    if (this.vad.isSpeaking() && this.inputTurnId > 0) {
      this.wsClient.sendAudioUp(this.inputTurnId, pcm16Bytes);
      if (rms < 0.015) {
        this.vadQuietMsInTurn += durationMs;
        if (
          !this.assistantPlaying &&
          this.vadSpeechStartMs !== null &&
          this.nowMs() - this.vadSpeechStartMs >= 3_200 &&
          this.vadQuietMsInTurn >= 380
        ) {
          this.vadQuietMsInTurn = 0;
          void this.playFoley('backchannel_uhhuh', undefined, { cooldownMs: 10_000 });
        }
      } else {
        this.vadQuietMsInTurn = 0;
      }
    }

    if (transition === 'speech_end' && this.inputTurnId > 0) {
      this.vadSpeechStartMs = null;
      this.vadQuietMsInTurn = 0;
      this.currentTurnAnchorMs = this.nowMs();
      this.wsClient.sendControl({
        type: 'voice.utterance.end',
        turnId: this.inputTurnId,
        ...(this.inputTurnTraceparent
          ? { traceparent: createW3CTraceparent(this.inputTurnTraceparent) }
          : {}),
      });
      // Keep uplink independent of downlink playback: if assistant is still speaking,
      // stay in 'speaking' so backchannels don't flicker UI or fire thinking foley.
      if (!this.assistantPlaying && this.state.status !== 'speaking') {
        this.updateState({ status: 'thinking' });
        this.scheduleThinkingFoley(this.callSessionId);
      }
    }
  }

  private handleDownlinkAudio(turnId: number, pcm24Le: Uint8Array): void {
    if (!this.playbackNode) return;
    if (!this.acceptIncomingTurn(turnId)) return;
    this.clearThinkingFoleyTimers();
    this.clearInterruptedFoleyTimer();
    if (!this.assistantPlaying) {
      this.foleyDirector.onTtsSpeechStart();
    }

    const res = this.stitcher.handleDownlinkTtsPcm(turnId, pcm24Le);
    if (!res.accepted) return;

    this.assistantPlaying = true;
    const prevTel = this.state.telemetry;
    const isSameTurn = prevTel.turnId === turnId;
    const ttsMs =
      isSameTurn && prevTel.ttsFirstPacketMs !== null
        ? prevTel.ttsFirstPacketMs
        : this.currentTurnAnchorMs !== null
          ? Math.max(0, Math.round(this.nowMs() - this.currentTurnAnchorMs))
          : 0;

    this.updateState({
      status: 'speaking',
      waitingForTts: false,
      telemetry: {
        ...(isSameTurn ? prevTel : INITIAL_VOICE_TELEMETRY),
        turnId,
        ttsFirstPacketMs: ttsMs,
        insertedPauseMs:
          isSameTurn && prevTel.insertedPauseMs !== null
            ? prevTel.insertedPauseMs
            : res.insertedPauseMs,
      },
    });
  }

  private handleServerMessage(msg: VoiceServerEnvelope | VoiceServerMessage): void {
    switch (msg.type) {
      case 'voice.ready':
        this.playbackEpoch += 1;
        this.captionTurnId = null;
        this.clearPlaybackRing(0);
        // Broadcasts the reset to stitcher (and any attached choreography) subscribers.
        this.turnBus.resetSessionTurn(msg.activeTurnId);
        this.foleyDirector.reset();
        this.vad.setTurnHangoverOverride(null);
        this.inputTurnId = 0;
        this.currentPlayedMs = 0;
        this.currentTurnFillerText = '';
        this.currentTurnAnchorMs = null;
        this.assistantPlaying = false;
        this.turnEndPendingDrain = false;
        void this.stitcher.prefetchManifest();
        void this.foleyBank.prefetchManifest();
        this.startOffDutyIdleMonitor(this.callSessionId);
        this.stitcher.startIdleWarmup(
          this.getCurrentBodyState().outfit,
          () =>
            this.state.status === 'listening' &&
            !this.assistantPlaying &&
            !this.vad.isSpeaking(),
        );
        if (msg.somaticPriming) {
          this.onSomaticPriming?.(msg.somaticPriming);
          void this.foleyDirector.applySomaticPriming(
            msg.somaticPriming,
            this.getCurrentBodyState().outfit,
          );
        }
        this.onSessionReady?.(msg.activeTurnId);
        this.updateState({
          status: 'listening',
          waitingForTts: false,
          budgetRemainingCny: msg.budgetRemainingCny,
          vadProfile: msg.vadProfile,
          activeToolLabel: null,
        });
        this.resolveReadyWaiter({ ok: true });
        break;

      case 'voice.asr.transcript':
        if (msg.isFinal) {
          if (msg.handledByInstantCommand) {
            this.clearThinkingFoleyTimers();
            this.clearInterruptedFoleyTimer();
            if (!this.assistantPlaying && this.state.status !== 'speaking') {
              this.updateState({
                status: 'listening',
                waitingForTts: false,
                ...(msg.text.trim().length > 0 ? { lastCaption: `你: ${msg.text}` } : {}),
              });
            }
          } else if (msg.text.trim().length > 0) {
            if (!this.assistantPlaying && this.state.status !== 'speaking') {
              this.currentTurnAnchorMs = this.nowMs();
              this.captionTurnId = null;
              this.clearInterruptedFoleyTimer();
              this.updateState({
                status: 'thinking',
                waitingForTts: false,
                lastCaption: `你: ${msg.text}`,
              });
              this.scheduleThinkingFoley(this.callSessionId);
            }
          } else if (this.state.status === 'thinking') {
            this.clearThinkingFoleyTimers();
            this.updateState({ status: 'listening', waitingForTts: false });
          }
        }
        break;

      case 'voice.instant_command':
        if (msg.command === 'toggle_mute') {
          const nextMuted = msg.muted ?? !this.state.muted;
          this.setMuted(nextMuted, { skipUtteranceEnd: true });
          this.onNotice?.(nextMuted ? '已语音静音' : '已取消静音', 'info');
        } else if (msg.command === 'toggle_camera') {
          const nextCamera = msg.cameraEnabled ?? !this.state.cameraActive;
          void this.toggleCamera(nextCamera);
        } else {
          this.onInstantCommand?.({
            turnId: msg.turnId,
            command: msg.command,
            ...(msg.muted !== undefined ? { muted: msg.muted } : {}),
            ...(msg.cameraEnabled !== undefined ? { cameraEnabled: msg.cameraEnabled } : {}),
            ...(msg.bodyMode !== undefined ? { bodyMode: msg.bodyMode } : {}),
            ...(msg.outfit !== undefined ? { outfit: msg.outfit } : {}),
          });
        }
        break;

      case 'voice.vad.endpoint_hint':
        if (msg.turnId === this.inputTurnId && this.vad.isSpeaking()) {
          this.vad.setTurnHangoverOverride(msg.suggestedHangoverMs);
        }
        break;

      case 'voice.assistant.filler': {
        if (!this.acceptIncomingTurn(msg.turnId, false)) break;
        this.clearThinkingFoleyTimers();
        this.clearInterruptedFoleyTimer();
        this.foleyDirector.onTtsSpeechStart();
        this.turnEndPendingDrain = false;
        this.currentTurnFillerText = msg.text;
        this.captionTurnId = msg.turnId;
        const bodyState = this.getCurrentBodyState();
        this.onDirective?.({
          turnId: msg.turnId,
          source: 'filler',
          priority: 1,
          directive: msg.directive,
          bodyState,
        });

        const anchor = this.currentTurnAnchorMs;
        this.updateState({
          status: 'speaking',
          waitingForTts: true,
          lastCaption: `Neeko: ${msg.text}`,
          telemetry: {
            ...this.state.telemetry,
            turnId: msg.turnId,
            fillerTriggered: true,
            fillerId: msg.fillerId,
            fillerText: msg.text,
            directive: msg.directive,
            directiveSource: 'filler',
            guardFlags: [],
            fillerFirstSoundMs:
              anchor !== null ? Math.max(0, Math.round(this.nowMs() - anchor)) : null,
            ttsFirstPacketMs: null,
            insertedPauseMs: null,
            fillerRouteReason: msg.fillerRouteReason ?? 'emitted',
            fillerPlaybackReason: null,
            segmentStartDriftMs: null,
          },
        });

        void this.stitcher
          .handleFiller({
            turnId: msg.turnId,
            fillerId: msg.fillerId,
            audioUrl: msg.audioUrl,
          })
          .then((res) => {
            if (!this.isLiveTurn(msg.turnId)) return;
            const firstSoundMs =
              anchor !== null ? Math.max(0, Math.round(this.nowMs() - anchor)) : 0;
            this.updateState({
              status: res.accepted ? 'speaking' : this.state.status,
              telemetry: {
                ...this.state.telemetry,
                turnId: msg.turnId,
                fillerPlaybackReason: res.reason,
                ...(res.accepted ? { fillerFirstSoundMs: firstSoundMs } : {}),
              },
            });
            if (res.accepted) this.assistantPlaying = true;
          });
        break;
      }

      case 'voice.assistant.directive': {
        if (!this.acceptIncomingTurn(msg.turnId)) break;
        const bodyState = this.getCurrentBodyState();
        this.onDirective?.({
          turnId: msg.turnId,
          source: msg.source,
          priority: msg.priority,
          directive: msg.directive,
          guardFlags: msg.guardFlags,
          bodyState,
          ...(msg.segmentId !== undefined ? { segmentId: msg.segmentId } : {}),
        });
        const candidate = this.resolveDirectiveFoleyCandidate(msg, bodyState.outfit);
        if (candidate) {
          if (msg.segmentId !== undefined) {
            this.ensureSegmentFoleyTurn(msg.turnId);
            if (this.startedSegmentFoleyIds.has(msg.segmentId)) {
              void this.playFoley(candidate.category, candidate.outfit, {
                ...(candidate.cooldownMs !== undefined ? { cooldownMs: candidate.cooldownMs } : {}),
              });
            } else {
              this.pendingSegmentFoley.set(msg.segmentId, candidate);
            }
          } else if (!this.assistantPlaying && this.stitcher.getTurnPhase() === 'idle') {
            if (candidate.cooldownMs !== undefined) {
              void this.playFoley(candidate.category, candidate.outfit, {
                cooldownMs: candidate.cooldownMs,
              });
            } else {
              void this.playFoley(candidate.category, candidate.outfit);
            }
          }
        }
        const prevTel = this.state.telemetry;
        const sameTurn = prevTel.turnId === msg.turnId;
        this.updateState({
          telemetry: {
            turnId: msg.turnId,
            fillerTriggered: sameTurn ? prevTel.fillerTriggered : false,
            fillerId: sameTurn ? prevTel.fillerId : null,
            fillerText: sameTurn ? prevTel.fillerText : null,
            directive: msg.directive,
            directiveSource: msg.source,
            guardFlags: msg.guardFlags ?? [],
            fillerFirstSoundMs: sameTurn ? prevTel.fillerFirstSoundMs : null,
            ttsFirstPacketMs: sameTurn ? prevTel.ttsFirstPacketMs : null,
            insertedPauseMs: sameTurn ? prevTel.insertedPauseMs : null,
            fillerRouteReason: sameTurn ? prevTel.fillerRouteReason : null,
            fillerPlaybackReason: sameTurn ? prevTel.fillerPlaybackReason : null,
            warmupCachedCount: prevTel.warmupCachedCount,
            warmupTotalCount: prevTel.warmupTotalCount,
            warmupState: prevTel.warmupState,
            segmentStartDriftMs: sameTurn ? prevTel.segmentStartDriftMs : null,
          },
        });
        break;
      }

      case 'voice.assistant.text_delta': {
        if (!this.acceptIncomingTurn(msg.turnId)) break;
        this.lastVoiceActivityMs = this.nowMs();
        this.turnEndPendingDrain = false;
        const sameCaptionTurn =
          this.captionTurnId === msg.turnId &&
          Boolean(this.state.lastCaption?.startsWith('Neeko: '));
        const nextCaption = sameCaptionTurn
          ? `${this.state.lastCaption}${msg.textDelta}`
          : `Neeko: ${this.currentTurnFillerText}${msg.textDelta}`;
        this.captionTurnId = msg.turnId;
        this.updateState({
          status: 'speaking',
          lastCaption: nextCaption,
        });
        break;
      }

      case 'voice.assistant.turn_end': {
        if (this.turnBus.isStale(msg.turnId)) break;
        const prevTelemetry = this.state.telemetry;
        const routeReason =
          msg.fillerRouteReason ??
          (prevTelemetry.turnId === msg.turnId ? prevTelemetry.fillerRouteReason : null);
        const combinedText = msg.fullPlayedText
          ? `${this.currentTurnFillerText}${msg.fullPlayedText}`
          : '';
        const nextCaption = combinedText
          ? `Neeko: ${combinedText}`
          : this.captionTurnId === msg.turnId
            ? this.state.lastCaption
            : null;
        if (combinedText) {
          this.captionTurnId = msg.turnId;
        }
        if (this.assistantPlaying) {
          this.turnEndPendingDrain = true;
          this.updateState({
            status: 'speaking',
            lastCaption: nextCaption,
            activeToolLabel: null,
            telemetry: { ...prevTelemetry, fillerRouteReason: routeReason },
          });
        } else {
          this.turnEndPendingDrain = false;
          this.stitcher.completeTurn(msg.turnId);
          this.updateState({
            status: 'listening',
            waitingForTts: false,
            lastCaption: nextCaption,
            activeToolLabel: null,
            telemetry: { ...prevTelemetry, fillerRouteReason: routeReason },
          });
        }
        break;
      }

      case 'voice.turn_aborted': {
        if (this.turnBus.isStale(msg.turnId)) {
          // Already locally aborted via triggerBargeIn() or stale abort from an earlier turn.
          break;
        }
        const shouldScheduleInterruptedOh = this.foleyDirector.handleTurnAborted(msg.reason);
        // Gateway is authoritative here: seal `msg.turnId` and adopt turn `msg.turnId + 1`.
        this.abortCurrentTurnInternal('server_aborted', {
          nextTurnId: msg.turnId + 1,
          markFillerAborted: true,
        });
        if (shouldScheduleInterruptedOh) {
          this.scheduleInterruptedFoley(this.callSessionId);
        }
        break;
      }

      case 'voice.assistant.segment_boundary':
        // Timeline-aligned segment anchor (#31): register on the playback clock so the
        // bound emotion cue fires when this sentence's audio reaches the speaker.
        // Adopt the turn through the shared fence like every other server payload: a
        // boundary that precedes the turn's first text_delta must advance the bus too,
        // otherwise the stitcher clock resets while the bus still reports the old turn
        // and late worklet progress leaks the previous turn's playedMs into the new one.
        if (!this.acceptIncomingTurn(msg.turnId, false)) break;
        this.stitcher.registerSegmentBoundary(
          msg.turnId,
          msg.segmentId,
          msg.startByte,
          msg.estStartMs,
          msg.estDurationMs,
          msg.textChars,
        );
        break;

      case 'voice.assistant.segment_timing':
        if (!this.acceptIncomingTurn(msg.turnId, false)) break;
        this.stitcher.updateSegmentTiming(
          msg.turnId,
          msg.segmentId,
          msg.actualStartMs,
          msg.actualDurationMs,
        );
        this.onSegmentTimingUpdate?.(msg.turnId, msg.segmentId, msg.actualDurationMs);
        break;

      case 'voice.tool.queued':
        this.pendingToolAha = true;
        this.updateState({ activeToolLabel: msg.label });
        void this.playFoley('work_mutter', undefined, { cooldownMs: 4_000 });
        break;

      case 'voice.error': {
        const displayMessage = formatVoiceErrorMessage(msg);
        this.onErrorToast?.(displayMessage);
        if (!msg.recoverable) {
          this.resolveReadyWaiter({ ok: false, error: displayMessage });
          this.stopCall({ skipBye: true, reasonText: displayMessage, asError: true });
          break;
        }
        const wasPlayingOrWaiting =
          this.assistantPlaying ||
          this.state.status === 'speaking' ||
          this.state.waitingForTts ||
          this.stitcher.getTurnPhase() !== 'idle';
        if (wasPlayingOrWaiting) {
          // Seal the live turn without guessing the next one; the caption stays visible.
          this.abortCurrentTurnInternal('error', { preserveCaption: true });
        } else {
          this.resetTransientTurnState(true);
        }
        if (
          this.state.status === 'thinking' ||
          this.state.status === 'speaking' ||
          this.state.waitingForTts ||
          this.state.activeToolLabel !== null
        ) {
          this.updateState({
            status:
              this.state.status === 'thinking' || this.state.status === 'speaking'
                ? 'listening'
                : this.state.status,
            waitingForTts: false,
            activeToolLabel: null,
          });
        }
        break;
      }

      case 'voice.session_projected':
        this.latestProjectionEvent = msg.projection;
        this.onSessionProjected?.(msg.projection);
        break;

      case 'voice.pong':
        break;
    }
  }

  /** Latest projection event received on `/ws/voice` (read-only view). */
  public getLatestProjectionEvent(): ProjectionEvent | null {
    return this.latestProjectionEvent;
  }

  /**
   * M3.4 — relay an in-call room/physical interaction onto `/ws/voice` as a
   * non-interrupting system note. Same-kind events are coalesced for 4 seconds.
   */
  public sendSomaticEvent(event: {
    readonly kind: 'head_pat' | 'cheek_poke' | 'prop_toggle' | 'camera_reflex';
    readonly zone: string;
    readonly summary: string;
    readonly escalationLevel?: number;
  }): boolean {
    if (!this.wsClient) return false;
    const now = this.nowMs();
    const last = this.lastSomaticEventAtMs.get(event.kind) ?? -Infinity;
    if (now - last < 4_000) return false;
    this.lastSomaticEventAtMs.set(event.kind, now);
    this.wsClient.sendControl({
      type: 'voice.somatic_event',
      kind: event.kind,
      zone: event.zone,
      summary: event.summary,
      ...(event.escalationLevel !== undefined
        ? { escalationLevel: event.escalationLevel }
        : {}),
      timestampMs: Math.round(now),
    });
    return true;
  }

  public triggerBargeIn(): void {
    const interrupted = this.turnBus.getCurrentTurnId();
    const playedMs = this.currentPlayedMs;
    const wasActivelySpeaking = this.assistantPlaying && playedMs >= 300;
    this.clearThinkingFoleyTimers();
    // Seal-only: never bump `currentTurnId` locally, so rapid consecutive barge-ins
    // cannot fence away the gateway's next legitimate turn.
    this.abortCurrentTurnInternal('barge_in', { markFillerAborted: true });
    this.wsClient?.sendControl({
      type: 'voice.barge_in',
      interruptedTurnId: interrupted,
      playedMs,
    });
    if (wasActivelySpeaking) {
      this.scheduleInterruptedFoley(this.callSessionId);
    }
  }

  public setMuted(muted: boolean, options: { readonly skipUtteranceEnd?: boolean } = {}): void {
    if (muted && (this.vad.isSpeaking() || this.pttPressed) && this.inputTurnId > 0) {
      this.vad.reset();
      this.pttPressed = false;
      this.preRollChunks.length = 0;
      if (options.skipUtteranceEnd) {
        this.clearThinkingFoleyTimers();
        this.updateState({
          muted,
          inputMode: 'vad',
          ...(!this.assistantPlaying && this.state.status !== 'speaking'
            ? { status: 'listening', waitingForTts: false }
            : {}),
        });
      } else {
        this.currentTurnAnchorMs = this.nowMs();
        this.wsClient?.sendControl({
          type: 'voice.utterance.end',
          turnId: this.inputTurnId,
          ...(this.inputTurnTraceparent
            ? { traceparent: createW3CTraceparent(this.inputTurnTraceparent) }
            : {}),
        });
        this.updateState({ muted, status: 'thinking', inputMode: 'vad' });
      }
    } else {
      this.updateState({ muted });
    }
    this.wsClient?.sendControl({ type: 'voice.mode.update', muted });
  }

  public setVadProfile(profile: VoiceVadProfile): void {
    this.vad.setProfile(profile);
    this.updateState({ vadProfile: profile });
    this.wsClient?.sendControl({ type: 'voice.mode.update', vadProfile: profile });
  }

  public startPtt(): void {
    if (this.state.status === 'idle' || this.state.status === 'error') return;
    if (
      this.assistantPlaying ||
      this.state.status === 'speaking' ||
      this.state.waitingForTts ||
      this.state.status === 'thinking'
    ) {
      this.triggerBargeIn();
    }
    this.pttPressed = true;
    this.inputTurnId += 1;
    this.updateState({ inputMode: 'ptt' });
    this.wsClient?.sendControl({ type: 'voice.mode.update', mode: 'ptt' });
    this.inputTurnTraceparent = createW3CTraceparent();
    this.wsClient?.sendControl({
      type: 'voice.utterance.start',
      turnId: this.inputTurnId,
      traceparent: this.inputTurnTraceparent,
    });
  }

  public stopPtt(): void {
    if (!this.pttPressed) return;
    this.pttPressed = false;
    const connected = Boolean(this.wsClient?.isConnected());
    if (connected && this.inputTurnId > 0) {
      this.currentTurnAnchorMs = this.nowMs();
      this.wsClient?.sendControl({
        type: 'voice.utterance.end',
        turnId: this.inputTurnId,
        ...(this.inputTurnTraceparent
          ? { traceparent: createW3CTraceparent(this.inputTurnTraceparent) }
          : {}),
      });
    }
    this.updateState({
      inputMode: 'vad',
      status: connected ? 'thinking' : this.state.status === 'idle' ? 'idle' : 'listening',
    });
    if (connected && this.inputTurnId > 0) {
      this.scheduleThinkingFoley(this.callSessionId);
    }
    this.wsClient?.sendControl({ type: 'voice.mode.update', mode: 'vad' });
  }

  public async toggleCamera(enable?: boolean): Promise<void> {
    const next = enable ?? !this.state.cameraActive;
    if (!next) {
      this.stopCamera();
      this.onNotice?.('镜头已关闭', 'info');
      return;
    }
    if (this.state.cameraActive || this.cameraStarting) return;

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.onErrorToast?.('当前浏览器不支持摄像头：请用 iOS Safari 并通过 HTTPS 打开');
      this.updateState({ cameraActive: false, visionHint: '浏览器不支持摄像头' });
      return;
    }

    const opId = ++this.cameraOpId;
    const callIdAtStart = this.callSessionId;
    this.cameraStarting = true;
    this.bindLifecycleListeners();
    this.updateState({ visionHint: '正在请求摄像头权限…' });
    let stream: MediaStream | null = null;
    let video: HTMLVideoElement | null = null;

    const cleanupLocalCamera = () => {
      stream?.getTracks().forEach((t) => t.stop());
      if (video) {
        video.srcObject = null;
        video.remove();
      }
      if (opId === this.cameraOpId) {
        this.cameraStarting = false;
      }
    };

    const isCameraOpValid = () =>
      opId === this.cameraOpId && callIdAtStart === this.callSessionId;

    try {
      stream = await this.openCameraStream();
      if (!isCameraOpValid()) {
        cleanupLocalCamera();
        return;
      }

      video = document.createElement('video');
      // iOS Safari only decodes frames for a DOM-attached, inline, muted, autoplay video.
      video.playsInline = true;
      video.muted = true;
      video.autoplay = true;
      video.setAttribute('playsinline', 'true');
      video.setAttribute('webkit-playsinline', 'true');
      video.style.cssText =
        'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
      video.srcObject = stream;
      if (typeof document !== 'undefined' && document.body) {
        document.body.appendChild(video);
      }
      await video.play().catch(() => {});
      if (!isCameraOpValid()) {
        cleanupLocalCamera();
        return;
      }

      const ready = await waitForVideoReady(video, 4_000);
      if (!isCameraOpValid()) {
        cleanupLocalCamera();
        return;
      }
      if (!ready) {
        throw new Error('video_not_ready');
      }

      this.cameraStarting = false;
      this.videoStream = stream;
      this.videoElement = video;
      this.lastVoiceActivityMs = this.nowMs();
      this.updateState({
        cameraActive: true,
        visionHint: '镜头已开启 · 每 3 秒自动抓拍，点“看一眼”可立即抓拍',
      });
      this.onNotice?.('镜头已开启，点“看一眼”可立即抓拍', 'success');

      void this.snapVisionFrame({ manual: false });
      this.visionTimer = setInterval(() => {
        if (
          this.visionIdleStopMs > 0 &&
          this.nowMs() - this.lastVoiceActivityMs >= this.visionIdleStopMs
        ) {
          this.stopCamera();
          this.updateState({ visionHint: '长时间无语音互动，已自动暂停摄像头抓拍' });
          return;
        }
        void this.snapVisionFrame({ manual: false });
      }, 3_000);
    } catch (err) {
      cleanupLocalCamera();
      if (!isCameraOpValid()) {
        return;
      }
      const message = describeCameraError(err);
      this.onErrorToast?.(message);
      this.updateState({ cameraActive: false, visionPreviewUrl: null, visionHint: message });
    }
  }

  private async openCameraStream(): Promise<MediaStream> {
    const mediaDevices = navigator.mediaDevices;
    const userFacing: MediaStreamConstraints = {
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    };
    try {
      return await mediaDevices.getUserMedia(userFacing);
    } catch (err) {
      if (isCameraConstraintFailure(err)) {
        // Some iPhones reject the exact facingMode constraint; retry the front camera as ideal.
        return await mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'user' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      }
      throw err;
    }
  }

  public async snapVisionFrame(options: { manual?: boolean } = {}): Promise<boolean> {
    const manual = options.manual ?? true;
    if (manual) {
      this.lastVoiceActivityMs = this.nowMs();
    }
    const opId = this.cameraOpId;
    const videoEl = this.videoElement;
    if (!this.state.cameraActive || !videoEl) {
      if (manual) this.onErrorToast?.('请先点“看镜头”开启摄像头，再抓拍');
      return false;
    }
    if (!this.wsClient?.isConnected()) {
      if (manual) this.onErrorToast?.('语音连接已断开，无法发送画面');
      return false;
    }

    const outcome = await captureVisionFrameDetailed(videoEl, {
      manual,
      changeGate: this.visionChangeGate ?? undefined,
      nowMs: this.nowMs(),
    });
    if (
      opId !== this.cameraOpId ||
      !this.state.cameraActive ||
      !this.videoElement ||
      !this.wsClient?.isConnected()
    ) {
      return false;
    }
    if (!outcome.ok) {
      if (outcome.reason === 'unchanged_skipped') {
        return false;
      }
      const message = describeVisionFailure(outcome.reason);
      if (manual) this.onErrorToast?.(`抓拍失败：${message}`);
      this.updateState({ visionHint: `抓拍失败：${message}` });
      return false;
    }

    try {
      this.wsClient.sendVisionUp(
        Math.max(1, this.inputTurnId),
        outcome.result.timestampMs,
        outcome.result.jpegBytes,
      );
    } catch {
      const message = '画面发送失败（帧过大或连接异常）';
      if (manual) this.onErrorToast?.(message);
      this.updateState({ visionHint: message });
      return false;
    }

    const previewUrl = bytesToJpegDataUrl(outcome.result.jpegBytes);
    const hint = manual
      ? `已抓拍 ${outcome.result.width}×${outcome.result.height} · 下一轮开口时一起看`
      : `自动抓拍 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`;
    this.updateState({ visionPreviewUrl: previewUrl, visionHint: hint });
    if (manual) this.onNotice?.('已抓拍，下一轮开口时会一起看', 'success');
    return true;
  }

  private stopCamera(): void {
    this.cameraOpId += 1;
    this.cameraStarting = false;
    this.visionChangeGate?.reset();
    if (this.visionTimer !== null) {
      clearInterval(this.visionTimer);
      this.visionTimer = null;
    }
    if (this.videoStream) {
      this.videoStream.getTracks().forEach((t) => t.stop());
      this.videoStream = null;
    }
    if (this.videoElement) {
      this.videoElement.srcObject = null;
      this.videoElement.remove();
      this.videoElement = null;
    }
    this.updateState({ cameraActive: false, visionPreviewUrl: null, visionHint: null });
  }

  private clearPlaybackRing(nextTurnId: number): void {
    this.playbackNode?.port.postMessage({
      type: 'clear',
      turnId: nextTurnId,
      epoch: this.playbackEpoch,
    });
  }

  private async requestWakeLock(expectedSessionId = this.callSessionId): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
        const sentinel = await navigator.wakeLock.request('screen');
        if (
          expectedSessionId !== this.callSessionId ||
          this.state.status === 'idle' ||
          this.state.status === 'error'
        ) {
          void sentinel.release().catch(() => {});
          return;
        }
        if (this.wakeLock && this.wakeLock !== sentinel) {
          void this.wakeLock.release().catch(() => {});
        }
        this.wakeLock = sentinel;
      }
    } catch {
      // Non-fatal if WakeLock is unsupported or blocked
    }
  }

  private hasActiveCallOrHardware(): boolean {
    return (
      (this.state.status !== 'idle' && this.state.status !== 'error') ||
      this.state.cameraActive ||
      this.cameraStarting ||
      this.micStream !== null ||
      this.videoStream !== null
    );
  }

  /**
   * Immediately stops active call/camera hardware when the page backgrounds or unloads.
   */
  public releaseHardwareOnBackground(): void {
    if (this.hasActiveCallOrHardware()) {
      this.stopCall({ skipBye: true, reasonText: '页面退至后台，已释放麦克风与摄像头' });
    }
  }

  private bindLifecycleListeners(): void {
    if (typeof document !== 'undefined' && !this.visibilityListener) {
      this.visibilityListener = () => {
        if (document.visibilityState === 'hidden' || document.hidden) {
          if (this.hasActiveCallOrHardware()) {
            this.stopCall({ reasonText: '页面退至后台，已释放麦克风与摄像头' });
          }
          return;
        }
        if (
          document.visibilityState === 'visible' &&
          this.state.status !== 'idle' &&
          this.state.status !== 'error'
        ) {
          if (this.audioContext && this.audioContext.state === 'suspended') {
            void this.audioContext.resume().catch(() => {});
          }
          void this.requestWakeLock(this.callSessionId);
        }
      };
      document.addEventListener('visibilitychange', this.visibilityListener);
    }

    if (typeof window !== 'undefined' && !this.pagehideListener) {
      this.pagehideListener = () => {
        if (this.hasActiveCallOrHardware()) {
          this.stopCall({ skipBye: true, reasonText: '页面已离开，已释放麦克风与摄像头' });
        }
      };
      window.addEventListener('pagehide', this.pagehideListener);
    }
  }

  private cleanupAudioGraph(
    nodes: {
      micSource: MediaStreamAudioSourceNode | null;
      captureNode: AudioWorkletNode | null;
      playbackNode: AudioWorkletNode | null;
      playbackAnalyser: AnalyserNode | null;
    },
    stream: MediaStream | null,
    ctx: AudioContext | null,
  ): void {
    if (nodes.captureNode) {
      nodes.captureNode.port.onmessage = null;
    }
    if (nodes.playbackNode) {
      nodes.playbackNode.port.onmessage = null;
    }
    try {
      nodes.micSource?.disconnect();
      nodes.captureNode?.disconnect();
      nodes.playbackNode?.disconnect();
      nodes.playbackAnalyser?.disconnect();
    } catch {
      // ignore
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
    if (ctx && ctx.state !== 'closed') {
      void ctx.close().catch(() => {});
    }
  }

  public stopCall(
    options: { skipBye?: boolean; reasonText?: string; asError?: boolean } = {},
  ): void {
    this.callSessionId += 1;
    this.playbackEpoch += 1;
    this.captionTurnId = null;
    this.clearAllFoleyTimers();
    this.foleyDirector.reset();
    this.vadSpeechStartMs = null;
    this.vadQuietMsInTurn = 0;
    this.pendingToolAha = false;
    this.resolveReadyWaiter({ ok: false, error: options.reasonText ?? '通话已取消' });
    this.stopCamera();
    this.vad.reset();
    this.preRollChunks.length = 0;
    this.assistantPlaying = false;
    this.turnEndPendingDrain = false;
    this.currentTurnFillerText = '';
    this.currentTurnAnchorMs = null;
    this.currentPlayedMs = 0;
    this.lastSentBodyState = null;
    this.pttPressed = false;
    this.playbackSampler.detach();
    this.playbackCausalAdapter = null;
    this.playbackSampler.detachCausalAdapter();
    this.stitcher.stopWarmup();
    this.abortCurrentTurnInternal('disconnect');

    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
    if (this.pagehideListener && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.pagehideListener);
      this.pagehideListener = null;
    }
    if (this.wakeLock) {
      void this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }

    if (this.wsClient) {
      this.wsClient.disconnect(Boolean(options.skipBye));
      this.wsClient = null;
    }

    const micSource = this.micSource;
    const captureNode = this.captureNode;
    const playbackNode = this.playbackNode;
    const playbackAnalyser = this.playbackAnalyser;
    const micStream = this.micStream;
    const audioContext = this.audioContext;

    this.micSource = null;
    this.captureNode = null;
    this.playbackNode = null;
    this.playbackAnalyser = null;
    try {
      this.masterGainNode?.disconnect();
    } catch {
      // ignore
    }
    this.masterGainNode = null;
    this.masterGainContext = null;
    this.micStream = null;
    this.audioContext = null;

    this.cleanupAudioGraph(
      { micSource, captureNode, playbackNode, playbackAnalyser },
      micStream,
      audioContext,
    );

    this.updateState({
      status: options.asError ? 'error' : 'idle',
      waitingForTts: false,
      activeToolLabel: null,
      lastCaption: null,
      errorMessage: options.reasonText ?? null,
    });
  }

  public dispose(): void {
    this.stopCall({ skipBye: true });
    this.stitcher.dispose();
    if (this.ownsTurnBus) {
      this.turnBus.dispose();
    }
  }

  private applyWarmupTelemetry(progress: WarmupProgress): void {
    this.updateState({
      telemetry: {
        ...this.state.telemetry,
        warmupCachedCount: progress.cached,
        warmupTotalCount: progress.total,
        warmupState: progress.state,
      },
    });
  }

  private updateState(partial: Partial<VoiceSessionUiState>): void {
    this.state = { ...this.state, ...partial };
    this.onStateChange?.(this.getState());
  }
}
