import path from 'node:path';
import { startCodingMeter } from './coding-meter.js';
import { startCodingResearch } from './coding-research.js';
import type { DurableSessionUsage } from './durable-driver.js';
import { runPiCoding } from './pi-coding-client.js';

export type CodingExecutorMode = 'local' | 'daytona' | 'hybrid';
export type CodingExecutorKind = 'local' | 'daytona';

export type CodingRouteReason =
  | 'local_mode'
  | 'daytona_mode'
  | 'local_required_research_or_repo'
  | 'explicit_cloud_isolation'
  | 'local_saturated_overflow'
  | 'local_default_zero_cost';

export interface CodingSourceCitation {
  readonly url: string;
  readonly title: string;
}

export interface CodingExecutionOptions {
  readonly executor?: CodingExecutorKind;
  readonly isolation?: 'local' | 'cloud';
  readonly repoUrl?: string;
  readonly requiresResearch?: boolean;
}

export interface CodingExecutorRequest {
  readonly jobId: string;
  readonly workspaceDir: string;
  readonly baseSha: string;
  readonly prompt: string;
  readonly budgetUsd: number;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly executionOptions?: CodingExecutionOptions;
  readonly onReady: (steer: (text: string) => Promise<boolean>) => void;
  readonly onProgress: (tail: string) => void;
  readonly onUsage: (usage: DurableSessionUsage) => void;
  readonly onSource: (source: CodingSourceCitation) => void;
  readonly onFatal: (reason: string) => void;
}

export interface CodingExecutorResult {
  readonly summary: string;
  readonly usage: DurableSessionUsage;
  readonly sources: readonly CodingSourceCitation[];
  readonly executor: CodingExecutorKind;
  readonly routeReason: CodingRouteReason;
  /**
   * Unified git diff produced by a remote executor (<= 2 MiB) to be applied
   * onto `workspaceDir` before local air-gapped `coding-verifier` verification.
   * Local executors modify `workspaceDir` directly and omit this field.
   */
  readonly patch?: Buffer;
}

export interface CodingExecutor {
  readonly kind: CodingExecutorMode;
  execute(req: CodingExecutorRequest): Promise<CodingExecutorResult>;
}

export function parseCodingExecutorMode(raw: string | undefined): CodingExecutorMode {
  const normalized = raw?.trim().toLowerCase() ?? '';
  if (normalized === '' || normalized === 'local') return 'local';
  if (normalized === 'daytona' || normalized === 'hybrid') return normalized;
  throw new Error(`invalid_coding_executor: ${raw}`);
}

export interface LocalPiCodingExecutorOptions {
  readonly stateDir: string;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly pricing: { readonly input: number; readonly output: number };
  readonly maxTokens: number;
  readonly research?: { readonly url: string; readonly token: string };
}

/**
 * Local Docker/host executor wrapping isolated `pi --mode rpc`, loopback
 * `coding-meter`, and optional read-only `coding-research`. Preserves exact
 * PR-B / PR-C behavior as the zero-cost default.
 */
export class LocalPiCodingExecutor implements CodingExecutor {
  public readonly kind: CodingExecutorMode = 'local';
  private readonly options: LocalPiCodingExecutorOptions;

  constructor(options: LocalPiCodingExecutorOptions) {
    this.options = options;
  }

  public async execute(req: CodingExecutorRequest): Promise<CodingExecutorResult> {
    if (
      req.executionOptions?.executor === 'daytona' ||
      req.executionOptions?.isolation === 'cloud'
    ) {
      throw new Error('daytona_not_configured');
    }

    const sources: CodingSourceCitation[] = [];
    let lastUsage: DurableSessionUsage = { inputTokens: 0, outputTokens: 0, costUsdMicros: 0 };
    let meter: Awaited<ReturnType<typeof startCodingMeter>> | undefined;
    let research: Awaited<ReturnType<typeof startCodingResearch>> | undefined;
    try {
      meter = await startCodingMeter({
        baseUrl: this.options.baseUrl,
        modelId: this.options.modelId,
        maxTokens: this.options.maxTokens,
        pricing: this.options.pricing,
        budgetUsdMicros: Math.floor(req.budgetUsd * 1e6),
        signal: req.signal,
        onUsage: (usage) => {
          lastUsage = usage;
          req.onUsage(usage);
        },
        onFailure: (reason) => req.onFatal(reason),
      });
      if (this.options.research) {
        research = await startCodingResearch({
          ...this.options.research,
          signal: req.signal,
          onSource: (source) => {
            sources.push(source);
            req.onSource(source);
          },
        });
      }
      const summary = await runPiCoding({
        cwd: req.workspaceDir,
        stateDir: path.join(this.options.stateDir, 'pi-coding', req.jobId),
        baseUrl: meter.baseUrl,
        modelId: this.options.modelId,
        ...(research ? { researchUrl: research.url } : {}),
        prompt: req.prompt,
        signal: req.signal,
        onReady: req.onReady,
        onProgress: req.onProgress,
      });
      await Promise.all([meter.close(), research?.close()]);
      req.signal.throwIfAborted();
      if (!lastUsage.inputTokens) {
        throw new Error('meter_missing_usage');
      }
      return {
        summary,
        usage: lastUsage,
        sources,
        executor: 'local',
        routeReason: 'local_mode',
      };
    } finally {
      await Promise.all([
        meter?.close().catch(() => undefined),
        research?.close().catch(() => undefined),
      ]);
    }
  }
}

export interface HybridRouteInput {
  readonly executionOptions?: CodingExecutionOptions;
  readonly activeLocal: number;
  readonly localMaxConcurrent: number;
  readonly daytonaConfigured: boolean;
  readonly defaultRepoUrl?: string;
  readonly localResearchEnabled: boolean;
}

export interface HybridRouteDecision {
  readonly executor: CodingExecutorKind;
  readonly reason: CodingRouteReason;
}

/**
 * Pure pre-dispatch routing decision for `HybridCodingExecutor`.
 *
 * Decided strictly BEFORE execution begins. Never performs runtime fallback
 * when a cloud execution fails mid-job.
 */
export function resolveHybridRoute(input: HybridRouteInput): HybridRouteDecision {
  const opts = input.executionOptions;
  const explicitCloud = opts?.executor === 'daytona' || opts?.isolation === 'cloud';
  const explicitLocal = opts?.executor === 'local' || opts?.isolation === 'local';

  if (explicitCloud && explicitLocal) {
    throw new Error('conflicting_executor_options');
  }

  const effectiveRepoUrl = opts?.repoUrl?.trim() || input.defaultRepoUrl?.trim() || '';
  const hasRepoUrl = effectiveRepoUrl.length > 0;
  const needsLocalResearch =
    opts?.requiresResearch === true ||
    (input.localResearchEnabled && opts?.requiresResearch !== false);

  // Rule 2 (explicit cloud isolation): honor explicit cloud isolation or fail closed.
  // Never silently downgrade an explicit cloud isolation request to local.
  if (explicitCloud) {
    if (opts?.requiresResearch === true) {
      throw new Error('cloud_research_not_supported');
    }
    if (!input.daytonaConfigured) {
      throw new Error('daytona_not_configured');
    }
    if (!hasRepoUrl) {
      throw new Error('daytona_repo_url_required');
    }
    return { executor: 'daytona', reason: 'explicit_cloud_isolation' };
  }

  if (explicitLocal) {
    return {
      executor: 'local',
      reason: needsLocalResearch || !hasRepoUrl
        ? 'local_required_research_or_repo'
        : 'local_default_zero_cost',
    };
  }

  // Rule 1: Jobs needing local private coding-research or without a remote repoUrl stay local.
  if (needsLocalResearch || !hasRepoUrl) {
    return { executor: 'local', reason: 'local_required_research_or_repo' };
  }

  // Rule 3: Overflow to Daytona only when local slots are saturated and Daytona is ready.
  if (input.activeLocal >= input.localMaxConcurrent && input.daytonaConfigured) {
    return { executor: 'daytona', reason: 'local_saturated_overflow' };
  }

  // Rule 4: Local default (zero incremental cloud cost).
  return { executor: 'local', reason: 'local_default_zero_cost' };
}

export interface HybridCodingExecutorOptions {
  readonly local: CodingExecutor;
  readonly daytona?: CodingExecutor;
  readonly localMaxConcurrent: number;
  readonly daytonaMaxConcurrent?: number;
  readonly defaultRepoUrl?: string;
  readonly localResearchEnabled?: boolean;
  readonly onLog?: (line: string) => void;
}

/**
 * 1+1>2 Pre-dispatch Hybrid CodingExecutor (`NEEKO_CODING_EXECUTOR=hybrid`).
 *
 * Routes each job once before execution starts. Local slots and cloud slots are
 * tracked with synchronous acquisition and `try/finally` release (zero leak on
 * throw or abort). If Daytona fails mid-job, the error propagates directly with
 * strictly ZERO fallback to local.
 */
export class HybridCodingExecutor implements CodingExecutor {
  public readonly kind: CodingExecutorMode = 'hybrid';
  private readonly local: CodingExecutor;
  private readonly daytona?: CodingExecutor;
  private readonly localMaxConcurrent: number;
  private readonly daytonaMaxConcurrent: number;
  private readonly defaultRepoUrl?: string;
  private readonly localResearchEnabled: boolean;
  private readonly onLog?: (line: string) => void;
  private activeLocal = 0;
  private activeCloud = 0;

  constructor(options: HybridCodingExecutorOptions) {
    if (!Number.isSafeInteger(options.localMaxConcurrent) || options.localMaxConcurrent <= 0) {
      throw new Error('localMaxConcurrent must be a positive integer');
    }
    const cloudMax = options.daytonaMaxConcurrent ?? 4;
    if (!Number.isSafeInteger(cloudMax) || cloudMax <= 0) {
      throw new Error('daytonaMaxConcurrent must be a positive integer');
    }
    this.local = options.local;
    this.daytona = options.daytona;
    this.localMaxConcurrent = options.localMaxConcurrent;
    this.daytonaMaxConcurrent = cloudMax;
    this.defaultRepoUrl = options.defaultRepoUrl?.trim() || undefined;
    this.localResearchEnabled = options.localResearchEnabled === true;
    this.onLog = options.onLog;
  }

  public getActiveLocalCount(): number {
    return this.activeLocal;
  }

  public getActiveCloudCount(): number {
    return this.activeCloud;
  }

  public async execute(req: CodingExecutorRequest): Promise<CodingExecutorResult> {
    const decision = resolveHybridRoute({
      executionOptions: req.executionOptions,
      activeLocal: this.activeLocal,
      localMaxConcurrent: this.localMaxConcurrent,
      daytonaConfigured: this.daytona !== undefined,
      defaultRepoUrl: this.defaultRepoUrl,
      localResearchEnabled: this.localResearchEnabled,
    });

    this.onLog?.(
      `[coding-executor] job=${req.jobId} route=${decision.executor} reason=${decision.reason} ` +
        `activeLocal=${this.activeLocal}/${this.localMaxConcurrent} activeCloud=${this.activeCloud}/${this.daytonaMaxConcurrent}`,
    );

    if (decision.executor === 'local') {
      if (this.activeLocal >= this.localMaxConcurrent) {
        throw new Error('local_capacity_exhausted');
      }
      this.activeLocal += 1;
      try {
        const result = await this.local.execute(req);
        return {
          ...result,
          executor: 'local',
          routeReason: decision.reason,
        };
      } finally {
        this.activeLocal -= 1;
      }
    }

    if (!this.daytona) {
      throw new Error('daytona_not_configured');
    }
    if (this.activeCloud >= this.daytonaMaxConcurrent) {
      throw new Error('cloud_capacity_exhausted');
    }

    this.activeCloud += 1;
    try {
      // Strictly NO fallback to local if Daytona fails mid-job!
      const result = await this.daytona.execute(req);
      return {
        ...result,
        executor: 'daytona',
        routeReason: decision.reason,
      };
    } finally {
      this.activeCloud -= 1;
    }
  }
}
