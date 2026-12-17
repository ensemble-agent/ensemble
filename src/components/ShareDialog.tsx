import { useEffect, useState } from 'react';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import {
  CalendarClock,
  Check,
  Copy,
  Globe,
  Loader2,
  Lock,
  Share2,
  UserCheck,
  X,
} from 'lucide-react';
import type { ChatShareMode, Conversation } from '../../shared/types';
import { updateConversationShare } from '../lib/api';
import { copyToClipboard } from '../lib/clipboard';

interface ShareDialogProps {
  open: boolean;
  conversation: Conversation | null;
  allowPublicSharing: boolean;
  onClose: () => void;
  onUpdated: (conversation: Conversation) => void;
}

function toDateTimeLocalValue(ts: number | null | undefined): string {
  if (!ts) return '';
  const date = new Date(ts);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function parseDateTimeLocalValue(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

export function ShareDialog({
  open,
  conversation,
  allowPublicSharing,
  onClose,
  onUpdated,
}: ShareDialogProps) {
  const [selectedMode, setSelectedMode] = useState<ChatShareMode>('registered');
  const [oneTime, setOneTime] = useState(false);
  const [expiresInput, setExpiresInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !conversation) return;
    const initialOneTime = Boolean(conversation.shareOneTime);
    setOneTime(initialOneTime);
    setExpiresInput(toDateTimeLocalValue(conversation.shareExpiresAt));
    setSelectedMode(
      initialOneTime
        ? 'public'
        : conversation.shareMode ?? (allowPublicSharing ? 'public' : 'registered')
    );
    setError(null);
    setCopied(false);
    setSaving(false);
    // Only reset when opening or switching conversations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, conversation?.id, allowPublicSharing]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, saving, onClose]);

  const currentMode = conversation?.shareMode ?? null;
  const accessMode: ChatShareMode = oneTime ? 'public' : selectedMode;
  const shareUrl = conversation?.shareToken
    ? `${window.location.origin}/share/${conversation.shareToken}`
    : '';
  const parsedExpires = parseDateTimeLocalValue(expiresInput);
  const expiresInvalid = parsedExpires !== null && !Number.isFinite(parsedExpires);
  const nextExpiresAt = expiresInvalid ? null : parsedExpires;
  const currentExpiresComparable =
    conversation?.shareExpiresAt != null
      ? Math.floor(conversation.shareExpiresAt / 60000) * 60000
      : null;
  const isDirty =
    currentMode !== accessMode ||
    Boolean(conversation?.shareOneTime) !== oneTime ||
    nextExpiresAt !== currentExpiresComparable ||
    expiresInvalid;
  const isShared = Boolean(currentMode && conversation?.shareToken);
  const isExpired = Boolean(
    currentMode && conversation?.shareExpiresAt && conversation.shareExpiresAt <= Date.now()
  );

  const handleApply = async () => {
    if (!conversation || saving) return;
    const parsed = parseDateTimeLocalValue(expiresInput);
    if (parsed !== null && !Number.isFinite(parsed)) {
      setError('Choose a valid expiration date.');
      return;
    }
    if (parsed !== null && parsed <= Date.now()) {
      setError('Expiration date must be in the future.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await updateConversationShare(conversation.id, accessMode, {
        expiresAt: parsed,
        oneTime,
      });
      onUpdated(updated);
      setSelectedMode(accessMode);
      setCopied(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update sharing');
    } finally {
      setSaving(false);
    }
  };

  const handleStopSharing = async () => {
    if (!conversation || saving) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await updateConversationShare(conversation.id, 'off');
      onUpdated(updated);
      setCopied(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to stop sharing');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    const ok = await copyToClipboard(shareUrl);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <AnimatePresence>
      {open && conversation && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
          onClick={() => {
            if (!saving) onClose();
          }}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Share chat"
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ type: 'spring', stiffness: 440, damping: 34 }}
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text)] shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--cgpt-border)] px-5 py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]">
                  <Share2 className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="truncate text-[16px] font-semibold tracking-tight">
                    Share chat
                  </h2>
                  <p className="truncate text-[12px] text-[var(--cgpt-text-secondary)]">
                    {conversation.title}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                aria-label="Close share dialog"
                className="rounded-lg p-1.5 text-[var(--cgpt-text-muted)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div>
                <div className="mb-1.5 text-[12px] font-medium text-[var(--cgpt-text-secondary)]">
                  Who can open this shared chat?
                </div>
                <LayoutGroup id="shareAccessPillGroup">
                  <div
                    role="tablist"
                    aria-label="Share access mode"
                    className="relative grid grid-cols-2 gap-1 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/60 p-1"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={accessMode === 'public'}
                      disabled={!allowPublicSharing || saving}
                      onClick={() => setSelectedMode('public')}
                      className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-[12.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        accessMode === 'public'
                          ? 'text-[var(--cgpt-bg)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                      }`}
                    >
                      {accessMode === 'public' && (
                        <motion.span
                          layoutId="shareAccessPill"
                          transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                          className="absolute inset-0 -z-10 rounded-lg bg-[var(--cgpt-text)]"
                        />
                      )}
                      <Globe className="h-3.5 w-3.5 shrink-0" />
                      <span>Anyone with link</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={accessMode === 'registered'}
                      disabled={saving || oneTime}
                      onClick={() => setSelectedMode('registered')}
                      className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-2 text-[12.5px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                        accessMode === 'registered'
                          ? 'text-[var(--cgpt-bg)]'
                          : 'text-[var(--cgpt-text-secondary)] hover:text-[var(--cgpt-text)]'
                      }`}
                    >
                      {accessMode === 'registered' && (
                        <motion.span
                          layoutId="shareAccessPill"
                          transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                          className="absolute inset-0 -z-10 rounded-lg bg-[var(--cgpt-text)]"
                        />
                      )}
                      <UserCheck className="h-3.5 w-3.5 shrink-0" />
                      <span>Registered users</span>
                    </button>
                  </div>
                </LayoutGroup>
                <p className="mt-2 text-[12px] leading-relaxed text-[var(--cgpt-text-secondary)]">
                  {accessMode === 'public'
                    ? 'Anyone who receives the link can view this chat read-only — no account required.'
                    : 'Only people signed in to a registered account on this site can view this chat read-only.'}
                </p>
                {!allowPublicSharing && (
                  <p className="mt-1.5 flex items-start gap-1.5 text-[11.5px] text-[var(--cgpt-text-muted)]">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    Public no-account links are disabled by the administrator. Sharing is limited to
                    registered users.
                  </p>
                )}
              </div>

              <div className="space-y-3 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/45 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-[var(--cgpt-text)]">
                      One-time link
                    </div>
                    <div className="mt-0.5 text-[11.5px] leading-relaxed text-[var(--cgpt-text-muted)]">
                      Stops working after the first view. Must be public and cannot be opened while
                      signed in to Ensemble.
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={oneTime}
                    aria-label="One-time link"
                    disabled={saving || !allowPublicSharing}
                    onClick={() => {
                      const next = !oneTime;
                      setOneTime(next);
                      if (next) setSelectedMode('public');
                    }}
                    className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      oneTime
                        ? 'border-emerald-500/40 bg-emerald-500'
                        : 'border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]'
                    }`}
                  >
                    <motion.span
                      layout
                      transition={{ type: 'spring', stiffness: 520, damping: 32 }}
                      className={`inline-block h-3.5 w-3.5 rounded-full shadow-sm ${
                        oneTime
                          ? 'translate-x-4 bg-white'
                          : 'translate-x-0.5 bg-[var(--cgpt-text-secondary)]'
                      }`}
                    />
                  </button>
                </div>

                <div>
                  <label className="block text-[11.5px] font-medium text-[var(--cgpt-text-secondary)]">
                    Expiration date &amp; time (optional)
                  </label>
                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="relative min-w-0 flex-1">
                      <CalendarClock className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cgpt-text-muted)]" />
                      <input
                        type="datetime-local"
                        value={expiresInput}
                        disabled={saving}
                        onChange={(e) => {
                          setExpiresInput(e.target.value);
                          if (error) setError(null);
                        }}
                        aria-label="Expiration date and time"
                        className="h-9 w-full min-w-0 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] pl-8 pr-2.5 text-[12px] text-[var(--cgpt-text)] outline-none focus:border-[var(--cgpt-text-muted)] [color-scheme:light] disabled:opacity-50 dark:[color-scheme:dark]"
                      />
                    </div>
                    {expiresInput && (
                      <button
                        type="button"
                        onClick={() => setExpiresInput('')}
                        disabled={saving}
                        className="h-9 shrink-0 rounded-lg border border-[var(--cgpt-border)] px-2.5 text-[11.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface)] hover:text-[var(--cgpt-text)] disabled:opacity-50"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-[var(--cgpt-text-muted)]">
                    Leave empty for a link that never expires.
                  </p>
                </div>
              </div>

              {isShared && shareUrl && (
                <motion.div
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  className="space-y-2 rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/55 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--cgpt-text-secondary)]">
                      Share link
                    </span>
                    <span className="inline-flex flex-wrap items-center gap-1">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
                          isExpired
                            ? 'border-rose-500/35 bg-rose-500/10 text-rose-400'
                            : 'border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] text-[var(--cgpt-text-secondary)]'
                        }`}
                      >
                        {isExpired ? (
                          'Expired'
                        ) : currentMode === 'public' ? (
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
                      {conversation.shareOneTime && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[10.5px] font-medium text-amber-500">
                          One-time
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      readOnly
                      value={shareUrl}
                      onFocus={(e) => e.currentTarget.select()}
                      aria-label="Share URL"
                      className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 font-mono text-[11.5px] text-[var(--cgpt-text)] outline-none focus:border-[var(--cgpt-text-muted)]"
                    />
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--cgpt-text)] px-3 text-[12.5px] font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85"
                    >
                      {copied ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" />
                          Copy
                        </>
                      )}
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--cgpt-text-muted)]">
                    <span>
                      {conversation.shareOneTime
                        ? 'Stops working after the first view.'
                        : 'Can be viewed multiple times.'}
                    </span>
                    <span>
                      {conversation.shareExpiresAt
                        ? `${isExpired ? 'Expired' : 'Expires'} ${new Date(
                            conversation.shareExpiresAt
                          ).toLocaleString()}`
                        : 'Never expires.'}
                    </span>
                  </div>
                  {isDirty && (
                    <p className="text-[11.5px] text-amber-500">
                      {isExpired
                        ? 'This link has expired — apply a future expiration date or stop sharing.'
                        : 'Sharing options changed — apply the update to save them.'}
                    </p>
                  )}
                </motion.div>
              )}

              {!isShared && (
                <div className="rounded-xl border border-dashed border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]/35 px-3.5 py-3 text-[12px] leading-relaxed text-[var(--cgpt-text-secondary)]">
                  Sharing is off. Choose who can view this chat and link options above, then create
                  a share link.
                </div>
              )}

              {error && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-400">
                  {error}
                </div>
              )}

              <p className="text-[11.5px] leading-relaxed text-[var(--cgpt-text-muted)]">
                Shared chats are read-only snapshots of the conversation. Workspace files, terminal
                sessions, and uploaded attachments are not shared.
              </p>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--cgpt-border)] px-5 py-3.5">
              <div>
                {isShared && (
                  <button
                    type="button"
                    onClick={handleStopSharing}
                    disabled={saving}
                    className="rounded-full border border-rose-500/40 px-4 py-2 text-[13px] font-medium text-rose-400 transition hover:bg-rose-500/10 disabled:opacity-50"
                  >
                    Stop sharing
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={saving}
                  className="rounded-full border border-[var(--cgpt-border)] px-4 py-2 text-[13px] font-medium text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface)] disabled:opacity-50"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleApply}
                  disabled={saving || (isShared && !isDirty)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--cgpt-text)] px-4 py-2 text-[13px] font-semibold text-[var(--cgpt-bg)] transition hover:opacity-85 disabled:opacity-45"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {isShared ? 'Update access' : 'Create share link'}
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
