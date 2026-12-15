import type { TelemetrySnapshot } from '../scene/scene-bridge.js';

interface TelemetryPillProps {
  visible: boolean;
  snapshot: TelemetrySnapshot;
}

function formatTriangles(count: number): string {
  if (count >= 1000) {
    return `${(count / 1000).toFixed(1)}k`;
  }
  return String(count);
}

export function TelemetryPill({ visible, snapshot }: TelemetryPillProps) {
  const modeBadge =
    snapshot.mode === 'active_60'
      ? { text: '60Hz', cls: 'bg-emerald-400/20 text-emerald-300 border-emerald-400/30' }
      : snapshot.mode === 'idle_30'
        ? { text: '30Hz', cls: 'bg-amber-400/20 text-amber-200 border-amber-400/30' }
        : { text: '0Hz', cls: 'bg-slate-400/20 text-slate-300 border-slate-400/30' };

  return (
    <div
      aria-hidden={!visible}
      className={`pointer-events-none fixed left-3 top-0 z-20 neeko-safe-top transition-[opacity,translate] duration-200 ease-out ${
        visible ? 'translate-y-0 opacity-100' : '-translate-y-1 opacity-0'
      }`}
    >
      <div className="neeko-pill-glass mt-1 flex items-center gap-2 rounded-xl border border-white/12 bg-slate-950/65 px-2.5 py-1 font-mono text-[11px] tabular-nums text-slate-200 shadow-lg">
        <span className="font-semibold text-white">
          <span className="inline-block min-w-[3ch] text-right tabular-nums">{snapshot.fps}</span>{' '}
          FPS
        </span>
        <span className={`rounded-md border px-1.5 py-0.5 text-[10px] leading-none ${modeBadge.cls}`}>
          {modeBadge.text}
        </span>
        <span className="text-slate-300">
          DC{' '}
          <span className="inline-block min-w-[3ch] text-right tabular-nums">
            {snapshot.drawCalls}
          </span>
        </span>
        <span className="text-slate-400">
          TRI{' '}
          <span className="inline-block min-w-[5ch] text-right tabular-nums">
            {formatTriangles(snapshot.triangles)}
          </span>
        </span>
      </div>
    </div>
  );
}
