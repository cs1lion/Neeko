import type { Tracer } from '@opentelemetry/api';
import {
  classifyProviderError,
  QuotaExhaustedError,
  type LaneHealthState,
  type ModelCapability,
  type ModelLane,
  type ModelPool,
  type ModelPoolSnapshot,
  type PoolClock,
} from '@neeko/model-pool';
import type {
  LlmModelHealth,
  LlmModelSelectionState,
  LlmModelSummary,
  PersonaExpressionInput,
  PersonaExpressionOutput,
  PersonaExpressionProvider,
  ReasoningModelProvider,
  ReasoningStructuredRequest,
  ReasoningStructuredResponse,
  ReasoningToolRequest,
  ReasoningToolResponse,
  ReasoningUsage,
} from '@neeko/protocol';
import { OpenAICompatibleProvider } from './openai-compatible-provider.js';

export interface PooledReasoningModelProviderOptions {
  readonly pool: ModelPool;
  readonly env: Record<string, string | undefined>;
  readonly profile?: ModelCapability;
  readonly timeoutMs?: number;
  /** Overall wall-clock deadline across retries/failovers (default 45_000ms; 0 disables). */
  readonly totalDeadlineMs?: number;
  readonly maxAttempts?: number;
  readonly fetchFn?: typeof fetch;
  readonly onUsage?: (usage: ReasoningUsage, meta?: { readonly model?: string }) => void;
  readonly onStructuredUsage?: (
    usage: ReasoningUsage,
    meta?: { readonly model?: string },
  ) => void;
  readonly tracer?: Tracer;
  readonly clock?: PoolClock;
  /** Initial persisted preferred model (`null` / omitted = automatic selection). */
  readonly initialPreferredModel?: string | null;
  /** Called whenever the owner updates the preferred model so callers can persist it. */
  readonly onPreferredModelChange?: (model: string | null) => void;
}

const HEALTH_RANK: Readonly<Record<LaneHealthState, number>> = {
  ready: 0,
  half_open: 1,
  cooldown: 2,
  exhausted: 3,
  disabled: 4,
};

function toPublicModelHealth(state: LaneHealthState): LlmModelHealth {
  if (state === 'ready' || state === 'half_open') return 'healthy';
  return state;
}

/**
 * Aggregates lane-level quota state into a secret-free model selection view.
 * Multiple credentials for the same logical model collapse into a single row so
 * multi-key topology, credential IDs, and API key env names never leave Brain.
 */
export function aggregateLlmModelSelection(
  snapshot: ModelPoolSnapshot | null,
  profile: ModelCapability,
  selectedModel: string | null,
): LlmModelSelectionState {
  if (!snapshot) {
    return {
      poolEnabled: false,
      selectedModel: null,
      activeModel: null,
      fallbackActive: false,
      models: [],
    };
  }

  const lanes = snapshot.profiles[profile] ?? [];
  const grouped = new Map<
    string,
    {
      provider: string;
      bestState: LaneHealthState;
      priority: number;
    }
  >();

  for (const lane of lanes) {
    const existing = grouped.get(lane.model);
    if (!existing) {
      grouped.set(lane.model, {
        provider: lane.provider,
        bestState: lane.state,
        priority: lane.priority,
      });
      continue;
    }
    if (HEALTH_RANK[lane.state] < HEALTH_RANK[existing.bestState]) {
      existing.bestState = lane.state;
    }
    if (lane.priority < existing.priority) {
      existing.priority = lane.priority;
    }
  }

  const models: LlmModelSummary[] = [...grouped.entries()]
    .map(([id, info]) => {
      const status = toPublicModelHealth(info.bestState);
      return {
        id,
        provider: info.provider,
        status,
        available: status === 'healthy',
        priority: info.priority,
      };
    })
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const preferredEntry = selectedModel
    ? models.find((item) => item.id === selectedModel)
    : undefined;
  const firstHealthy = models.find((item) => item.available) ?? null;
  const activeModel = preferredEntry?.available
    ? preferredEntry.id
    : (firstHealthy?.id ?? null);
  const fallbackActive =
    selectedModel !== null && activeModel !== selectedModel;

  return {
    poolEnabled: true,
    selectedModel,
    activeModel,
    fallbackActive,
    models,
  };
}

const defaultClock: PoolClock = {
  nowMs: () => Date.now(),
};

function redactSecret(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join('[REDACTED]');
}

/**
 * Multi-credential, multi-model failover wrapper over `ModelPool`.
 *
 * - Keeps one `OpenAICompatibleProvider` instance per lane so `supportsJsonObject`
 *   state never leaks across models.
 * - Never fails over on `400` / schema / `SAFETY` errors (`bad_request`).
 * - Retries transient errors once on the same lane before switching lanes.
 * - Never logs or leaks API key values in thrown errors.
 */
export class PooledReasoningModelProvider
  implements ReasoningModelProvider, PersonaExpressionProvider
{
  public readonly providerId = 'model-pool';
  public readonly pool: ModelPool;

  private readonly env: Record<string, string | undefined>;
  private readonly profile: ModelCapability;
  private readonly timeoutMs: number;
  private readonly totalDeadlineMs: number;
  private readonly maxAttempts: number;
  private readonly fetchFn?: typeof fetch;
  private readonly onUsage?: (usage: ReasoningUsage, meta?: { readonly model?: string }) => void;
  private readonly onStructuredUsage?: (
    usage: ReasoningUsage,
    meta?: { readonly model?: string },
  ) => void;
  private readonly tracer?: Tracer;
  private readonly clock: PoolClock;
  private readonly onPreferredModelChange?: (model: string | null) => void;
  private preferredModel: string | null;
  private readonly laneClients = new Map<string, OpenAICompatibleProvider>();

  constructor(options: PooledReasoningModelProviderOptions) {
    this.pool = options.pool;
    this.env = options.env;
    this.profile = options.profile ?? 'text.reason';
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.totalDeadlineMs =
      options.totalDeadlineMs !== undefined && Number.isFinite(options.totalDeadlineMs)
        ? options.totalDeadlineMs <= 0
          ? 0
          : Math.max(100, Math.floor(options.totalDeadlineMs))
        : 45_000;
    this.maxAttempts = options.maxAttempts ?? 6;
    this.fetchFn = options.fetchFn;
    this.onUsage = options.onUsage;
    this.onStructuredUsage = options.onStructuredUsage;
    this.tracer = options.tracer;
    this.clock = options.clock ?? defaultClock;
    this.onPreferredModelChange = options.onPreferredModelChange;
    const candidate = options.initialPreferredModel?.trim() || null;
    this.preferredModel =
      candidate && this.hasModel(candidate) ? candidate : null;
  }

  private hasModel(modelId: string): boolean {
    return this.pool.getLanes(this.profile).some((lane) => lane.model === modelId);
  }

  public getPreferredModel(): string | null {
    return this.preferredModel;
  }

  public getModelSelectionState(): LlmModelSelectionState {
    return aggregateLlmModelSelection(
      this.pool.getSnapshot(),
      this.profile,
      this.preferredModel,
    );
  }

  public setPreferredModel(model: string | null): LlmModelSelectionState {
    if (model !== null) {
      const trimmed = model.trim();
      if (!trimmed || !this.hasModel(trimmed)) {
        throw new Error(`Unknown model id "${model}" for profile "${this.profile}"`);
      }
      this.preferredModel = trimmed;
    } else {
      this.preferredModel = null;
    }
    this.onPreferredModelChange?.(this.preferredModel);
    return this.getModelSelectionState();
  }

  private getApiKey(lane: ModelLane): string {
    return this.env[lane.apiKeyEnv]?.trim() ?? '';
  }

  private getOrCreateClient(lane: ModelLane, apiKey: string): OpenAICompatibleProvider {
    const existing = this.laneClients.get(lane.laneId);
    if (existing) return existing;
    const client = new OpenAICompatibleProvider({
      baseUrl: lane.baseUrl,
      apiKey,
      model: lane.model,
      jsonMode: lane.jsonMode ?? 'auto',
      disableThinking: lane.disableThinking,
      timeoutMs: this.timeoutMs,
      fetchFn: this.fetchFn,
      onUsage: this.onUsage,
      onStructuredUsage: this.onStructuredUsage,
      tracer: this.tracer,
    });
    this.laneClients.set(lane.laneId, client);
    return client;
  }

  private async runWithPool<T>(
    requirements: {
      readonly requireTools?: boolean;
      readonly requireJson?: boolean;
      readonly requireVision?: boolean;
      readonly signal?: AbortSignal;
    },
    invoke: (
      client: OpenAICompatibleProvider,
      lane: ModelLane,
      attemptSignal?: AbortSignal,
    ) => Promise<{
      readonly result: T;
      readonly usage?: ReasoningUsage;
    }>,
  ): Promise<T> {
    const excludeLaneIds = new Set<string>();
    const retriedTransient = new Set<string>();
    const callerSignal = requirements.signal;
    const deadlineAtMs =
      this.totalDeadlineMs > 0 ? this.clock.nowMs() + this.totalDeadlineMs : null;
    let lastError: Error | null = null;
    let useFallbackPool = this.preferredModel === null;

    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      if (callerSignal?.aborted) {
        throw callerSignal.reason instanceof Error
          ? callerSignal.reason
          : new DOMException('Aborted', 'AbortError');
      }
      let remainingMs: number | null = null;
      if (deadlineAtMs !== null) {
        remainingMs = deadlineAtMs - this.clock.nowMs();
        if (remainingMs <= 0) {
          lastError = lastError ?? new Error('Model pool request deadline exceeded');
          break;
        }
      }

      let lease;
      try {
        lease = this.pool.acquire({
          profile: this.profile,
          requireTools: requirements.requireTools,
          requireJson: requirements.requireJson,
          requireVision: requirements.requireVision,
          ...(useFallbackPool || !this.preferredModel
            ? {}
            : { modelFilter: this.preferredModel }),
          excludeLaneIds,
        });
      } catch (err) {
        if (err instanceof QuotaExhaustedError && !useFallbackPool && this.preferredModel) {
          // Preferred model is cooled down, exhausted, or incompatible with this
          // call's requirements — transparently fall back to the healthy pool.
          useFallbackPool = true;
          attempt -= 1;
          continue;
        }
        if (err instanceof QuotaExhaustedError && lastError) {
          throw lastError;
        }
        throw err;
      }

      const apiKey = this.getApiKey(lease.lane);
      if (!apiKey) {
        lease.release({
          ok: false,
          error: {
            errorClass: 'credential_invalid',
            reason: `missing_env_${lease.lane.apiKeyEnv}`,
          },
        });
        excludeLaneIds.add(lease.lane.laneId);
        continue;
      }

      const client = this.getOrCreateClient(lease.lane, apiKey);
      const attemptTimeoutMs =
        remainingMs !== null ? Math.max(1, Math.min(this.timeoutMs, remainingMs)) : this.timeoutMs;
      const attemptController = new AbortController();
      const attemptTimer = setTimeout(() => {
        attemptController.abort(new DOMException('Model attempt timed out', 'TimeoutError'));
      }, attemptTimeoutMs);
      attemptTimer.unref?.();
      const onCallerAbort = (): void => {
        attemptController.abort(
          callerSignal?.reason ?? new DOMException('Aborted', 'AbortError'),
        );
      };
      if (callerSignal) {
        if (callerSignal.aborted) {
          onCallerAbort();
        } else {
          callerSignal.addEventListener('abort', onCallerAbort, { once: true });
        }
      }
      try {
        const { result, usage } = await invoke(client, lease.lane, attemptController.signal);
        lease.release({
          ok: true,
          usage: {
            requests: 1,
            inputTokens: usage?.inputTokens ?? 0,
            outputTokens: usage?.outputTokens ?? 0,
          },
        });
        return result;
      } catch (rawErr) {
        if (callerSignal?.aborted) {
          // Caller cancelled — do not penalize a healthy lane or retry another one.
          lease.release({
            ok: false,
            error: { errorClass: 'bad_request', reason: 'caller_aborted' },
          });
          throw callerSignal.reason instanceof Error
            ? callerSignal.reason
            : new DOMException('Aborted', 'AbortError');
        }
        const classified = classifyProviderError(rawErr, this.clock.nowMs());
        const rawMsg = rawErr instanceof Error ? rawErr.message : String(rawErr);
        const safeErr = new Error(
          `[model-pool:${lease.lane.model}:${lease.lane.credentialId}] ${redactSecret(rawMsg, apiKey)}`,
        );
        lease.release({ ok: false, error: classified });

        if (classified.errorClass === 'bad_request') {
          throw safeErr;
        }

        lastError = safeErr;
        if (deadlineAtMs !== null && this.clock.nowMs() >= deadlineAtMs) {
          break;
        }
        if (classified.errorClass === 'transient' && !retriedTransient.has(lease.lane.laneId)) {
          retriedTransient.add(lease.lane.laneId);
          continue;
        }
        excludeLaneIds.add(lease.lane.laneId);
      } finally {
        clearTimeout(attemptTimer);
        callerSignal?.removeEventListener('abort', onCallerAbort);
      }
    }

    throw lastError ?? new QuotaExhaustedError(this.profile, excludeLaneIds.size, null);
  }

  public async generateStructured<TOutput>(
    request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    return this.runWithPool(
      { requireJson: true, ...(request.signal ? { signal: request.signal } : {}) },
      async (client, _lane, attemptSignal) => {
        const res = await client.generateStructured({
          ...request,
          ...(attemptSignal ? { signal: attemptSignal } : {}),
        });
        return { result: res, usage: res.usage };
      },
    );
  }

  public async generateWithTools(
    request: ReasoningToolRequest,
  ): Promise<ReasoningToolResponse> {
    const requireTools = request.tools.length > 0;
    return this.runWithPool(
      { requireTools, ...(request.signal ? { signal: request.signal } : {}) },
      async (client, _lane, attemptSignal) => {
        const res = await client.generateWithTools({
          ...request,
          ...(attemptSignal ? { signal: attemptSignal } : {}),
        });
        return { result: res, usage: res.usage };
      },
    );
  }

  public async express(
    request: PersonaExpressionInput,
  ): Promise<PersonaExpressionOutput> {
    return this.runWithPool({ requireJson: true }, async (client) => {
      const res = await client.express(request);
      return { result: res };
    });
  }
}
