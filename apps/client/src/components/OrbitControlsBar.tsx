import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { OrbitFocusPreset } from '../engine/orbit-camera.js';
import { MOTION_DURATION, usePresence } from '../ui/continuity.js';
import { IconClose } from '../ui/icons.js';

interface OrbitControlsBarProps {
  readonly visible: boolean;
  readonly activePreset: OrbitFocusPreset | null;
  readonly onSelectPreset: (preset: OrbitFocusPreset) => void;
  readonly onExit: () => void;
}

const ORBIT_PRESET_BUTTONS: readonly { id: OrbitFocusPreset; label: string }[] = [
  { id: 'avatar', label: '看 Neeko' },
  { id: 'room', label: '全景' },
  { id: 'desk', label: '工位' },
  { id: 'sofa', label: '沙发' },
  { id: 'door_window', label: '门窗' },
];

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
      className={`pointer-events-none relative flex w-full flex-col items-center gap-1.5 ${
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
        <div className="flex min-h-0 justify-center overflow-hidden">
          <div className="neeko-glass pointer-events-none mb-1 max-w-full rounded-full px-3 py-1 text-center text-[10px] font-medium tracking-wide text-[var(--neeko-ink-secondary)] sm:whitespace-nowrap">
            拖拽 360° 旋转 · 滚轮/双指缩放 · 右键/双指平移
          </div>
        </div>
      </div>

      <div
        role="toolbar"
        aria-label="自由视角快捷机位"
        className={`neeko-glass flex max-w-full flex-wrap items-center justify-center gap-1 rounded-full p-1 ${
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
              className={`neeko-option neeko-tap inline-flex items-center justify-center rounded-full px-3 py-1.5 text-[11px] font-medium ${
                active ? 'neeko-btn-accent' : 'neeko-btn-ghost'
              }`}
            >
              {btn.label}
            </button>
          );
        })}
        <span className="neeko-divider-v mx-0.5 h-4" aria-hidden="true" />
        <button
          type="button"
          disabled={leaving}
          onClick={onExit}
          aria-label="退出自由视角"
          title="退出自由视角"
          className="neeko-option neeko-tap inline-flex items-center justify-center gap-1 rounded-full px-2.5 py-1.5 text-[11px] font-medium text-[var(--neeko-danger)] hover:bg-[var(--neeko-danger-soft)]"
        >
          <IconClose size={13} />
          <span>退出</span>
        </button>
      </div>
    </div>
  );
}
