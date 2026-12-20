import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ApprovalDecision, DeferredApproval } from '@neeko/protocol';
import { MOTION_DURATION, usePresence, useRetainedValue } from '../ui/continuity.js';
import { IconCheck, IconClose } from '../ui/icons.js';

interface ApprovalCardOverlayProps {
  readonly pendingApprovals: readonly DeferredApproval[];
  readonly submittingIds: ReadonlySet<string>;
  readonly isOnline: boolean;
  readonly drawerOpen: boolean;
  readonly desktopRailOpen?: boolean;
  readonly onDecide: (approvalId: string, decision: ApprovalDecision) => boolean | void;
  readonly onExpandFromDrawer: () => void;
}

interface PendingDecision {
  readonly id: string;
  readonly decision: ApprovalDecision;
}

const RISK_STYLE: Record<
  DeferredApproval['riskLevel'],
  { readonly color: string; readonly bg: string; readonly border: string }
> = {
  low: {
    color: 'var(--neeko-live)',
    bg: 'var(--neeko-live-soft)',
    border: 'var(--neeko-live-border)',
  },
  medium: {
    color: 'var(--neeko-warn)',
    bg: 'var(--neeko-warn-soft)',
    border: 'var(--neeko-warn-border)',
  },
  high: {
    color: 'var(--neeko-danger)',
    bg: 'var(--neeko-danger-soft)',
    border: 'var(--neeko-danger-border)',
  },
  critical: {
    color: 'var(--neeko-danger)',
    bg: 'var(--neeko-danger-soft)',
    border: 'var(--neeko-danger-border)',
  },
};

export function ApprovalCardOverlay({
  pendingApprovals,
  submittingIds,
  isOnline,
  drawerOpen,
  desktopRailOpen = false,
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
        style={{ top: 'calc(var(--neeko-edge-top) + 3rem)' }}
        className={`pointer-events-none fixed inset-x-0 z-20 flex justify-center px-4 transition-[padding-right] duration-200 ease-out ${
          desktopRailOpen ? 'lg:pr-[calc(var(--neeko-rail-width)+var(--neeko-edge-x))]' : ''
        } ${leaving ? 'neeko-exit-down neeko-presence-exit' : 'neeko-enter-down'}`}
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
          className={`neeko-glass neeko-tap flex items-center gap-2 rounded-full border-[var(--neeko-warn-border)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--neeko-warn)] disabled:opacity-60 ${
            leaving ? 'pointer-events-none' : 'pointer-events-auto'
          }`}
        >
          <span
            className={`inline-block h-2 w-2 rounded-full ${isOnline ? 'animate-pulse' : ''}`}
            style={{ backgroundColor: 'var(--neeko-warn)' }}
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
  const risk = RISK_STYLE[top.riskLevel];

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
      className={`pointer-events-none fixed inset-x-0 z-30 flex justify-center px-4 transition-[bottom,padding-right] duration-200 ease-out ${
        desktopRailOpen ? 'lg:pr-[calc(var(--neeko-rail-width)+var(--neeko-edge-x))]' : ''
      } ${leaving ? 'neeko-exit-pop neeko-presence-exit' : 'neeko-enter-pop'}`}
      style={{ bottom: 'calc(var(--neeko-hud-height, 5.25rem) + 0.75rem)' }}
      aria-hidden={leaving}
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div
        ref={cardRef}
        role="region"
        aria-label="待审批操作"
        aria-busy={busy}
        className={`neeko-glass-strong w-full max-w-sm rounded-[22px] p-4 ${
          leaving ? 'pointer-events-none' : 'pointer-events-auto'
        }`}
      >
        <span role="status" aria-live="polite" className="sr-only">
          新的待审批操作：{top.summary}
        </span>
        <div key={top.id} className="neeko-content-enter">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase"
                style={{
                  color: risk.color,
                  backgroundColor: risk.bg,
                  borderColor: risk.border,
                }}
              >
                {top.riskLevel}
              </span>
              <span className="font-mono text-[11px] text-[var(--neeko-ink-muted)]">
                {top.actionType}
              </span>
            </div>
            {extraCount > 0 && (
              <span className="rounded-full bg-[var(--neeko-surface-subtle)] px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-[var(--neeko-ink-secondary)]">
                +{extraCount}
              </span>
            )}
          </div>

          <p className="mt-2 text-[13px] font-semibold leading-snug text-[var(--neeko-ink)]">
            {top.summary}
          </p>
          <p className="mt-1 truncate font-mono text-[11px] text-[var(--neeko-ink-muted)]">
            目标 · {top.target}
          </p>

          {!isOnline && (
            <p className="mt-1.5 text-[11px] text-[var(--neeko-warn)]">
              连接已断开，重连对齐后方可审批
            </p>
          )}

          <div className="mt-3.5 flex gap-2">
            <button
              type="button"
              disabled={disabled}
              aria-busy={approveBusy}
              onClick={() => handleDecision('approved')}
              className="neeko-btn-accent neeko-option neeko-tap inline-flex flex-1 items-center justify-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold disabled:opacity-45"
            >
              {approveBusy ? (
                <>
                  <span className="neeko-spinner" aria-hidden="true" />
                  <span>{approveExecuting ? '执行中…' : '提交中…'}</span>
                </>
              ) : (
                <>
                  <IconCheck size={14} />
                  <span>批准执行</span>
                </>
              )}
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-busy={rejectBusy}
              onClick={() => handleDecision('rejected')}
              className="neeko-chip neeko-option neeko-tap inline-flex items-center justify-center gap-1 rounded-full px-4 py-2 text-xs font-medium disabled:opacity-45"
            >
              {rejectBusy ? (
                <>
                  <span className="neeko-spinner" aria-hidden="true" />
                  <span>提交中…</span>
                </>
              ) : (
                <>
                  <IconClose size={13} />
                  <span>拒绝</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
