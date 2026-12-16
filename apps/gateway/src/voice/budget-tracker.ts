import fs from 'node:fs/promises';
import path from 'node:path';
import { systemClock, type Clock } from '@neeko/protocol';

export type VoiceTtsVendor = 'minimax' | 'fish';
export type VoiceDecisionVendor = 'gemini-decision' | 'openai-decisions' | 'jev' | 'http';

export interface VoiceUsageSnapshot {
  readonly dailyDate: string;
  readonly monthKey: string;
  readonly dailyAsrSeconds: number;
  readonly dailyTtsChars: number;
  readonly monthlyAsrSeconds: number;
  readonly monthlyTtsChars: number;
  readonly monthlyEstimatedCny: number;
  readonly dailyDecisionInputTokens?: number;
  readonly monthlyDecisionInputTokens?: number;
}

export interface VoiceBudgetTrackerOptions {
  readonly usageFilePath?: string;
  readonly monthlyBudgetCny?: number;
  readonly timezone?: string;
  readonly clock?: Clock;
  readonly persistThrottleMs?: number;
}

const PARAFORMER_CNY_PER_SEC = 0.00024;
const MINIMAX_CNY_PER_EFFECTIVE_CHAR = 2 / 10_000;
const FISH_CNY_PER_UTF8_BYTE = (15 / 1_000_000) * 7.2;
const USD_TO_CNY = 7.2;
const DECISION_CNY_PER_INPUT_TOKEN: Readonly<Record<VoiceDecisionVendor, number>> = {
  'gemini-decision': (0.10 / 1_000_000) * USD_TO_CNY,
  'openai-decisions': (0.10 / 1_000_000) * USD_TO_CNY,
  jev: (0.042 / 1_000_000) * USD_TO_CNY,
  http: (0.10 / 1_000_000) * USD_TO_CNY,
};
const DECISION_CACHED_INPUT_MULTIPLIER: Readonly<Record<VoiceDecisionVendor, number>> = {
  'gemini-decision': 0.25,
  'openai-decisions': 0.1,
  jev: 1,
  http: 1,
};

function getTimezoneDateKeys(date: Date, timezone: string): { dailyDate: string; monthKey: string } {
  const formatted = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  return {
    dailyDate: formatted,
    monthKey: formatted.slice(0, 7),
  };
}

/**
 * MiniMax bills 2 chars per CJK/non-ASCII character and 1 char per ASCII character.
 */
export function countMiniMaxEffectiveChars(text: string): number {
  let count = 0;
  for (const ch of text) {
    count += ch.charCodeAt(0) > 0x7f ? 2 : 1;
  }
  return count;
}

/**
 * Tracks daily/monthly ASR + TTS spend partitioned in `timezone` (`Asia/Shanghai`),
 * persists atomically with mode 0600, and guards the ¥50/month voice cap.
 */
export class VoiceBudgetTracker {
  private readonly usageFilePath?: string;
  private readonly monthlyBudgetCny: number;
  private readonly timezone: string;
  private readonly clock: Clock;
  private readonly persistThrottleMs: number;

  private state: VoiceUsageSnapshot;
  private dirty = false;
  private lastPersistedMs = 0;
  private flushChain: Promise<void> = Promise.resolve();

  constructor(options: VoiceBudgetTrackerOptions = {}) {
    this.usageFilePath = options.usageFilePath;
    this.monthlyBudgetCny = Math.max(0.01, options.monthlyBudgetCny ?? 50);
    this.timezone = options.timezone ?? 'Asia/Shanghai';
    this.clock = options.clock ?? systemClock;
    this.persistThrottleMs = options.persistThrottleMs ?? 5_000;

    const keys = getTimezoneDateKeys(this.clock.now(), this.timezone);
    this.state = {
      dailyDate: keys.dailyDate,
      monthKey: keys.monthKey,
      dailyAsrSeconds: 0,
      dailyTtsChars: 0,
      monthlyAsrSeconds: 0,
      monthlyTtsChars: 0,
      monthlyEstimatedCny: 0,
    };
  }

  public async init(): Promise<void> {
    if (!this.usageFilePath) return;
    try {
      const raw = await fs.readFile(this.usageFilePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<VoiceUsageSnapshot>;
      if (typeof parsed.dailyDate === 'string' && typeof parsed.monthKey === 'string') {
        this.state = {
          dailyDate: parsed.dailyDate,
          monthKey: parsed.monthKey,
          dailyAsrSeconds: Number(parsed.dailyAsrSeconds ?? 0),
          dailyTtsChars: Number(parsed.dailyTtsChars ?? 0),
          monthlyAsrSeconds: Number(parsed.monthlyAsrSeconds ?? 0),
          monthlyTtsChars: Number(parsed.monthlyTtsChars ?? 0),
          monthlyEstimatedCny: Number(parsed.monthlyEstimatedCny ?? 0),
          ...(typeof parsed.dailyDecisionInputTokens === 'number'
            ? { dailyDecisionInputTokens: Number(parsed.dailyDecisionInputTokens) }
            : {}),
          ...(typeof parsed.monthlyDecisionInputTokens === 'number'
            ? { monthlyDecisionInputTokens: Number(parsed.monthlyDecisionInputTokens) }
            : {}),
        };
      }
    } catch {
      // Missing or invalid file starts fresh cleanly
    }
    this.rolloverIfNeeded();
  }

  private rolloverIfNeeded(): void {
    const keys = getTimezoneDateKeys(this.clock.now(), this.timezone);
    if (this.state.monthKey !== keys.monthKey) {
      this.state = {
        dailyDate: keys.dailyDate,
        monthKey: keys.monthKey,
        dailyAsrSeconds: 0,
        dailyTtsChars: 0,
        monthlyAsrSeconds: 0,
        monthlyTtsChars: 0,
        monthlyEstimatedCny: 0,
      };
      this.dirty = true;
      return;
    }
    if (this.state.dailyDate !== keys.dailyDate) {
      this.state = {
        ...this.state,
        dailyDate: keys.dailyDate,
        dailyAsrSeconds: 0,
        dailyTtsChars: 0,
        ...(this.state.dailyDecisionInputTokens !== undefined
          ? { dailyDecisionInputTokens: 0 }
          : {}),
      };
      this.dirty = true;
    }
  }

  public getSnapshot(): VoiceUsageSnapshot {
    this.rolloverIfNeeded();
    return { ...this.state };
  }

  public getRemainingCny(): number {
    this.rolloverIfNeeded();
    return Math.max(0, Number((this.monthlyBudgetCny - this.state.monthlyEstimatedCny).toFixed(4)));
  }

  public isBudgetExceeded(): boolean {
    this.rolloverIfNeeded();
    return this.state.monthlyEstimatedCny >= this.monthlyBudgetCny;
  }

  public recordAsrSeconds(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    this.rolloverIfNeeded();
    const cost = seconds * PARAFORMER_CNY_PER_SEC;
    this.state = {
      ...this.state,
      dailyAsrSeconds: Number((this.state.dailyAsrSeconds + seconds).toFixed(3)),
      monthlyAsrSeconds: Number((this.state.monthlyAsrSeconds + seconds).toFixed(3)),
      monthlyEstimatedCny: Number((this.state.monthlyEstimatedCny + cost).toFixed(6)),
    };
    this.dirty = true;
  }

  public recordTtsText(text: string, vendor: VoiceTtsVendor, model?: string): void {
    if (!text) return;
    this.rolloverIfNeeded();
    const effectiveChars =
      vendor === 'minimax'
        ? countMiniMaxEffectiveChars(text)
        : Buffer.byteLength(text, 'utf8');
    const isFreeModel =
      vendor === 'fish' && model?.trim().toLowerCase() === 's2.1-pro-free';
    const cost = isFreeModel
      ? 0
      : vendor === 'minimax'
        ? effectiveChars * MINIMAX_CNY_PER_EFFECTIVE_CHAR
        : effectiveChars * FISH_CNY_PER_UTF8_BYTE;

    this.state = {
      ...this.state,
      dailyTtsChars: this.state.dailyTtsChars + effectiveChars,
      monthlyTtsChars: this.state.monthlyTtsChars + effectiveChars,
      monthlyEstimatedCny: Number((this.state.monthlyEstimatedCny + cost).toFixed(6)),
    };
    this.dirty = true;
  }

  /**
   * Records input tokens for zero-output-token typed fast decision APIs
   * (`gemini-decision`, `openai-decisions`, `jev`, `http`) into the unified
   * monthly voice spend cap.
   */
  public recordDecisionTokens(
    inputTokens: number,
    vendor: VoiceDecisionVendor,
    cachedInputTokens = 0,
  ): void {
    if (!Number.isFinite(inputTokens) || inputTokens <= 0) return;
    this.rolloverIfNeeded();
    const total = Math.max(0, Math.round(inputTokens));
    const cached = Math.min(
      total,
      Number.isFinite(cachedInputTokens) && cachedInputTokens > 0
        ? Math.round(cachedInputTokens)
        : 0,
    );
    const uncached = Math.max(0, total - cached);
    const baseRate = DECISION_CNY_PER_INPUT_TOKEN[vendor] ?? DECISION_CNY_PER_INPUT_TOKEN.http;
    const cacheRate = baseRate * (DECISION_CACHED_INPUT_MULTIPLIER[vendor] ?? 1);
    const cost = uncached * baseRate + cached * cacheRate;

    this.state = {
      ...this.state,
      dailyDecisionInputTokens: (this.state.dailyDecisionInputTokens ?? 0) + total,
      monthlyDecisionInputTokens: (this.state.monthlyDecisionInputTokens ?? 0) + total,
      monthlyEstimatedCny: Number((this.state.monthlyEstimatedCny + cost).toFixed(6)),
    };
    this.dirty = true;
  }

  /**
   * Serializes every flush onto an internal chain, so awaiting one flush is
   * guaranteed to drain all writes started before it. Without this, the
   * fire-and-forget flush on ASR finish can interleave its
   * `mkdir -> writeFile -> rename` with a later shutdown flush (corrupting the
   * usage file on Windows) and outlive the caller's teardown.
   */
  public flushToDisk(force = false): Promise<void> {
    const pending = this.flushChain.then(() => this.flushOnce(force));
    this.flushChain = pending.catch(() => {});
    return pending;
  }

  /** Resolves once every flush started so far has settled. */
  public waitForPendingFlushes(): Promise<void> {
    return this.flushChain;
  }

  private async flushOnce(force: boolean): Promise<void> {
    if (!this.usageFilePath) return;
    this.rolloverIfNeeded();
    if (!this.dirty && !force) return;
    const nowMs = this.clock.nowMs();
    if (!force && nowMs - this.lastPersistedMs < this.persistThrottleMs) {
      return;
    }

    const dir = path.dirname(this.usageFilePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${this.usageFilePath}.${process.pid}.${nowMs}.tmp`;
    await fs.writeFile(tmpPath, `${JSON.stringify(this.state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.rename(tmpPath, this.usageFilePath);
    this.dirty = false;
    this.lastPersistedMs = nowMs;
  }
}
