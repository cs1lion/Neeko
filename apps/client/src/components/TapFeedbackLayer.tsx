import type { CSSProperties } from 'react';
import type { TapBurst } from '../ui/tap-feedback.js';

interface TapFeedbackLayerProps {
  readonly bursts: readonly TapBurst[];
}

const SPARK_VECTORS: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly delayMs: number; readonly scale: number }> = [
  { dx: -32, dy: -26, delayMs: 0, scale: 1.05 },
  { dx: 34, dy: -22, delayMs: 40, scale: 0.94 },
  { dx: -24, dy: 24, delayMs: 75, scale: 0.84 },
  { dx: 26, dy: 26, delayMs: 55, scale: 0.9 },
  { dx: 0, dy: -40, delayMs: 20, scale: 1.12 },
];

/**
 * Pure GPU-composited (transform + opacity) tactile touch ripple & geometric sparkle layer.
 * Costs 0 layout/GPU work when idle (renders null when `bursts` is empty).
 */
export function TapFeedbackLayer({ bursts }: TapFeedbackLayerProps) {
  if (bursts.length === 0) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[25] overflow-hidden"
    >
      {bursts.map((burst) => {
        const isPlayful = burst.kind === 'pat' || burst.kind === 'poke';
        const isAccent = burst.kind === 'accent' || isPlayful;
        const ringColor = isAccent ? 'var(--neeko-accent)' : 'var(--neeko-ink-muted)';

        return (
          <div
            key={burst.id}
            data-neeko-tap-burst={burst.kind}
            style={{ left: `${burst.x}px`, top: `${burst.y}px` }}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
          >
            {/* Primary hairline porcelain ripple */}
            <span
              style={{ borderColor: ringColor }}
              className="neeko-tap-ring block h-12 w-12 rounded-full border-2"
            />

            {/* Secondary echo ring for playful / accent feedback */}
            {isAccent && (
              <span
                style={{ borderColor: ringColor }}
                className="neeko-tap-ring-echo absolute inset-0 block rounded-full border-[1.5px]"
              />
            )}

            {/* Geometric 4-point sparkles radiating cleanly on head-pat / cheek-poke */}
            {isPlayful &&
              SPARK_VECTORS.map((vec, idx) => {
                const sparkStyle = {
                  '--neeko-spark-x': `${vec.dx}px`,
                  '--neeko-spark-y': `${vec.dy}px`,
                  '--neeko-spark-s': String(vec.scale),
                  animationDelay: `${vec.delayMs}ms`,
                  color: idx % 2 === 0 ? 'var(--neeko-accent)' : 'var(--neeko-warn)',
                  filter: 'drop-shadow(0 0 4px var(--neeko-accent-soft))',
                } as CSSProperties;

                return (
                  <svg
                    key={idx}
                    viewBox="0 0 14 14"
                    width={13}
                    height={13}
                    style={sparkStyle}
                    className="neeko-tap-spark absolute top-1/2 left-1/2 -mt-[6.5px] -ml-[6.5px]"
                  >
                    <path
                      d="M7 0.6 L8.6 5.4 L13.4 7 L8.6 8.6 L7 13.4 L5.4 8.6 L0.6 7 L5.4 5.4 Z"
                      fill="currentColor"
                    />
                  </svg>
                );
              })}

            {/* Floating micro-label badge on playful character interactions */}
            {burst.label && (
              <span className="neeko-glass neeko-tap-badge neeko-tap-float absolute bottom-[calc(100%+4px)] left-1/2 whitespace-nowrap rounded-full px-3 py-1 text-[11px] font-semibold">
                {burst.label}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
