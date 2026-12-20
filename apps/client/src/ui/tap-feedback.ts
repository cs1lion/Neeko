export type TapBurstKind = 'ripple' | 'pat' | 'poke' | 'accent';

export interface TapBurst {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly kind: TapBurstKind;
  readonly label?: string;
  readonly createdAtMs: number;
}

export const TAP_BURST_MAX_CONCURRENT = 6;
export const TAP_BURST_DURATION_MS: Readonly<Record<TapBurstKind, number>> = {
  ripple: 560,
  accent: 620,
  pat: 1150,
  poke: 1050,
};

export interface CreateTapBurstInput {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly kind: TapBurstKind;
  readonly label?: string;
  readonly nowMs: number;
  readonly viewportWidth?: number;
  readonly viewportHeight?: number;
}

/**
 * Creates a viewport-clamped tap burst record so edge taps never clip off-screen.
 */
export function createTapBurst(input: CreateTapBurstInput): TapBurst {
  const padX = 24;
  const padTop = 56;
  const padBottom = 24;

  const clampedX =
    typeof input.viewportWidth === 'number' && input.viewportWidth > padX * 2
      ? Math.min(input.viewportWidth - padX, Math.max(padX, input.x))
      : input.x;

  const clampedY =
    typeof input.viewportHeight === 'number' && input.viewportHeight > padTop + padBottom
      ? Math.min(input.viewportHeight - padBottom, Math.max(padTop, input.y))
      : input.y;

  return {
    id: input.id,
    x: Math.round(clampedX),
    y: Math.round(clampedY),
    kind: input.kind,
    label: input.label,
    createdAtMs: input.nowMs,
  };
}

/**
 * Appends a new tap burst while pruning expired bursts and enforcing a tight upper bound
 * so rapid multi-taps stay silky 60fps on mobile devices.
 */
export function appendTapBurst(
  current: readonly TapBurst[],
  next: TapBurst,
  nowMs: number,
  maxConcurrent: number = TAP_BURST_MAX_CONCURRENT,
): readonly TapBurst[] {
  const alive = pruneExpiredTapBursts(current, nowMs);
  const combined = [...alive, next];
  if (combined.length <= maxConcurrent) return combined;
  return combined.slice(combined.length - maxConcurrent);
}

/**
 * Filters out bursts whose CSS animation lifetime has elapsed.
 */
export function pruneExpiredTapBursts(
  bursts: readonly TapBurst[],
  nowMs: number,
): readonly TapBurst[] {
  return bursts.filter((item) => nowMs - item.createdAtMs < TAP_BURST_DURATION_MS[item.kind]);
}

/**
 * Computes the next pruning delay (ms) for the earliest expiring active burst.
 */
export function getNextBurstPruneDelayMs(
  bursts: readonly TapBurst[],
  nowMs: number,
): number | null {
  if (bursts.length === 0) return null;
  let minRemaining = Number.POSITIVE_INFINITY;
  for (const burst of bursts) {
    const remaining = TAP_BURST_DURATION_MS[burst.kind] - (nowMs - burst.createdAtMs);
    if (remaining < minRemaining) {
      minRemaining = remaining;
    }
  }
  return Math.max(16, Math.ceil(minRemaining));
}
