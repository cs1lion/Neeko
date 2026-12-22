import { AsyncLocalStorage } from 'node:async_hooks';
import type { ReasoningUsage } from '@neeko/protocol';

export type TurnToolStatus = 'ok' | 'error' | 'pending_approval';

export interface TurnModelUsage {
  readonly model: string;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
}

export interface TurnToolUsage {
  readonly name: string;
  readonly status: TurnToolStatus;
  readonly durationMs?: number;
}

export interface TurnMemoryUsage {
  readonly engine?: string;
  readonly latencyMs?: number;
  readonly confidence?: number;
  readonly hits: number;
  readonly evidence: number;
  readonly matchedNotes: number;
  readonly interactionMode?: string;
}

export interface TurnStateStats {
  readonly moodCue: string;
  readonly valence: number;
  readonly arousal: number;
  readonly affection: number;
  readonly recentTurns: number;
  readonly pendingApprovals: number;
}

export interface TurnTodayStats {
  readonly usedTokens: number;
  readonly budgetTokens: number;
}

export interface TurnReplyStats {
  readonly processingMs: number;
  readonly endToEndMs?: number;
  readonly queueMs?: number;
  readonly turnId: string;
  readonly models: readonly TurnModelUsage[];
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly totalTokens: number;
  readonly tools: readonly TurnToolUsage[];
  readonly memory?: TurnMemoryUsage;
  readonly state: TurnStateStats;
  readonly today: TurnTodayStats;
}

interface MutableTurnModelUsage {
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

interface TurnStatsStore {
  readonly startedAtMs: number;
  readonly models: Map<string, MutableTurnModelUsage>;
  readonly tools: TurnToolUsage[];
  memory?: TurnMemoryUsage;
}

const turnStatsStorage = new AsyncLocalStorage<TurnStatsStore>();

function toNonNegativeInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;
}

function normalizeModelMeta(meta?: { readonly model?: string }): string {
  const raw = typeof meta?.model === 'string' ? meta.model.trim() : '';
  return raw.length > 0 ? raw : 'unknown';
}

/**
 * Runs one IM turn inside an isolated AsyncLocalStorage bucket so provider
 * `onUsage` callbacks only aggregate into the turn that triggered them.
 */
export function runWithTurnStats<T>(
  startedAtMs: number,
  fn: () => Promise<T>,
): Promise<T> {
  const store: TurnStatsStore = {
    startedAtMs,
    models: new Map<string, MutableTurnModelUsage>(),
    tools: [],
  };
  return turnStatsStorage.run(store, fn);
}

/** Records one LLM response into the active turn; no-op outside a turn. */
export function recordTurnLlmUsage(
  usage: ReasoningUsage,
  meta?: { readonly model?: string },
): void {
  const store = turnStatsStorage.getStore();
  if (!store) return;

  const model = normalizeModelMeta(meta);
  let entry = store.models.get(model);
  if (!entry) {
    entry = {
      model,
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
    };
    store.models.set(model, entry);
  }
  entry.calls += 1;
  entry.inputTokens += toNonNegativeInt(usage.inputTokens);
  entry.outputTokens += toNonNegativeInt(usage.outputTokens);
  entry.cachedInputTokens += toNonNegativeInt(usage.cachedInputTokens);
}

/** Records one tool attempt into the active turn; no-op outside a turn. */
export function recordTurnToolUsage(tool: TurnToolUsage): void {
  const store = turnStatsStorage.getStore();
  if (!store) return;
  store.tools.push({
    name: tool.name,
    status: tool.status,
    ...(typeof tool.durationMs === 'number' && Number.isFinite(tool.durationMs)
      ? { durationMs: Math.max(0, tool.durationMs) }
      : {}),
  });
}

/** Records MindMem / note recall signals for the active turn. */
export function recordTurnMemoryUsage(memory: TurnMemoryUsage): void {
  const store = turnStatsStorage.getStore();
  if (!store) return;
  store.memory = {
    ...(memory.engine ? { engine: memory.engine } : {}),
    ...(typeof memory.latencyMs === 'number' && Number.isFinite(memory.latencyMs)
      ? { latencyMs: Math.max(0, memory.latencyMs) }
      : {}),
    ...(typeof memory.confidence === 'number' && Number.isFinite(memory.confidence)
      ? { confidence: memory.confidence }
      : {}),
    hits: toNonNegativeInt(memory.hits),
    evidence: toNonNegativeInt(memory.evidence),
    matchedNotes: toNonNegativeInt(memory.matchedNotes),
    ...(memory.interactionMode ? { interactionMode: memory.interactionMode } : {}),
  };
}

export interface SnapshotTurnStatsInput {
  readonly nowMs: number;
  readonly eventTimestamp?: string;
  readonly turnId: string;
  readonly state: TurnStateStats;
  readonly today: TurnTodayStats;
}

/**
 * Freezes a replyStats snapshot for the active turn. Returns null outside a
 * stats-wrapped turn so callers never attach partial metadata.
 */
export function snapshotTurnStats(input: SnapshotTurnStatsInput): TurnReplyStats | null {
  const store = turnStatsStorage.getStore();
  if (!store) return null;

  const processingMs = Math.max(0, input.nowMs - store.startedAtMs);
  const models: TurnModelUsage[] = [...store.models.values()].map((entry) => ({
    model: entry.model,
    calls: entry.calls,
    inputTokens: entry.inputTokens,
    outputTokens: entry.outputTokens,
    cachedInputTokens: entry.cachedInputTokens,
  }));
  const inputTokens = models.reduce((sum, item) => sum + item.inputTokens, 0);
  const outputTokens = models.reduce((sum, item) => sum + item.outputTokens, 0);
  const cachedInputTokens = models.reduce((sum, item) => sum + item.cachedInputTokens, 0);

  const eventMs = input.eventTimestamp ? Date.parse(input.eventTimestamp) : Number.NaN;
  let endToEndMs: number | undefined;
  let queueMs: number | undefined;
  if (Number.isFinite(eventMs) && input.nowMs >= eventMs) {
    endToEndMs = input.nowMs - eventMs;
    const queueWaitMs = endToEndMs - processingMs;
    if (queueWaitMs > 0) {
      queueMs = queueWaitMs;
    }
  }

  const shortTurnId =
    input.turnId.length > 8 ? input.turnId.slice(-8) : input.turnId;

  return {
    processingMs,
    ...(endToEndMs !== undefined ? { endToEndMs } : {}),
    ...(queueMs !== undefined ? { queueMs } : {}),
    turnId: shortTurnId,
    models,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    totalTokens: inputTokens + outputTokens,
    tools: store.tools.map((tool) => ({ ...tool })),
    ...(store.memory ? { memory: { ...store.memory } } : {}),
    state: { ...input.state },
    today: { ...input.today },
  };
}