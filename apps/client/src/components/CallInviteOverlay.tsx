import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ActiveCallInvite } from '@neeko/protocol';
import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';
import { IconPhone, IconPhoneOff } from '../ui/icons.js';

interface CallInviteOverlayProps {
  readonly invite: ActiveCallInvite | null;
  readonly isOnline: boolean;
  readonly desktopRailOpen?: boolean;
  readonly onAccept: (invite: ActiveCallInvite) => void;
  readonly onDecline: (invite: ActiveCallInvite) => void;
}

type CallResponse = 'accept' | 'decline';

export function CallInviteOverlay({
  invite,
  isOnline,
  desktopRailOpen = false,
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
  const localResponding = responseCallIdRef.current === activeCallId ? responding : null;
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
      style={{ top: 'calc(var(--neeko-edge-top) + 3.25rem)' }}
      className={`pointer-events-none fixed inset-x-0 z-30 flex justify-center px-4 transition-[padding-right] duration-200 ease-out ${
        desktopRailOpen ? 'lg:pr-[calc(var(--neeko-rail-width)+var(--neeko-edge-x))]' : ''
      } ${leaving ? 'neeko-exit-down neeko-presence-exit' : 'neeko-enter-down'}`}
      aria-hidden={leaving}
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div
        role="dialog"
        aria-modal="false"
        aria-label="Neeko 主动来电"
        aria-busy={isResponding}
        className={`neeko-glass-strong w-full max-w-sm rounded-[24px] border-[var(--neeko-live-border)] p-4 ${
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
                <span
                  className="absolute inline-flex h-full w-full rounded-full opacity-60 animate-ping"
                  style={{ backgroundColor: 'var(--neeko-live)' }}
                />
              )}
              <span
                className="relative inline-flex h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: 'var(--neeko-live)' }}
              />
            </span>
            <span className="text-xs font-semibold tracking-tight text-[var(--neeko-ink)]">
              Neeko 主动来电
            </span>
          </div>
          <span className="font-mono text-[10px] tracking-wider text-[var(--neeko-live)] uppercase">
            VOICE CALL
          </span>
        </div>

        <p className="mt-2 text-[13px] leading-relaxed text-[var(--neeko-ink-secondary)]">
          {retainedInvite.content}
        </p>

        {!isOnline && (
          <p role="status" className="mt-2 text-[11px] text-[var(--neeko-warn)]">
            连接已断开，重连后可接听
          </p>
        )}

        <div className="mt-3.5 flex gap-2">
          <button
            type="button"
            disabled={controlsDisabled}
            aria-busy={localResponding === 'accept'}
            onClick={() => handleResponse('accept', onAccept)}
            className="neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--neeko-live)] px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-45"
          >
            {localResponding === 'accept' ? (
              <>
                <span className="neeko-spinner" aria-hidden="true" />
                <span>接通中…</span>
              </>
            ) : (
              <>
                <IconPhone size={14} />
                <span>接听语音</span>
              </>
            )}
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            aria-busy={localResponding === 'decline'}
            onClick={() => handleResponse('decline', onDecline)}
            className="neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--neeko-danger-border)] bg-[var(--neeko-danger-soft)] px-3.5 py-2 text-xs font-semibold text-[var(--neeko-danger)] disabled:opacity-45"
          >
            {localResponding === 'decline' ? (
              <>
                <span className="neeko-spinner" aria-hidden="true" />
                <span>稍后处理…</span>
              </>
            ) : (
              <>
                <IconPhoneOff size={14} />
                <span>稍后</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
