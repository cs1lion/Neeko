import { useRef } from 'react';
import { useEscapeToClose, useFocusReturn, useFocusTrap } from '../ui/continuity.js';
import { IconClose } from '../ui/icons.js';
import { NEEKO_SHORTCUT_ITEMS } from '../ui/shortcuts.js';

interface ShortcutGuideOverlayProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Refined Porcelain Cream keyboard shortcut cheatsheet modal for desktop power users.
 * Triggered by `?` or the subtle keyboard button in the top-right utility bar.
 */
export function ShortcutGuideOverlay({ open, onClose }: ShortcutGuideOverlayProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(open, dialogRef);
  useFocusReturn(open);
  useEscapeToClose(open, onClose);

  if (!open) return null;

  const viewItems = NEEKO_SHORTCUT_ITEMS.filter((item) => item.category === 'view');
  const controlItems = NEEKO_SHORTCUT_ITEMS.filter((item) => item.category === 'control');

  return (
    <div
      style={{ backgroundColor: 'var(--neeko-backdrop-scrim)' }}
      className="neeko-enter-fade fixed inset-0 z-50 flex items-center justify-center px-4 backdrop-blur-sm"
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="neeko-shortcuts-title"
        className="neeko-glass-strong neeko-enter-pop w-full max-w-[460px] rounded-[26px] p-5 text-[var(--neeko-ink)] shadow-[var(--neeko-shadow-lg)]"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2
                id="neeko-shortcuts-title"
                className="text-sm font-semibold tracking-tight text-[var(--neeko-ink)]"
              >
                键盘快捷键速查
              </h2>
              <span className="rounded-full bg-[var(--neeko-accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--neeko-accent)]">
                Desktop
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-[var(--neeko-ink-muted)]">
              在非输入状态下随时按下单键，快速掌控舞台与视效
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快捷键速查表"
            className="neeko-btn-ghost neeko-tap inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
          >
            <IconClose size={15} />
          </button>
        </div>

        <div className="neeko-divider-h my-3.5" />

        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
              视图与舞台
            </div>
            <div className="space-y-1">
              {viewItems.map((item) => (
                <div
                  key={item.keycap}
                  className="flex items-center justify-between gap-3 rounded-2xl px-2.5 py-1.5 transition-colors hover:bg-[var(--neeko-chip-bg)]"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--neeko-ink)]">{item.label}</div>
                    <div className="truncate text-[11px] text-[var(--neeko-ink-muted)]">
                      {item.description}
                    </div>
                  </div>
                  <kbd className="inline-flex h-7 min-w-[2.1rem] shrink-0 items-center justify-center rounded-[10px] border border-[var(--neeko-border-strong)] bg-[var(--neeko-chip-bg)] px-2 font-mono text-[11px] font-semibold text-[var(--neeko-ink)] shadow-[inset_0_-1px_0_var(--neeko-border)]">
                    {item.keycap}
                  </kbd>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
              互动与声音控制
            </div>
            <div className="space-y-1">
              {controlItems.map((item) => (
                <div
                  key={item.keycap}
                  className="flex items-center justify-between gap-3 rounded-2xl px-2.5 py-1.5 transition-colors hover:bg-[var(--neeko-chip-bg)]"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[var(--neeko-ink)]">{item.label}</div>
                    <div className="truncate text-[11px] text-[var(--neeko-ink-muted)]">
                      {item.description}
                    </div>
                  </div>
                  <kbd className="inline-flex h-7 min-w-[2.1rem] shrink-0 items-center justify-center rounded-[10px] border border-[var(--neeko-border-strong)] bg-[var(--neeko-chip-bg)] px-2 font-mono text-[11px] font-semibold text-[var(--neeko-ink)] shadow-[inset_0_-1px_0_var(--neeko-border)]">
                    {item.keycap}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="neeko-divider-h mt-4 mb-3" />

        <div className="flex items-center justify-between text-[11px] text-[var(--neeko-ink-muted)]">
          <span>3D 房间支持直接点击家具互动，长按 2D 画布可摸头</span>
          <button
            type="button"
            onClick={onClose}
            className="neeko-chip neeko-option neeko-tap rounded-full px-3 py-1 text-[11px] font-medium"
          >
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
