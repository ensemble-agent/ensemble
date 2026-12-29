import { AnimatePresence, motion } from 'framer-motion';
import {
  Bot,
  Check,
  Copy,
  Loader2,
  MessageSquareText,
  Mic,
  MicOff,
  PhoneOff,
  SwitchCamera,
  Trash2,
  Video,
  VideoOff,
  VolumeX,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { LiveVoiceClientState } from '../lib/live-voice-client';
import { copyToClipboard } from '../lib/clipboard';

interface LiveCallBannerProps {
  state: LiveVoiceClientState;
  videoStream: MediaStream | null;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onSwitchCamera: () => void;
  onInterrupt: () => void;
  onClearTranscript?: () => void;
  onHangUp: () => void;
}

export function LiveCallBanner({
  state,
  videoStream,
  onToggleMute,
  onToggleCamera,
  onSwitchCamera,
  onInterrupt,
  onClearTranscript,
  onHangUp,
}: LiveCallBannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const [expandedPreview, setExpandedPreview] = useState(false);
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [copiedTranscript, setCopiedTranscript] = useState(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (state.cameraEnabled && videoStream) {
      if (el.srcObject !== videoStream) {
        el.srcObject = videoStream;
      }
      void el.play().catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [state.cameraEnabled, state.videoStreamVersion, videoStream]);

  useEffect(() => {
    if (transcriptOpen) {
      transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [transcriptOpen, state.transcriptHistory]);

  const handleCopyTranscript = async () => {
    const text = state.transcriptHistory
      .map((entry) => {
        const who =
          entry.role === 'user' ? 'You' : entry.role === 'assistant' ? 'Assistant' : 'System';
        const time = new Date(entry.timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        return `[${time}] ${who}: ${entry.text}`;
      })
      .join('\n');
    if (!text) return;
    const ok = await copyToClipboard(text);
    if (!ok) return;
    setCopiedTranscript(true);
    setTimeout(() => setCopiedTranscript(false), 1600);
  };

  const statusLabel =
    state.status === 'connecting'
      ? 'Connecting live voice…'
      : state.delegating
        ? `Running ${state.model || 'agent'}…`
        : state.status === 'speaking'
          ? 'Speaking'
          : state.muted
            ? 'Muted'
            : 'Listening';

  const activeTranscript =
    state.status === 'speaking' && state.assistantTranscript
      ? state.assistantTranscript
      : state.userTranscript || state.assistantTranscript;

  const subText =
    state.error ||
    state.cameraError ||
    (state.delegating && state.delegatingPrompt
      ? `Task: ${state.delegatingPrompt}`
      : activeTranscript ||
        (state.cameraEnabled
          ? `Camera active (${state.cameraFacing === 'user' ? 'Front' : 'Back'})`
          : state.model
            ? `Connected with ${state.model}`
            : 'Speak naturally anytime'));

  const historyCount = state.transcriptHistory.length;

  return (
    <motion.div
      data-no-swipe
      initial={{ opacity: 0, y: 8, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
      className="mx-auto mb-2.5 w-full max-w-[48rem] overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)]/95 px-3.5 py-2.5 shadow-lg shadow-black/20 backdrop-blur-md"
    >
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {/* Animated live voice orb */}
          <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400">
            {state.status !== 'connecting' && !state.muted && (
              <span
                style={{
                  transform: `scale(${1 + Math.min(0.45, state.status === 'speaking' ? 0.25 : state.micLevel * 0.45)})`,
                }}
                className={`absolute inset-0 rounded-full transition-transform duration-100 ${
                  state.status === 'speaking' ? 'bg-sky-400/25' : 'bg-emerald-500/25'
                }`}
              />
            )}
            {state.status === 'connecting' ? (
              <Loader2 className="relative z-10 h-4 w-4 animate-spin text-sky-400" />
            ) : state.delegating ? (
              <Bot className="relative z-10 h-4 w-4 text-sky-400" />
            ) : (
              <span
                className={`relative z-10 h-2.5 w-2.5 rounded-full ${
                  state.muted
                    ? 'bg-zinc-400'
                    : state.status === 'speaking'
                      ? 'bg-sky-400'
                      : 'bg-emerald-400'
                }`}
              />
            )}
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-[var(--cgpt-text)]">
                {statusLabel}
              </span>
              {state.liveModel && (
                <span className="hidden truncate rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--cgpt-text-muted)] sm:inline-block">
                  {state.liveModel}
                </span>
              )}
            </div>
            <p
              className={`truncate text-[11px] ${
                state.cameraError ? 'text-amber-400' : 'text-[var(--cgpt-text-muted)]'
              }`}
            >
              {subText}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTranscriptOpen((v) => !v)}
            title={transcriptOpen ? 'Hide live transcript' : 'Show live transcript'}
            aria-label={transcriptOpen ? 'Hide live transcript' : 'Show live transcript'}
            aria-expanded={transcriptOpen}
            className={`relative flex h-8 w-8 items-center justify-center rounded-full border transition ${
              transcriptOpen
                ? 'border-sky-500/40 bg-sky-500/15 text-sky-400'
                : 'border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
            }`}
          >
            <MessageSquareText className="h-3.5 w-3.5" />
            {historyCount > 0 && !transcriptOpen && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-sky-500 px-1 text-[9px] font-semibold text-white">
                {historyCount > 99 ? '99' : historyCount}
              </span>
            )}
          </button>

          {state.status === 'speaking' && (
            <button
              type="button"
              onClick={onInterrupt}
              title="Interrupt speech"
              aria-label="Interrupt speech"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
            >
              <VolumeX className="h-3.5 w-3.5" />
            </button>
          )}
          {state.cameraAllowed && (
            <>
              <button
                type="button"
                onClick={onToggleCamera}
                disabled={state.status === 'connecting'}
                title={state.cameraEnabled ? 'Turn off camera' : 'Share camera with live agent'}
                aria-label={state.cameraEnabled ? 'Turn off camera' : 'Share camera'}
                className={`flex h-8 w-8 items-center justify-center rounded-full border transition disabled:opacity-40 ${
                  state.cameraEnabled
                    ? 'border-sky-500/40 bg-sky-500/15 text-sky-400'
                    : 'border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
                }`}
              >
                {state.cameraEnabled ? (
                  <Video className="h-3.5 w-3.5" />
                ) : (
                  <VideoOff className="h-3.5 w-3.5" />
                )}
              </button>
              <AnimatePresence initial={false}>
                {state.cameraEnabled && (
                  <motion.button
                    key="switch-camera-btn"
                    type="button"
                    initial={{ width: 0, opacity: 0, scale: 0.85 }}
                    animate={{ width: 32, opacity: 1, scale: 1 }}
                    exit={{ width: 0, opacity: 0, scale: 0.85 }}
                    transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                    onClick={onSwitchCamera}
                    title={`Switch to ${state.cameraFacing === 'user' ? 'back' : 'front'} camera`}
                    aria-label={`Switch to ${state.cameraFacing === 'user' ? 'back' : 'front'} camera`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)] transition hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]"
                  >
                    <SwitchCamera className="h-3.5 w-3.5" />
                  </motion.button>
                )}
              </AnimatePresence>
            </>
          )}
          <button
            type="button"
            onClick={onToggleMute}
            title={state.muted ? 'Unmute microphone' : 'Mute microphone'}
            aria-label={state.muted ? 'Unmute microphone' : 'Mute microphone'}
            className={`flex h-8 w-8 items-center justify-center rounded-full border transition ${
              state.muted
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-400'
                : 'border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-[var(--cgpt-text-secondary)] hover:bg-[var(--cgpt-surface-hover)] hover:text-[var(--cgpt-text)]'
            }`}
          >
            {state.muted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onHangUp}
            title="End live call"
            aria-label="End live call"
            className="flex h-8 items-center gap-1.5 rounded-full bg-rose-600 px-3 text-xs font-medium text-white transition hover:bg-rose-500"
          >
            <PhoneOff className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">End</span>
          </button>
        </div>
      </div>

      {/* Expandable Full Transcript Drawer */}
      <AnimatePresence initial={false}>
        {transcriptOpen && (
          <motion.div
            key="live-transcript-drawer"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            className="overflow-hidden"
          >
            <div className="mt-2.5 border-t border-[var(--cgpt-border)] pt-2.5">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-[var(--cgpt-text-secondary)]">
                  Call Transcript ({historyCount})
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={historyCount === 0}
                    onClick={() => void handleCopyTranscript()}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-2 text-[10.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:text-[var(--cgpt-text)] disabled:opacity-40"
                  >
                    {copiedTranscript ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedTranscript ? 'Copied' : 'Copy'}</span>
                  </button>
                  {onClearTranscript && (
                    <button
                      type="button"
                      disabled={historyCount === 0}
                      onClick={onClearTranscript}
                      className="inline-flex h-6 items-center gap-1 rounded-md border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] px-2 text-[10.5px] font-medium text-[var(--cgpt-text-secondary)] transition hover:text-rose-400 disabled:opacity-40"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Clear</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="max-h-56 space-y-2 overflow-y-auto rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 p-2.5 text-xs">
                {historyCount === 0 ? (
                  <p className="py-4 text-center text-[11px] text-[var(--cgpt-text-muted)]">
                    No transcript entries yet. Start speaking to record the conversation.
                  </p>
                ) : (
                  state.transcriptHistory.map((entry) => (
                    <div key={entry.id} className="space-y-0.5">
                      <div className="flex items-center gap-1.5 text-[10px]">
                        <span
                          className={`font-semibold uppercase tracking-wide ${
                            entry.role === 'user'
                              ? 'text-emerald-400'
                              : entry.role === 'assistant'
                                ? 'text-sky-400'
                                : 'text-amber-400'
                          }`}
                        >
                          {entry.role === 'user'
                            ? 'You'
                            : entry.role === 'assistant'
                              ? 'Assistant'
                              : 'System'}
                        </span>
                        <span className="text-[var(--cgpt-text-muted)]">
                          {new Date(entry.timestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-[var(--cgpt-text)]">
                        {entry.text}
                      </p>
                    </div>
                  ))
                )}
                <div ref={transcriptEndRef} />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {state.cameraEnabled && (
          <motion.div
            key="live-camera-preview"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', stiffness: 400, damping: 34 }}
            className="overflow-hidden"
          >
            <div className="mt-2.5 flex items-center gap-2.5 border-t border-[var(--cgpt-border)] pt-2.5">
              <button
                type="button"
                onClick={() => setExpandedPreview((v) => !v)}
                title={expandedPreview ? 'Shrink camera preview' : 'Expand camera preview'}
                className={`relative overflow-hidden rounded-xl border border-[var(--cgpt-border)] bg-black/80 transition-all ${
                  expandedPreview ? 'h-44 w-full max-w-xs' : 'h-16 w-24 shrink-0 sm:h-20 sm:w-28'
                }`}
              >
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className={`h-full w-full object-cover ${
                    state.cameraFacing === 'user' ? '-scale-x-100' : ''
                  }`}
                />
                <span className="absolute bottom-1 left-1 rounded-md bg-black/65 px-1.5 py-0.5 text-[9.5px] font-medium text-white backdrop-blur-sm">
                  {state.cameraFacing === 'user' ? 'Front' : 'Back'}
                </span>
              </button>
              {!expandedPreview && (
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--cgpt-text)]">
                    <span className="h-1.5 w-1.5 rounded-full bg-sky-400" />
                    <span>Live vision enabled</span>
                  </div>
                  <p className="text-[11px] leading-snug text-[var(--cgpt-text-muted)]">
                    Streaming {state.cameraFacing === 'user' ? 'front' : 'back'} camera snapshots
                    when the scene changes. Tap preview to resize.
                  </p>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
