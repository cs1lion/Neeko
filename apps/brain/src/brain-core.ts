import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import {
  context,
  SpanKind,
  SpanStatusCode,
  type Tracer,
} from '@opentelemetry/api';
import {
  ATTR,
  SPAN_NAMES,
  createSpanLinkFromTraceparent,
  extractContextFromTraceparent,
} from '@neeko/telemetry';
import {
  FileMemoryStore,
  SPECULATIVE_WORKING_SELF_STATE_KEY,
  parseFrontmatterDocument,
  StubReasoningProvider,
  type DreamingEventInput,
  type WorkingSelfBundle,
} from '@neeko/memory';
import { runChunkedDreamingV2, type ChunkedDreamingV2Result } from './dreaming-v2.js';
import {
  BrainHealthStatusSchema,
  createIdleAmbientState,
  createInitialEmotionState,
  decayMood,
  DeskBriefResponseSchema,
  emotionToAvatarHint,
  evaluateEmotionMoment,
  systemClock,
  type AvatarCommand,
  type AgentSessionStatus,
  type BrainDeltaEvent,
  type BrainEnvReady,
  type BrainHealthStatus,
  type Clock,
  type DeferredApproval,
  type DeskBriefResponse,
  type EmotionMomentType,
  type EmotionState,
  type InboxEvent,
  type OutboxMessage,
  type PersonaExpressionProvider,
  type ReasoningModelProvider,
  type RoomAmbientState,
  type RoomWeatherState,
  type SessionSnapshot,
  type ToolFact,
} from '@neeko/protocol';
import type { BrainStore, StoredInboxEvent } from './brain-store.js';
import { LeaseLostError } from './brain-store.js';
import { getLocalDateParts } from './cron.js';
import { expressWithGuardrails, StubPersonaProvider } from './persona.js';
import { compileSpeculativeWorkingSelf } from '@neeko/memory';
import { combineSoulAndRules, loadSoulDocument, type SoulLoadResult } from './soul-loader.js';
import {
  toPublicMemoryModelRoute,
  type MemoryModelRole,
  type MemoryModelRouteInfo,
} from './memory-model-routing.js';

export const DEFAULT_NIGHTLY_DREAMING_TIMER_ID = 'tmr_nightly_dreaming' as const;
export const DEFAULT_DAILY_TOKEN_BUDGET = 2_000_000 as const;

const ACTIVE_AGENT_SESSION_STATUSES: readonly AgentSessionStatus[] = [
  'queued',
  'running',
  'durable_sleep',
  'waiting_approval',
];

export interface AlwaysOnBrainOptions {
  readonly brainStore: BrainStore;
  readonly memoryStore: FileMemoryStore;
  readonly clock?: Clock;
  readonly personaProvider?: PersonaExpressionProvider;
  readonly reasoningProvider?: ReasoningModelProvider;
  /** Optional role-specific provider for online Mind recall (inherits reasoningProvider). */
  readonly memoryMindProvider?: ReasoningModelProvider;
  /** Optional role-specific provider for nightly Dreaming consolidation (inherits reasoningProvider). */
  readonly memoryDreamingProvider?: ReasoningModelProvider;
  /** Secret-free memory model route metadata exposed on `/internal/health`. */
  readonly memoryModelRoutes?: Readonly<Record<MemoryModelRole, MemoryModelRouteInfo>>;
  /** Optional explicit timeout budget (ms) for online Mind LLM escalation. */
  readonly mindTimeoutMs?: number;
  /** Provider model identifier surfaced on `gen_ai.chat` spans. */
  readonly modelId?: string;
  readonly workerId?: string;
  readonly leaseTtlMs?: number;
  readonly coalesceWindowMs?: number;
  readonly maxBatchSize?: number;
  readonly maxAttempts?: number;
  readonly timezone?: string;
  readonly dailyTokenBudget?: number;
  /** Upper bound for a single nightly Dreaming LLM call; keeps background timers from blocking chat. */
  readonly dreamingTimeoutMs?: number;
  readonly soulPath?: string;
  readonly soulLoader?: () => Promise<SoulLoadResult>;
  readonly dataDir?: string;
  readonly envReadyOverrides?: Partial<Pick<BrainEnvReady, 'llmKeyPresent' | 'githubTokenPresent'>>;
  /** Optional OTel tracer; production main wires @neeko/telemetry. */
  readonly tracer?: Tracer;
}

export type BrainDeltaListener = (events: readonly BrainDeltaEvent[]) => void | Promise<void>;

export interface ScheduleFollowUpInput {
  readonly id?: string;
  readonly label: string;
  readonly fireAt: string;
  readonly payload?: Record<string, unknown>;
}

function isBypassEvent(event: InboxEvent): boolean {
  if (event.source === 'approval_decision' || event.source === 'call_response') {
    return true;
  }
  return event.payload.urgent === true;
}

/**
 * Always-On Brain core orchestrator:
 * - Single-active worker lease + fencing checks
 * - 350ms coalescing batch with urgent/approval/call bypass
 * - Per-event poison-pill isolation (3 retries -> dead_letter)
 * - Crash-safe dual-write order (FileMemoryStore first -> SQLite fenced commit second)
 * - Deterministic `tick()` and `flush()` test hooks
 */
export class AlwaysOnBrain {
  protected readonly brainStore: BrainStore;
  protected readonly memoryStore: FileMemoryStore;
  protected readonly clock: Clock;
  protected readonly personaProvider: PersonaExpressionProvider;
  protected readonly reasoningProvider: ReasoningModelProvider;
  protected readonly memoryMindProvider: ReasoningModelProvider;
  protected readonly memoryDreamingProvider: ReasoningModelProvider;
  protected readonly memoryModelRoutes?: Readonly<Record<MemoryModelRole, MemoryModelRouteInfo>>;
  protected readonly mindTimeoutMs?: number;
  protected readonly modelId?: string;
  protected readonly workerId: string;
  protected readonly leaseTtlMs: number;
  protected readonly coalesceWindowMs: number;
  protected readonly maxBatchSize: number;
  protected readonly maxAttempts: number;
  protected readonly timezone: string;
  protected readonly dailyTokenBudget: number;
  private readonly dreamingTimeoutMs: number;
  private readonly soulLoaderFn: () => Promise<SoulLoadResult>;
  protected readonly dataDir?: string;
  protected readonly tracer?: Tracer;
  private readonly envReadyOverrides: Partial<
    Pick<BrainEnvReady, 'llmKeyPresent' | 'githubTokenPresent'>
  >;

  protected soulState: SoulLoadResult = {
    loaded: false,
    content: '',
    path: 'soul/CORE.md',
  };

  protected leaseId: string | null = null;
  protected cachedWeatherState: RoomWeatherState | null = null;
  protected weatherFetchedAtMs: number | null = null;
  private started = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryFlushDueAtMs: number | null = null;
  private leaseGuardTimer: ReturnType<typeof setInterval> | null = null;
  private timersFiredDuringFlush = false;
  private operationChain: Promise<void> = Promise.resolve();
  private readonly deltaListeners = new Set<BrainDeltaListener>();
  private readonly cancelledEventIds = new Set<string>();
  private activeEventAbort: { readonly eventId: string; readonly controller: AbortController } | null =
    null;
  private signalHandlers: Array<{ signal: NodeJS.Signals; handler: () => void }> = [];

  constructor(options: AlwaysOnBrainOptions) {
    this.brainStore = options.brainStore;
    this.memoryStore = options.memoryStore;
    this.clock = options.clock ?? systemClock;
    this.personaProvider = options.personaProvider ?? new StubPersonaProvider();
    this.reasoningProvider = options.reasoningProvider ?? new StubReasoningProvider();
    this.memoryMindProvider = options.memoryMindProvider ?? this.reasoningProvider;
    this.memoryDreamingProvider = options.memoryDreamingProvider ?? this.reasoningProvider;
    this.memoryModelRoutes = options.memoryModelRoutes
      ? {
          mind: toPublicMemoryModelRoute(options.memoryModelRoutes.mind),
          dreaming: toPublicMemoryModelRoute(options.memoryModelRoutes.dreaming),
        }
      : undefined;
    this.mindTimeoutMs =
      options.mindTimeoutMs !== undefined && Number.isFinite(options.mindTimeoutMs)
        ? Math.max(250, Math.floor(options.mindTimeoutMs))
        : undefined;
    this.modelId = options.modelId?.trim() || undefined;
    this.workerId = options.workerId ?? `pid-${process.pid}`;
    this.leaseTtlMs = options.leaseTtlMs ?? 30_000;
    this.coalesceWindowMs = options.coalesceWindowMs ?? 350;
    this.maxBatchSize = options.maxBatchSize ?? 20;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.timezone = options.timezone ?? 'Asia/Shanghai';
    this.dailyTokenBudget = Math.max(1, options.dailyTokenBudget ?? DEFAULT_DAILY_TOKEN_BUDGET);
    this.dreamingTimeoutMs = Math.max(1_000, options.dreamingTimeoutMs ?? 25_000);
    this.soulLoaderFn = options.soulLoader ?? (() => loadSoulDocument(options.soulPath));
    this.dataDir = options.dataDir;
    this.tracer = options.tracer;
    this.envReadyOverrides = options.envReadyOverrides ?? {};
  }

  protected getLocalDateStr(): string {
    const parts = getLocalDateParts(this.clock.now(), this.timezone);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  }

  protected async getCombinedSoulExcerpt(): Promise<string> {
    const userRules = await this.memoryStore.readUserRules();
    return combineSoulAndRules(this.soulState.content, userRules);
  }

  public isDailyBudgetExhausted(): boolean {
    const usage = this.brainStore.getDailyTokenUsage(this.getLocalDateStr());
    return usage.totalTokens >= this.dailyTokenBudget;
  }

  public recordTokenUsage(inputTokens: number, outputTokens: number): void {
    if (inputTokens <= 0 && outputTokens <= 0) return;
    this.brainStore.addDailyTokenUsage(this.getLocalDateStr(), inputTokens, outputTokens);
  }

  protected readCachedWorkingSelfSomaticFields(): {
    readonly somaticPriming?: WorkingSelfBundle['somaticPriming'];
    readonly somaticBias?: WorkingSelfBundle['somaticBias'];
  } {
    const cached = this.brainStore.getSystemState<WorkingSelfBundle>(
      SPECULATIVE_WORKING_SELF_STATE_KEY,
    );
    if (!cached || typeof cached !== 'object') return {};
    return {
      ...(cached.somaticPriming ? { somaticPriming: cached.somaticPriming } : {}),
      ...(cached.somaticBias ? { somaticBias: cached.somaticBias } : {}),
    };
  }

  public async getHealthStatus(): Promise<BrainHealthStatus> {
    let dataDirWritable = false;
    try {
      if (this.dataDir) {
        await fs.access(this.dataDir, fs.constants.W_OK);
        dataDirWritable = true;
      } else {
        await this.memoryStore.listUserNoteIndex();
        dataDirWritable = true;
      }
    } catch {
      dataDirWritable = false;
    }

    const usage = this.brainStore.getDailyTokenUsage(this.getLocalDateStr());
    const envReady: BrainEnvReady = {
      llmKeyPresent:
        this.envReadyOverrides.llmKeyPresent ??
        Boolean(process.env.NEEKO_LLM_API_KEY && process.env.NEEKO_LLM_API_KEY.trim().length > 0),
      githubTokenPresent:
        this.envReadyOverrides.githubTokenPresent ??
        Boolean(process.env.NEEKO_GITHUB_TOKEN && process.env.NEEKO_GITHUB_TOKEN.trim().length > 0),
      soulLoaded: this.soulState.loaded,
    };

    return BrainHealthStatusSchema.parse({
      ok: true,
      service: 'neeko-brain',
      dataDirWritable,
      providerId: this.reasoningProvider.providerId,
      dailyTokenUsage: usage.totalTokens,
      dailyTokenBudget: this.dailyTokenBudget,
      budgetExhausted: usage.totalTokens >= this.dailyTokenBudget,
      envReady,
      ...(this.memoryModelRoutes ? { memoryModelRoutes: this.memoryModelRoutes } : {}),
    });
  }

  public cancelEvent(eventId: string): { cancelledPending: boolean; abortedInFlight: boolean } {
    if (this.cancelledEventIds.size >= 256) {
      const oldest = this.cancelledEventIds.values().next().value;
      if (oldest !== undefined) this.cancelledEventIds.delete(oldest);
    }
    this.cancelledEventIds.add(eventId);
    const cancelledPending = this.brainStore.cancelPendingEvent?.(eventId) ?? false;
    let abortedInFlight = false;
    if (this.activeEventAbort?.eventId === eventId) {
      this.activeEventAbort.controller.abort(new Error(`Inbox event ${eventId} cancelled by caller`));
      abortedInFlight = true;
    }
    return { cancelledPending, abortedInFlight };
  }

  public onDelta(listener: BrainDeltaListener): () => void {
    this.deltaListeners.add(listener);
    return () => {
      this.deltaListeners.delete(listener);
    };
  }

  protected async emitDeltas(events: readonly BrainDeltaEvent[]): Promise<void> {
    if (events.length === 0) return;
    for (const listener of this.deltaListeners) {
      await listener(events);
    }
  }

  /**
   * Public fan-out for out-of-band read-side projection subscribers (ambient
   * workstation focus, HUD session.projected bridge). Serialized through the
   * same delta listeners as inbox-driven events.
   */
  public async publishSystemDeltas(events: readonly BrainDeltaEvent[]): Promise<void> {
    await this.emitDeltas(events);
  }

  public async start(options: { registerSignalHandlers?: boolean } = {}): Promise<void> {
    if (this.started) return;

    this.brainStore.init();
    await this.memoryStore.init();
    this.soulState = await this.soulLoaderFn();

    const leaseId = this.brainStore.acquireLease(this.workerId, this.leaseTtlMs);
    if (!leaseId) {
      throw new Error('Another active Brain worker currently holds the lease');
    }
    this.leaseId = leaseId;
    this.brainStore.reclaimExpiredProcessingEvents();
    this.brainStore.claimActiveRemoteTaskLeases?.(this.leaseTtlMs);

    // Seed default nightly Dreaming schedule if missing
    if (!this.brainStore.getTimer(DEFAULT_NIGHTLY_DREAMING_TIMER_ID)) {
      this.brainStore.upsertTimer({
        id: DEFAULT_NIGHTLY_DREAMING_TIMER_ID,
        kind: 'schedule',
        label: 'Nightly Dreaming Digest',
        status: 'pending',
        cron: '0 4 * * *',
        timezone: 'Asia/Shanghai',
        createdAt: this.clock.nowIso(),
        payload: { kind: 'nightly_dreaming' },
      });
    }

    // Seed idle ambient state if missing
    if (!this.brainStore.getAmbientState()) {
      this.brainStore.setAmbientState(createIdleAmbientState(this.clock.nowIso()));
    }

    await this.onStartupRecovery();

    if (options.registerSignalHandlers) {
      this.attachSignalHandlers();
    }

    this.started = true;
  }

  protected async onStartupRecovery(): Promise<void> {
    // Extended in T4 for executing -> failed crash recovery
  }

  private attachSignalHandlers(): void {
    const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM'];
    for (const signal of signals) {
      const handler = () => {
        void this.stop();
      };
      process.once(signal, handler);
      this.signalHandlers.push({ signal, handler });
    }
  }

  public async stop(): Promise<void> {
    this.stopLeaseGuard();
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.retryFlushTimer !== null) {
      clearTimeout(this.retryFlushTimer);
      this.retryFlushTimer = null;
    }
    this.retryFlushDueAtMs = null;

    for (const { signal, handler } of this.signalHandlers) {
      process.removeListener(signal, handler);
    }
    this.signalHandlers = [];

    await this.operationChain;

    if (this.leaseId) {
      this.brainStore.releaseLease(this.leaseId);
      this.leaseId = null;
    }

    this.brainStore.close();
    await this.memoryStore.close();
    this.started = false;
  }

  protected runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.operationChain.then(fn);
    this.operationChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    timeoutMessage: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private scheduleRetryFlush(delayMs: number): void {
    const clampedDelay = Math.max(10, Math.floor(delayMs));
    const dueAt = this.clock.nowMs() + clampedDelay;
    if (
      this.retryFlushTimer !== null &&
      this.retryFlushDueAtMs !== null &&
      this.retryFlushDueAtMs <= dueAt
    ) {
      return;
    }
    if (this.retryFlushTimer !== null) {
      clearTimeout(this.retryFlushTimer);
    }
    this.retryFlushDueAtMs = dueAt;
    this.retryFlushTimer = setTimeout(() => {
      this.retryFlushTimer = null;
      this.retryFlushDueAtMs = null;
      void this.flush().catch(() => {});
    }, clampedDelay);
    this.retryFlushTimer.unref?.();
  }

  public async enqueueEvent(
    rawEvent: InboxEvent,
    options: { scheduleFlush?: boolean } = {},
  ): Promise<{ inserted: boolean }> {
    const normalized = this.normalizeInboundEvent(rawEvent);
    const res = this.brainStore.enqueueEvent(normalized);
    if (res.inserted && options.scheduleFlush) {
      if (isBypassEvent(normalized)) {
        if (this.flushTimer !== null) {
          clearTimeout(this.flushTimer);
          this.flushTimer = null;
        }
        void this.flush().catch(() => {});
      } else if (this.flushTimer === null) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = null;
          void this.flush().catch(() => {});
        }, this.coalesceWindowMs);
        this.flushTimer.unref?.();
      }
    }
    return res;
  }

  protected normalizeInboundEvent(event: InboxEvent): InboxEvent {
    return event;
  }

  public scheduleFollowUp(input: ScheduleFollowUpInput): string {
    const id = input.id ?? `tmr_${crypto.randomUUID()}`;
    this.brainStore.upsertTimer({
      id,
      kind: 'follow_up',
      label: input.label,
      status: 'pending',
      fireAt: input.fireAt,
      createdAt: this.clock.nowIso(),
      payload: input.payload ?? {},
    });
    return id;
  }

  /**
   * Deterministic step entrypoint for timer scanning and timeout sweeps (zero real timers).
   */
  public async tick(): Promise<void> {
    await this.runSerialized(async () => {
      if (!this.leaseId) return;
      if (!this.renewLeaseAndRemoteTasks(this.leaseId)) {
        return;
      }
      this.brainStore.fireDueTimers();
      await this.onTickSweep();
    });
  }

  protected markTimersFiredDuringFlush(): void {
    this.timersFiredDuringFlush = true;
  }

  protected async onTickSweep(): Promise<void> {
    // Extended in T4 for approval expiry and persistent call_invite timeout
  }

  protected async onDreamingCompleted(_result: ChunkedDreamingV2Result): Promise<void> {
    // Hook for downstream speculative working self recompilation (#75)
  }

  /**
   * Deterministic step entrypoint to claim and process pending inbox events serially.
   */
  public async flush(): Promise<number> {
    return this.runSerialized(async () => {
      if (!this.leaseId) return 0;
      if (!this.renewLeaseAndRemoteTasks(this.leaseId)) {
        return 0;
      }
      // A slow LLM/tool call can easily outlive the lease TTL. The tick interval is
      // serialized behind this flush, so it cannot renew the lease; without an
      // independent heartbeat the commit below fails with LeaseLostError and the
      // event stays `processing` forever (its outbox never reaches the Gateway).
      this.startLeaseGuard();
      let processedCount = 0;
      try {
        for (let pass = 0; pass < 2; pass += 1) {
          this.timersFiredDuringFlush = false;
          const batch = this.brainStore.claimPendingEvents(this.leaseId, this.maxBatchSize);
          for (const item of batch) {
            if (!this.leaseId) break;
            await this.processSingleEventSafely(item);
            processedCount += 1;
          }
          if (!this.timersFiredDuringFlush) {
            break;
          }
        }
      } finally {
        this.stopLeaseGuard();
      }
      return processedCount;
    });
  }

  protected invalidateLease(expectedLeaseId?: string): void {
    if (expectedLeaseId !== undefined && this.leaseId !== expectedLeaseId) return;
    this.leaseId = null;
    this.stopLeaseGuard();
  }

  protected renewLeaseAndRemoteTasks(leaseId: string): boolean {
    try {
      if (!this.brainStore.renewLease(leaseId, this.leaseTtlMs)) {
        this.invalidateLease(leaseId);
        return false;
      }
      // F3: periodically recover active remote tasks whose task lease was
      // orphaned (releaseLease/crash window) or expired, then renew ours.
      this.brainStore.claimActiveRemoteTaskLeases?.(this.leaseTtlMs);
      this.brainStore.renewRemoteTaskLeases?.(this.leaseTtlMs);
      return true;
    } catch {
      this.invalidateLease(leaseId);
      return false;
    }
  }

  private startLeaseGuard(): void {
    if (this.leaseGuardTimer !== null) return;
    const intervalMs = Math.min(
      Math.max(250, Math.floor(this.leaseTtlMs / 3)),
      2_147_483_647,
    );
    this.leaseGuardTimer = setInterval(() => {
      const leaseId = this.leaseId;
      if (!leaseId) return;
      this.renewLeaseAndRemoteTasks(leaseId);
    }, intervalMs);
    this.leaseGuardTimer.unref?.();
  }

  private stopLeaseGuard(): void {
    if (this.leaseGuardTimer === null) return;
    clearInterval(this.leaseGuardTimer);
    this.leaseGuardTimer = null;
  }

  private async withEventSpan<T>(
    event: StoredInboxEvent,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (!this.tracer) {
      return fn();
    }

    const isMcpCallback = event.source === 'mcp_host';
    const isVoice =
      event.source === 'voice_call_summary' ||
      event.payload.channelId === 'voice' ||
      event.payload.channelId === 'voice_fallback';
    const isClient =
      event.source === 'approval_decision' ||
      event.source === 'call_response' ||
      event.source === 'room_interaction';
    const isSystem = event.source === 'timer' || event.source === 'system';
    const spanName = isMcpCallback
      ? SPAN_NAMES.MCP_CALLBACK
      : isVoice
        ? SPAN_NAMES.VOICE_TURN
        : isClient
          ? SPAN_NAMES.CLIENT_TURN
          : isSystem
            ? SPAN_NAMES.SYSTEM_TURN
            : SPAN_NAMES.IM_TURN;
    const parentContext = isMcpCallback
      ? context.active()
      : event.traceparent
        ? extractContextFromTraceparent(event.traceparent)
        : context.active();
    // Async host callbacks are not causally children of the submitting turn:
    // they arrive minutes later through a fresh HTTP request. Keep a fresh root
    // span and link back to the propagated parent instead of faking a child.
    const callbackLink = isMcpCallback
      ? createSpanLinkFromTraceparent(event.traceparent)
      : undefined;

    return this.tracer.startActiveSpan(
      spanName,
      {
        kind: SpanKind.CONSUMER,
        ...(isMcpCallback ? { root: true } : {}),
        ...(callbackLink ? { links: [callbackLink] } : {}),
        attributes: {
          [ATTR.NEEKO_CHANNEL]: isVoice ? 'voice' : isSystem ? 'system' : 'im',
          'neeko.inbox.source': event.source,
          'neeko.inbox.event_id': event.id,
        },
      },
      parentContext,
      async (span) => {
        try {
          const result = await fn();
          span.setStatus({ code: SpanStatusCode.OK });
          return result;
        } catch (err) {
          span.recordException(err instanceof Error ? err : new Error(String(err)));
          span.setStatus({
            code: SpanStatusCode.ERROR,
            message: err instanceof Error ? err.message : String(err),
          });
          throw err;
        } finally {
          span.end();
        }
      },
    );
  }

  private async processSingleEventSafely(event: StoredInboxEvent): Promise<void> {
    const leaseId = this.leaseId;
    if (!leaseId) return;
    if (this.cancelledEventIds.has(event.id)) {
      try {
        if (this.brainStore.renewLease(leaseId, this.leaseTtlMs)) {
          this.brainStore.completeEvent(event.id, leaseId);
        }
      } catch {
        // Best-effort skip for pre-cancelled event
      }
      return;
    }

    const abortController = new AbortController();
    this.activeEventAbort = { eventId: event.id, controller: abortController };
    let deltas: BrainDeltaEvent[] = [];
    try {
      deltas = await this.withEventSpan(event, () =>
        this.handleEvent(event, abortController.signal),
      );
      if (!this.renewLeaseAndRemoteTasks(leaseId)) {
        throw new LeaseLostError(`Lease expired before committing event ${event.id}`);
      }
      if (abortController.signal.aborted || this.cancelledEventIds.has(event.id)) {
        this.brainStore.completeEvent(event.id, leaseId);
        return;
      }
      // Commit fenced completion AFTER idempotent memory writes succeeded
      this.brainStore.completeEvent(event.id, leaseId);
    } catch (err) {
      if (abortController.signal.aborted || this.cancelledEventIds.has(event.id)) {
        try {
          if (this.brainStore.renewLease(leaseId, this.leaseTtlMs)) {
            this.brainStore.completeEvent(event.id, leaseId);
          }
        } catch {
          // Ignore lease error while finalizing aborted task
        }
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const retryBackoffMs = 1_000;
      try {
        const result = this.brainStore.retryOrDeadLetterEvent(
          event.id,
          leaseId,
          message,
          this.maxAttempts,
          retryBackoffMs,
        );
        console.warn(
          `[brain] event ${event.id} (${event.source}) failed: ${message} ` +
            `(attempts=${result.attempts}, deadLettered=${result.deadLettered})`,
        );
        if (result.deadLettered) {
          const alert: OutboxMessage = {
            id: `out_dlq_${crypto.randomUUID()}`,
            channel: 'silent_log',
            priority: 'high',
            content: `Dead-lettered inbox event ${event.id} (${event.source}): ${message}`,
            createdAt: this.clock.nowIso(),
          };
          this.brainStore.enqueueOutbox(alert, `dlq:${event.id}`, 'dispatched');
        } else {
          this.scheduleRetryFlush(retryBackoffMs);
        }
        return;
      } catch (retryErr) {
        // Fencing failed while retrying (typically the lease expired during a slow
        // LLM call). Put the event back to pending so it is retried instead of being
        // stuck in `processing` with its outbox silently never pushed.
        const requeued = this.brainStore.requeueEventAfterLeaseLoss(
          event.id,
          leaseId,
          message,
        );
        const retryMessage = retryErr instanceof Error ? retryErr.message : String(retryErr);
        console.warn(
          `[brain] event ${event.id} (${event.source}) lease fencing failed: ${message} ` +
            `(retry error: ${retryMessage}; requeued=${requeued})`,
        );
        this.leaseId = null;
        return;
      }
    } finally {
      if (this.activeEventAbort?.eventId === event.id) {
        this.activeEventAbort = null;
      }
    }

    if (abortController.signal.aborted || this.cancelledEventIds.has(event.id)) {
      return;
    }

    try {
      await this.emitDeltas(deltas);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(
        `[brain] delta push failed after event ${event.id}: ${message} ` +
          `(kinds=${deltas.map((d) => d.kind).join(',') || 'none'})`,
      );
    }
  }

  protected async handleEvent(
    event: StoredInboxEvent,
    _signal?: AbortSignal,
  ): Promise<BrainDeltaEvent[]> {
    if (event.payload.__forceThrow === true) {
      throw new Error('Simulated poison-pill failure');
    }

    const deltas: BrainDeltaEvent[] = [];
    const nowIso = this.clock.nowIso();
    const moodFile = await this.memoryStore.loadLiveMoodState(this.clock);
    let nextMood = moodFile.state;

    const kind = typeof event.payload.kind === 'string' ? event.payload.kind : '';
    const facts: ToolFact[] = [];

    if (kind === 'late_night_commit') {
      const localHour =
        typeof event.payload.localHour === 'number' ? event.payload.localHour : 2;
      const codingDurationMinutes =
        typeof event.payload.codingDurationMinutes === 'number'
          ? event.payload.codingDurationMinutes
          : 90;

      nextMood = evaluateEmotionMoment(nextMood, {
        kind: 'late_night_coding',
        localHour,
        codingDurationMinutes,
        nowIso,
      });

      facts.push({
        factId: `fact_${event.id}`,
        source: event.source,
        category: 'late_night_commit',
        summary: `检测到凌晨 ${localHour}:00 提交代码（连续编程 ${codingDurationMinutes} 分钟）`,
        severity: 'warning',
        details: { localHour, codingDurationMinutes },
        untrusted: event.trustLevel === 'untrusted',
        injectionSuspected: false,
        timestamp: nowIso,
      });
    } else if (kind === 'nightly_dreaming') {
      const completedEvents = this.brainStore.listCompletedNonDreamingEvents(200);
      const legacyEvents: DreamingEventInput[] = completedEvents
        .filter((ce) => ce.tainted !== true)
        .map((ce) => ({
          id: ce.id,
          source: ce.source,
          summary:
            typeof ce.payload.summary === 'string'
              ? ce.payload.summary
              : typeof ce.payload.subject === 'string'
                ? ce.payload.subject
                : typeof ce.payload.text === 'string'
                  ? ce.payload.text
                  : typeof ce.payload.summaryText === 'string'
                    ? ce.payload.summaryText
                    : typeof ce.payload.scenario === 'string'
                      ? ce.payload.scenario
                      : typeof ce.payload.kind === 'string'
                        ? ce.payload.kind
                        : `来自 ${ce.source} 的事件`,
          timestamp: ce.timestamp,
          tags: [ce.source],
          tainted: ce.tainted === true,
          origin:
            ce.trustLevel === 'untrusted'
              ? ('external_untrusted' as const)
              : ('owner_trusted' as const),
        }));
      let dreamResult: ChunkedDreamingV2Result | null = null;
      const dreamingAbort = new AbortController();
      const dreamingTimer = setTimeout(() => {
        dreamingAbort.abort(
          new Error(`nightly_dreaming timed out after ${this.dreamingTimeoutMs}ms`),
        );
      }, this.dreamingTimeoutMs);
      dreamingTimer.unref?.();
      try {
        const dreamingReasoningProvider = this.isDailyBudgetExhausted()
          ? new StubReasoningProvider()
          : this.memoryDreamingProvider;
        dreamResult = await this.withTimeout(
          runChunkedDreamingV2({
            brainStore: this.brainStore,
            memoryStore: this.memoryStore,
            reasoningProvider: dreamingReasoningProvider,
            clock: this.clock,
            diaryDate: this.getLocalDateStr(),
            soulExcerpt: this.soulState.content,
            dailyTokenBudget: this.dailyTokenBudget,
            batchTimeoutMs: this.dreamingTimeoutMs,
            signal: dreamingAbort.signal,
            legacyCompletedEvents: legacyEvents,
            // #77: light up the Nightly Dreaming dark zone when a tracer is wired.
            ...(this.tracer ? { tracer: this.tracer } : {}),
          }),
          this.dreamingTimeoutMs,
          `nightly_dreaming timed out after ${this.dreamingTimeoutMs}ms`,
        );
      } catch (err) {
        if (!dreamingAbort.signal.aborted) {
          dreamingAbort.abort(err instanceof Error ? err : new Error(String(err)));
        }
        const message = err instanceof Error ? err.message : String(err);
        console.warn(
          `[brain] nightly_dreaming failed: ${message} (single attempt; will not retry or block user_im)`,
        );
        facts.push({
          factId: `fact_${event.id}`,
          source: event.source,
          category: 'dreaming_failed',
          summary: `夜间 Dreaming 未完成：${message}`,
          severity: 'warning',
          details: { timeoutMs: this.dreamingTimeoutMs },
          untrusted: false,
          injectionSuspected: false,
          timestamp: nowIso,
        });
        const ambient: RoomAmbientState = {
          monitorMode: 'dreaming',
          accentHex: '#f59e0b',
          pulse: 'breathe',
          label: '夜间 Dreaming 未完成（已跳过，不阻塞聊天）',
          updatedAt: nowIso,
        };
        this.brainStore.setAmbientState(ambient);
        deltas.push({ kind: 'ambient.updated', ambientState: ambient, timestamp: nowIso });
      } finally {
        clearTimeout(dreamingTimer);
      }

      if (dreamResult) {
        await this.onDreamingCompleted(dreamResult);
        const reloadedMood = await this.memoryStore.loadLiveMoodState(this.clock);
        nextMood = reloadedMood.state;

        facts.push({
          factId: `fact_${event.id}`,
          source: event.source,
          category: 'dreaming_completed',
          summary: dreamResult.skipped
            ? `今日（${dreamResult.diaryDate}）已完成 Dreaming 整理，跳过重复写入。`
            : `已完成 ${dreamResult.diaryDate} 夜间观察日记与长期记忆整理。`,
          severity: 'info',
          details: { ...dreamResult },
          untrusted: false,
          injectionSuspected: false,
          timestamp: nowIso,
        });

        const ambient: RoomAmbientState = {
          monitorMode: 'dreaming',
          accentHex: '#60a5fa',
          pulse: 'breathe',
          label: '夜间 Dreaming 整理完成',
          updatedAt: nowIso,
        };
        this.brainStore.setAmbientState(ambient);
        deltas.push({ kind: 'ambient.updated', ambientState: ambient, timestamp: nowIso });
      }
    } else if (kind === 'follow_up_check') {
      const note = typeof event.payload.note === 'string' ? event.payload.note : '例行跟进提醒';
      facts.push({
        factId: `fact_${event.id}`,
        source: event.source,
        category: 'follow_up',
        summary: note,
        severity: 'info',
        details: event.payload,
        untrusted: false,
        injectionSuspected: false,
        timestamp: nowIso,
      });
    } else {
      facts.push({
        factId: `fact_${event.id}`,
        source: event.source,
        category: kind || event.source,
        summary:
          typeof event.payload.summary === 'string'
            ? event.payload.summary
            : `收到来自 ${event.source} 的事件`,
        severity: 'info',
        details: event.payload,
        untrusted: event.trustLevel === 'untrusted',
        injectionSuspected: false,
        timestamp: nowIso,
      });
    }

    // Step 1 of Dual-Write: idempotent memory file writes first
    if (kind !== 'nightly_dreaming') {
      await this.memoryStore.saveMoodState(nextMood, event.id);
    }

    const soulExcerpt = await this.getCombinedSoulExcerpt();
    const recentMsgs = (await this.memoryStore.listPastMessages())
      .slice(-5)
      .map((m) => m.snippet);

    const personaProviderToUse = this.isDailyBudgetExhausted()
      ? new StubPersonaProvider()
      : this.personaProvider;
    const personaOut = await expressWithGuardrails(personaProviderToUse, {
      facts,
      soulExcerpt,
      emotionState: nextMood,
      recentMessages: recentMsgs,
      nowIso,
    });

    const outMsg = await this.dispatchPersonaOutbox(event, personaOut, facts);
    if (outMsg) {
      await this.memoryStore.recordPastMessage({
        id: outMsg.id,
        channel: outMsg.channel,
        topicKey: facts[0]?.category ?? event.source,
        content: outMsg.content,
      });
      deltas.push({ kind: 'outbox.message', message: outMsg, timestamp: nowIso });
    }

    const avatarCmd = personaOut.avatarCommand ?? emotionToAvatarHint(nextMood, this.clock.nowMs());
    deltas.push({ kind: 'emotion.updated', emotionState: nextMood, timestamp: nowIso });
    deltas.push({ kind: 'avatar.command', avatarCommand: avatarCmd, timestamp: nowIso });
    deltas.push({
      kind: 'memory.updated',
      memorySummary: await this.memoryStore.getMemorySummary(
        this.brainStore.listPendingApprovals().length,
      ),
      ...this.readCachedWorkingSelfSomaticFields(),
      timestamp: nowIso,
    });

    return deltas;
  }

  protected async dispatchPersonaOutbox(
    event: InboxEvent,
    personaOut: Awaited<ReturnType<typeof expressWithGuardrails>>,
    _facts: readonly ToolFact[],
  ): Promise<OutboxMessage | null> {
    const outMsg: OutboxMessage = {
      id: `out_${crypto.randomUUID()}`,
      channel: personaOut.channel,
      priority: personaOut.priority,
      content: personaOut.utterance,
      suggestedMoment: personaOut.suggestedMoment ?? null,
      createdAt: this.clock.nowIso(),
    };
    this.brainStore.enqueueOutbox(outMsg, `${event.source}:${event.idempotencyKey}`, 'dispatched');
    return outMsg;
  }

  public async applyEmotionDebug(action: {
    readonly action: 'trigger_moment' | 'fast_forward_decay' | 'reset';
    readonly momentType?: EmotionMomentType;
  }): Promise<{ emotionState: EmotionState; avatarCommand: AvatarCommand }> {
    return this.runSerialized(async () => {
      const nowIso = this.clock.nowIso();
      const current = (await this.memoryStore.loadLiveMoodState(this.clock)).state;
      let next: EmotionState;

      if (action.action === 'reset') {
        next = createInitialEmotionState(nowIso);
      } else if (action.action === 'fast_forward_decay') {
        next = decayMood(current, 15);
      } else {
        const mType = action.momentType ?? 'milestone_celebration';
        switch (mType) {
          case 'late_night_coding':
            next = evaluateEmotionMoment(current, {
              kind: 'late_night_coding',
              localHour: 2,
              codingDurationMinutes: 95,
              nowIso,
            });
            break;
          case 'long_time_no_see':
            next = evaluateEmotionMoment(current, {
              kind: 'long_time_no_see',
              hoursSinceLastContact: 64,
              nowIso,
            });
            break;
          case 'milestone_celebration':
            next = evaluateEmotionMoment(current, {
              kind: 'milestone_celebration',
              milestoneTitle: '完成阶段里程碑',
              significance: 0.9,
              nowIso,
            });
            break;
          case 'caught_bluffing':
            next = evaluateEmotionMoment(current, {
              kind: 'caught_bluffing',
              severity: 0.85,
              context: '被主人抓包嘴硬',
              nowIso,
            });
            break;
        }
      }

      await this.memoryStore.saveMoodState(next);
      const avatarCommand = emotionToAvatarHint(next, this.clock.nowMs());
      try {
        await this.emitDeltas([
          { kind: 'emotion.updated', emotionState: next, timestamp: nowIso },
          { kind: 'avatar.command', avatarCommand, timestamp: nowIso },
        ]);
      } catch {
        // Ignore listener error after mood persistence
      }
      return { emotionState: next, avatarCommand };
    });
  }

  protected async refreshWeatherStateIfStale(): Promise<RoomWeatherState | null> {
    return this.cachedWeatherState;
  }

  public async getSnapshot(): Promise<SessionSnapshot> {
    await this.refreshWeatherStateIfStale();
    const moodState = (await this.memoryStore.loadLiveMoodState(this.clock)).state;
    const pendingRaw = this.brainStore.listPendingApprovals();
    const pendingApprovals: DeferredApproval[] = pendingRaw.map(
      ({ actionInvocation: _a, taskProgressId: _t, sourceEventId: _s, ...pub }) => pub,
    );

    const ambientState =
      this.brainStore.getAmbientState() ?? createIdleAmbientState(this.clock.nowIso());
    const activeCallInvite = this.brainStore.getActiveCallInvite();
    const recentOutbox = this.brainStore.listRecentOutbox(20);
    const baseSummary = await this.memoryStore.getMemorySummary(pendingApprovals.length);
    const usage = this.brainStore.getDailyTokenUsage(this.getLocalDateStr());
    const activeAgentSessions = this.brainStore.listAgentSessions({
      statuses: ACTIVE_AGENT_SESSION_STATUSES,
      limit: 20,
    });
    const speculative = compileSpeculativeWorkingSelf({
      brainStore: this.brainStore,
      moodState,
      clock: this.clock,
      voiceMemoryTokensUsed: 0,
    });

    return {
      emotionState: moodState,
      avatarCommand: emotionToAvatarHint(moodState, this.clock.nowMs()),
      ambientState,
      weatherState: this.cachedWeatherState,
      pendingApprovals,
      activeCallInvite,
      recentOutbox,
      memorySummary: {
        ...baseSummary,
        dailyTokenUsage: usage.totalTokens,
        dailyTokenBudget: this.dailyTokenBudget,
      },
      activeAgentSessions,
      somaticPriming: speculative.somaticPriming,
      somaticBias: speculative.somaticBias,
    };
  }

  /**
   * Read-only sanitized diary & user_notes digest for the 3D retro monitor sheet.
   * Never exposes internal file paths, tokens, or unredacted raw payloads.
   */
  public async getDeskBrief(): Promise<DeskBriefResponse> {
    const [diaryDates, noteIndex] = await Promise.all([
      this.memoryStore.listDiaries(),
      this.memoryStore.listUserNoteIndex(),
    ]);

    const latestDates = diaryDates.slice(-3).reverse();
    const diaries: DeskBriefResponse['diaries'] = [];
    for (const date of latestDates) {
      const raw = await this.memoryStore.readDiary(date);
      if (!raw) continue;
      const parsed = parseFrontmatterDocument(raw);
      const rawTitle =
        typeof parsed.frontmatter.title === 'string' && parsed.frontmatter.title.trim().length > 0
          ? parsed.frontmatter.title.trim()
          : `Neeko 的夜间观察日记 (${date})`;
      const cleanBody = parsed.body
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('# '))
        .join(' ')
        .replace(/\s+/g, ' ')
        .slice(0, 380);
      diaries.push({
        date,
        title: rawTitle.slice(0, 120),
        excerpt: cleanBody || '今天一切正常。',
      });
    }

    const notes: DeskBriefResponse['notes'] = noteIndex.slice(0, 5).map((n) => ({
      slug: n.slug.slice(0, 64),
      title: n.title.slice(0, 120),
      tags: n.tags.slice(0, 10).map((t) => t.slice(0, 40)),
      summary: n.summary.slice(0, 240),
      updatedAt: n.updatedAt,
    }));

    const pendingApprovalCount = this.brainStore.listPendingApprovals().length;
    const ambientState =
      this.brainStore.getAmbientState() ?? createIdleAmbientState(this.clock.nowIso());

    return DeskBriefResponseSchema.parse({
      diaries,
      notes,
      pendingApprovalCount,
      ambientState,
      weatherState: this.cachedWeatherState,
      generatedAt: this.clock.nowIso(),
    });
  }
}
