import type { Tracer } from '@opentelemetry/api';
import {
  classifyProviderError,
  QuotaExhaustedError,
  type ModelCapability,
  type ModelLane,
  type ModelPool,
  type PoolClock,
} from '@neeko/model-pool';
import type {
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
  readonly maxAttempts?: number;
  readonly fetchFn?: typeof fetch;
  readonly onUsage?: (usage: ReasoningUsage, meta?: { readonly model?: string }) => void;
  readonly onStructuredUsage?: (
    usage: ReasoningUsage,
    meta?: { readonly model?: string },
  ) => void;
  readonly tracer?: Tracer;
  readonly clock?: PoolClock;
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
  private readonly maxAttempts: number;
  private readonly fetchFn?: typeof fetch;
  private readonly onUsage?: (usage: ReasoningUsage, meta?: { readonly model?: string }) => void;
  private readonly onStructuredUsage?: (
    usage: ReasoningUsage,
    meta?: { readonly model?: string },
  ) => void;
  private readonly tracer?: Tracer;
  private readonly clock: PoolClock;
  private readonly laneClients = new Map<string, OpenAICompatibleProvider>();

  constructor(options: PooledReasoningModelProviderOptions) {
    this.pool = options.pool;
    this.env = options.env;
    this.profile = options.profile ?? 'text.reason';
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 6;
    this.fetchFn = options.fetchFn;
    this.onUsage = options.onUsage;
    this.onStructuredUsage = options.onStructuredUsage;
    this.tracer = options.tracer;
    this.clock = options.clock ?? defaultClock;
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
    },
    invoke: (client: OpenAICompatibleProvider, lane: ModelLane) => Promise<{
      readonly result: T;
      readonly usage?: ReasoningUsage;
    }>,
  ): Promise<T> {
    const excludeLaneIds = new Set<string>();
    const retriedTransient = new Set<string>();
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < this.maxAttempts; attempt += 1) {
      let lease;
      try {
        lease = this.pool.acquire({
          profile: this.profile,
          requireTools: requirements.requireTools,
          requireJson: requirements.requireJson,
          requireVision: requirements.requireVision,
          excludeLaneIds,
        });
      } catch (err) {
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
      try {
        const { result, usage } = await invoke(client, lease.lane);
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
        if (classified.errorClass === 'transient' && !retriedTransient.has(lease.lane.laneId)) {
          retriedTransient.add(lease.lane.laneId);
          continue;
        }
        excludeLaneIds.add(lease.lane.laneId);
      }
    }

    throw lastError ?? new QuotaExhaustedError(this.profile, excludeLaneIds.size, null);
  }

  public async generateStructured<TOutput>(
    request: ReasoningStructuredRequest<TOutput>,
  ): Promise<ReasoningStructuredResponse<TOutput>> {
    return this.runWithPool({ requireJson: true }, async (client) => {
      const res = await client.generateStructured(request);
      return { result: res, usage: res.usage };
    });
  }

  public async generateWithTools(
    request: ReasoningToolRequest,
  ): Promise<ReasoningToolResponse> {
    const requireTools = request.tools.length > 0;
    return this.runWithPool({ requireTools }, async (client) => {
      const res = await client.generateWithTools(request);
      return { result: res, usage: res.usage };
    });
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
