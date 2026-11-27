import { useEffect, useState } from 'react';
import type { OrbitFocusPreset } from '../engine/orbit-camera.js';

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

  if (!visible) return null;

  const stopPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      className="pointer-events-none flex w-full flex-col items-end gap-1.5 sm:items-center"
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div
        className={`neeko-pill-glass rounded-full border border-cyan-300/25 bg-slate-950/70 px-3 py-1 text-[10px] font-medium tracking-wide text-cyan-100/90 shadow-md transition-opacity duration-500 ${
          hintVisible ? 'opacity-100' : 'opacity-0'
        }`}
        aria-hidden={!hintVisible}
      >
        拖拽 360° 旋转 · 滚轮/双指缩放 · 右键/双指平移
      </div>

      <div
        role="toolbar"
        aria-label="自由视角快捷机位"
        className="neeko-pill-glass pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-2xl border border-cyan-300/30 bg-slate-950/70 p-1 shadow-xl sm:rounded-full"
      >
        {ORBIT_PRESET_BUTTONS.map((btn) => {
          const active = activePreset === btn.id;
          return (
            <button
              key={btn.id}
              type="button"
              onClick={() => onSelectPreset(btn.id)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-all active:scale-95 ${
                active
                  ? 'bg-cyan-400/25 text-cyan-100 ring-1 ring-cyan-300/60 shadow-[0_0_12px_rgba(34,211,238,0.3)]'
                  : 'text-slate-200 hover:bg-white/10'
              }`}
            >
              {btn.label}
            </button>
          );
        })}
        <span className="mx-0.5 h-3.5 w-px bg-white/15" aria-hidden="true" />
        <button
          type="button"
          onClick={onExit}
          className="rounded-full bg-rose-500/20 px-2.5 py-1 text-[11px] font-medium text-rose-100 ring-1 ring-rose-300/35 transition-all hover:bg-rose-500/30 active:scale-95"
        >
          退出
        </button>
      </div>
    </div>
  );
}
