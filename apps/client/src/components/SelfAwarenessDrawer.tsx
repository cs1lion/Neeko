import { useEffect, useRef } from 'react';
import {
  SELF_PROFILE_AXES,
  groupProfileEntriesByAxis,
  type IdeaOrigin,
  type IdeaStatus,
  type ProactiveGateReason,
  type ProfileHistorySource,
  type SelfApprovalStatus,
  type SelfAwarenessView,
  type SelfProfileAxis,
  type SelfProfileEntry,
  type SelfProactiveApproval,
} from '../live/self-awareness-types.js';
import { useEscapeToClose, useFocusReturn } from '../ui/continuity.js';
import { IconClose, IconRefresh, IconSparkles } from '../ui/icons.js';
import { useSheetSwipeDismiss } from '../ui/sheet-gesture.js';

export interface SelfAwarenessDrawerProps {
  readonly open: boolean;
  readonly exiting?: boolean;
  readonly isOnline: boolean;
  readonly loading: boolean;
  readonly view: SelfAwarenessView | null;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}

export interface AxisMeta {
  readonly axis: SelfProfileAxis;
  readonly label: string;
}

export const SELF_PROFILE_AXIS_META: readonly AxisMeta[] = [
  { axis: 'identity', label: '身份认同' },
  { axis: 'preference', label: '偏好习惯' },
  { axis: 'stance', label: '立场原则' },
  { axis: 'capability_boundary', label: '能力边界' },
  { axis: 'relationship', label: '关系默契' },
];

export const OFFLINE_SAMPLE_SELF_AWARENESS_VIEW: SelfAwarenessView = {
  generatedAt: '',
  profile: {
    characterId: 'neeko',
    generatedAt: '',
    revision: 1,
    entries: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在赛博奶油阁楼里的 3D 数字生命体，是有作息和小脾气的长期搭档。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '',
        superseded: false,
        lowConfidence: false,
      },
      {
        axis: 'preference',
        summary: '连上 Gateway 后这里会直接展示 MindMem+ 21 槽位中的真实偏好与出处计数。',
        provenanceEpisodeIds: [],
        confidence: 0.85,
        source: 'live_delta',
        observedAt: '',
        superseded: false,
        lowConfidence: false,
        slotKey: 'user.preference_interaction',
      },
      {
        axis: 'capability_boundary',
        summary: '我不直接持有第三方长期密钥；外部写动作与对外发布必须先经主人审批。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '',
        superseded: false,
        lowConfidence: false,
      },
    ],
  },
  entriesByAxis: {
    identity: [
      {
        axis: 'identity',
        summary: '我是 Neeko，住在赛博奶油阁楼里的 3D 数字生命体，是有作息和小脾气的长期搭档。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '',
        superseded: false,
        lowConfidence: false,
      },
    ],
    preference: [
      {
        axis: 'preference',
        summary: '连上 Gateway 后这里会直接展示 MindMem+ 21 槽位中的真实偏好与出处计数。',
        provenanceEpisodeIds: [],
        confidence: 0.85,
        source: 'live_delta',
        observedAt: '',
        superseded: false,
        lowConfidence: false,
        slotKey: 'user.preference_interaction',
      },
    ],
    stance: [],
    capability_boundary: [
      {
        axis: 'capability_boundary',
        summary: '我不直接持有第三方长期密钥；外部写动作与对外发布必须先经主人审批。',
        provenanceEpisodeIds: [],
        confidence: 1,
        source: 'seed',
        observedAt: '',
        superseded: false,
        lowConfidence: false,
      },
    ],
    relationship: [],
  },
  introspection: {
    characterId: 'neeko',
    generatedAt: '',
    mood: {
      valence: 0.25,
      arousal: 0.42,
      affection: 0.72,
      baseline: { valence: 0.2, arousal: 0.4, affection: 0.7 },
      residue: { dValence: 0.05, dArousal: 0.02, dAffection: 0.02 },
      activeMoment: null,
    },
    openLoops: [],
    profileEntries: [],
    relevantEpisodes: [],
  },
  residue: { dValence: 0.05, dArousal: 0.02, dAffection: 0.02 },
  ideas: [],
  gate: { allowed: true, reason: 'allowed' },
  gateStatus: {
    allowed: true,
    reason: 'allowed',
    usedToday: 0,
    dailyCap: 2,
    remainingToday: 2,
    cooldownMs: 90 * 60_000,
    quietHours: {
      startHour: 0,
      endHour: 7,
      active: false,
      timezone: 'Asia/Shanghai',
    },
    lastProactiveAtIso: null,
  },
  profileHistory: [],
  proactiveApprovals: [],
};

export function formatSignedResidue(value: number): string {
  if (!Number.isFinite(value)) return '0.00';
  const normalized = Object.is(value, -0) || Math.abs(value) < 0.005 ? 0 : value;
  return normalized > 0 ? `+${normalized.toFixed(2)}` : normalized.toFixed(2);
}

export function formatConfidencePercent(confidence: number): string {
  if (!Number.isFinite(confidence)) return '0%';
  const pct = Math.round(Math.min(1, Math.max(0, confidence)) * 100);
  return `${pct}%`;
}

export function formatQuietWindow(startHour: number, endHour: number): string {
  const pad = (h: number) => String(Math.max(0, Math.min(23, Math.floor(h)))).padStart(2, '0');
  return `${pad(startHour)}:00–${pad(endHour)}:00`;
}

export function formatCooldownMinutes(cooldownMs: number): string {
  const mins = Math.max(0, Math.round(cooldownMs / 60_000));
  return `${mins}m`;
}

export function formatGateReasonLabel(reason: ProactiveGateReason): string {
  switch (reason) {
    case 'allowed':
      return '允许主动开口';
    case 'quiet_hours':
      return '静默时段暂停';
    case 'cooldown':
      return '冷却中暂不打扰';
    case 'daily_cap':
      return '今日配额已满';
  }
}

export function formatIdeaStatusLabel(status: IdeaStatus): string {
  switch (status) {
    case 'drafted':
      return '待处理';
    case 'acted':
      return '已行动';
    case 'skipped':
      return '已搁置';
  }
}

export function formatIdeaOriginLabel(origin: IdeaOrigin): string {
  return origin === 'curiosity' ? '好奇' : '反思';
}

export function formatApprovalStatusLabel(status: SelfApprovalStatus): string {
  switch (status) {
    case 'pending':
      return '待审批';
    case 'executing':
      return '审批执行中';
    case 'executed':
      return '已按审批发送';
    case 'rejected':
      return '已驳回';
    case 'expired':
      return '已过期';
    case 'failed':
      return '执行失败';
  }
}

export function approvalStatusTone(status: SelfApprovalStatus): string {
  if (status === 'executed') {
    return 'bg-[var(--neeko-live-soft)] text-[var(--neeko-live)]';
  }
  if (status === 'pending' || status === 'executing') {
    return 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]';
  }
  return 'bg-[var(--neeko-surface-subtle)] text-[var(--neeko-ink-muted)]';
}

export function formatHistorySourceLabel(source: ProfileHistorySource): string {
  switch (source) {
    case 'mindmem_snapshot':
      return 'MindMem+ 快照';
    case 'dreaming':
      return 'Dreaming 复盘';
    case 'rollback':
      return '版本回退';
  }
}

export function formatCompactTimestamp(iso: string): string {
  if (!iso) return '—';
  const trimmed = iso.trim();
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(trimmed);
  if (match) {
    return `${match[1]} ${match[2]}`;
  }
  return trimmed.slice(0, 16);
}

export function formatProvenanceBadge(entry: SelfProfileEntry): string {
  const count = entry.provenanceEpisodeIds.length;
  if (count > 0) return `出处 ${count} 条`;
  return entry.source === 'seed' ? 'SOUL 种子' : '离线预览';
}

export interface AxisEntryGroup {
  readonly axis: SelfProfileAxis;
  readonly label: string;
  readonly entries: readonly SelfProfileEntry[];
}

export function buildAxisGroups(view: SelfAwarenessView): readonly AxisEntryGroup[] {
  const fallback = groupProfileEntriesByAxis(view.profile.entries);
  const groups: AxisEntryGroup[] = [];
  for (const axis of SELF_PROFILE_AXES) {
    const rawList = view.entriesByAxis[axis];
    const entries = rawList.length > 0 ? rawList : fallback[axis];
    if (entries.length === 0) continue;
    const meta = SELF_PROFILE_AXIS_META.find((item) => item.axis === axis);
    groups.push({
      axis,
      label: meta?.label ?? axis,
      entries,
    });
  }
  return groups;
}

function residueChipTone(delta: number): string {
  if (delta >= 0.05) {
    return 'border-[var(--neeko-live-border)] bg-[var(--neeko-live-soft)] text-[var(--neeko-live)]';
  }
  if (delta <= -0.05) {
    return 'border-[var(--neeko-warn-border)] bg-[var(--neeko-warn-soft)] text-[var(--neeko-warn)]';
  }
  return 'border-[var(--neeko-border)] bg-[var(--neeko-surface-subtle)] text-[var(--neeko-ink-secondary)]';
}

function confidenceBadgeTone(entry: SelfProfileEntry): string {
  if (entry.lowConfidence) {
    return 'bg-[var(--neeko-warn-soft)] text-[var(--neeko-warn)]';
  }
  if (entry.confidence >= 0.75) {
    return 'bg-[var(--neeko-live-soft)] text-[var(--neeko-live)]';
  }
  return 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]';
}

function ideaStatusTone(status: IdeaStatus): string {
  if (status === 'acted') {
    return 'bg-[var(--neeko-live-soft)] text-[var(--neeko-live)]';
  }
  if (status === 'skipped') {
    return 'bg-[var(--neeko-surface-subtle)] text-[var(--neeko-ink-muted)]';
  }
  return 'bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]';
}

/**
 * Adaptive Porcelain Cream Self-Awareness Inspector (Read-Only MindMem+ View):
 * - Desktop (>= lg): Right-aligned floating glass rail matching DeskBriefDrawer geometry.
 * - Mobile (< lg): Ergonomic swipe-to-dismiss bottom sheet.
 */
export function SelfAwarenessDrawer({
  open,
  exiting = false,
  isOnline,
  loading,
  view,
  onRefresh,
  onClose,
}: SelfAwarenessDrawerProps) {
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEscapeToClose(open, onClose);
  useFocusReturn(open);
  const sheetSwipe = useSheetSwipeDismiss(open && !exiting, onClose);

  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!open && !exiting) return null;

  const stopCanvasPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  const activeView = view ?? (isOnline ? null : OFFLINE_SAMPLE_SELF_AWARENESS_VIEW);
  const contentMode = view ? 'live' : isOnline ? (loading ? 'loading' : 'empty') : 'sample';
  const showSkeleton = loading && isOnline && activeView === null;
  const axisGroups = activeView ? buildAxisGroups(activeView) : [];
  const mood = activeView?.introspection.mood ?? null;
  const residue = activeView?.residue ?? mood?.residue ?? null;
  const openLoops = activeView?.introspection.openLoops ?? [];
  const ideas = activeView?.ideas ?? [];
  const gateStatus = activeView?.gateStatus ?? null;
  const profileHistory = activeView?.profileHistory ?? [];
  const proactiveApprovals = activeView?.proactiveApprovals ?? [];

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label="自我认知档案"
      aria-hidden={exiting || undefined}
      inert={exiting ? true : undefined}
      style={sheetSwipe.sheetStyle}
      className={`neeko-drawer-sheet fixed inset-x-0 bottom-0 z-40 mx-auto flex h-[58dvh] max-h-[560px] min-h-[340px] w-full flex-col rounded-t-[28px] border-b-0 neeko-safe-bottom lg:inset-x-auto lg:top-[calc(var(--neeko-edge-top)+48px)] lg:right-[var(--neeko-edge-x)] lg:bottom-[var(--neeko-edge-bottom)] lg:mx-0 lg:h-auto lg:max-h-none lg:min-h-0 lg:w-[var(--neeko-rail-width)] lg:rounded-[24px] lg:border-b lg:pb-0 ${
        exiting
          ? 'neeko-exit-sheet lg:neeko-exit-rail neeko-presence-exit'
          : 'neeko-enter-sheet lg:neeko-enter-rail'
      }`}
      onPointerDown={stopCanvasPointer}
      onPointerMove={stopCanvasPointer}
      onPointerUp={stopCanvasPointer}
      onPointerCancel={stopCanvasPointer}
    >
      <div
        {...sheetSwipe.handleProps}
        className="shrink-0 touch-none border-b border-[var(--neeko-divider)] px-5 pt-3 pb-3 lg:touch-auto lg:pt-4"
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--neeko-border-strong)] lg:hidden"
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--neeko-accent-soft)] text-[var(--neeko-accent)]">
              <IconSparkles size={14} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold tracking-tight text-[var(--neeko-ink)]">
                自我认知
              </h2>
              <p className="font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                MINDMEM+ · r{activeView?.profile.revision ?? 1} ·{' '}
                {isOnline ? '实时只读' : view ? '离线缓存' : '离线示例'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {isOnline && (
              <button
                type="button"
                disabled={loading}
                aria-busy={loading}
                onClick={onRefresh}
                aria-label="刷新自我认知档案"
                className="neeko-btn-ghost neeko-tap inline-flex h-10 w-10 items-center justify-center rounded-full disabled:opacity-50 lg:h-8 lg:w-8"
              >
                {loading ? (
                  <span className="neeko-spinner" aria-hidden="true" />
                ) : (
                  <IconRefresh size={14} />
                )}
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="收起自我认知档案"
              className="neeko-btn-ghost neeko-tap inline-flex h-10 w-10 items-center justify-center rounded-full lg:h-8 lg:w-8"
            >
              <IconClose size={15} />
            </button>
          </div>
        </div>
      </div>

      <div
        className="neeko-drawer-scroll flex-1 space-y-5 overflow-y-auto px-5 py-4"
        style={{ overscrollBehavior: 'contain' }}
        aria-busy={loading}
      >
        <div key={contentMode} className="neeko-content-enter space-y-5">
          {showSkeleton ? (
            <div className="space-y-4">
              <span className="sr-only">正在读取 MindMem+ 自我认知档案…</span>
              {[0, 1, 2].map((index) => (
                <div key={index} className="space-y-2 border-b border-[var(--neeko-divider)] pb-3">
                  <div className="flex items-center justify-between">
                    <div className="neeko-skeleton h-3 w-24" />
                    <div className="neeko-skeleton h-3 w-12" />
                  </div>
                  <div className="neeko-skeleton h-2.5 w-full" />
                  <div className="neeko-skeleton h-2.5 w-4/5" />
                </div>
              ))}
            </div>
          ) : !activeView ? (
            <p className="text-xs leading-relaxed text-[var(--neeko-ink-muted)]">
              暂未获取到自我认知快照，点击右上角刷新再试一次。
            </p>
          ) : (
            <>
              {/* Section 1: Current Mood & Residue vs Baseline */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                    此刻内心 · 情绪残差
                  </span>
                  {mood?.activeMoment && (
                    <span className="truncate rounded-full border border-[var(--neeko-accent-border)] bg-[var(--neeko-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--neeko-accent)]">
                      {mood.activeMoment.type}
                    </span>
                  )}
                </div>

                {mood ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-1.5">
                      <span className="neeko-chip rounded-full px-2.5 py-1 font-mono text-[11px] tabular-nums">
                        愉悦 {mood.valence.toFixed(2)}
                      </span>
                      <span className="neeko-chip rounded-full px-2.5 py-1 font-mono text-[11px] tabular-nums">
                        兴奋 {mood.arousal.toFixed(2)}
                      </span>
                      <span className="neeko-chip rounded-full px-2.5 py-1 font-mono text-[11px] tabular-nums">
                        亲近 {mood.affection.toFixed(2)}
                      </span>
                    </div>

                    {residue && (
                      <div className="flex flex-wrap gap-1.5">
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums ${residueChipTone(residue.dValence)}`}
                        >
                          愉悦残差 {formatSignedResidue(residue.dValence)}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums ${residueChipTone(residue.dArousal)}`}
                        >
                          兴奋残差 {formatSignedResidue(residue.dArousal)}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums ${residueChipTone(residue.dAffection)}`}
                        >
                          亲近残差 {formatSignedResidue(residue.dAffection)}
                        </span>
                      </div>
                    )}

                    {mood.activeMoment && (
                      <p className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]">
                        当前时刻：{mood.activeMoment.reason}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-[var(--neeko-ink-muted)]">暂无实时情绪状态。</p>
                )}

                {openLoops.length > 0 && (
                  <div className="space-y-1 rounded-2xl border border-[var(--neeko-border)] bg-[var(--neeko-surface-subtle)] px-3 py-2">
                    <div className="text-[10px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                      还惦记着
                    </div>
                    {openLoops.map((loop, index) => (
                      <p
                        key={`${loop.slotKey}-${index}`}
                        className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]"
                      >
                        · {loop.text}
                      </p>
                    ))}
                  </div>
                )}
              </div>

              <div className="neeko-divider-h" />

              {/* Section 2: MindMem+ Grounded Self Profile grouped by axis */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                    自我档案 · MindMem+
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                    {activeView.profile.entries.filter((e) => !e.superseded).length} 条
                  </span>
                </div>

                {axisGroups.length === 0 ? (
                  <p className="text-xs text-[var(--neeko-ink-muted)]">
                    MindMem+ 槽位里还没有沉淀条目。
                  </p>
                ) : (
                  <div className="space-y-3.5">
                    {axisGroups.map((group) => (
                      <div key={group.axis} className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-[var(--neeko-ink)]">
                            {group.label}
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                            {group.entries.length}
                          </span>
                        </div>
                        <div className="space-y-2">
                          {group.entries.map((entry, idx) => (
                            <article
                              key={`${group.axis}-${entry.slotKey ?? idx}-${idx}`}
                              className="space-y-1.5 rounded-2xl border border-[var(--neeko-border)] bg-[var(--neeko-surface-subtle)] px-3 py-2.5"
                            >
                              <p className="text-xs leading-relaxed text-[var(--neeko-ink)]">
                                {entry.summary}
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="rounded-full bg-[var(--neeko-surface-elevated)] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[var(--neeko-ink-muted)]">
                                  {formatProvenanceBadge(entry)}
                                </span>
                                <span
                                  className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums ${confidenceBadgeTone(entry)}`}
                                >
                                  置信 {formatConfidencePercent(entry.confidence)}
                                  {entry.lowConfidence ? ' · 低' : ''}
                                </span>
                                {entry.slotKey && (
                                  <span className="truncate font-mono text-[10px] text-[var(--neeko-ink-faint)]">
                                    {entry.slotKey}
                                  </span>
                                )}
                              </div>
                            </article>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="neeko-divider-h" />

              {/* Section 3: Idea Book & Proactive Voice Gate */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                    想法本 · 主动开口门槛
                  </span>
                  {gateStatus && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        gateStatus.allowed
                          ? 'bg-[var(--neeko-live-soft)] text-[var(--neeko-live)]'
                          : 'bg-[var(--neeko-warn-soft)] text-[var(--neeko-warn)]'
                      }`}
                    >
                      {formatGateReasonLabel(gateStatus.reason)}
                    </span>
                  )}
                </div>

                {gateStatus && (
                  <div className="space-y-2 rounded-2xl border border-[var(--neeko-border)] bg-[var(--neeko-surface-subtle)] p-3">
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <div className="text-[10px] text-[var(--neeko-ink-muted)]">今日剩余配额</div>
                        <div className="font-mono text-xs font-semibold tabular-nums text-[var(--neeko-ink)]">
                          剩余 {gateStatus.remainingToday} / {gateStatus.dailyCap}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[var(--neeko-ink-muted)]">
                          静默时段 · 冷却
                        </div>
                        <div className="font-mono text-xs font-semibold tabular-nums text-[var(--neeko-ink)]">
                          {formatQuietWindow(
                            gateStatus.quietHours.startHour,
                            gateStatus.quietHours.endHour,
                          )}{' '}
                          · {formatCooldownMinutes(gateStatus.cooldownMs)}
                        </div>
                      </div>
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--neeko-ink-muted)]">
                      {gateStatus.nextAllowedAtIso
                        ? `下次可主动开口：${formatCompactTimestamp(gateStatus.nextAllowedAtIso)}`
                        : '仅限轻量陪伴提醒；外部写操作仍须经主人审批。'}
                    </p>
                  </div>
                )}

                {ideas.length === 0 ? (
                  <p className="text-xs text-[var(--neeko-ink-muted)]">暂时没有记下新的念头。</p>
                ) : (
                  <div className="divide-y divide-[var(--neeko-divider)]">
                    {ideas.map((idea) => (
                      <article key={idea.id} className="space-y-1 py-2.5 first:pt-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${ideaStatusTone(idea.status)}`}
                            >
                              {formatIdeaStatusLabel(idea.status)}
                            </span>
                            <span className="rounded-full bg-[var(--neeko-surface-subtle)] px-2 py-0.5 text-[10px] text-[var(--neeko-ink-muted)]">
                              {formatIdeaOriginLabel(idea.origin)}
                            </span>
                          </div>
                          {idea.moodHint && (
                            <span className="text-[10px] text-[var(--neeko-ink-faint)]">
                              {idea.moodHint}
                            </span>
                          )}
                        </div>
                        <p className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]">
                          {idea.text}
                        </p>
                      </article>
                    ))}
                  </div>
                )}
              </div>

              <div className="neeko-divider-h" />

              {/* Section 3.5: Proactive candidates held behind DeferredApproval (read-only) */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                    主动开口 · 待审批
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                    {proactiveApprovals.length} 条
                  </span>
                </div>

                {proactiveApprovals.length === 0 ? (
                  <p className="text-xs text-[var(--neeko-ink-muted)]">
                    暂无待审批的主动开口候选。
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--neeko-divider)]">
                    {proactiveApprovals.map((card: SelfProactiveApproval) => (
                      <article key={card.id} className="space-y-1 py-2.5 first:pt-0">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${approvalStatusTone(card.status)}`}
                          >
                            {formatApprovalStatusLabel(card.status)}
                          </span>
                          <span className="font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                            {formatCompactTimestamp(card.requestedAt)}
                          </span>
                        </div>
                        <p className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]">
                          {card.summary}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded-full bg-[var(--neeko-surface-subtle)] px-2 py-0.5 font-mono text-[10px] tabular-nums text-[var(--neeko-ink-muted)]">
                            出处 {card.provenanceEpisodeIds.length} 条
                          </span>
                          <span className="text-[10px] text-[var(--neeko-ink-faint)]">
                            {card.status === 'pending' ? '审批通过前不会外发' : '仅状态记录'}
                          </span>
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </div>

              <div className="neeko-divider-h" />

              {/* Section 4: Read-Only Revision History */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                    档案版本历史 · 只读
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                    {profileHistory.length} / 10
                  </span>
                </div>

                {profileHistory.length === 0 ? (
                  <p className="text-xs text-[var(--neeko-ink-muted)]">
                    尚未留存历史快照；后续快照与回退将在此按版本只读展示。
                  </p>
                ) : (
                  <div className="divide-y divide-[var(--neeko-divider)]">
                    {profileHistory.map((item) => (
                      <div
                        key={`rev-${item.revision}`}
                        className="flex items-center justify-between gap-2 py-2 first:pt-0"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="rounded-full bg-[var(--neeko-accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-[var(--neeko-accent)]">
                            r{item.revision}
                          </span>
                          <span className="truncate text-xs text-[var(--neeko-ink-secondary)]">
                            {formatHistorySourceLabel(item.source)}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                          {item.entryCount} 条 · {formatCompactTimestamp(item.capturedAt)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
