import type { TelemetrySnapshot } from '../scene/scene-bridge.js';
import { MOTION_DURATION, usePresence } from '../ui/continuity.js';

interface TelemetryPillProps {
  readonly visible: boolean;
  readonly snapshot: TelemetrySnapshot;
}

function formatTriangles(count: number): string {
  if (count >= 1000) {
    return `${(count / 1000).toFixed(1)}k`;
  }
  return String(count);
}

export function TelemetryPill({ visible, snapshot }: TelemetryPillProps) {
  const { mounted, exiting } = usePresence(visible, MOTION_DURATION.exit);
  if (!mounted) return null;

  const modeMeta =
    snapshot.mode === 'active_60'
      ? { text: '60Hz', color: 'var(--neeko-live)', bg: 'var(--neeko-live-soft)' }
      : snapshot.mode === 'idle_30'
        ? { text: '30Hz', color: 'var(--neeko-warn)', bg: 'var(--neeko-warn-soft)' }
        : { text: '0Hz', color: 'var(--neeko-ink-muted)', bg: 'var(--neeko-surface-subtle)' };

  return (
    <div
      aria-hidden={exiting || undefined}
      className={`pointer-events-none ${exiting ? 'neeko-exit-fade neeko-presence-exit' : 'neeko-enter-fade'}`}
    >
      <div className="neeko-glass flex h-10 items-center gap-2 rounded-full px-3 font-mono text-[11px] tabular-nums text-[var(--neeko-ink-secondary)] lg:h-9">
        <span className="font-semibold text-[var(--neeko-ink)]">
          <span className="inline-block min-w-[2.5ch] text-right">{snapshot.fps}</span>
          <span className="ml-0.5 text-[10px] font-medium text-[var(--neeko-ink-muted)]">FPS</span>
        </span>
        <span
          className="rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none"
          style={{ color: modeMeta.color, backgroundColor: modeMeta.bg }}
        >
          {modeMeta.text}
        </span>
        <span className="hidden items-center gap-1 sm:inline-flex">
          <span className="text-[10px] text-[var(--neeko-ink-faint)]">DC</span>
          <span className="inline-block min-w-[2.5ch] text-right text-[var(--neeko-ink)]">
            {snapshot.drawCalls}
          </span>
        </span>
        {snapshot.triangles > 0 && (
          <span className="hidden items-center gap-1 md:inline-flex">
            <span className="text-[10px] text-[var(--neeko-ink-faint)]">TRI</span>
            <span className="inline-block min-w-[4.5ch] text-right text-[var(--neeko-ink)]">
              {formatTriangles(snapshot.triangles)}
            </span>
          </span>
        )}
      </div>
    </div>
  );
}
