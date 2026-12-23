import { useState, type FormEvent } from 'react';
import { motion } from 'framer-motion';
import { Loader2, ShieldCheck } from 'lucide-react';
import type { UserPublic } from '../../shared/types';
import { loginAccount, registerAccount } from '../lib/api';
import { ModelIcon } from './ModelIcon';

interface AuthViewProps {
  hasUsers: boolean;
  allowRegistration: boolean;
  onAuthenticated: (user: UserPublic) => void;
}

export function AuthView({ hasUsers, allowRegistration, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>(hasUsers ? 'login' : 'register');
  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      if (mode === 'register') {
        const res = await registerAccount({ username, email, password });
        onAuthenticated(res.user);
      } else {
        const res = await loginAccount({ identifier, password });
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-dvh w-full flex-col items-center justify-center bg-[var(--cgpt-bg)] px-4 py-8 text-[var(--cgpt-text)]">
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: 'spring', stiffness: 400, damping: 34 }}
        className="w-full max-w-sm rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 p-6 shadow-2xl"
      >
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] shadow-sm">
            <ModelIcon iconKey="ensemble" className="h-7 w-7" />
          </div>
          <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--cgpt-text-muted)]">
            Ensemble
          </div>
          <div className="mb-2 text-[11.5px] font-medium text-[var(--cgpt-text-secondary)]">
            Many agents. One workspace.
          </div>
          <h1 className="text-xl font-semibold tracking-tight">
            {mode === 'register' ? 'Create your account' : 'Welcome back'}
          </h1>
          <p className="mt-1 text-[13px] text-[var(--cgpt-text-secondary)]">
            {!hasUsers
              ? 'The first account registered becomes the site Administrator.'
              : 'Sign in to access your isolated workspace and models.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === 'register' ? (
            <>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                  Username
                </label>
                <input
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="alex"
                  className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--cgpt-text-muted)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                  Email
                </label>
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="alex@example.com"
                  className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--cgpt-text-muted)]"
                />
              </div>
            </>
          ) : (
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
                Email or Username
              </label>
              <input
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="alex@example.com"
                className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--cgpt-text-muted)]"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--cgpt-text-secondary)]">
              Password
            </label>
            <input
              required
              type="password"
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 6 characters"
              className="w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3.5 py-2.5 text-sm outline-none focus:border-[var(--cgpt-text-muted)]"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[var(--cgpt-text)] py-2.5 text-sm font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:opacity-50"
          >
            {loading && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>{mode === 'register' ? 'Create Account' : 'Sign In'}</span>
          </button>
        </form>

        {(allowRegistration || !hasUsers) && (
          <div className="mt-4 text-center text-xs text-[var(--cgpt-text-secondary)]">
            {mode === 'login' ? (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode('register');
                }}
                className="hover:text-[var(--cgpt-text)] hover:underline"
              >
                Don&apos;t have an account? Sign up
              </button>
            ) : (
              hasUsers && (
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setMode('login');
                  }}
                  className="hover:text-[var(--cgpt-text)] hover:underline"
                >
                  Already have an account? Sign in
                </button>
              )
            )}
          </div>
        )}

        <div className="mt-5 flex flex-col items-center gap-1.5 text-center text-[11px] text-[var(--cgpt-text-muted)]">
          <span className="flex items-center justify-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Isolated per-chat containers &amp; strict data separation</span>
          </span>
          <span>
            Inspired by{' '}
            <a
              href="https://github.com/pingdotgg/t3code"
              target="_blank"
              rel="noreferrer"
              className="underline decoration-dotted underline-offset-2 hover:text-[var(--cgpt-text-secondary)]"
            >
              T3 Code
            </a>{' '}
            &amp;{' '}
            <a
              href="https://github.com/LibreChat-AI/LibreChat"
              target="_blank"
              rel="noreferrer"
              className="underline decoration-dotted underline-offset-2 hover:text-[var(--cgpt-text-secondary)]"
            >
              LibreChat
            </a>
          </span>
        </div>
      </motion.div>
    </div>
  );
}
