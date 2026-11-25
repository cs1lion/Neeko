import type { DeskBriefResponse } from '@neeko/protocol';

interface DeskBriefDrawerProps {
  open: boolean;
  isOnline: boolean;
  loading: boolean;
  brief: DeskBriefResponse | null;
  onRefresh: () => void;
  onClose: () => void;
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
 * Half-height frosted Desk Brief sheet popped when tapping the 3D retro CRT monitor.
 * Strictly read-only: displays truncated diaries, user notes index, and pending count.
 */
export function DeskBriefDrawer({
  open,
  isOnline,
  loading,
  brief,
  onRefresh,
  onClose,
}: DeskBriefDrawerProps) {
  if (!open) return null;

  const stopCanvasPointer = (e: React.PointerEvent) => {
    e.stopPropagation();
  };

  const diaries = brief ? brief.diaries : isOnline ? [] : OFFLINE_SAMPLE_DIARIES;
  const notes = brief ? brief.notes : isOnline ? [] : OFFLINE_SAMPLE_NOTES;

  return (
    <section
      aria-label="桌面日记简报"
      className="neeko-drawer-sheet fixed inset-x-0 bottom-0 z-40 flex h-[46dvh] max-h-[450px] min-h-[290px] flex-col rounded-t-3xl border-t border-white/15 bg-slate-950/82 shadow-2xl neeko-safe-bottom"
      onPointerDown={stopCanvasPointer}
      onPointerMove={stopCanvasPointer}
      onPointerUp={stopCanvasPointer}
      onPointerCancel={stopCanvasPointer}
    >
      <div className="shrink-0 px-4 pt-2.5 pb-2">
        <div className="mx-auto mb-2 h-1 w-9 rounded-full bg-white/25" />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-sky-400" />
            <h2 className="text-sm font-semibold text-white">桌面简报 · NEEKO-OS</h2>
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-slate-300">
              {isOnline ? '实时只读' : '离线示例'}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {isOnline && (
              <button
                type="button"
                disabled={loading}
                onClick={onRefresh}
                className="rounded-xl border border-white/12 bg-white/8 px-2.5 py-1 text-xs font-medium text-slate-200 active:bg-white/15 disabled:opacity-50"
              >
                {loading ? '同步中…' : '刷新'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/12 bg-white/8 px-2.5 py-1 text-xs font-medium text-slate-200 active:bg-white/15"
            >
              收起
            </button>
          </div>
        </div>
      </div>

      <div
        className="neeko-drawer-scroll flex-1 space-y-3 overflow-y-auto px-4 pb-4 pt-1"
        style={{ overscrollBehavior: 'contain' }}
      >
        {/* Observation Diaries */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-300">
            <span>最近观察日记（Dreaming 沉淀）</span>
            {brief && (
              <span className="font-mono text-[10px] text-amber-300">
                待审批 {brief.pendingApprovalCount}
              </span>
            )}
          </div>
          {diaries.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
              {loading ? '正在读取日记摘要…' : '今天还没有写入 Dreaming 日记呢，多和小房间互动试试吧。'}
            </div>
          ) : (
            diaries.map((d) => (
              <article
                key={d.date}
                className="rounded-2xl border border-white/10 bg-white/6 p-3 space-y-1"
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-indigo-200">{d.title}</span>
                  <span className="font-mono text-[10px] text-slate-400">{d.date}</span>
                </div>
                <p className="text-xs leading-relaxed text-slate-200">{d.excerpt}</p>
              </article>
            ))
          )}
        </div>

        {/* User Notes Index */}
        <div className="space-y-1.5">
          <div className="text-[11px] text-slate-300">主题笔记索引（只读摘要）</div>
          {notes.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/5 p-3 text-xs text-slate-400">
              暂无沉淀主题笔记。
            </div>
          ) : (
            <div className="space-y-1.5">
              {notes.map((n) => (
                <div
                  key={n.slug}
                  className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-white">{n.title}</span>
                    <div className="flex gap-1">
                      {n.tags.slice(0, 3).map((tag) => (
                        <span
                          key={tag}
                          className="rounded-md bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[9px] text-indigo-200"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-300">{n.summary}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
