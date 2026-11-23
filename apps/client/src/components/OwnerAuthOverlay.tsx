import { useState, type FormEvent } from 'react';
import { postOwnerLogin } from '../live/gateway-client.js';

export interface OwnerAuthOverlayProps {
  readonly open: boolean;
  readonly onAuthenticated: () => void;
}

export function OwnerAuthOverlay({ open, onAuthenticated }: OwnerAuthOverlayProps) {
  const [token, setToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setError('请输入主人访问口令');
      return;
    }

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
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 px-5 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label="Neeko 房间口令解锁"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-sm space-y-4 rounded-3xl border border-white/15 bg-slate-900/85 p-6 text-slate-100 shadow-2xl"
      >
        <div className="space-y-1">
          <p className="text-xs font-medium tracking-wider text-indigo-300 uppercase">
            Neeko Private Room
          </p>
          <h2 className="text-lg font-semibold">输入主人访问口令</h2>
          <p className="text-xs text-slate-400">
            验证通过后将签发 30 天 HttpOnly 会话 Cookie，口令不会保存在浏览器本地存储中。
          </p>
        </div>

        <input
          type="password"
          autoFocus
          autoComplete="current-password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="输入 NEEKO_OWNER_ACCESS_TOKEN"
          disabled={submitting}
          className="w-full rounded-2xl border border-white/15 bg-slate-950/70 px-4 py-3 text-sm text-white placeholder-slate-500 outline-none focus:border-indigo-400"
        />

        {error && (
          <p className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-2xl bg-indigo-500 px-4 py-3 text-sm font-medium text-white transition hover:bg-indigo-400 disabled:opacity-50"
        >
          {submitting ? '正在验证...' : '解锁进入 3D 房间'}
        </button>
      </form>
    </div>
  );
}
