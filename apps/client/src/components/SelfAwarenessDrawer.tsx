import { useEffect, useRef, useState } from 'react';
import type { IntrospectionReply, SelfAwarenessView } from '@neeko/protocol';
import { useEscapeToClose, useFocusReturn } from '../ui/continuity.js';

interface SelfAwarenessDrawerProps {
  open: boolean;
  exiting?: boolean;
  isOnline: boolean;
  loading: boolean;
  view: SelfAwarenessView | null;
  reply: IntrospectionReply | null;
  replyLoading: boolean;
  onAsk: (question: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}

const AXIS_LABEL: Record<string, string> = {
  identity: '身份',
  preference: '偏好',
  stance: '立场',
  capability_boundary: '能力边界',
  relationship: '关系',
};

const IDEA_STATUS_LABEL: Record<string, string> = {
  drafted: '待处理',
  acted: '已行动',
  skipped: '搁置',
};

const APPROVAL_STATUS_LABEL: Record<string, string> = {
  pending: '待审批',
  executing: '执行中',
  executed: '已放行',
  rejected: '已拒绝',
  expired: '已过期',
  failed: '失败',
};

const HISTORY_SOURCE_LABEL: Record<string, string> = {
  dreaming: '复盘写回',
  extracted: 'LLM 抽取',
  rollback: '回退',
};

const SIGN = (value: number): string => (value >= 0 ? `+${value.toFixed(2)}` : value.toFixed(2));

/**
 * Read-only self-awareness sheet: grounded profile with provenance, current
 * inner state, idea book, proactive gate status, and a deterministic
 * first-person introspection reply.
 */
export function SelfAwarenessDrawer({
  open,
  exiting = false,
  isOnline,
  loading,
  view,
  reply,
  replyLoading,
  onAsk,
  onRefresh,
  onClose,
}: SelfAwarenessDrawerProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const [question, setQuestion] = useState('');

  useEscapeToClose(open, onClose);
  useFocusReturn(open);

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open && !exiting) return null;

  const stopCanvasPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  const entries = view?.profile.entries ?? [];
  const ideas = view?.ideas ?? [];
  const mood = view?.introspection.mood ?? null;
  const loops = view?.introspection.openLoops ?? [];
  const gate = view?.gate ?? null;
  const residue = view?.residue ?? null;
  const proactiveApprovals = view?.proactiveApprovals ?? [];
  const profileHistory = view?.profileHistory ?? [];

  const submit = () => {
    const trimmed = question.trim();
    if (!trimmed || replyLoading) return;
    onAsk(trimmed);
  };

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label="自我认知"
      aria-hidden={exiting || undefined}
      inert={exiting ? true : undefined}
      className={`neeko-drawer-sheet fixed inset-x-0 bottom-0 z-40 mx-auto flex h-[52dvh] max-h-[520px] min-h-[320px] w-full max-w-3xl flex-col rounded-t-3xl border-t border-white/15 bg-slate-950/82 shadow-2xl neeko-safe-bottom ${
        exiting ? 'neeko-exit-sheet neeko-presence-exit' : 'neeko-enter-sheet'
      }`}
      onPointerDown={stopCanvasPointer}
      onPointerMove={stopCanvasPointer}
      onPointerUp={stopCanvasPointer}
      onPointerCancel={stopCanvasPointer}
    >
      <div className="shrink-0 px-4 pt-2.5 pb-2">
        <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-white/25" />
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-fuchsia-400" />
            <h2 className="truncate text-sm font-semibold text-white">自我认知 · NEEKO</h2>
            <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-slate-300">
              {isOnline ? '实时只读' : '离线示例'}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isOnline && (
              <button
                type="button"
                disabled={loading}
                aria-busy={loading}
                onClick={onRefresh}
                className="neeko-option neeko-tap inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/12 bg-white/8 px-2.5 py-1 text-xs font-medium text-slate-200 enabled:hover:bg-white/15 disabled:opacity-50"
              >
                {loading ? (
                  <>
                    <span className="neeko-spinner" aria-hidden="true" />
                    <span>同步中…</span>
                  </>
                ) : (
                  '刷新'
                )}
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="收起自我认知"
              className="neeko-option neeko-tap inline-flex items-center justify-center rounded-xl border border-white/12 bg-white/8 px-2.5 py-1 text-xs font-medium text-slate-200 enabled:hover:bg-white/15"
            >
              收起
            </button>
          </div>
        </div>
      </div>

      <div
        className="neeko-drawer-scroll flex-1 space-y-3 overflow-y-auto px-4 pb-4 pt-1"
        style={{ overscrollBehavior: 'contain' }}
        aria-busy={loading}
      >
        <div className="neeko-content-enter space-y-3">
          {/* Current inner state */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-300">此刻内心</div>
            {mood ? (
              <div className="flex flex-wrap gap-1.5">
                <span className="mood-chip">愉悦 {mood.valence.toFixed(2)}</span>
                <span className="mood-chip">兴奋 {mood.arousal.toFixed(2)}</span>
                <span className="mood-chip">亲近感 {mood.affection.toFixed(2)}</span>
                {mood.activeMoment && (
                  <span className="mood-chip mood-chip-moment">
                    {mood.activeMoment.type} · {mood.activeMoment.reason}
                  </span>
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
                暂无情绪状态。
              </div>
            )}
            {residue && (
              <div className="flex flex-wrap gap-1.5">
                <span className="residue-chip">愉悦残差 {SIGN(residue.dValence)}</span>
                <span className="residue-chip">兴奋残差 {SIGN(residue.dArousal)}</span>
                <span className="residue-chip">亲近残差 {SIGN(residue.dAffection)}</span>
              </div>
            )}
            {loops.length > 0 && (
              <div className="space-y-1">
                {loops.map((loop) => (
                  <div key={loop.slotKey} className="text-xs text-slate-300">
                    · 还惦记着：{loop.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Profile with provenance */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-300">自我档案（带出处）</div>
            {entries.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
                档案还没有沉淀条目。
              </div>
            ) : (
              entries.map((entry, index) => (
                <article
                  key={`${entry.axis}-${index}`}
                  className="rounded-2xl border border-white/10 bg-white/6 p-3 space-y-1"
                >
                  <span className="axis-chip">{AXIS_LABEL[entry.axis] ?? entry.axis}</span>
                  <p className="text-xs leading-relaxed text-slate-200">{entry.summary}</p>
                  <p className="text-[11px] text-slate-400">
                    {entry.provenanceEpisodeIds.length > 0
                      ? `出处：${entry.provenanceEpisodeIds.join(', ')}`
                      : '人格种子（无外部出处）'}
                    {entry.lowConfidence ? ' · 低置信' : ''}
                  </p>
                </article>
              ))
            )}
          </div>

          {/* Idea book */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-300">想法本</div>
            {ideas.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
                还没有记下念头。
              </div>
            ) : (
              <div className="space-y-1.5">
                {ideas.map((idea) => (
                  <div key={idea.id} className="idea-row">
                    <span className="idea-status">
                      {IDEA_STATUS_LABEL[idea.status] ?? idea.status}
                    </span>
                    <span className="idea-text">{idea.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Proactive gate */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-300">主动开口门槛</div>
            {gate ? (
              <div className="flex items-center gap-2 text-xs">
                <span className={`gate-badge ${gate.allowed ? 'gate-allowed' : 'gate-denied'}`}>
                  {gate.allowed ? '允许主动开口' : `暂不放行（${gate.reason}）`}
                </span>
                <span className="text-slate-400">
                  {gate.nextAllowedAtIso ? `下次可开口：${gate.nextAllowedAtIso}` : '写操作 / 破坏动作仍需审批'}
                </span>
              </div>
            ) : (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
                门槛状态不可用。
              </div>
            )}
          </div>

          {/* Proactive candidates held behind DeferredApproval (read-only) */}
          {proactiveApprovals.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-300">待审批主动消息</div>
              <div className="space-y-1.5">
                {proactiveApprovals.map((card, index) => (
                  <article
                    key={`${card.actionName}-${card.status}-${index}`}
                    className="approval-card"
                  >
                    <span className={`approval-status approval-${card.status}`}>
                      {APPROVAL_STATUS_LABEL[card.status] ?? card.status}
                    </span>
                    <p className="text-xs leading-relaxed text-slate-200">{card.summary}</p>
                    <p className="text-[11px] text-slate-400">
                      {card.provenanceEpisodeIds.length > 0
                        ? `出处：${card.provenanceEpisodeIds.join(', ')}`
                        : '无外部出处'}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          )}

          {/* Retained profile revision history (read-only; rollback stays gated) */}
          {profileHistory.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] text-slate-300">档案版本历史</div>
              <div className="space-y-1.5">
                {profileHistory.map((entry) => (
                  <article key={`history-r${entry.revision}`} className="history-card">
                    <span className="history-revision">r{entry.revision}</span>
                    <span className={`history-source history-source-${entry.source}`}>
                      {HISTORY_SOURCE_LABEL[entry.source] ?? entry.source}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {entry.entryCount} 条 · {entry.capturedAt}
                    </span>
                  </article>
                ))}
              </div>
              <p className="text-[11px] text-slate-500">回退档案仍需走审批，抽屉内只展示历史。</p>
            </div>
          )}

          {/* Introspection Q&A */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-300">问一句自己</div>
            <div className="flex gap-2">
              <input
                type="text"
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') submit();
                }}
                placeholder="现在在想什么 / 喜欢什么 / 为什么这么做"
                aria-label="自我状态问题"
                className="min-w-0 flex-1 rounded-xl border border-white/12 bg-white/8 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
              />
              <button
                type="button"
                onClick={submit}
                disabled={replyLoading || question.trim().length === 0}
                className="neeko-option neeko-tap shrink-0 rounded-xl border border-white/12 bg-fuchsia-500/25 px-3 py-2 text-xs font-medium text-fuchsia-100 enabled:hover:bg-fuchsia-500/35 disabled:opacity-50"
              >
                {replyLoading ? '…' : '问问'}
              </button>
            </div>
            {reply && (
              <article className="rounded-2xl border border-fuchsia-300/20 bg-fuchsia-500/10 p-3 space-y-1">
                <p className="text-xs leading-relaxed text-slate-100">{reply.reply}</p>
                <p className="text-[11px] text-slate-400">
                  {reply.citedEpisodeIds.length > 0
                    ? `依据：${reply.citedEpisodeIds.join(', ')}`
                    : '暂无外部出处'}
                  {reply.lowConfidence ? ' · 依据不足' : ''}
                </p>
              </article>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
