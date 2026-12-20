import { useEffect, useRef } from 'react';
import type { DeskBriefResponse } from '@neeko/protocol';
import { useEscapeToClose, useFocusReturn } from '../ui/continuity.js';
import { IconClose, IconMonitor, IconRefresh } from '../ui/icons.js';
import { useSheetSwipeDismiss } from '../ui/sheet-gesture.js';

interface DeskBriefDrawerProps {
  readonly open: boolean;
  readonly exiting?: boolean;
  readonly isOnline: boolean;
  readonly loading: boolean;
  readonly brief: DeskBriefResponse | null;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}

const OFFLINE_SAMPLE_DIARIES = [
  {
    date: '示例预览',
    title: 'Neeko 的夜间观察日记',
    excerpt: '连上 Gateway 后这里会展示真实的 diary/YYYY-MM-DD.md 观察摘要与心情曲线。',
  },
];

const OFFLINE_SAMPLE_NOTES = [
  {
    slug: 'room-habits',
    title: '小房间互动与生活习惯',
    tags: ['room', 'habits'],
    summary: '离线预览模式：连机后会同步主人的小房间互动习惯笔记。',
    updatedAt: '',
  },
];

/**
 * Adaptive Desk Brief Inspector:
 * - Desktop (>= lg): Right-aligned floating glass rail matching CreatorDrawer geometry.
 * - Mobile (< lg): Ergonomic half-height bottom sheet.
 */
export function DeskBriefDrawer({
  open,
  exiting = false,
  isOnline,
  loading,
  brief,
  onRefresh,
  onClose,
}: DeskBriefDrawerProps) {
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

  const diaries = brief ? brief.diaries : isOnline ? [] : OFFLINE_SAMPLE_DIARIES;
  const notes = brief ? brief.notes : isOnline ? [] : OFFLINE_SAMPLE_NOTES;
  const contentMode = brief ? 'live' : isOnline ? (loading ? 'loading' : 'empty') : 'sample';
  const showDiarySkeleton = loading && isOnline && diaries.length === 0;
  const showNoteSkeleton = loading && isOnline && notes.length === 0;

  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label="桌面日记简报"
      aria-hidden={exiting || undefined}
      inert={exiting ? true : undefined}
      style={sheetSwipe.sheetStyle}
      className={`neeko-drawer-sheet fixed inset-x-0 bottom-0 z-40 mx-auto flex h-[54dvh] max-h-[520px] min-h-[320px] w-full flex-col rounded-t-[28px] border-b-0 neeko-safe-bottom lg:inset-x-auto lg:top-[calc(var(--neeko-edge-top)+48px)] lg:right-[var(--neeko-edge-x)] lg:bottom-[var(--neeko-edge-bottom)] lg:mx-0 lg:h-auto lg:max-h-none lg:min-h-0 lg:w-[var(--neeko-rail-width)] lg:rounded-[24px] lg:border-b lg:pb-0 ${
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
              <IconMonitor size={14} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold tracking-tight text-[var(--neeko-ink)]">
                桌面简报
              </h2>
              <p className="font-mono text-[10px] text-[var(--neeko-ink-faint)]">
                NEEKO-OS · {isOnline ? '实时只读' : brief ? '离线缓存' : '离线示例'}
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
                aria-label="刷新桌面简报"
                className="neeko-btn-ghost neeko-tap inline-flex h-10 w-10 items-center justify-center rounded-full disabled:opacity-50 lg:h-8 lg:w-8"
              >
                {loading ? <span className="neeko-spinner" aria-hidden="true" /> : <IconRefresh size={14} />}
              </button>
            )}
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="收起桌面简报"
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
          {/* Observation Diaries */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
                观察日记 · Dreaming
              </span>
              {brief && (
                <span className="font-mono text-[10px] tabular-nums text-[var(--neeko-warn)]">
                  待审批 {brief.pendingApprovalCount}
                </span>
              )}
            </div>
            {diaries.length === 0 ? (
              showDiarySkeleton ? (
                <div className="space-y-2.5">
                  <span className="sr-only">正在读取日记摘要…</span>
                  {[0, 1].map((index) => (
                    <div key={index} className="space-y-2 border-b border-[var(--neeko-divider)] pb-3">
                      <div className="flex items-center justify-between">
                        <div className="neeko-skeleton h-3 w-28" />
                        <div className="neeko-skeleton h-2.5 w-12" />
                      </div>
                      <div className="neeko-skeleton h-2.5 w-full" />
                      <div className="neeko-skeleton h-2.5 w-4/5" />
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs leading-relaxed text-[var(--neeko-ink-muted)]">
                  {loading ? '正在读取日记摘要…' : '今天还没有写入 Dreaming 日记，多和小房间互动试试吧。'}
                </p>
              )
            ) : (
              <div className="divide-y divide-[var(--neeko-divider)]">
                {diaries.map((d) => (
                  <article key={d.date} className="space-y-1 py-2.5 first:pt-0">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--neeko-ink)]">
                        {d.title}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                        {d.date}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]">
                      {d.excerpt}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </div>

          <div className="neeko-divider-h" />

          {/* User Notes Index */}
          <div className="space-y-2.5">
            <div className="text-[11px] font-semibold tracking-wider text-[var(--neeko-ink-muted)] uppercase">
              主题笔记索引
            </div>
            {notes.length === 0 ? (
              showNoteSkeleton ? (
                <div aria-hidden="true" className="space-y-2.5">
                  {[0, 1].map((index) => (
                    <div key={index} className="space-y-2 pb-2">
                      <div className="neeko-skeleton h-3 w-32" />
                      <div className="neeko-skeleton h-2.5 w-full" />
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--neeko-ink-muted)]">暂无沉淀主题笔记。</p>
              )
            ) : (
              <div className="divide-y divide-[var(--neeko-divider)]">
                {notes.map((n) => (
                  <div key={n.slug} className="space-y-1 py-2.5 first:pt-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--neeko-ink)]">
                        {n.title}
                      </span>
                      <div className="flex gap-1">
                        {n.tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full bg-[var(--neeko-surface-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--neeko-ink-muted)]"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--neeko-ink-secondary)]">
                      {n.summary}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
