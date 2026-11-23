import type { ApprovalDecision, DeferredApproval } from '@neeko/protocol';

interface ApprovalCardOverlayProps {
  pendingApprovals: readonly DeferredApproval[];
  submittingIds: ReadonlySet<string>;
  isOnline: boolean;
  drawerOpen: boolean;
  onDecide: (approvalId: string, decision: ApprovalDecision) => void;
  onExpandFromDrawer: () => void;
}

const RISK_BADGE: Record<DeferredApproval['riskLevel'], string> = {
  low: 'bg-sky-500/25 text-sky-200 border-sky-400/30',
  medium: 'bg-amber-500/25 text-amber-200 border-amber-400/30',
  high: 'bg-rose-500/25 text-rose-200 border-rose-400/35',
  critical: 'bg-red-500/30 text-red-100 border-red-400/45',
};

export function ApprovalCardOverlay({
  pendingApprovals,
  submittingIds,
  isOnline,
  drawerOpen,
  onDecide,
  onExpandFromDrawer,
}: ApprovalCardOverlayProps) {
  const top = pendingApprovals[0];
  if (!top) return null;

  const stopPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  if (drawerOpen) {
    return (
      <div
        className="pointer-events-none fixed top-11 right-4 z-20 neeko-safe-top"
        onPointerDown={stopPointer}
      >
        <button
          type="button"
          onClick={onExpandFromDrawer}
          className="neeko-pill-glass pointer-events-auto flex items-center gap-1.5 rounded-full border border-amber-300/40 bg-slate-950/75 px-3 py-1.5 text-[11px] font-semibold text-amber-100 shadow-lg active:scale-95"
        >
          <span className="inline-block h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
          <span>待审批 ({pendingApprovals.length})</span>
        </button>
      </div>
    );
  }

  const isBusy = submittingIds.has(top.id) || top.status === 'executing';
  const disabled = !isOnline || isBusy;
  const extraCount = pendingApprovals.length - 1;

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-14 z-20 flex justify-center px-4 neeko-safe-bottom"
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
    >
      <div className="neeko-pill-glass pointer-events-auto w-full max-w-sm rounded-2xl border border-white/15 bg-slate-950/75 p-3 shadow-2xl">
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
            onClick={() => onDecide(top.id, 'approved')}
            className="flex-1 rounded-xl bg-indigo-500 py-1.5 text-xs font-semibold text-white transition-opacity active:scale-[0.98] disabled:opacity-45"
          >
            {isBusy ? '执行中…' : '批准执行'}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onDecide(top.id, 'rejected')}
            className="rounded-xl border border-white/15 bg-white/10 px-3.5 py-1.5 text-xs font-medium text-slate-200 active:scale-[0.98] disabled:opacity-45"
          >
            拒绝
          </button>
        </div>
      </div>
    </div>
  );
}
