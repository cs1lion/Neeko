import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { postOwnerLogin } from '../live/gateway-client.js';
import {
  MOTION_DURATION,
  useFocusReturn,
  useFocusTrap,
  usePresence,
} from '../ui/continuity.js';
import { IconLock } from '../ui/icons.js';

export interface OwnerAuthOverlayProps {
  readonly open: boolean;
  readonly onAuthenticated: () => void;
}

export function OwnerAuthOverlay({ open, onAuthenticated }: OwnerAuthOverlayProps) {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const submittingRef = useRef(false);

  const { mounted, exiting } = usePresence(open, MOTION_DURATION.exit);
  useFocusReturn(open);
  useFocusTrap(open, formRef);

  useLayoutEffect(() => {
    if (!open) return;
    setError(null);
  }, [open]);

  useEffect(() => {
    if (!open || !mounted) return;
    passwordRef.current?.focus({ preventScroll: true });
  }, [open, mounted]);

  if (!mounted) return null;

  const closing = !open && exiting;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submittingRef.current) return;
    const trimmed = token.trim();
    if (!trimmed) {
      setError('请输入主人访问口令');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const result = await postOwnerLogin(trimmed);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setToken('');
      onAuthenticated();
    } catch {
      setError('连接 Gateway 失败，请稍后重试');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center px-5 backdrop-blur-md ${
        closing
          ? 'neeko-exit-fade neeko-presence-exit pointer-events-none'
          : 'neeko-enter-fade'
      }`}
      style={{ backgroundColor: 'var(--neeko-backdrop-scrim)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="neeko-owner-auth-title"
      aria-hidden={closing || undefined}
      inert={closing ? true : undefined}
    >
      <form
        ref={formRef}
        onSubmit={(e) => void handleSubmit(e)}
        className={`neeko-glass-strong w-full max-w-sm space-y-5 rounded-[24px] p-6 ${
          closing ? 'neeko-exit-pop' : 'neeko-enter-pop'
        }`}
      >
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-[var(--neeko-accent)] uppercase">
            <IconLock size={14} />
            <span>Neeko Private Room</span>
          </div>
          <h2 id="neeko-owner-auth-title" className="text-lg font-semibold tracking-tight text-[var(--neeko-ink)]">
            输入主人访问口令
          </h2>
          <p className="text-xs leading-relaxed text-[var(--neeko-ink-muted)]">
            验证通过后将签发 30 天 HttpOnly 会话 Cookie，口令不会保存在浏览器本地存储中。
          </p>
        </div>

        <input
          ref={passwordRef}
          type="password"
          autoComplete="current-password"
          autoCapitalize="off"
          spellCheck={false}
          value={token}
          onChange={(e) => {
            setToken(e.target.value);
            setError(null);
          }}
          placeholder="输入 NEEKO_OWNER_TOKEN"
          disabled={submitting}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'neeko-owner-auth-error' : undefined}
          className="w-full rounded-2xl border border-[var(--neeko-border-strong)] bg-[var(--neeko-surface-input)] px-4 py-3 text-base text-[var(--neeko-ink)] placeholder:text-[var(--neeko-ink-faint)] transition-colors duration-200 focus:border-[var(--neeko-accent)] disabled:opacity-60 sm:text-sm"
        />

        {error && (
          <p
            id="neeko-owner-auth-error"
            role="alert"
            className="neeko-enter-pop rounded-xl border border-[var(--neeko-danger-border)] bg-[var(--neeko-danger-soft)] px-3.5 py-2 text-xs text-[var(--neeko-danger)]"
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          aria-busy={submitting}
          className="neeko-btn-accent neeko-option neeko-tap inline-flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold disabled:opacity-50"
        >
          {submitting ? (
            <>
              <span className="neeko-spinner" aria-hidden="true" />
              <span>正在验证…</span>
            </>
          ) : (
            '解锁进入房间'
          )}
        </button>
      </form>
    </div>
  );
}
