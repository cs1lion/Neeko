import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { postOwnerLogin } from '../live/gateway-client.js';
import {
  MOTION_DURATION,
  useFocusReturn,
  useFocusTrap,
  usePresence,
} from '../ui/continuity.js';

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
      className={`fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 px-5 backdrop-blur-md ${
        closing
          ? 'neeko-exit-fade neeko-presence-exit pointer-events-none'
          : 'neeko-enter-fade'
      }`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="neeko-owner-auth-title"
      aria-hidden={closing || undefined}
      inert={closing ? true : undefined}
    >
      <form
        ref={formRef}
        onSubmit={(e) => void handleSubmit(e)}
        className={`w-full max-w-sm space-y-4 rounded-3xl border border-white/15 bg-slate-900/85 p-6 text-slate-100 shadow-2xl ${
          closing ? 'neeko-exit-pop' : 'neeko-enter-pop'
        }`}
      >
        <div className="space-y-1">
          <p className="text-xs font-medium tracking-wider text-indigo-300 uppercase">
            Neeko Private Room
          </p>
          <h2 id="neeko-owner-auth-title" className="text-lg font-semibold">
            输入主人访问口令
          </h2>
          <p className="text-xs text-slate-400">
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
          placeholder="输入 NEEKO_OWNER_ACCESS_TOKEN"
          disabled={submitting}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'neeko-owner-auth-error' : undefined}
          className="w-full rounded-2xl border border-white/15 bg-slate-950/70 px-4 py-3 text-sm text-white transition-colors duration-200 placeholder-slate-500 focus:border-indigo-400 disabled:opacity-60"
        />

        {error && (
          <p
            id="neeko-owner-auth-error"
            role="alert"
            className="neeko-enter-pop rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          aria-busy={submitting}
          className="neeko-option neeko-tap inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-indigo-500 px-4 py-3 text-sm font-medium text-white enabled:hover:bg-indigo-400 disabled:opacity-50"
        >
          {submitting ? (
            <>
              <span className="neeko-spinner" aria-hidden="true" />
              <span>正在验证…</span>
            </>
          ) : (
            '解锁进入 3D 房间'
          )}
        </button>
      </form>
    </div>
  );
}
