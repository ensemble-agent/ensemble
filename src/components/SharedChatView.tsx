import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowLeft, Globe, Loader2, Lock, Share2, TriangleAlert } from 'lucide-react';
import type { SharedChatPayload } from '../../shared/types';
import {
  fetchSharedChat,
  SharedChatError,
} from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';
import { MessageItem } from './MessageItem';
import { ModelIcon } from './ModelIcon';

interface SharedChatViewProps {
  token: string;
}

function formatSharedDate(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SharedChatView({ token }: SharedChatViewProps) {
  const [payload, setPayload] = useState<SharedChatPayload | null>(null);
  const [error, setError] = useState<{
    message: string;
    status: number;
    requiresAuth: boolean;
  } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    document.documentElement.classList.add('dark');
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchSharedChat(token)
      .then((data) => {
        if (cancelled) return;
        setPayload(data);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof SharedChatError) {
          setError({
            message: err.message,
            status: err.status,
            requiresAuth: err.requiresAuth,
          });
        } else {
          setError({
            message: err instanceof Error ? err.message : 'Failed to load shared chat',
            status: 0,
            requiresAuth: false,
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  useEffect(() => {
    document.title = payload ? `${payload.title} — Shared chat — Ensemble` : 'Shared chat — Ensemble';
  }, [payload]);

  if (loading) {
    return (
      <div className="flex min-h-dvh w-full flex-col items-center justify-center gap-3 bg-[var(--cgpt-bg)] text-sm text-[var(--cgpt-text-muted)]">
        <Loader2 className="h-6 w-6 animate-spin" />
        <span>Loading shared chat...</span>
      </div>
    );
  }

  if (error) {
    const signInHref = `/?next=${encodeURIComponent(window.location.pathname)}`;
    return (
      <div className="flex min-h-dvh w-full flex-col items-center justify-center bg-[var(--cgpt-bg)] px-4 py-10 text-[var(--cgpt-text)]">
        <motion.div
          initial={{ opacity: 0, y: 10, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: 'spring', stiffness: 420, damping: 34 }}
          className="w-full max-w-md rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 p-6 text-center shadow-2xl"
        >
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]">
            {error.requiresAuth ? (
              <Lock className="h-5 w-5" />
            ) : (
              <TriangleAlert className="h-5 w-5 text-amber-400" />
            )}
          </div>
          <h1 className="text-lg font-semibold tracking-tight">
            {error.requiresAuth
              ? 'This shared chat is for registered users'
              : 'Shared chat unavailable'}
          </h1>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--cgpt-text-secondary)]">
            {error.requiresAuth
              ? 'Sign in to your registered Ensemble account on this site to view this shared conversation.'
              : error.message}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <a
              href="/"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--cgpt-border)] px-4 py-2 text-[13px] font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-bg)]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Ensemble home
            </a>
            {error.requiresAuth && (
              <a
                href={signInHref}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-4 py-2 text-[13px] font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85"
              >
                Sign in to view
              </a>
            )}
          </div>
        </motion.div>
      </div>
    );
  }

  if (!payload) return null;

  return (
    <div className="min-h-dvh w-full bg-[var(--cgpt-bg)] text-[var(--cgpt-text)]">
      <header className="sticky top-0 z-20 border-b border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-[52rem] items-center justify-between gap-3 px-3 py-3 sm:px-4">
          <a
            href="/"
            className="flex min-w-0 items-center gap-2 rounded-lg px-1 py-0.5 transition hover:bg-[var(--cgpt-surface)]"
            title="Ensemble home"
          >
            <ModelIcon iconKey="ensemble" className="h-5 w-5 shrink-0" />
            <span className="hidden text-[13.5px] font-semibold tracking-tight sm:inline">
              Ensemble
            </span>
            <span className="rounded-full border border-[var(--cgpt-border)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--cgpt-text-secondary)]">
              Shared chat
            </span>
          </a>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/70 px-2.5 py-1 text-[11px] font-medium text-[var(--cgpt-text-secondary)]">
              {payload.mode === 'public' ? (
                <>
                  <Globe className="h-3 w-3" />
                  Anyone with link
                </>
              ) : (
                <>
                  <Lock className="h-3 w-3" />
                  Registered users
                </>
              )}
            </span>
            <a
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)]"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Open Ensemble</span>
            </a>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[52rem] px-3 pb-10 pt-5 sm:px-4 sm:pt-6">
        <div className="mb-6 border-b border-[var(--cgpt-border)] pb-4">
          <h1 className="text-[22px] font-semibold tracking-tight sm:text-[26px]">
            {payload.title}
          </h1>
          <p className="mt-1.5 text-[12.5px] text-[var(--cgpt-text-secondary)]">
            Shared by <span className="font-medium text-[var(--cgpt-text)]">{payload.owner.username}</span>
            {' · '}
            {formatSharedDate(payload.updatedAt)}
            {' · '}
            {payload.messages.length} {payload.messages.length === 1 ? 'message' : 'messages'}
          </p>
        </div>

        {payload.messages.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--cgpt-border)] px-4 py-10 text-center text-sm text-[var(--cgpt-text-muted)]">
            This conversation has no messages yet.
          </div>
        ) : (
          <div className="space-y-5 pb-4 sm:space-y-6">
            {payload.messages.map((msg) => (
              <MessageItem
                key={msg.id}
                message={msg}
                artifacts={[]}
                activeArtifactId={null}
                tasksEnabled={true}
                ttsEnabled={false}
                onCopy={copyToClipboard}
              />
            ))}
          </div>
        )}

        <div className="mt-8 border-t border-[var(--cgpt-border)] pt-4 text-center text-[11.5px] text-[var(--cgpt-text-muted)]">
          Read-only shared conversation from Ensemble. Workspace files and attachments are not included.
        </div>
      </main>
    </div>
  );
}
