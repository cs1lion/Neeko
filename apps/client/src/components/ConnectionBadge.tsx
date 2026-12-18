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

  const compactLabel =
    mode === 'online'
      ? '在线'
      : mode === 'reconnecting'
        ? '重连中'
        : mode === 'connecting'
          ? '连接中'
          : '离线';

  const hasAmbientAlert = mode === 'online' && ambientState.monitorMode !== 'idle';

  return (
    <div className="pointer-events-none fixed top-0 right-3 z-20 flex flex-col items-end gap-1.5 neeko-safe-top sm:right-4">
      <div
        role="status"
        aria-live="polite"
        className="neeko-pill-glass flex items-center gap-1.5 rounded-full border border-white/15 bg-slate-950/60 px-2.5 py-1 text-[11px] font-medium text-slate-200 shadow-md"
      >
        <span
          className={`inline-block h-2 w-2 rounded-full transition-colors duration-200 ${dotClass}`}
        />
        <span className="inline-flex items-center justify-start sm:min-w-[4.5rem]">
          <span key={`${mode}-sm`} className="neeko-text-enter sm:hidden">
            {compactLabel}
          </span>
          <span key={mode} className="neeko-text-enter hidden sm:inline">
            {label}
          </span>
        </span>
      </div>
      <div
        aria-hidden={!hasAmbientAlert}
        className={`pointer-events-none grid justify-items-end transition-[grid-template-rows,opacity] duration-300 ease-out ${
          hasAmbientAlert ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="neeko-pill-glass flex items-center gap-1.5 rounded-full border border-white/12 bg-slate-950/65 px-2.5 py-0.5 text-[10px] text-slate-200 shadow">
            <span
              className="inline-block h-1.5 w-1.5 rounded-full transition-colors duration-200"
              style={{ backgroundColor: ambientState.accentHex }}
            />
            <span className="max-w-[140px] truncate">{ambientState.label}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
