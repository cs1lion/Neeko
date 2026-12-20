import {
  GOOGLE_GENERATIVE_BASE_URL,
  GOOGLE_OPENAI_COMPAT_BASE_URL,
} from './config.js';
import { nextPacificMidnightMs, pacificDateKey } from './error-classifier.js';
import { InMemoryModelPoolStore } from './pool-store.js';
import {
  QuotaExhaustedError,
  type AcquireOptions,
  type LaneHealthState,
  type LaneReleaseOutcome,
  type LaneRuntimeRecord,
  type LaneSnapshot,
  type LaneUsageDelta,
  type LaneUsageRecord,
  type ModelCapability,
  type ModelLane,
  type ModelPoolConfig,
  type ModelPoolLease,
  type ModelPoolSnapshot,
  type ModelPoolStore,
  type PoolClock,
} from './types.js';

const DEFAULT_TRANSIENT_COOLDOWN_MS = 30_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const TRANSIENT_COOLDOWN_THRESHOLD = 3;

const defaultClock: PoolClock = {
  nowMs: () => Date.now(),
};

export interface ModelPoolOptions {
  readonly config: ModelPoolConfig;
  readonly store?: ModelPoolStore;
  readonly clock?: PoolClock;
}

function makeLaneId(profile: ModelCapability, model: string, credentialId: string): string {
  return `${profile}::${model}::${credentialId}`;
}

function defaultBaseUrlFor(provider: 'google' | 'openai-compatible', transport: ModelLane['transport']): string {
  if (provider === 'google') {
    return transport === 'google-openai-compat'
      ? GOOGLE_OPENAI_COMPAT_BASE_URL
      : GOOGLE_GENERATIVE_BASE_URL;
  }
  return '';
}

/**
 * Provider-agnostic quota & failover pool.
 *
 * - Lane granularity: `credential × model × capability`.
 * - Sticky selection: stays on the highest-priority model with healthy lanes;
 *   rotates evenly across healthy keys of the same model before stepping down
 *   to an older model.
 * - Zero API keys are ever stored in this class or its SQLite ledger.
 */
export class ModelPool {
  private readonly config: ModelPoolConfig;
  private readonly store: ModelPoolStore;
  private readonly clock: PoolClock;

  private readonly lanesByProfile = new Map<ModelCapability, ModelLane[]>();
  private readonly laneById = new Map<string, ModelLane>();
  private readonly stateByLaneId = new Map<string, LaneRuntimeRecord>();
  private readonly disabledCredentials = new Set<string>();
  private readonly inFlightByLaneId = new Map<string, number>();
  private readonly halfOpenProbeLaneIds = new Set<string>();
  private readonly usageByLaneId = new Map<string, LaneUsageRecord>();
  private loadedDateKey: string;

  constructor(options: ModelPoolOptions) {
    this.config = options.config;
    this.store = options.store ?? new InMemoryModelPoolStore();
    this.clock = options.clock ?? defaultClock;

    for (const [profileKey, entries] of Object.entries(this.config.profiles) as Array<
      [ModelCapability, ModelPoolConfig['profiles'][ModelCapability]]
    >) {
      if (!entries) continue;
      const expanded: ModelLane[] = [];
      for (let priority = 0; priority < entries.length; priority += 1) {
        const entry = entries[priority]!;
        for (const credentialId of entry.credentials) {
          const cred = this.config.credentials[credentialId];
          if (!cred) continue;
          const baseUrl = (
            entry.baseUrl ??
            cred.baseUrl ??
            defaultBaseUrlFor(cred.provider, entry.transport)
          ).replace(/\/+$/, '');
          const laneId = makeLaneId(profileKey, entry.model, cred.id);
          const lane: ModelLane = {
            laneId,
            profile: profileKey,
            priority,
            model: entry.model,
            transport: entry.transport,
            credentialId: cred.id,
            provider: cred.provider,
            apiKeyEnv: cred.apiKeyEnv,
            baseUrl,
            supportsTools: entry.supportsTools ?? true,
            supportsJson: entry.supportsJson ?? true,
            supportsVision: entry.supportsVision ?? false,
            crossModelCompatible: entry.crossModelCompatible ?? true,
            ...(entry.jsonMode ? { jsonMode: entry.jsonMode } : {}),
            ...(entry.disableThinking !== undefined
              ? { disableThinking: entry.disableThinking }
              : {}),
          };
          expanded.push(lane);
          this.laneById.set(laneId, lane);
        }
      }
      this.lanesByProfile.set(profileKey, expanded);
    }

    for (const state of this.store.loadStates()) {
      this.stateByLaneId.set(state.laneId, state);
      if (state.state === 'disabled' && state.lastErrorClass === 'credential_invalid') {
        this.disabledCredentials.add(state.credentialId);
      }
    }

    this.loadedDateKey = pacificDateKey(this.clock.nowMs());
    this.reloadUsageForDate(this.loadedDateKey);
  }

  private reloadUsageForDate(dateKey: string): void {
    this.usageByLaneId.clear();
    for (const row of this.store.loadUsage(dateKey)) {
      this.usageByLaneId.set(row.laneId, row);
    }
    this.loadedDateKey = dateKey;
  }

  private ensureCurrentDateUsage(nowMs: number): string {
    const key = pacificDateKey(nowMs);
    if (key !== this.loadedDateKey) {
      this.reloadUsageForDate(key);
    }
    return key;
  }

  private getOrCreateState(lane: ModelLane): LaneRuntimeRecord {
    const existing = this.stateByLaneId.get(lane.laneId);
    if (existing) return existing;
    return {
      laneId: lane.laneId,
      credentialId: lane.credentialId,
      state: 'ready',
      untilMs: null,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastErrorAtMs: null,
    };
  }

  private persistState(record: LaneRuntimeRecord): void {
    this.stateByLaneId.set(record.laneId, record);
    this.store.saveState(record);
  }

  private effectiveHealth(lane: ModelLane, nowMs: number): {
    readonly state: LaneHealthState;
    readonly untilMs: number | null;
  } {
    if (this.disabledCredentials.has(lane.credentialId)) {
      return { state: 'disabled', untilMs: null };
    }
    const rec = this.getOrCreateState(lane);
    if (rec.state === 'disabled') {
      return { state: 'disabled', untilMs: null };
    }
    if (rec.state === 'ready') {
      return { state: 'ready', untilMs: null };
    }
    if (rec.untilMs !== null && nowMs >= rec.untilMs) {
      return { state: 'half_open', untilMs: rec.untilMs };
    }
    return { state: rec.state, untilMs: rec.untilMs };
  }

  private getUsage(laneId: string, dateKey: string): LaneUsageRecord {
    return (
      this.usageByLaneId.get(laneId) ?? {
        laneId,
        dateKey,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        chars: 0,
      }
    );
  }

  private recordUsage(laneId: string, delta: LaneUsageDelta | undefined, nowMs: number): void {
    const dateKey = this.ensureCurrentDateUsage(nowMs);
    const prev = this.getUsage(laneId, dateKey);
    const next: LaneUsageRecord = {
      laneId,
      dateKey,
      requests: prev.requests + (delta?.requests ?? 1),
      inputTokens: prev.inputTokens + (delta?.inputTokens ?? 0),
      outputTokens: prev.outputTokens + (delta?.outputTokens ?? 0),
      chars: prev.chars + (delta?.chars ?? 0),
    };
    this.usageByLaneId.set(laneId, next);
    this.store.saveUsage(next);
  }

  public getLanes(profile: ModelCapability): readonly ModelLane[] {
    return this.lanesByProfile.get(profile) ?? [];
  }

  public hasProfile(profile: ModelCapability): boolean {
    return (this.lanesByProfile.get(profile)?.length ?? 0) > 0;
  }

  public acquire(options: AcquireOptions): ModelPoolLease {
    const nowMs = this.clock.nowMs();
    const dateKey = this.ensureCurrentDateUsage(nowMs);
    const allLanes = this.lanesByProfile.get(options.profile) ?? [];

    let anchorModel: string | null = options.modelFilter ?? null;
    if (!anchorModel && options.sameModelOnly && allLanes.length > 0) {
      anchorModel = allLanes[0]!.model;
    }

    const compatible = allLanes.filter((lane) => {
      if (options.excludeLaneIds?.has(lane.laneId)) return false;
      if (options.requireTools && !lane.supportsTools) return false;
      if (options.requireJson && !lane.supportsJson) return false;
      if (options.requireVision && !lane.supportsVision) return false;
      if (anchorModel !== null && lane.model !== anchorModel) return false;
      return true;
    });

    const eligible: Array<{
      readonly lane: ModelLane;
      readonly isProbe: boolean;
      readonly inFlight: number;
      readonly requestsToday: number;
    }> = [];
    let nextRecoveryAtMs: number | null = null;

    for (const lane of compatible) {
      const health = this.effectiveHealth(lane, nowMs);
      if (health.state === 'disabled') continue;
      if (health.state === 'cooldown' || health.state === 'exhausted') {
        if (health.untilMs !== null && (nextRecoveryAtMs === null || health.untilMs < nextRecoveryAtMs)) {
          nextRecoveryAtMs = health.untilMs;
        }
        continue;
      }
      if (health.state === 'half_open' && this.halfOpenProbeLaneIds.has(lane.laneId)) {
        // Single-flight probe already running on this lane.
        continue;
      }
      const inFlight = this.inFlightByLaneId.get(lane.laneId) ?? 0;
      const requestsToday = this.getUsage(lane.laneId, dateKey).requests;
      eligible.push({
        lane,
        isProbe: health.state === 'half_open',
        inFlight,
        requestsToday,
      });
    }

    if (eligible.length === 0) {
      throw new QuotaExhaustedError(options.profile, compatible.length, nextRecoveryAtMs);
    }

    // Priority order (newest → oldest model first); within the same model, pick
    // least in-flight then least used today so dual keys share quota evenly.
    eligible.sort((a, b) => {
      if (a.lane.priority !== b.lane.priority) return a.lane.priority - b.lane.priority;
      if (a.isProbe !== b.isProbe) return a.isProbe ? 1 : -1;
      if (a.inFlight !== b.inFlight) return a.inFlight - b.inFlight;
      if (a.requestsToday !== b.requestsToday) return a.requestsToday - b.requestsToday;
      return a.lane.credentialId.localeCompare(b.lane.credentialId);
    });

    const chosen = eligible[0]!;
    const lane = chosen.lane;
    this.inFlightByLaneId.set(lane.laneId, (this.inFlightByLaneId.get(lane.laneId) ?? 0) + 1);
    if (chosen.isProbe) {
      this.halfOpenProbeLaneIds.add(lane.laneId);
    }

    let released = false;
    return {
      lane,
      attemptProbe: chosen.isProbe,
      release: (outcome: LaneReleaseOutcome) => {
        if (released) return;
        released = true;

        const releaseMs = this.clock.nowMs();
        const curInFlight = this.inFlightByLaneId.get(lane.laneId) ?? 1;
        if (curInFlight <= 1) this.inFlightByLaneId.delete(lane.laneId);
        else this.inFlightByLaneId.set(lane.laneId, curInFlight - 1);
        if (chosen.isProbe) {
          this.halfOpenProbeLaneIds.delete(lane.laneId);
        }

        if (outcome.ok) {
          this.recordUsage(lane.laneId, outcome.usage, releaseMs);
          this.persistState({
            laneId: lane.laneId,
            credentialId: lane.credentialId,
            state: 'ready',
            untilMs: null,
            consecutiveFailures: 0,
            lastErrorClass: null,
            lastErrorAtMs: null,
          });
          return;
        }

        if (outcome.usage) {
          this.recordUsage(lane.laneId, outcome.usage, releaseMs);
        }

        const err = outcome.error;
        const prev = this.getOrCreateState(lane);
        switch (err.errorClass) {
          case 'daily_exhausted': {
            const untilMs =
              err.retryAfterMs !== undefined && err.retryAfterMs > 0
                ? releaseMs + err.retryAfterMs
                : nextPacificMidnightMs(releaseMs);
            this.persistState({
              laneId: lane.laneId,
              credentialId: lane.credentialId,
              state: 'exhausted',
              untilMs,
              consecutiveFailures: prev.consecutiveFailures + 1,
              lastErrorClass: err.errorClass,
              lastErrorAtMs: releaseMs,
            });
            break;
          }
          case 'rate_limited': {
            const cooldownMs =
              err.retryAfterMs !== undefined && err.retryAfterMs > 0
                ? err.retryAfterMs
                : DEFAULT_RATE_LIMIT_COOLDOWN_MS;
            this.persistState({
              laneId: lane.laneId,
              credentialId: lane.credentialId,
              state: 'cooldown',
              untilMs: releaseMs + cooldownMs,
              consecutiveFailures: prev.consecutiveFailures + 1,
              lastErrorClass: err.errorClass,
              lastErrorAtMs: releaseMs,
            });
            break;
          }
          case 'credential_invalid': {
            this.disabledCredentials.add(lane.credentialId);
            for (const other of this.laneById.values()) {
              if (other.credentialId === lane.credentialId) {
                this.persistState({
                  laneId: other.laneId,
                  credentialId: other.credentialId,
                  state: 'disabled',
                  untilMs: null,
                  consecutiveFailures: prev.consecutiveFailures + 1,
                  lastErrorClass: 'credential_invalid',
                  lastErrorAtMs: releaseMs,
                });
              }
            }
            break;
          }
          case 'model_unavailable': {
            this.persistState({
              laneId: lane.laneId,
              credentialId: lane.credentialId,
              state: 'disabled',
              untilMs: null,
              consecutiveFailures: prev.consecutiveFailures + 1,
              lastErrorClass: err.errorClass,
              lastErrorAtMs: releaseMs,
            });
            break;
          }
          case 'transient': {
            const failures = prev.consecutiveFailures + 1;
            const shouldCooldown = chosen.isProbe || failures >= TRANSIENT_COOLDOWN_THRESHOLD;
            this.persistState({
              laneId: lane.laneId,
              credentialId: lane.credentialId,
              state: shouldCooldown ? 'cooldown' : 'ready',
              untilMs: shouldCooldown ? releaseMs + DEFAULT_TRANSIENT_COOLDOWN_MS : null,
              consecutiveFailures: failures,
              lastErrorClass: err.errorClass,
              lastErrorAtMs: releaseMs,
            });
            break;
          }
          case 'bad_request': {
            // Request bug / safety block: never punish the lane or switch keys.
            break;
          }
        }
      },
    };
  }

  /** Secret-free diagnostic snapshot for `/internal/quota` & health checks. */
  public getSnapshot(): ModelPoolSnapshot {
    const nowMs = this.clock.nowMs();
    const dateKey = this.ensureCurrentDateUsage(nowMs);
    const profiles: Record<string, LaneSnapshot[]> = {};
    const laneCounts = new Map<string, number>();

    for (const [profile, lanes] of this.lanesByProfile.entries()) {
      profiles[profile] = lanes.map((lane) => {
        laneCounts.set(lane.credentialId, (laneCounts.get(lane.credentialId) ?? 0) + 1);
        const health = this.effectiveHealth(lane, nowMs);
        const state = this.getOrCreateState(lane);
        const usage = this.getUsage(lane.laneId, dateKey);
        return {
          laneId: lane.laneId,
          profile: lane.profile,
          priority: lane.priority,
          model: lane.model,
          credentialId: lane.credentialId,
          provider: lane.provider,
          state: health.state,
          untilIso: health.untilMs !== null ? new Date(health.untilMs).toISOString() : null,
          inFlight: this.inFlightByLaneId.get(lane.laneId) ?? 0,
          consecutiveFailures: state.consecutiveFailures,
          lastErrorClass: state.lastErrorClass,
          requestsToday: usage.requests,
          inputTokensToday: usage.inputTokens,
          outputTokensToday: usage.outputTokens,
          charsToday: usage.chars,
        };
      });
    }

    const credentials = Object.values(this.config.credentials).map((cred) => ({
      id: cred.id,
      provider: cred.provider,
      apiKeyEnv: cred.apiKeyEnv,
      disabled: this.disabledCredentials.has(cred.id),
      laneCount: laneCounts.get(cred.id) ?? 0,
    }));

    return {
      updatedAt: new Date(nowMs).toISOString(),
      dateKey,
      credentials,
      profiles,
    };
  }

  public close(): void {
    this.store.close?.();
  }
}
