import { useEffect, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { OrbitFocusPreset } from '../engine/orbit-camera.js';
import { MOTION_DURATION, usePresence } from '../ui/continuity.js';

interface OrbitControlsBarProps {
  visible: boolean;
  activePreset: OrbitFocusPreset | null;
  onSelectPreset: (preset: OrbitFocusPreset) => void;
  onExit: () => void;
}

const ORBIT_PRESET_BUTTONS: readonly { id: OrbitFocusPreset; label: string }[] = [
  { id: 'avatar', label: '看 Neeko' },
  { id: 'room', label: '全景' },
  { id: 'desk', label: '工位' },
  { id: 'sofa', label: '沙发' },
  { id: 'door_window', label: '门窗' },
];

/**
 * Inline shadow keeps the active cyan ring + glow visible despite the
 * unlayered `.neeko-option[aria-pressed="true"]` box-shadow rule in index.css.
 */
const ACTIVE_PRESET_STYLE: CSSProperties = {
  boxShadow:
    'inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 0 0 1px rgba(103, 232, 249, 0.6), 0 0 12px rgba(34, 211, 238, 0.3)',
};

/**
 * Compact floating glass quick-focus bar for 360° Free-Orbit mode.
 * Designed to sit cleanly above the bottom HUD bar on 390×844 portrait viewports
 * without overlapping TelemetryPill, ConnectionBadge, or bottom action pills.
 */
export function OrbitControlsBar({
  visible,
  activePreset,
  onSelectPreset,
  onExit,
}: OrbitControlsBarProps) {
  const { mounted } = usePresence(visible, MOTION_DURATION.exit);
  const [hintVisible, setHintVisible] = useState(false);

  useEffect(() => {
    if (!visible) {
      setHintVisible(false);
      return;
    }
    setHintVisible(true);
    const timer = window.setTimeout(() => {
      setHintVisible(false);
    }, 4500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [visible]);

  if (!mounted) return null;

  const leaving = !visible;
  const hintShown = hintVisible && !leaving;

  const stopPointer = (event: ReactPointerEvent) => {
    event.stopPropagation();
  };

  return (
    <div
      className={`pointer-events-none relative flex w-full flex-col items-end gap-1.5 sm:items-center ${
        leaving ? 'neeko-exit-down neeko-presence-exit' : 'neeko-enter-down'
      }`}
      aria-hidden={leaving}
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div
        className={`grid w-full transition-[grid-template-rows,opacity] duration-300 ease-out ${
          hintShown ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        }`}
        aria-hidden={!hintShown}
      >
        <div className="flex min-h-0 justify-end overflow-hidden sm:justify-center">
          <div className="neeko-pill-glass pointer-events-none mb-1.5 max-w-full whitespace-nowrap rounded-full border border-cyan-300/25 bg-slate-950/70 px-3 py-1 text-[10px] font-medium tracking-wide text-cyan-100/90 shadow-md">
            拖拽 360° 旋转 · 滚轮/双指缩放 · 右键/双指平移
          </div>
        </div>
      </div>

      <div
        role="toolbar"
        aria-label="自由视角快捷机位"
        className={`neeko-pill-glass flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-cyan-300/30 bg-slate-950/70 p-1 shadow-xl transition-[border-color,background-color,box-shadow] duration-200 sm:rounded-full ${
          leaving ? 'pointer-events-none' : 'pointer-events-auto'
        }`}
      >
        {ORBIT_PRESET_BUTTONS.map((btn) => {
          const active = activePreset === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              disabled={leaving}
              aria-pressed={active}
              onClick={() => onSelectPreset(btn.id)}
              style={active ? ACTIVE_PRESET_STYLE : undefined}
              className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                active
                  ? 'border-cyan-300/60 bg-cyan-400/25 text-cyan-50 hover:bg-cyan-400/30'
                  : 'border-transparent text-slate-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {btn.label}
            </button>
          );
        })}
        <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
        <button
          type="button"
          disabled={leaving}
          onClick={onExit}
          aria-label="退出自由视角"
          title="退出自由视角"
          className="neeko-option neeko-tap inline-flex items-center justify-center rounded-full bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-100 ring-1 ring-rose-300/35 hover:bg-rose-500/30 hover:ring-rose-300/60"
        >
          退出
        </button>
      </div>
    </div>
  );
}
