import type { OutboxMessage } from '@neeko/protocol';
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { MOTION_DURATION, useEscapeToClose, usePresence } from '../ui/continuity.js';
import { IconChat, IconClose, IconSend } from '../ui/icons.js';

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
  readonly iconOnly?: boolean;
  readonly onToggle: () => void;
}

export function RoomChatTrigger({
  open,
  unreadCount,
  iconOnly = false,
  onToggle,
}: RoomChatTriggerProps) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-pressed={open}
      aria-controls="neeko-room-chat-panel"
      aria-label={open ? '收起房间文字对话' : '展开房间文字对话'}
      title={open ? '收起文字对话 (C)' : '房间文字对话 (C)'}
      className={`neeko-btn-ghost neeko-option neeko-tap pointer-events-auto relative inline-flex items-center justify-center gap-1.5 rounded-full text-xs font-medium ${
        iconOnly ? 'h-11 w-11' : 'px-3 py-2'
      }`}
    >
      <IconChat size={16} />
      {!iconOnly && <span>文字聊</span>}
      {!open && unreadCount > 0 && (
        <span
          aria-label={`${unreadCount} 条未读消息`}
          className="absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-[var(--neeko-accent)] px-1 font-mono text-[10px] font-semibold text-[var(--neeko-accent-ink)] tabular-nums"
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

function formatShortTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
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
  const { mounted, exiting } = usePresence(open, MOTION_DURATION.exit);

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

  if (!mounted) return null;

  const leaving = !open && exiting;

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
      aria-hidden={leaving || undefined}
      onPointerDown={stopPointer}
      onPointerUp={stopPointer}
      onWheel={(ev) => ev.stopPropagation()}
      style={{
        bottom: 'calc(var(--neeko-hud-height, 5.25rem) + 0.75rem)',
      }}
      className={`neeko-glass-strong pointer-events-auto fixed inset-x-[var(--neeko-edge-x)] z-20 flex flex-col overflow-hidden rounded-[22px] lg:inset-x-auto lg:left-[var(--neeko-edge-x)] lg:w-[356px] ${
        leaving ? 'neeko-exit-pop neeko-presence-exit' : 'neeko-enter-pop'
      }`}
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--neeko-divider)] px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block h-2 w-2 rounded-full"
            style={{
              backgroundColor: isOnline ? 'var(--neeko-live)' : 'var(--neeko-ink-faint)',
            }}
          />
          <span className="text-xs font-semibold tracking-tight text-[var(--neeko-ink)]">
            房间对话
          </span>
          <span className="font-mono text-[10px] text-[var(--neeko-ink-faint)]">
            {isOnline ? 'ROOM' : '离线预览'}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="收起房间文字对话"
          className="neeko-btn-ghost inline-flex h-9 w-9 items-center justify-center rounded-full lg:h-7 lg:w-7"
        >
          <IconClose size={14} />
        </button>
      </div>

      <div
        ref={listRef}
        role="log"
        aria-live="polite"
        className="neeko-drawer-scroll max-h-[34dvh] min-h-[7rem] space-y-2.5 overflow-y-auto px-3.5 py-3 text-xs lg:max-h-[46dvh]"
      >
        {entries.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-5 text-center">
            <p className="max-w-[16rem] text-[12px] leading-relaxed text-[var(--neeko-ink-muted)]">
              {isOnline
                ? '直接在房间里和 Neeko 聊天，她的回复会同步表情、视线与动作。'
                : '当前为离线预览模式。连接 Brain + Gateway 后即可实时对话。'}
            </p>
          </div>
        ) : (
          entries.map((entry) => {
            const timeLabel = formatShortTime(entry.createdAt);
            const isUser = entry.role === 'user';
            return (
              <div
                key={entry.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[84%] whitespace-pre-wrap break-words rounded-[16px] px-3.5 py-2 text-[12.5px] leading-relaxed ${
                    isUser
                      ? 'rounded-br-[5px] bg-[var(--neeko-accent)] text-[var(--neeko-accent-ink)]'
                      : entry.priority === 'urgent'
                        ? 'rounded-bl-[5px] border border-[var(--neeko-danger-border)] bg-[var(--neeko-danger-soft)] text-[var(--neeko-danger)]'
                        : 'rounded-bl-[5px] border border-[var(--neeko-border)] bg-[var(--neeko-surface-elevated)] text-[var(--neeko-ink)]'
                  }`}
                >
                  {entry.text}
                </div>
                {timeLabel && (
                  <span className="mt-1 px-1 font-mono text-[10px] tabular-nums text-[var(--neeko-ink-faint)]">
                    {timeLabel}
                  </span>
                )}
              </div>
            );
          })
        )}

        {awaitingReply && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-2 rounded-[16px] rounded-bl-[5px] border border-[var(--neeko-border)] bg-[var(--neeko-surface-subtle)] px-3 py-1.5 text-[11px] text-[var(--neeko-ink-muted)]">
              <span className="neeko-spinner" aria-hidden="true" />
              <span>Neeko 正在回应…</span>
            </div>
          </div>
        )}
      </div>

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-[var(--neeko-divider)] px-3 py-2.5"
      >
        <input
          ref={inputRef}
          type="text"
          maxLength={2000}
          value={draft}
          disabled={!isOnline}
          onChange={(ev) => setDraft(ev.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={isOnline ? '和 Neeko 说点什么…' : '离线预览中（连接后可发送）'}
          aria-label="输入发送给 Neeko 的文字消息"
          className="min-w-0 flex-1 rounded-full border border-[var(--neeko-border)] bg-[var(--neeko-surface-input)] px-3.5 py-2 text-base text-[var(--neeko-ink)] placeholder:text-[var(--neeko-ink-faint)] transition-colors focus:border-[var(--neeko-accent)] focus:outline-none disabled:opacity-55 lg:text-xs"
        />
        <button
          type="submit"
          disabled={!isOnline || draft.trim().length === 0}
          aria-label="发送消息"
          className="neeko-btn-accent inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full disabled:opacity-40"
        >
          <IconSend size={14} />
        </button>
      </form>
    </section>
  );
}
