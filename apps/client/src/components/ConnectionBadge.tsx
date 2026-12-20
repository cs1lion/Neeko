import type { RoomAmbientState } from '@neeko/protocol';
import type { ConnectionMode } from '../live/connection-machine.js';
import type { MoodAuraVisual } from '../ui/theme.js';

interface ConnectionBadgeProps {
  readonly mode: ConnectionMode;
  readonly ambientState: RoomAmbientState;
  readonly moodAura?: MoodAuraVisual | null;
  readonly bodyMode?: 'vrm3d' | 'live2d';
}

export function ConnectionBadge({
  mode,
  ambientState,
  moodAura = null,
  bodyMode = 'vrm3d',
}: ConnectionBadgeProps) {
  const dotColor =
    mode === 'online'
      ? 'var(--neeko-live)'
      : mode === 'connecting' || mode === 'reconnecting'
        ? 'var(--neeko-warn)'
        : 'var(--neeko-ink-faint)';

  const label =
    mode === 'online'
      ? '在线'
      : mode === 'reconnecting'
        ? '重连中'
        : mode === 'connecting'
          ? '连接中'
          : '离线预览';

  const compactLabel =
    mode === 'online'
      ? '在线'
      : mode === 'reconnecting'
        ? '重连'
        : mode === 'connecting'
          ? '连接'
          : '离线';

  const hasAmbientAlert = mode === 'online' && ambientState.monitorMode !== 'idle';

  return (
    <div className="pointer-events-none flex flex-col items-start gap-1.5">
      <div
        role="status"
        aria-live="polite"
        className="neeko-glass pointer-events-auto flex h-10 items-center gap-2 whitespace-nowrap rounded-full px-3 text-xs font-medium lg:h-9"
      >
        <span
          className={`inline-block h-2 w-2 shrink-0 rounded-full transition-colors duration-200 ${
            mode === 'connecting' || mode === 'reconnecting' ? 'animate-pulse' : ''
          }`}
          style={{ backgroundColor: dotColor }}
          aria-hidden="true"
        />
        <span className="font-semibold tracking-tight text-[var(--neeko-ink)]">Neeko</span>
        <span className="neeko-divider-v h-3" aria-hidden="true" />
        <span className="text-[11px] text-[var(--neeko-ink-muted)]">
          <span key={`${mode}-sm`} className="neeko-text-enter sm:hidden">
            {compactLabel}
          </span>
          <span key={mode} className="neeko-text-enter hidden sm:inline-block">
            {label}
          </span>
        </span>
        {moodAura && (
          <>
            <span className="neeko-divider-v h-3" aria-hidden="true" />
            <span
              title={`当前心情：${moodAura.label}`}
              className="inline-flex items-center gap-1.5 text-[11px] text-[var(--neeko-ink-secondary)]"
            >
              <span
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: moodAura.accentHex }}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">{moodAura.label}</span>
              {bodyMode === 'live2d' && (
                <span className="rounded-full bg-[var(--neeko-surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none tracking-tight text-[var(--neeko-ink-secondary)]">
                  2D
                </span>
              )}
            </span>
          </>
        )}
      </div>

      <div
        aria-hidden={!hasAmbientAlert}
        className={`pointer-events-none grid justify-items-start transition-[grid-template-rows,opacity] duration-300 ease-out ${
          hasAmbientAlert ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="neeko-glass flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] text-[var(--neeko-ink-secondary)]">
            <span
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: ambientState.accentHex }}
              aria-hidden="true"
            />
            <span className="max-w-[180px] truncate">{ambientState.label}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
