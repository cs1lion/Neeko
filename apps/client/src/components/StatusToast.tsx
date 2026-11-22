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
  if (!toast) return null;

  const tone =
    toast.kind === 'error'
      ? 'border-rose-400/40 bg-rose-950/80 text-rose-100'
      : toast.kind === 'success'
        ? 'border-emerald-400/35 bg-emerald-950/80 text-emerald-100'
        : 'border-indigo-300/30 bg-slate-950/80 text-slate-100';

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 z-40 flex justify-center px-4 transition-all duration-200 ${
        drawerOpen ? 'bottom-[46dvh]' : 'bottom-20'
      }`}
    >
      <div
        className={`neeko-pill-glass max-w-sm rounded-2xl border px-3.5 py-2 text-center text-xs leading-relaxed shadow-xl ${tone}`}
      >
        {toast.text}
      </div>
    </div>
  );
}
