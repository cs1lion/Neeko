export type ModelCapability =
  | 'text.reason'
  | 'audio.transcribe'
  | 'tts'
  | 'embedding'
  | 'live.voice'
  | 'live.translate'
  | 'live.transcribe'
  | 'decision'
  | 'aqa'
  | 'vision'
  | 'robotics';

export type ModelTransport =
  | 'google-openai-compat'
  | 'google-decisions'
  | 'google-tts'
  | 'google-embedding'
  | 'google-live'
  | 'google-aqa'
  | 'openai-compat';

export type CredentialProvider = 'google' | 'openai-compatible';

export interface PoolCredentialConfig {
  readonly id: string;
  readonly provider: CredentialProvider;
  /** Name of the environment variable holding the API key (never the key value itself). */
  readonly apiKeyEnv: string;
  readonly baseUrl?: string;
}

export interface PoolProfileEntry {
  readonly model: string;
  readonly transport: ModelTransport;
  readonly credentials: readonly string[];
  readonly baseUrl?: string;
  readonly supportsTools?: boolean;
  readonly supportsJson?: boolean;
  readonly supportsVision?: boolean;
  /** When false (e.g. embeddings), failover only swaps credentials of the exact same model. */
  readonly crossModelCompatible?: boolean;
  readonly rpm?: number;
  readonly rpd?: number;
  readonly tpm?: number;
  readonly jsonMode?: 'auto' | 'json_object' | 'prompt_only';
  readonly disableThinking?: boolean | 'auto';
}

export interface ModelPoolConfig {
  readonly credentials: Readonly<Record<string, PoolCredentialConfig>>;
  readonly profiles: Readonly<Partial<Record<ModelCapability, readonly PoolProfileEntry[]>>>;
}

export type LaneHealthState = 'ready' | 'cooldown' | 'exhausted' | 'half_open' | 'disabled';

export type ProviderErrorClass =
  | 'daily_exhausted'
  | 'rate_limited'
  | 'credential_invalid'
  | 'model_unavailable'
  | 'transient'
  | 'bad_request';

export interface ClassifiedProviderError {
  readonly errorClass: ProviderErrorClass;
  readonly httpStatus?: number;
  readonly retryAfterMs?: number;
  readonly reason: string;
}

export interface ModelLane {
  readonly laneId: string;
  readonly profile: ModelCapability;
  readonly priority: number;
  readonly model: string;
  readonly transport: ModelTransport;
  readonly credentialId: string;
  readonly provider: CredentialProvider;
  readonly apiKeyEnv: string;
  readonly baseUrl: string;
  readonly supportsTools: boolean;
  readonly supportsJson: boolean;
  readonly supportsVision: boolean;
  readonly crossModelCompatible: boolean;
  readonly jsonMode?: 'auto' | 'json_object' | 'prompt_only';
  readonly disableThinking?: boolean | 'auto';
}

export interface LaneRuntimeRecord {
  readonly laneId: string;
  readonly credentialId: string;
  readonly state: Exclude<LaneHealthState, 'half_open'>;
  readonly untilMs: number | null;
  readonly consecutiveFailures: number;
  readonly lastErrorClass: ProviderErrorClass | null;
  readonly lastErrorAtMs: number | null;
}

export interface LaneUsageRecord {
  readonly laneId: string;
  readonly dateKey: string;
  readonly requests: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly chars: number;
}

export interface LaneUsageDelta {
  readonly requests?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly chars?: number;
}

export type LaneReleaseOutcome =
  | { readonly ok: true; readonly usage?: LaneUsageDelta }
  | {
      readonly ok: false;
      readonly error: ClassifiedProviderError;
      readonly usage?: LaneUsageDelta;
    };

export interface AcquireOptions {
  readonly profile: ModelCapability;
  readonly requireTools?: boolean;
  readonly requireJson?: boolean;
  readonly requireVision?: boolean;
  readonly modelFilter?: string;
  readonly sameModelOnly?: boolean;
  readonly excludeLaneIds?: ReadonlySet<string>;
}

export interface ModelPoolLease {
  readonly lane: ModelLane;
  readonly attemptProbe: boolean;
  release(outcome: LaneReleaseOutcome): void;
}

export interface LaneSnapshot {
  readonly laneId: string;
  readonly profile: ModelCapability;
  readonly priority: number;
  readonly model: string;
  readonly credentialId: string;
  readonly provider: CredentialProvider;
  readonly state: LaneHealthState;
  readonly untilIso: string | null;
  readonly inFlight: number;
  readonly consecutiveFailures: number;
  readonly lastErrorClass: ProviderErrorClass | null;
  readonly requestsToday: number;
  readonly inputTokensToday: number;
  readonly outputTokensToday: number;
  readonly charsToday: number;
}

export interface ModelPoolSnapshot {
  readonly updatedAt: string;
  readonly dateKey: string;
  readonly credentials: readonly {
    readonly id: string;
    readonly provider: CredentialProvider;
    readonly apiKeyEnv: string;
    readonly disabled: boolean;
    readonly laneCount: number;
  }[];
  readonly profiles: Readonly<Record<string, readonly LaneSnapshot[]>>;
}

export interface ModelPoolStore {
  loadStates(): readonly LaneRuntimeRecord[];
  saveState(record: LaneRuntimeRecord): void;
  loadUsage(dateKey: string): readonly LaneUsageRecord[];
  saveUsage(record: LaneUsageRecord): void;
  close?(): void;
}

export interface PoolClock {
  nowMs(): number;
}

export class QuotaExhaustedError extends Error {
  public readonly profile: ModelCapability;
  public readonly checkedLanes: number;
  public readonly nextRecoveryAtMs: number | null;

  constructor(
    profile: ModelCapability,
    checkedLanes: number,
    nextRecoveryAtMs: number | null,
    message?: string,
  ) {
    const recoveryNote = nextRecoveryAtMs
      ? ` (next recovery ~${new Date(nextRecoveryAtMs).toISOString()})`
      : '';
    super(
      message ??
        `All ${checkedLanes} quota-pool lanes for profile "${profile}" are unavailable${recoveryNote}`,
    );
    this.name = 'QuotaExhaustedError';
    this.profile = profile;
    this.checkedLanes = checkedLanes;
    this.nextRecoveryAtMs = nextRecoveryAtMs;
  }
}
