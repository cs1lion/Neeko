import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';

export interface ToastMessage {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface StatusToastProps {
  readonly toast: ToastMessage | null;
  readonly drawerOpen: boolean;
  readonly isDesktop?: boolean;
}

export function StatusToast({ toast, drawerOpen, isDesktop = false }: StatusToastProps) {
  const { mounted, exiting } = usePresence(toast !== null, MOTION_DURATION.exit);
  const active = useRetainedValue(toast);

  if (!mounted || !active) return null;

  const indicatorColor =
    active.kind === 'error'
      ? 'var(--neeko-danger)'
      : active.kind === 'success'
        ? 'var(--neeko-live)'
        : 'var(--neeko-accent)';

  const borderColor =
    active.kind === 'error'
      ? 'var(--neeko-danger-border)'
      : active.kind === 'success'
        ? 'var(--neeko-live-border)'
        : 'var(--neeko-border-strong)';

  // On desktop, CreatorDrawer is a right-side floating rail, so toast stays calmly above the centered dock
  // (shifted horizontally to stay optically centered over the visible stage).
  // On mobile, CreatorDrawer is a bottom sheet, so toast elevates cleanly above it.
  const mobileSheetLane = drawerOpen && !isDesktop;

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4 transition-[padding-bottom,padding-right] duration-200 ease-out ${
        drawerOpen && isDesktop
          ? 'lg:pr-[calc(var(--neeko-rail-width)+var(--neeko-edge-x))]'
          : ''
      }`}
      style={{
        paddingBottom: mobileSheetLane
          ? 'calc(clamp(320px, 54dvh, 520px) + 0.75rem)'
          : 'calc(var(--neeko-hud-height, 5.25rem) + var(--neeko-approval-height, 0px) + 0.75rem)',
      }}
    >
      <div
        key={active.id}
        role={active.kind === 'error' ? 'alert' : 'status'}
        aria-live={active.kind === 'error' ? 'assertive' : 'polite'}
        aria-atomic="true"
        style={{ borderColor }}
        className={`neeko-glass-strong flex max-w-sm items-center justify-center gap-2 rounded-full px-4 py-2 text-center text-xs font-medium leading-relaxed text-[var(--neeko-ink)] ${
          exiting ? 'neeko-exit-toast' : 'neeko-enter-toast'
        }`}
      >
        <span
          aria-hidden="true"
          className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: indicatorColor }}
        />
        <span className="min-w-0 text-center">{active.text}</span>
      </div>
    </div>
  );
}
