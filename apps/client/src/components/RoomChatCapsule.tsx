import type { OutboxMessage } from '@neeko/protocol';
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useEscapeToClose } from '../ui/continuity.js';

export interface RoomUserMessage {
  readonly id: string;
  readonly text: string;
  readonly createdAt: string;
}

export interface RoomChatEntry {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly createdAt: string;
  readonly priority?: OutboxMessage['priority'];
}

export function buildRoomChatEntries(
  userMessages: readonly RoomUserMessage[],
  recentOutbox: readonly OutboxMessage[],
  limit = 24,
): RoomChatEntry[] {
  const byId = new Map<string, RoomChatEntry>();

  for (const msg of recentOutbox) {
    if (msg.channel === 'silent_log') continue;
    const text = msg.content.trim();
    if (!text) continue;
    byId.set(msg.id, {
      id: msg.id,
      role: 'assistant',
      text,
      createdAt: msg.createdAt,
      priority: msg.priority,
    });
  }

  for (const msg of userMessages) {
    const text = msg.text.trim();
    if (!text) continue;
    byId.set(msg.id, {
      id: msg.id,
      role: 'user',
      text,
      createdAt: msg.createdAt,
    });
  }

  const merged = Array.from(byId.values()).sort((a, b) => {
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return ta - tb;
    }
    return a.id.localeCompare(b.id);
  });

  return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

export interface RoomChatTriggerProps {
  readonly open: boolean;
  readonly isOnline: boolean;
  readonly unreadCount: number;
  readonly onToggle: () => void;
}

export function RoomChatTrigger({
  open,
  isOnline,
  unreadCount,
  onToggle,
}: RoomChatTriggerProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls="neeko-room-chat-panel"
      aria-label={open ? '收起房间文字对话' : '展开房间文字对话'}
      className={`neeko-pill-glass neeko-tap pointer-events-auto relative flex items-center gap-1.5 rounded-full border px-2.5 py-2 text-xs font-medium shadow-lg sm:px-3 ${
        open
          ? 'border-violet-300/65 bg-violet-500/25 text-violet-100 shadow-[0_0_18px_rgba(167,139,250,0.4)] hover:border-violet-200/80 hover:bg-violet-500/30'
          : 'border-white/15 bg-slate-950/55 text-slate-100 hover:border-violet-300/35 hover:bg-slate-900/60'
      }`}
    >
      <span
        aria-hidden="true"
        className={`inline-block h-2 w-2 rounded-full transition-colors duration-200 ${
          open
            ? 'bg-violet-300 shadow-[0_0_8px_#c4b5fd]'
            : isOnline
              ? 'bg-violet-400'
              : 'bg-slate-400'
        }`}
      />
      <span className="sm:hidden">文字</span>
      <span className="hidden sm:inline">文字聊</span>
      {!open && unreadCount > 0 && (
        <span
          aria-label={`${unreadCount} 条未读消息`}
          className="inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-rose-500 px-1 font-mono text-[10px] font-semibold text-white tabular-nums"
        >
          {unreadCount > 9 ? '9+' : unreadCount}
        </span>
      )}
    </button>
  );
}

export interface RoomChatPanelProps {
  readonly open: boolean;
  readonly isOnline: boolean;
  readonly awaitingReply: boolean;
  readonly entries: readonly RoomChatEntry[];
  readonly onSend: (text: string) => boolean;
  readonly onClose: () => void;
}

export function RoomChatPanel({
  open,
  isOnline,
  awaitingReply,
  entries,
  onSend,
  onClose,
}: RoomChatPanelProps) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEscapeToClose(open, onClose);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [open, entries.length, awaitingReply]);

  if (!open) return null;

  const stopPointer = (ev: ReactPointerEvent) => {
    ev.stopPropagation();
  };

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || !isOnline) return;
    if (onSend(trimmed)) {
      setDraft('');
    }
  };

  const handleSubmit = (ev: FormEvent<HTMLFormElement>) => {
    ev.preventDefault();
    submitDraft();
  };

  const handleKeyDown = (ev: ReactKeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.nativeEvent.isComposing) {
      ev.preventDefault();
      submitDraft();
    }
  };

  return (
    <section
      id="neeko-room-chat-panel"
      aria-label="房间文字对话"
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
      onWheel={(ev) => ev.stopPropagation()}
      className="neeko-pill-glass neeko-enter-pop pointer-events-auto flex w-[min(22rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-3xl border border-white/15 bg-slate-950/78 text-slate-100 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3.5 py-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`inline-block h-2 w-2 rounded-full ${
              isOnline ? 'bg-emerald-400' : 'bg-slate-400'
            }`}
          />
          <span className="text-xs font-semibold text-slate-100">房间文字对话</span>
          <span className="rounded-full bg-white/8 px-1.5 py-0.5 text-[10px] text-slate-300">
            仅房间内
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="收起房间文字对话"
          className="neeko-tap rounded-full px-2 py-0.5 text-[11px] text-slate-400 hover:bg-white/10 hover:text-white"
        >
          收起
        </button>
      </div>

      <div
        ref={listRef}
        role="log"
        aria-live="polite"
        className="max-h-[32dvh] min-h-[5.5rem] space-y-2 overflow-y-auto px-3 py-2.5 text-xs"
      >
        {entries.length === 0 ? (
          <p className="py-3 text-center text-[11px] leading-relaxed text-slate-400">
            {isOnline
              ? '在房间里直接和 Neeko 打字聊天，回复会保留在房间内并同步情绪与动作。'
              : '当前为离线预览模式，启动 Brain + Gateway 后即可在房间内文字对话。'}
          </p>
        ) : (
          entries.map((entry) => (
            <div
              key={entry.id}
              className={`flex ${entry.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-1.5 leading-relaxed ${
                  entry.role === 'user'
                    ? 'rounded-br-sm border border-violet-300/30 bg-violet-500/25 text-violet-50'
                    : entry.priority === 'urgent'
                      ? 'rounded-bl-sm border border-rose-300/35 bg-rose-950/60 text-rose-100'
                      : 'rounded-bl-sm border border-white/10 bg-white/8 text-slate-100'
                }`}
              >
                {entry.text}
              </div>
            </div>
          ))
        )}
        {awaitingReply && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-1.5 rounded-2xl rounded-bl-sm border border-white/10 bg-white/6 px-3 py-1.5 text-[11px] text-slate-300">
              <span className="neeko-spinner" aria-hidden="true" />
              <span>Neeko 正在想回复…</span>
            </div>
          </div>
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-1.5 border-t border-white/10 bg-slate-950/60 p-2"
      >
        <input
          ref={inputRef}
          type="text"
          maxLength={2000}
          value={draft}
          disabled={!isOnline}
          onChange={(ev) => setDraft(ev.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isOnline ? '和 Neeko 说点什么…' : '离线预览中（连上 Brain 后可发送）'}
          aria-label="输入发送给 Neeko 的文字消息"
          className="min-w-0 flex-1 rounded-2xl border border-white/12 bg-slate-900/80 px-3 py-1.5 text-xs text-white placeholder-slate-400 focus:border-violet-400 focus:outline-none disabled:opacity-55"
        />
        <button
          type="submit"
          disabled={!isOnline || draft.trim().length === 0}
          className="neeko-tap shrink-0 rounded-2xl border border-violet-300/40 bg-violet-500/35 px-3 py-1.5 text-xs font-medium text-white transition-colors enabled:hover:bg-violet-500/50 disabled:opacity-45"
        >
          发送
        </button>
      </form>
    </section>
  );
}
