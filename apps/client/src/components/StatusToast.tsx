import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';

export interface ToastMessage {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

interface StatusToastProps {
  toast: ToastMessage | null;
  drawerOpen: boolean;
}

export function StatusToast({ toast, drawerOpen }: StatusToastProps) {
  const { mounted, exiting } = usePresence(toast !== null, MOTION_DURATION.exit);
  const active = useRetainedValue(toast);

  if (!mounted || !active) return null;

  const tone =
    active.kind === 'error'
      ? 'border-rose-400/40 bg-rose-950/80 text-rose-100'
      : active.kind === 'success'
        ? 'border-emerald-400/35 bg-emerald-950/80 text-emerald-100'
        : 'border-indigo-300/30 bg-slate-950/80 text-slate-100';

  const dotTone =
    active.kind === 'error'
      ? 'bg-rose-400'
      : active.kind === 'success'
        ? 'bg-emerald-400'
        : 'bg-indigo-300';

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4"
      style={{
        // Lanes: above a sheet when one is open, otherwise above the HUD dock
        // and any live approval card (its measured height), so the toast never
        // paints over the Approve / Reject buttons.
        paddingBottom: drawerOpen
          ? 'calc(clamp(300px, 46dvh, 450px) + 0.75rem)'
          : 'calc(var(--neeko-hud-height, 6rem) + var(--neeko-approval-height, 0px) + 0.75rem)',
        transition: 'padding-bottom var(--neeko-base) var(--neeko-ease-out)',
      }}
    >
      <div
        key={active.id}
        role={active.kind === 'error' ? 'alert' : 'status'}
        aria-live={active.kind === 'error' ? 'assertive' : 'polite'}
        aria-atomic="true"
        className={`neeko-pill-glass flex max-w-sm items-center justify-center gap-2 rounded-2xl border px-3.5 py-2 text-center text-xs leading-relaxed shadow-xl ${
          exiting ? 'neeko-exit-toast' : 'neeko-enter-toast'
        } ${tone}`}
      >
        <span
          aria-hidden="true"
          className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-200 ${dotTone}`}
        />
        <span className="min-w-0 text-center">{active.text}</span>
      </div>
    </div>
  );
}
