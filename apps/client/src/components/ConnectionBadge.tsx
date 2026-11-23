import type { RoomAmbientState } from '@neeko/protocol';
import type { ConnectionMode } from '../live/connection-machine.js';

interface ConnectionBadgeProps {
  mode: ConnectionMode;
  ambientState: RoomAmbientState;
}

export function ConnectionBadge({ mode, ambientState }: ConnectionBadgeProps) {
  const dotClass =
    mode === 'online'
      ? 'bg-emerald-400'
      : mode === 'connecting' || mode === 'reconnecting'
        ? 'bg-amber-400 animate-pulse'
        : 'bg-slate-400';

  const label =
    mode === 'online'
      ? '在线 · Brain'
      : mode === 'reconnecting'
        ? '重连中'
        : mode === 'connecting'
          ? '连接中'
          : '离线预览';

  const hasAmbientAlert = mode === 'online' && ambientState.monitorMode !== 'idle';

  return (
    <div className="pointer-events-none fixed top-0 right-4 z-20 flex flex-col items-end gap-1.5 neeko-safe-top">
      <div className="neeko-pill-glass flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/60 px-2.5 py-1 text-[11px] font-medium text-slate-200 shadow-md">
        <span className={`inline-block h-2 w-2 rounded-full ${dotClass}`} />
        <span>{label}</span>
      </div>
      {hasAmbientAlert && (
        <div className="neeko-pill-glass flex items-center gap-1.5 rounded-full border border-white/12 bg-slate-950/65 px-2.5 py-0.5 text-[10px] text-slate-200 shadow">
          <span
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: ambientState.accentHex }}
          />
          <span className="max-w-[140px] truncate">{ambientState.label}</span>
        </div>
      )}
    </div>
  );
}
