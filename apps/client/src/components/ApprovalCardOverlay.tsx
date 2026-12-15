import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ApprovalDecision, DeferredApproval } from '@neeko/protocol';
import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';

interface ApprovalCardOverlayProps {
  pendingApprovals: readonly DeferredApproval[];
  submittingIds: ReadonlySet<string>;
  isOnline: boolean;
  drawerOpen: boolean;
  onDecide: (approvalId: string, decision: ApprovalDecision) => boolean | void;
  onExpandFromDrawer: () => void;
}

interface PendingDecision {
  readonly id: string;
  readonly decision: ApprovalDecision;
}

const RISK_BADGE: Record<DeferredApproval['riskLevel'], string> = {
  low: 'bg-sky-500/25 text-sky-200 border-sky-400/30',
  medium: 'bg-amber-500/25 text-amber-200 border-amber-400/30',
  high: 'bg-rose-500/25 text-rose-200 border-rose-400/35',
  critical: 'bg-red-500/30 text-red-100 border-rose-400/45',
};

export function ApprovalCardOverlay({
  pendingApprovals,
  submittingIds,
  isOnline,
  drawerOpen,
  onDecide,
  onExpandFromDrawer,
}: ApprovalCardOverlayProps) {
  const queueOpen = pendingApprovals.length > 0;
  const { mounted } = usePresence(queueOpen, MOTION_DURATION.exit);
  const top = useRetainedValue(pendingApprovals[0] ?? null);
  const [pendingDecision, setPendingDecision] = useState<PendingDecision | null>(null);
  const submittedRef = useRef<PendingDecision | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const topId = top?.id ?? null;

  useEffect(() => {
    submittedRef.current = null;
    setPendingDecision((previous) =>
      previous !== null && previous.id !== topId ? null : previous,
    );
  }, [topId]);

  useEffect(() => {
    if (!isOnline) {
      submittedRef.current = null;
      setPendingDecision(null);
    }
  }, [isOnline]);

  // Publish the live card height so the toast lane can sit above it (and glide
  // with it) instead of painting over the decision buttons.
  useEffect(() => {
    if (!mounted || topId === null || drawerOpen) return;
    const el = cardRef.current;
    if (!el) return;
    const root = document.documentElement;
    const applyHeight = () => {
      const height = Math.ceil(el.offsetHeight);
      if (height > 0) root.style.setProperty('--neeko-approval-height', `${height}px`);
    };
    applyHeight();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(applyHeight);
      observer.observe(el);
    }
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--neeko-approval-height');
    };
  }, [mounted, topId, drawerOpen]);

  if (!mounted || !top) return null;

  const leaving = !queueOpen;
  const count = Math.max(pendingApprovals.length, top ? 1 : 0);
  const extraCount = count - 1;

  const stopPointer = (event: ReactPointerEvent) => {
    event.stopPropagation();
  };

  if (drawerOpen) {
    return (
      <div
        className={`pointer-events-none fixed top-0 right-4 z-20 neeko-safe-top ${
          leaving ? 'neeko-exit-down neeko-presence-exit' : 'neeko-enter-down'
        }`}
        aria-hidden={leaving}
        onPointerDown={stopPointer}
      >
        <button
          type="button"
          disabled={leaving}
          onClick={onExpandFromDrawer}
          aria-label={
            isOnline
              ? `展开待审批队列，共 ${count} 项待审批`
              : `展开待审批队列，共 ${count} 项待审批，当前离线`
          }
          className={`neeko-pill-glass neeko-tap mt-[3.75rem] flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-slate-950/75 px-3.5 py-1.5 text-[11px] font-semibold text-amber-100 shadow-lg transition-colors enabled:hover:border-amber-200/60 enabled:hover:bg-slate-900/80 disabled:opacity-60 ${
            leaving ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <span
            className={`inline-block h-2 w-2 rounded-full transition-colors ${
              isOnline
                ? 'bg-amber-400 animate-pulse'
                : 'bg-amber-400/60 ring-2 ring-amber-400/15'
            }`}
            aria-hidden="true"
          />
          <span>{isOnline ? `待审批 (${count})` : `待审批 (${count}) · 离线`}</span>
        </button>
      </div>
    );
  }

  const localDecision =
    pendingDecision !== null && pendingDecision.id === top.id ? pendingDecision : null;
  const serverExecuting = top.status === 'executing';
  const busy = localDecision !== null || submittingIds.has(top.id) || serverExecuting;
  const disabled = !isOnline || busy || leaving;

  const approvedLocally = localDecision?.decision === 'approved';
  const rejectedLocally = localDecision?.decision === 'rejected';
  const approveExecuting = serverExecuting && !rejectedLocally;
  const approveBusy = approvedLocally || (serverExecuting && localDecision === null);
  const rejectBusy = rejectedLocally;

  const handleDecision = (decision: ApprovalDecision) => {
    if (leaving || !isOnline) return;
    if (submittedRef.current?.id === top.id) return;
    if (submittingIds.has(top.id) || top.status === 'executing') return;
    const next: PendingDecision = { id: top.id, decision };
    submittedRef.current = next;
    setPendingDecision(next);
    const sent = onDecide(top.id, decision);
    if (sent === false) {
      submittedRef.current = null;
      setPendingDecision(null);
    }
  };

  return (
    <div
      className={`pointer-events-none fixed inset-x-0 z-30 flex justify-center px-4 transition-[bottom] duration-200 ease-out ${
        leaving ? 'neeko-exit-pop neeko-presence-exit' : 'neeko-enter-pop'
      }`}
      style={{ bottom: 'calc(var(--neeko-hud-height, 6rem) + 0.5rem)' }}
      aria-hidden={leaving}
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div
        ref={cardRef}
        role="region"
        aria-label="待审批操作"
        aria-busy={busy}
        className={`neeko-pill-glass w-full max-w-sm rounded-2xl border border-white/15 bg-slate-950/80 p-3 shadow-2xl ring-1 ring-inset ring-white/10 ${
          leaving ? 'pointer-events-none' : 'pointer-events-auto'
        }`}
      >
        <span role="status" aria-live="polite" className="sr-only">
          新的待审批操作：{top.summary}
        </span>
        <div key={top.id} className="neeko-content-enter">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${RISK_BADGE[top.riskLevel]}`}
              >
                {top.riskLevel}
              </span>
              <span className="font-mono text-[10px] text-slate-300">{top.actionType}</span>
            </div>
            {extraCount > 0 && (
              <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-medium text-slate-200">
                +{extraCount} 队列
              </span>
            )}
          </div>

          <p className="mt-1.5 text-xs font-medium leading-snug text-slate-100">{top.summary}</p>
          <p className="mt-0.5 truncate font-mono text-[10px] text-slate-400">目标: {top.target}</p>

          {!isOnline && (
            <p className="mt-1.5 text-[10px] text-amber-300">连接已断开，重连对齐后方可审批</p>
          )}

          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              disabled={disabled}
              aria-busy={approveBusy}
              onClick={() => handleDecision('approved')}
              className="neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] enabled:hover:bg-indigo-400 disabled:opacity-45"
            >
              {approveBusy ? (
                <>
                  <span className="neeko-spinner" aria-hidden="true" />
                  <span>{approveExecuting ? '执行中…' : '提交中…'}</span>
                </>
              ) : (
                '批准执行'
              )}
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-busy={rejectBusy}
              onClick={() => handleDecision('rejected')}
              className="neeko-option neeko-tap inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-3.5 py-1.5 text-xs font-medium text-slate-200 enabled:hover:border-white/25 enabled:hover:bg-white/15 disabled:opacity-45"
            >
              {rejectBusy ? (
                <>
                  <span className="neeko-spinner" aria-hidden="true" />
                  <span>提交中…</span>
                </>
              ) : (
                '拒绝'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
