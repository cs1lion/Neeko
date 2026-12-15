import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ActiveCallInvite } from '@neeko/protocol';
import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';

interface CallInviteOverlayProps {
  invite: ActiveCallInvite | null;
  isOnline: boolean;
  onAccept: (invite: ActiveCallInvite) => void;
  onDecline: (invite: ActiveCallInvite) => void;
}

type CallResponse = 'accept' | 'decline';

export function CallInviteOverlay({
  invite,
  isOnline,
  onAccept,
  onDecline,
}: CallInviteOverlayProps) {
  const open = invite !== null;
  const { mounted } = usePresence(open, MOTION_DURATION.exit);
  const retainedInvite = useRetainedValue(invite);
  const [responding, setResponding] = useState<CallResponse | null>(null);
  const respondedCallIdRef = useRef<string | null>(null);
  const responseCallIdRef = useRef<string | null>(null);
  const inviteCallId = invite?.callId ?? null;

  useEffect(() => {
    respondedCallIdRef.current = null;
    responseCallIdRef.current = null;
    setResponding(null);
  }, [inviteCallId]);

  // Fallback unlock if a response never resolves server-side: let the user retry
  // instead of leaving the invite buttons optimistically wedged.
  useEffect(() => {
    if (!responding || inviteCallId === null || responseCallIdRef.current !== inviteCallId) return;
    const callId = inviteCallId;
    const timer = window.setTimeout(() => {
      if (responseCallIdRef.current !== callId) return;
      respondedCallIdRef.current = null;
      responseCallIdRef.current = null;
      setResponding(null);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [responding, inviteCallId]);

  if (!mounted || !retainedInvite) return null;

  const leaving = !open;
  const activeCallId = retainedInvite.callId;
  const localResponding =
    responseCallIdRef.current === activeCallId ? responding : null;
  const isResponding = localResponding !== null;
  const controlsDisabled = !isOnline || leaving || isResponding;
  const pulseOnline = isOnline && !isResponding && !leaving;

  const stopPointer = (event: ReactPointerEvent) => {
    event.stopPropagation();
  };

  const handleResponse = (choice: CallResponse, action: (target: ActiveCallInvite) => void) => {
    if (!isOnline || leaving) return;
    if (respondedCallIdRef.current === activeCallId) return;
    if (responseCallIdRef.current === activeCallId && responding !== null) return;
    respondedCallIdRef.current = activeCallId;
    responseCallIdRef.current = activeCallId;
    setResponding(choice);
    action(retainedInvite);
  };

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 top-12 z-30 flex justify-center px-4 neeko-safe-top ${
        leaving ? 'neeko-exit-down neeko-presence-exit' : 'neeko-enter-down'
      }`}
      aria-hidden={leaving}
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div
        role="dialog"
        aria-modal="false"
        aria-label="Neeko 主动来电"
        aria-busy={isResponding}
        className={`neeko-pill-glass w-full max-w-sm rounded-3xl border border-emerald-300/35 bg-slate-950/80 p-3.5 shadow-2xl ring-1 ring-inset ring-white/10 ${
          leaving ? 'pointer-events-none' : 'pointer-events-auto'
        }`}
      >
        <span role="alert" className="sr-only">
          Neeko 主动来电：{retainedInvite.content}
        </span>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="relative inline-flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
              {pulseOnline && (
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400/70 animate-ping" />
              )}
              <span
                className={`relative inline-flex h-2.5 w-2.5 rounded-full transition-colors ${
                  isOnline ? 'bg-emerald-400' : 'bg-emerald-400/50'
                }`}
              />
            </span>
            <span className="text-xs font-semibold tracking-wide text-emerald-200">
              Neeko 主动来电中…
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">语音来电</span>
        </div>

        <p className="mt-1.5 text-xs leading-relaxed text-slate-100">{retainedInvite.content}</p>

        {!isOnline && (
          <p
            role="status"
            className="mt-2 flex items-center gap-1.5 text-[10px] leading-snug text-amber-200/90"
          >
            <span
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300/80"
              aria-hidden="true"
            />
            <span>连接已断开，重连后可接听</span>
          </p>
        )}

        <div className="mt-3 flex gap-2.5">
          <button
            type="button"
            disabled={controlsDisabled}
            aria-busy={localResponding === 'accept'}
            onClick={() => handleResponse('accept', onAccept)}
            className="neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-emerald-500 px-3 py-2 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] ring-1 ring-emerald-300/40 enabled:hover:bg-emerald-400 disabled:opacity-45"
          >
            {localResponding === 'accept' ? (
              <>
                <span className="neeko-spinner" aria-hidden="true" />
                <span>接通中…</span>
              </>
            ) : (
              '接听语音'
            )}
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            aria-busy={localResponding === 'decline'}
            onClick={() => handleResponse('decline', onDecline)}
            className="neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-2xl border border-rose-300/35 bg-rose-500/25 px-3 py-2 text-xs font-semibold text-rose-100 enabled:hover:border-rose-300/55 enabled:hover:bg-rose-500/35 disabled:opacity-45"
          >
            {localResponding === 'decline' ? (
              <>
                <span className="neeko-spinner" aria-hidden="true" />
                <span>稍后处理…</span>
              </>
            ) : (
              '挂断 / 稍后'
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
