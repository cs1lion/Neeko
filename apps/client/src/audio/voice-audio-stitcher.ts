import type { VoiceBodyOutfit } from '@neeko/protocol';
import type { TurnInterruptBus } from './turn-interrupt-bus.js';

export type VoiceFillerCategory =
  | 'curious'
  | 'playful'
  | 'confirm'
  | 'off_duty_chill'
  | 'tsundere'
  | 'late_night_soft'
  | 'eureka';

export interface VoiceFillerManifestEntry {
  readonly id: string;
  readonly category: VoiceFillerCategory;
  readonly text: string;
  readonly durationMs: number;
  readonly mood: string;
  readonly vfx: string | null;
  readonly outfitFilter: VoiceBodyOutfit | null;
  readonly audioUrl: string;
  readonly byteLength: number;
}

export type StitcherTurnPhase =
  | 'idle'
  | 'filler_fetching'
  | 'filler_playing'
  | 'waiting_tts_after_filler'
  | 'tts_playing';

export type FillerPlaybackReason =
  | 'played_cache_hit'
  | 'played_network'
  | 'aborted_by_tts_first_chunk'
  | 'aborted_by_barge_in'
  | 'fetch_failed'
  | 'not_emitted';

export type WarmupState =
  | 'idle'
  | 'warming'
  | 'paused_for_turn'
  | 'complete'
  | 'manifest_missing'
  | 'disabled';

export interface WarmupProgress {
  readonly cached: number;
  readonly total: number;
  readonly state: WarmupState;
  readonly lastFillerId: string | null;
}

export interface SegmentStartDriftSample {
  readonly turnId: number;
  readonly segmentId: number;
  readonly estStartMs: number;
  readonly actualStartMs: number;
  readonly driftMs: number;
  /** Cleaned sentence character count (for offline speech-rate calibration). */
  readonly textChars?: number;
}

export interface SegmentStartTiming {
  readonly estDurationMs: number | null;
  readonly actualDurationMs: number | null;
}

export interface PlaybackClockExtension {
  onPlaybackClockAdvance?(turnId: number, playedMs: number): void;
  onTurnCompleted?(turnId: number): void;
}

export interface VoiceAudioStitcherOptions {
  readonly manifestUrl?: string;
  readonly sampleRateHz?: number;
  readonly breathPauseMs?: number;
  readonly warmupIntervalMs?: number;
  /** Optional hard cap for tests; production warms the full outfit-eligible set. */
  readonly warmupLimit?: number;
  readonly fetchFn?: typeof fetch;
  readonly nowMs?: () => number;
  readonly logger?: (line: string) => void;
  readonly onWarmupProgress?: (progress: WarmupProgress) => void;
  readonly enqueuePcm24: (turnId: number, pcm24Le: Uint8Array) => void;
  readonly clearPlayback: (nextTurnId: number) => void;
  readonly onWaitingTtsChange?: (waiting: boolean) => void;
  /**
   * Shared turn fencing source of truth (Actor-Pipeline #29). When attached, bus
   * interrupt/reset events auto-clean the stitch pipeline and stale-turn checks
   * consult the bus fence instead of only the local `activeTurnId`.
   */
  readonly turnBus?: TurnInterruptBus;
  /**
   * Fires when a timeline-aligned TTS segment's audio actually starts playing on
   * the speaker clock (Actor-Pipeline #31). One shot per (turnId, segmentId).
   */
  readonly onSegmentStart?: (
    turnId: number,
    segmentId: number,
    timing: SegmentStartTiming,
  ) => void;
  /**
   * Telemetry hook reporting `actualStartMs - estStartMs` drift when a segment triggers.
   */
  readonly onSegmentStartDrift?: (sample: SegmentStartDriftSample) => void;
  /** Optional anticipation hook firing `anticipationLeadMs` before a segment starts. */
  readonly onSegmentAnticipation?: (turnId: number, segmentId: number, leadMs: number) => void;
  /** Optional callback firing when the speaker clock reaches the end of a segment's audio. */
  readonly onSegmentEnd?: (turnId: number, segmentId: number) => void;
  /** Anticipation lead time in ms (defaults to 100ms). */
  readonly anticipationLeadMs?: number;
  /**
   * Clean extension interface reserved on the playback clock for future timeline listeners
   * without adding multi-stem audio buses.
   */
  readonly playbackClockExtension?: PlaybackClockExtension;
}

/** One pending segment_boundary cue on the stitcher's speaker timeline (#31). */
interface SegmentBoundary {
  readonly segmentId: number;
  /** Byte offset into the turn's TTS PCM stream where this sentence starts (lower bound). */
  readonly startByte: number;
  /** Gateway text-share estimate, ms after the first TTS chunk of the turn. */
  readonly estStartMs: number;
  /** Optional estimated duration (ms) before authoritative PCM timing arrives. */
  estDurationMs: number | null;
  /** Authoritative TTS-relative start (ms) from `voice.assistant.segment_timing`. */
  actualStartMs: number | null;
  /** Authoritative segment audio duration (ms) from `voice.assistant.segment_timing`. */
  actualDurationMs: number | null;
  /** Cleaned sentence character count forwarded with `voice.assistant.segment_boundary`. */
  textChars: number | null;
  /** Speaker-time trigger (ms since turn playback start); null until resolvable. */
  triggerPlayedMs: number | null;
  anticipationFired: boolean;
  fired: boolean;
  endFired: boolean;
}

export interface HandleFillerInput {
  readonly turnId: number;
  readonly fillerId: string;
  readonly audioUrl: string;
}

export interface HandleFillerResult {
  readonly accepted: boolean;
  readonly cacheHit: boolean;
  readonly reason: FillerPlaybackReason;
}

export interface HandleTtsPcmResult {
  readonly accepted: boolean;
  readonly insertedPauseMs: number;
  readonly buffered?: boolean;
}

/**
 * Allocates 24kHz 16-bit LE PCM zero-silence bytes for `durationMs`.
 */
export function createSilencePcm24(durationMs: number, sampleRateHz = 24_000): Uint8Array {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return new Uint8Array(0);
  }
  const sampleCount = Math.max(0, Math.round((sampleRateHz * durationMs) / 1000));
  return new Uint8Array(sampleCount * 2);
}

/**
 * Browser-side on-demand filler prefetching, idle staggered warmup, and
 * sample-accurate dynamic breath-pause stitching (`remainingPauseMs = max(0, 180 - elapsed)`).
 *
 * Strictly forbids fetching all 20 `.pcm` files concurrently at connection time so
 * first-turn ASR uplink audio never suffers bandwidth contention.
 */
export class VoiceAudioStitcher {
  private readonly manifestUrl: string;
  private readonly sampleRateHz: number;
  private readonly breathPauseMs: number;
  private readonly warmupIntervalMs: number;
  private readonly warmupLimit: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;
  private readonly logger?: (line: string) => void;
  private readonly onWarmupProgress?: (progress: WarmupProgress) => void;
  private readonly enqueuePcm24: (turnId: number, pcm24Le: Uint8Array) => void;
  private readonly clearPlayback: (nextTurnId: number) => void;
  private readonly onWaitingTtsChange?: (waiting: boolean) => void;
  private readonly turnBus?: TurnInterruptBus;
  private unsubTurnBus: (() => void) | null = null;
  private unsubTurnReset: (() => void) | null = null;
  private readonly onSegmentStart?: (
    turnId: number,
    segmentId: number,
    timing: SegmentStartTiming,
  ) => void;
  private readonly onSegmentStartDrift?: (sample: SegmentStartDriftSample) => void;
  private readonly onSegmentAnticipation?: (turnId: number, segmentId: number, leadMs: number) => void;
  private readonly onSegmentEnd?: (turnId: number, segmentId: number) => void;
  private readonly anticipationLeadMs: number;
  private readonly playbackClockExtension?: PlaybackClockExtension;
  private lastSegmentStartDriftMs: number | null = null;
  /**
   * Playback timeline clocks for #31: byte-accurate position of everything queued to
   * the worklet for the live turn (filler + breath silence + TTS), and the speaker-time
   * offset where the first TTS byte sits (skips the filler lead-in).
   */
  private readonly segmentBoundaries: SegmentBoundary[] = [];
  private queuedPcmBytes = 0;
  /** Bytes of real TTS audio queued this turn (excludes filler / breath silence). */
  private ttsQueuedBytes = 0;
  private turnQueuedBytesAtFirstTts: number | null = null;
  private lastObservedPlayedMs = 0;

  private readonly pcmCache = new Map<string, Uint8Array>();
  private readonly inFlightFetches = new Map<string, Promise<Uint8Array | null>>();
  private manifestEntries: VoiceFillerManifestEntry[] = [];
  private manifestPromise: Promise<VoiceFillerManifestEntry[]> | null = null;
  private manifestLoaded = false;

  private warmupTimer: ReturnType<typeof setTimeout> | null = null;
  private warmupOutfit: VoiceBodyOutfit = 'work';
  private isIdleCheck: () => boolean = () => true;
  private warmupStarted = false;
  private warmupAbort: AbortController | null = null;
  private fillerFetchAbort: AbortController | null = null;
  private lastWarmupFillerId: string | null = null;
  private lastEmittedProgressKey = '';

  private activeTurnId = 0;
  private turnPhase: StitcherTurnPhase = 'idle';
  private fillerEndedAtMs: number | null = null;
  private ttsFirstChunkReceived = false;
  private pendingTtsChunks: Uint8Array[] = [];
  private lastInsertedPauseMs: number | null = null;
  private disposed = false;

  constructor(options: VoiceAudioStitcherOptions) {
    this.manifestUrl = options.manifestUrl ?? '/audio/fillers/manifest.json';
    this.sampleRateHz = options.sampleRateHz ?? 24_000;
    this.breathPauseMs = options.breathPauseMs ?? 180;
    this.warmupIntervalMs = options.warmupIntervalMs ?? 400;
    this.warmupLimit = options.warmupLimit ?? Number.POSITIVE_INFINITY;
    this.fetchFn = options.fetchFn ?? ((...args) => globalThis.fetch(...args));
    this.nowMs = options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.logger = options.logger ?? ((line) => console.debug(`[voice-stitcher] ${line}`));
    this.onWarmupProgress = options.onWarmupProgress;
    this.enqueuePcm24 = options.enqueuePcm24;
    this.clearPlayback = options.clearPlayback;
    this.onWaitingTtsChange = options.onWaitingTtsChange;
    this.turnBus = options.turnBus;
    this.onSegmentStart = options.onSegmentStart;
    this.onSegmentStartDrift = options.onSegmentStartDrift;
    this.onSegmentAnticipation = options.onSegmentAnticipation;
    this.onSegmentEnd = options.onSegmentEnd;
    this.anticipationLeadMs = options.anticipationLeadMs ?? 100;
    this.playbackClockExtension = options.playbackClockExtension;
    if (this.turnBus) {
      this.unsubTurnBus = this.turnBus.subscribe((ev) => {
        this.abortFillerFetch();
        this.resetTurnState(ev.minValidTurnId);
        this.clearPlayback(ev.minValidTurnId);
      });
      this.unsubTurnReset = this.turnBus.subscribeReset((ev) => {
        this.resetSessionTurn(ev.activeTurnId);
      });
    }
  }

  /**
   * Fence check against the shared `TurnInterruptBus` when attached, otherwise the
   * stitcher-local `activeTurnId` (legacy standalone usage).
   */
  private isTurnStale(turnId: number): boolean {
    if (this.turnBus) {
      return this.turnBus.isStale(turnId);
    }
    return turnId < this.activeTurnId;
  }

  public getWarmupProgress(): WarmupProgress {
    const total = this.pickWarmupTargets(this.warmupOutfit).length;
    const cached = this.pickWarmupTargets(this.warmupOutfit).filter((t) => this.pcmCache.has(t.id)).length;
    let state: WarmupState;
    if (this.disposed) {
      state = 'disabled';
    } else if (!this.warmupStarted) {
      state = 'idle';
    } else if (total === 0) {
      state = 'manifest_missing';
    } else if (cached >= total) {
      state = 'complete';
    } else if (this.turnPhase !== 'idle' || !this.isIdleCheck()) {
      state = 'paused_for_turn';
    } else {
      state = 'warming';
    }
    return { cached, total, state, lastFillerId: this.lastWarmupFillerId };
  }

  private emitWarmupProgress(force = false): void {
    const progress = this.getWarmupProgress();
    const key = `${progress.cached}/${progress.total}:${progress.state}:${progress.lastFillerId ?? '-'}`;
    if (!force && key === this.lastEmittedProgressKey) return;
    this.lastEmittedProgressKey = key;
    this.onWarmupProgress?.(progress);
  }

  public getActiveTurnId(): number {
    return this.activeTurnId;
  }

  public getTurnPhase(): StitcherTurnPhase {
    return this.turnPhase;
  }

  public getLastInsertedPauseMs(): number | null {
    return this.lastInsertedPauseMs;
  }

  public isWaitingForTtsAfterFiller(): boolean {
    return this.turnPhase === 'waiting_tts_after_filler';
  }

  public isCached(fillerId: string): boolean {
    return this.pcmCache.has(fillerId);
  }

  public getCachedCount(): number {
    return this.pcmCache.size;
  }

  public getManifestEntries(): readonly VoiceFillerManifestEntry[] {
    return this.manifestEntries;
  }

  /**
   * Prefetches ONLY `/audio/fillers/manifest.json` (~5 KB) after `/ws/voice` connects.
   * Never fetches `.pcm` audio binaries eagerly.
   */
  public async prefetchManifest(): Promise<readonly VoiceFillerManifestEntry[]> {
    if (this.manifestLoaded) {
      return this.manifestEntries;
    }
    if (this.manifestPromise) {
      return this.manifestPromise;
    }

    this.manifestPromise = (async () => {
      const startedAt = this.nowMs();
      try {
        const res = await this.fetchFn(this.manifestUrl);
        if (!res.ok) {
          this.manifestLoaded = true;
          this.manifestEntries = [];
          this.logger?.(`manifest missing url=${this.manifestUrl} status=${res.status}`);
          this.emitWarmupProgress();
          return [];
        }
        const raw = (await res.json()) as VoiceFillerManifestEntry[] | { fillers?: VoiceFillerManifestEntry[] };
        const list = Array.isArray(raw) ? raw : Array.isArray(raw?.fillers) ? raw.fillers : [];
        this.manifestEntries = list.filter(
          (item) =>
            typeof item?.id === 'string' &&
            item.id.length > 0 &&
            typeof item?.audioUrl === 'string' &&
            item.audioUrl.length > 0,
        );
        this.manifestLoaded = true;
        this.logger?.(
          `manifest loaded entries=${this.manifestEntries.length} ` +
            `ms=${Math.round(this.nowMs() - startedAt)}`,
        );
        this.emitWarmupProgress();
        return this.manifestEntries;
      } catch (err) {
        this.manifestLoaded = true;
        this.manifestEntries = [];
        this.logger?.(
          `manifest load failed url=${this.manifestUrl} ` +
            `reason=${err instanceof Error ? err.name : 'unknown'}`,
        );
        this.emitWarmupProgress();
        return [];
      } finally {
        this.manifestPromise = null;
      }
    })();

    return this.manifestPromise;
  }

  /**
   * Warms every filler the current `outfit` can hit during idle periods, strictly one at
   * a time (~400ms spacing). Manifest-only prefetch happens on connect; PCM binaries never
   * compete with the first-turn ASR uplink because warmup yields to any live turn.
   */
  public startIdleWarmup(outfit: VoiceBodyOutfit, isIdleFn: () => boolean): void {
    this.warmupOutfit = outfit;
    this.isIdleCheck = isIdleFn;
    this.warmupStarted = true;
    this.logger?.(`warmup start outfit=${outfit} targets=${this.pickWarmupTargets(outfit).length}`);
    this.emitWarmupProgress(true);
    this.scheduleNextWarmupTick();
  }

  public updateWarmupOutfit(outfit: VoiceBodyOutfit): void {
    if (this.warmupOutfit === outfit) return;
    this.warmupOutfit = outfit;
    this.emitWarmupProgress();
    if (this.warmupTimer === null && !this.disposed && this.warmupStarted) {
      this.scheduleNextWarmupTick();
    }
  }

  public stopWarmup(): void {
    this.warmupStarted = false;
    this.clearWarmupTimer();
    this.abortWarmupFetch();
    this.logger?.(`warmup stopped cached=${this.getWarmupProgress().cached}`);
    this.emitWarmupProgress(true);
  }

  private clearWarmupTimer(): void {
    if (this.warmupTimer !== null) {
      clearTimeout(this.warmupTimer);
      this.warmupTimer = null;
    }
  }

  private abortWarmupFetch(): void {
    const controller = this.warmupAbort;
    this.warmupAbort = null;
    controller?.abort();
  }

  /** Active turn won the bandwidth: pause prefetch scheduling and drop any warmup request. */
  private interruptWarmup(): void {
    const hadTimer = this.warmupTimer !== null;
    const hadFetch = this.warmupAbort !== null;
    this.clearWarmupTimer();
    this.abortWarmupFetch();
    if (hadTimer || hadFetch) {
      this.logger?.(
        `warmup paused_for_turn cached=${this.getWarmupProgress().cached}` +
          `${hadFetch ? ' abortedInflight=1' : ''}`,
      );
      this.emitWarmupProgress();
    }
  }

  private pickWarmupTargets(outfit: VoiceBodyOutfit): VoiceFillerManifestEntry[] {
    if (this.manifestEntries.length === 0) return [];
    const eligible = this.manifestEntries.filter(
      (item) => !item.outfitFilter || item.outfitFilter === outfit,
    );
    const specific = eligible.filter((item) => item.outfitFilter === outfit);
    const generic = eligible.filter((item) => !item.outfitFilter);
    const categoryPriority: ReadonlyArray<VoiceFillerManifestEntry['category']> =
      outfit === 'off_duty'
        ? ['off_duty_chill', 'confirm', 'curious', 'playful']
        : ['confirm', 'curious', 'playful'];

    const orderedGeneric: VoiceFillerManifestEntry[] = [];
    for (const category of categoryPriority) {
      for (const item of generic) {
        if (item.category === category) orderedGeneric.push(item);
      }
    }
    for (const item of generic) {
      if (!orderedGeneric.includes(item)) orderedGeneric.push(item);
    }

    const ordered = [...specific, ...orderedGeneric];
    const limit = Number.isFinite(this.warmupLimit)
      ? Math.max(0, Math.floor(this.warmupLimit))
      : ordered.length;
    return ordered.slice(0, limit);
  }

  private hasUncachedWarmupTargets(): boolean {
    return this.pickWarmupTargets(this.warmupOutfit).some((t) => !this.pcmCache.has(t.id));
  }

  private scheduleNextWarmupTick(delayMs = this.warmupIntervalMs): void {
    this.clearWarmupTimer();
    if (this.disposed || !this.warmupStarted) return;

    this.warmupTimer = setTimeout(() => {
      this.warmupTimer = null;
      if (this.disposed || !this.warmupStarted) return;
      void this.runSingleWarmupStep();
    }, delayMs);
  }

  private async runSingleWarmupStep(): Promise<void> {
    if (this.disposed || !this.warmupStarted) return;
    if (!this.manifestLoaded) {
      await this.prefetchManifest();
    }
    if (this.disposed || !this.warmupStarted) return;

    const nextTarget = this.pickWarmupTargets(this.warmupOutfit).find(
      (t) => !this.pcmCache.has(t.id),
    );
    if (!nextTarget) {
      return;
    }

    if (!this.isIdleCheck() || this.turnPhase !== 'idle') {
      // A live turn (ASR uplink or playback) owns the radio; poll again later instead of
      // fetching, and let `completeTurn` resume immediately once idle returns.
      this.scheduleNextWarmupTick();
      return;
    }

    const controller = new AbortController();
    this.warmupAbort = controller;
    try {
      await this.loadFillerPcm(nextTarget.id, nextTarget.audioUrl, controller.signal, 'warmup');
    } finally {
      if (this.warmupAbort === controller) this.warmupAbort = null;
    }

    if (this.disposed || !this.warmupStarted) return;
    this.emitWarmupProgress();
    if (this.hasUncachedWarmupTargets()) {
      this.scheduleNextWarmupTick();
    } else {
      this.logger?.(`warmup complete cached=${this.getWarmupProgress().cached}`);
    }
  }

  private async loadFillerPcm(
    fillerId: string,
    audioUrl: string,
    signal?: AbortSignal,
    source: 'warmup' | 'filler' = 'filler',
  ): Promise<Uint8Array | null> {
    const cached = this.pcmCache.get(fillerId);
    if (cached) {
      return cached;
    }
    const existing = this.inFlightFetches.get(fillerId);
    if (existing) {
      return existing;
    }

    const manifestUrl = this.manifestEntries.find((e) => e.id === fillerId)?.audioUrl;
    const resolvedUrl = audioUrl || manifestUrl || `/audio/fillers/${fillerId}.pcm`;
    const startedAt = this.nowMs();

    const promise = (async () => {
      try {
        const res = await this.fetchFn(resolvedUrl, signal ? { signal } : undefined);
        if (!res.ok) {
          this.logger?.(`${source} fetch status=${res.status} id=${fillerId} url=${resolvedUrl}`);
          return null;
        }
        const buf = await res.arrayBuffer();
        if (signal?.aborted) return null;
        const bytes = new Uint8Array(buf);
        if (bytes.byteLength < 2) return null;
        this.pcmCache.set(fillerId, bytes);
        this.logger?.(
          `${source} fetch ok id=${fillerId} bytes=${bytes.byteLength} ` +
            `ms=${Math.round(this.nowMs() - startedAt)}`,
        );
        if (source === 'warmup') {
          this.lastWarmupFillerId = fillerId;
        }
        return bytes;
      } catch (err) {
        if (!signal?.aborted) {
          this.logger?.(
            `${source} fetch failed id=${fillerId} ` +
              `reason=${err instanceof Error ? err.name : 'unknown'} ` +
              `ms=${Math.round(this.nowMs() - startedAt)}`,
          );
        }
        return null;
      } finally {
        this.inFlightFetches.delete(fillerId);
      }
    })();

    this.inFlightFetches.set(fillerId, promise);
    return promise;
  }

  private flushBufferedTts(turnId: number, pauseMs: number | null): boolean {
    const buffered = this.pendingTtsChunks.splice(0, this.pendingTtsChunks.length);
    if (buffered.length === 0) {
      this.turnPhase = 'idle';
      this.lastInsertedPauseMs = null;
      return false;
    }
    if (pauseMs !== null && pauseMs > 0) {
      const silence = createSilencePcm24(pauseMs, this.sampleRateHz);
      if (silence.byteLength > 0) {
        this.trackQueuedPcm(turnId, silence.byteLength, false);
        this.enqueuePcm24(turnId, silence);
      }
    }
    this.lastInsertedPauseMs = pauseMs ?? 0;
    this.turnPhase = 'tts_playing';
    for (const chunk of buffered) {
      this.trackQueuedPcm(turnId, chunk.byteLength, true);
      this.enqueuePcm24(turnId, chunk);
    }
    return true;
  }

  private resetTurnState(nextTurnId: number): void {
    const wasWaiting = this.turnPhase === 'waiting_tts_after_filler';
    this.activeTurnId = nextTurnId;
    this.turnPhase = 'idle';
    this.fillerEndedAtMs = null;
    this.ttsFirstChunkReceived = false;
    this.pendingTtsChunks.length = 0;
    this.lastInsertedPauseMs = null;
    this.segmentBoundaries.length = 0;
    this.queuedPcmBytes = 0;
    this.ttsQueuedBytes = 0;
    this.turnQueuedBytesAtFirstTts = null;
    this.lastObservedPlayedMs = 0;
    if (wasWaiting) {
      this.onWaitingTtsChange?.(false);
    }
  }

  /**
   * Accounts for bytes queued to the worklet for the live turn and re-resolves pending
   * segment triggers. All TTS/filler/breath-silence enqueues MUST go through here so
   * the byte timeline stays aligned with what the speaker will actually play.
   *
   * @param isTtsAudio false for filler / breath silence, true for real TTS PCM. The
   *                   TTS-stream byte-0 anchor is latched on the first `true` call so
   *                   the breath pause inserted between filler and TTS is not double
   *                   counted as lead-in (which would shift every boundary early).
   */
  private trackQueuedPcm(turnId: number, byteLength: number, isTtsAudio: boolean): void {
    if (byteLength <= 0) return;
    if (isTtsAudio && this.turnQueuedBytesAtFirstTts === null) {
      // First TTS byte of the turn: everything queued before it (filler + breath
      // silence) is lead-in, so TTS-stream byte 0 sits at this absolute speaker offset.
      this.turnQueuedBytesAtFirstTts = this.queuedPcmBytes;
    }
    this.queuedPcmBytes += byteLength;
    this.ttsQueuedBytes += isTtsAudio ? byteLength : 0;
    this.resolveSegmentTriggers(turnId);
  }

  /** Converts an absolute queued-byte offset into speaker time (24kHz mono 16-bit). */
  private bytesToPlayedMs(byteOffset: number): number {
    return (byteOffset / (this.sampleRateHz * 2)) * 1000;
  }

  /**
   * Resolves each boundary to a speaker-time trigger once the first TTS byte has been
   * queued (which anchors the filler lead-in), taking the LATER of the byte lower bound
   * and the text-share estimate so the face never changes before its sentence sounds.
   * Segment 0 hits both anchors exactly; later segments err toward never-early.
   */
  private resolveSegmentTriggers(turnId: number): void {
    const ttsBase = this.turnQueuedBytesAtFirstTts;
    if (ttsBase === null) return;
    const ttsBaseMs = this.bytesToPlayedMs(ttsBase);
    let resolved = false;
    for (const b of this.segmentBoundaries) {
      if (b.fired || b.triggerPlayedMs !== null) continue;
      if (b.actualStartMs !== null) {
        b.triggerPlayedMs = ttsBaseMs + b.actualStartMs;
        resolved = true;
        continue;
      }
      const byteMs = this.bytesToPlayedMs(ttsBase + b.startByte);
      const estMs = ttsBaseMs + b.estStartMs;
      // Only commit once enough audio is queued to bracket the byte bound; otherwise
      // the estimate alone could fire before the sentence's audio even exists.
      if (b.startByte > this.ttsQueuedBytes) continue;
      b.triggerPlayedMs = Math.max(byteMs, estMs);
      resolved = true;
    }
    if (resolved) this.flushDueSegments(turnId);
  }

  public getLastSegmentStartDriftMs(): number | null {
    return this.lastSegmentStartDriftMs;
  }

  private flushDueSegments(turnId: number): void {
    const ttsBaseMs =
      this.turnQueuedBytesAtFirstTts !== null
        ? this.bytesToPlayedMs(this.turnQueuedBytesAtFirstTts)
        : 0;
    for (const b of this.segmentBoundaries) {
      if (b.triggerPlayedMs === null) continue;
      if (
        !b.anticipationFired &&
        !b.fired &&
        this.anticipationLeadMs > 0 &&
        b.triggerPlayedMs >= this.anticipationLeadMs &&
        this.lastObservedPlayedMs >= b.triggerPlayedMs - this.anticipationLeadMs
      ) {
        b.anticipationFired = true;
        this.onSegmentAnticipation?.(turnId, b.segmentId, this.anticipationLeadMs);
      }
      if (!b.fired && this.lastObservedPlayedMs >= b.triggerPlayedMs) {
        b.fired = true;
        const actualStartMs = Math.max(0, Math.round(this.lastObservedPlayedMs - ttsBaseMs));
        const targetRefMs = b.actualStartMs ?? b.estStartMs;
        const driftMs = actualStartMs - targetRefMs;
        this.lastSegmentStartDriftMs = driftMs;
        this.onSegmentStartDrift?.({
          turnId,
          segmentId: b.segmentId,
          estStartMs: targetRefMs,
          actualStartMs,
          driftMs,
          ...(b.textChars !== null ? { textChars: b.textChars } : {}),
        });
        this.onSegmentStart?.(turnId, b.segmentId, {
          estDurationMs: b.estDurationMs,
          actualDurationMs: b.actualDurationMs,
        });
      }
      const durationMs = b.actualDurationMs ?? b.estDurationMs;
      if (
        b.fired &&
        !b.endFired &&
        durationMs !== null &&
        durationMs > 0 &&
        this.lastObservedPlayedMs >= b.triggerPlayedMs + durationMs
      ) {
        b.endFired = true;
        this.onSegmentEnd?.(turnId, b.segmentId);
      }
    }
  }

  /**
   * Registers where sentence `segmentId` starts inside the turn's TTS byte stream
   * (`voice.assistant.segment_boundary`). Idempotent per (turn, segment).
   */
  public registerSegmentBoundary(
    turnId: number,
    segmentId: number,
    startByte: number,
    estStartMs: number,
    estDurationMs?: number,
    textChars?: number,
  ): void {
    if (this.disposed || this.isTurnStale(turnId)) return;
    if (turnId > this.activeTurnId) {
      this.resetTurnState(turnId);
    }
    if (this.segmentBoundaries.some((b) => b.segmentId === segmentId)) return;
    this.segmentBoundaries.push({
      segmentId,
      startByte,
      estStartMs,
      estDurationMs: typeof estDurationMs === 'number' && estDurationMs > 0 ? estDurationMs : null,
      actualStartMs: null,
      actualDurationMs: null,
      textChars:
        typeof textChars === 'number' && Number.isFinite(textChars) && textChars >= 0
          ? Math.floor(textChars)
          : null,
      triggerPlayedMs: null,
      anticipationFired: false,
      fired: false,
      endFired: false,
    });
    this.resolveSegmentTriggers(turnId);
  }

  /**
   * Applies authoritative PCM timing (`voice.assistant.segment_timing`) to an existing
   * or newly registered segment boundary, dynamically refining start/end alignment.
   */
  public updateSegmentTiming(
    turnId: number,
    segmentId: number,
    actualStartMs: number,
    actualDurationMs: number,
  ): void {
    if (this.disposed || this.isTurnStale(turnId)) return;
    if (turnId > this.activeTurnId) {
      this.resetTurnState(turnId);
    }
    const ttsBaseMs =
      this.turnQueuedBytesAtFirstTts !== null
        ? this.bytesToPlayedMs(this.turnQueuedBytesAtFirstTts)
        : null;
    let boundary = this.segmentBoundaries.find((b) => b.segmentId === segmentId);
    if (!boundary) {
      boundary = {
        segmentId,
        startByte: Math.round((actualStartMs / 1000) * this.sampleRateHz * 2),
        estStartMs: actualStartMs,
        estDurationMs: actualDurationMs,
        actualStartMs,
        actualDurationMs,
        textChars: null,
        triggerPlayedMs: ttsBaseMs !== null ? ttsBaseMs + actualStartMs : null,
        anticipationFired: false,
        fired: false,
        endFired: false,
      };
      this.segmentBoundaries.push(boundary);
    } else {
      boundary.actualStartMs = actualStartMs;
      boundary.actualDurationMs = actualDurationMs;
      if (!boundary.fired && ttsBaseMs !== null) {
        boundary.triggerPlayedMs = ttsBaseMs + actualStartMs;
      }
    }
    this.flushDueSegments(turnId);
  }

  /**
   * Feeds the speaker clock (worklet-consumed `playedMs` for the live turn) so due
   * segment triggers fire. Monotonic: never rewinds.
   */
  public advancePlaybackClock(turnId: number, playedMs: number): void {
    if (this.disposed || this.isTurnStale(turnId)) return;
    if (playedMs <= this.lastObservedPlayedMs) return;
    this.lastObservedPlayedMs = playedMs;
    this.playbackClockExtension?.onPlaybackClockAdvance?.(turnId, playedMs);
    this.flushDueSegments(turnId);
  }

  public getPendingSegmentCount(): number {
    return this.segmentBoundaries.reduce((n, b) => (b.fired ? n : n + 1), 0);
  }

  /**
   * Handles incoming `voice.assistant.filler`. Validates `turnId`, fetches PCM on demand
   * (or reads memory cache), and immediately feeds the shared 24kHz playback pipeline.
   */
  public async handleFiller(input: HandleFillerInput): Promise<HandleFillerResult> {
    if (this.disposed) {
      return { accepted: false, cacheHit: false, reason: 'not_emitted' };
    }
    if (this.isTurnStale(input.turnId)) {
      return { accepted: false, cacheHit: false, reason: 'aborted_by_barge_in' };
    }
    if (input.turnId > this.activeTurnId) {
      this.resetTurnState(input.turnId);
    }
    if (this.ttsFirstChunkReceived || this.turnPhase === 'tts_playing') {
      return { accepted: false, cacheHit: false, reason: 'aborted_by_tts_first_chunk' };
    }

    // A live turn started: yield the radio immediately, drop any in-flight warmup fetch.
    this.interruptWarmup();

    const cacheHit = this.pcmCache.has(input.fillerId);
    this.turnPhase = 'filler_fetching';
    this.fillerEndedAtMs = null;
    this.emitWarmupProgress();

    const startedAt = this.nowMs();
    const controller = cacheHit ? null : new AbortController();
    this.fillerFetchAbort = controller;
    let pcmBytes: Uint8Array | null;
    try {
      pcmBytes = await this.loadFillerPcm(input.fillerId, input.audioUrl, controller?.signal);
    } finally {
      if (this.fillerFetchAbort === controller) this.fillerFetchAbort = null;
    }

    if (this.disposed || input.turnId !== this.activeTurnId) {
      return { accepted: false, cacheHit, reason: 'aborted_by_barge_in' };
    }
    if (this.turnPhase !== 'filler_fetching') {
      return { accepted: false, cacheHit, reason: 'aborted_by_tts_first_chunk' };
    }

    // Cache-miss filler arrived AFTER the real-time TTS first packet for this turn:
    // skip the late filler entirely and play正文 audio right away (no stall, no silence).
    if (!cacheHit && this.ttsFirstChunkReceived) {
      this.flushBufferedTts(input.turnId, 0);
      this.logger?.(
        `filler aborted_by_tts_first_chunk id=${input.fillerId} ` +
          `ms=${Math.round(this.nowMs() - startedAt)}`,
      );
      return { accepted: false, cacheHit, reason: 'aborted_by_tts_first_chunk' };
    }

    if (!pcmBytes) {
      // Fallback: flush any buffered TTS chunks immediately without stalling
      this.flushBufferedTts(input.turnId, 0);
      this.logger?.(`filler fetch_failed id=${input.fillerId}`);
      return { accepted: false, cacheHit, reason: 'fetch_failed' };
    }

    this.turnPhase = 'filler_playing';
    this.trackQueuedPcm(input.turnId, pcmBytes.byteLength, false);
    this.enqueuePcm24(input.turnId, pcmBytes);

    if (this.pendingTtsChunks.length > 0) {
      this.flushBufferedTts(input.turnId, this.breathPauseMs);
    }

    const reason: FillerPlaybackReason = cacheHit ? 'played_cache_hit' : 'played_network';
    this.logger?.(
      `filler ${reason} id=${input.fillerId} bytes=${pcmBytes.byteLength} ` +
        `ms=${Math.round(this.nowMs() - startedAt)}`,
    );
    return { accepted: true, cacheHit, reason };
  }

  /**
   * Invoked when the playback AudioWorklet reports `playing: false` (ring buffer drained).
   * If a filler just finished and real-time TTS has NOT arrived yet, records `fillerEndedAt`
   * and enters silent thinking state (strictly forbids playing a second filler).
   */
  public notifyPlaybackDrained(turnId: number): boolean {
    if (this.disposed || turnId !== this.activeTurnId) {
      return false;
    }
    if (this.turnPhase === 'filler_playing' && !this.ttsFirstChunkReceived) {
      this.fillerEndedAtMs = this.nowMs();
      this.turnPhase = 'waiting_tts_after_filler';
      this.onWaitingTtsChange?.(true);
      return true;
    }
    return false;
  }

  /**
   * Handles downlink 24kHz PCM from Fish Audio / MiniMax. Computes dynamic breath gap:
   * `remainingPauseMs = Math.max(0, 180 - elapsedMsSinceFillerEnded)`.
   */
  public handleDownlinkTtsPcm(turnId: number, pcm24Le: Uint8Array): HandleTtsPcmResult {
    if (this.disposed || this.isTurnStale(turnId)) {
      return { accepted: false, insertedPauseMs: 0 };
    }
    if (turnId > this.activeTurnId) {
      this.resetTurnState(turnId);
    }

    this.interruptWarmup();

    if (this.turnPhase === 'filler_fetching') {
      // Real TTS beat the on-demand filler: cancel the network fetch now.
      const fillerAbort = this.fillerFetchAbort;
      this.fillerFetchAbort = null;
      fillerAbort?.abort();
      this.ttsFirstChunkReceived = true;
      this.pendingTtsChunks.push(new Uint8Array(pcm24Le));
      this.emitWarmupProgress();
      return { accepted: true, insertedPauseMs: this.breathPauseMs, buffered: true };
    }

    if (!this.ttsFirstChunkReceived) {
      this.ttsFirstChunkReceived = true;
      let remainingPauseMs = 0;

      if (this.turnPhase === 'filler_playing') {
        remainingPauseMs = this.breathPauseMs;
      } else if (
        this.turnPhase === 'waiting_tts_after_filler' &&
        this.fillerEndedAtMs !== null
      ) {
        const elapsedMsSinceFillerEnded = Math.max(0, this.nowMs() - this.fillerEndedAtMs);
        remainingPauseMs = Math.max(0, this.breathPauseMs - elapsedMsSinceFillerEnded);
      }

      if (this.turnPhase === 'waiting_tts_after_filler') {
        this.onWaitingTtsChange?.(false);
      }

      const roundedPauseMs = Math.round(remainingPauseMs);
      this.turnPhase = 'tts_playing';
      this.lastInsertedPauseMs = roundedPauseMs;

      if (roundedPauseMs > 0) {
        const silence = createSilencePcm24(roundedPauseMs, this.sampleRateHz);
        if (silence.byteLength > 0) {
          this.trackQueuedPcm(turnId, silence.byteLength, false);
          this.enqueuePcm24(turnId, silence);
        }
      }
      this.trackQueuedPcm(turnId, pcm24Le.byteLength, true);
      this.enqueuePcm24(turnId, pcm24Le);
      return { accepted: true, insertedPauseMs: roundedPauseMs };
    }

    this.trackQueuedPcm(turnId, pcm24Le.byteLength, true);
    this.enqueuePcm24(turnId, pcm24Le);
    return { accepted: true, insertedPauseMs: 0 };
  }

  /**
   * Marks the turn finished once audio has finished draining, returning stitcher to idle.
   */
  public completeTurn(turnId: number): void {
    if (turnId !== this.activeTurnId) return;
    const wasWaiting = this.turnPhase === 'waiting_tts_after_filler';
    this.turnPhase = 'idle';
    this.fillerEndedAtMs = null;
    this.pendingTtsChunks.length = 0;
    if (wasWaiting) {
      this.onWaitingTtsChange?.(false);
    }
    this.playbackClockExtension?.onTurnCompleted?.(turnId);
    if (!this.disposed && this.warmupStarted && this.hasUncachedWarmupTargets()) {
      // Turn finished: resume the paused idle prefetch wave.
      this.logger?.('warmup resumed_after_turn');
      this.scheduleNextWarmupTick();
    }
    this.emitWarmupProgress();
  }

  private abortFillerFetch(): void {
    const fillerAbort = this.fillerFetchAbort;
    this.fillerFetchAbort = null;
    fillerAbort?.abort();
  }

  /**
   * Immediately halts current filler & TTS playback, increments active `turnId`,
   * and clears the stitch queue on user barge-in or turn abort.
   */
  public bargeIn(nextTurnId?: number): number {
    this.abortFillerFetch();
    const targetTurnId = Math.max(this.activeTurnId + 1, nextTurnId ?? this.activeTurnId + 1);
    this.resetTurnState(targetTurnId);
    this.clearPlayback(targetTurnId);
    return targetTurnId;
  }

  /**
   * Resets turn fence (e.g. on `voice.ready` for a fresh session).
   */
  public resetSessionTurn(activeTurnId: number): void {
    this.abortFillerFetch();
    this.resetTurnState(activeTurnId);
    this.clearPlayback(activeTurnId);
  }

  public dispose(): void {
    this.disposed = true;
    this.warmupStarted = false;
    this.stopWarmup();
    this.abortWarmupFetch();
    this.abortFillerFetch();
    this.unsubTurnBus?.();
    this.unsubTurnBus = null;
    this.unsubTurnReset?.();
    this.unsubTurnReset = null;
    this.pendingTtsChunks.length = 0;
    this.inFlightFetches.clear();
  }
}
