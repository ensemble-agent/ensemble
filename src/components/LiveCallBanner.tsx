import { motion } from 'framer-motion';
import { Bot, Loader2, Mic, MicOff, PhoneOff, VolumeX } from 'lucide-react';
import type { LiveVoiceClientState } from '../lib/live-voice-client';

interface LiveCallBannerProps {
  state: LiveVoiceClientState;
  onToggleMute: () => void;
  onInterrupt: () => void;
  onHangUp: () => void;
}

export function LiveCallBanner({
  state,
  onToggleMute,
  onInterrupt,
  onHangUp,
}: LiveCallBannerProps) {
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

  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 420, damping: 32 }}
      className="mb-2.5 overflow-hidden rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)]/95 px-3.5 py-2.5 shadow-lg shadow-black/20 backdrop-blur-md"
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
            <p className="truncate text-[11px] text-[var(--cgpt-text-muted)]">
              {state.error
                ? state.error
                : state.delegating && state.delegatingPrompt
                  ? `Task: ${state.delegatingPrompt}`
                  : activeTranscript ||
                    (state.model ? `Connected with ${state.model}` : 'Speak naturally anytime')}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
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
    </motion.div>
  );
}
