import type { ActiveCallInvite } from '@neeko/protocol';

interface CallInviteOverlayProps {
  invite: ActiveCallInvite | null;
  isOnline: boolean;
  onAccept: (invite: ActiveCallInvite) => void;
  onDecline: (invite: ActiveCallInvite) => void;
}

export function CallInviteOverlay({
  invite,
  isOnline,
  onAccept,
  onDecline,
}: CallInviteOverlayProps) {
  if (!invite) return null;

  const stopPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      className="pointer-events-none fixed inset-x-0 top-12 z-30 flex justify-center px-4 neeko-safe-top"
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div className="neeko-pill-glass pointer-events-auto w-full max-w-sm rounded-3xl border border-emerald-300/35 bg-slate-950/75 p-3.5 shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-400 animate-ping" />
            <span className="text-xs font-semibold tracking-wide text-emerald-200">
              Neeko 主动来电中…
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">语音来电</span>
        </div>

        <p className="mt-1.5 text-xs leading-relaxed text-slate-100">{invite.content}</p>

        <div className="mt-3 flex gap-2.5">
          <button
            type="button"
            disabled={!isOnline}
            onClick={() => onAccept(invite)}
            className="flex-1 rounded-2xl bg-emerald-500 py-2 text-xs font-semibold text-white shadow active:scale-[0.98] disabled:opacity-45"
          >
            接听语音
          </button>
          <button
            type="button"
            disabled={!isOnline}
            onClick={() => onDecline(invite)}
            className="flex-1 rounded-2xl border border-rose-300/35 bg-rose-500/25 py-2 text-xs font-semibold text-rose-100 active:scale-[0.98] disabled:opacity-45"
          >
            挂断 / 稍后
          </button>
        </div>
      </div>
    </div>
  );
}
