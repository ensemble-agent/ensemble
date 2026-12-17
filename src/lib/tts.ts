import { sanitizeSpeechText } from '../../shared/speech-text';
import type { SpeechEngineMode } from '../../shared/types';
import { synthesizeSpeechAudio } from './api';

export const markdownToSpeechText = sanitizeSpeechText;

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

export interface SpeechPlaybackState {
  status: 'idle' | 'loading' | 'playing' | 'paused';
  mode: SpeechEngineMode | null;
  currentTime: number;
  duration: number;
  seekable: boolean;
  playbackRate: number;
}

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
const TTS_CACHE_LIMIT = 24;
const PLAYBACK_RATE_STORAGE_KEY = 'ensemble.tts.playbackRate';

function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  return Math.round(Math.min(3, Math.max(0.5, rate)) * 10) / 10;
}

function loadInitialPlaybackRate(): number {
  if (typeof window === 'undefined') return 1;
  try {
    const raw = window.localStorage.getItem(PLAYBACK_RATE_STORAGE_KEY);
    if (!raw) return 1;
    return clampPlaybackRate(Number(raw));
  } catch {
    return 1;
  }
}

let sharedAudioEl: HTMLAudioElement | null = null;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let playbackToken = 0;
let rafId: number | null = null;

let playbackState: SpeechPlaybackState = {
  status: 'idle',
  mode: null,
  currentTime: 0,
  duration: 0,
  seekable: false,
  playbackRate: loadInitialPlaybackRate(),
};

const playbackListeners = new Set<() => void>();

function updatePlaybackState(patch: Partial<SpeechPlaybackState>): void {
  playbackState = { ...playbackState, ...patch };
  for (const fn of playbackListeners) {
    fn();
  }
}

function stopProgressTicker(): void {
  if (rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function startProgressTicker(): void {
  stopProgressTicker();
  if (typeof requestAnimationFrame === 'undefined') return;
  const tick = () => {
    if (!activeAudio || activeAudio.paused || playbackState.status !== 'playing') {
      rafId = null;
      return;
    }
    const duration =
      Number.isFinite(activeAudio.duration) && activeAudio.duration > 0 ? activeAudio.duration : 0;
    const currentTime = Number.isFinite(activeAudio.currentTime) ? activeAudio.currentTime : 0;
    if (
      Math.abs(currentTime - playbackState.currentTime) >= 0.03 ||
      duration !== playbackState.duration
    ) {
      updatePlaybackState({
        currentTime,
        duration,
        seekable: duration > 0,
      });
    }
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

/** Subscribe to live TTS playback progress, duration, and speed state (useSyncExternalStore compatible). */
export function subscribeSpeechPlayback(listener: () => void): () => void {
  playbackListeners.add(listener);
  return () => {
    playbackListeners.delete(listener);
  };
}

/** Return the latest immutable snapshot of TTS playback state. */
export function getSpeechPlaybackState(): SpeechPlaybackState {
  return playbackState;
}

/** Adjust playback speed between 0.5x and 3.0x immediately and persist preference. */
export function setSpeechPlaybackRate(rate: number): void {
  const clamped = clampPlaybackRate(rate);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PLAYBACK_RATE_STORAGE_KEY, String(clamped));
    } catch {
      // ignore storage failure
    }
  }
  if (activeAudio) {
    activeAudio.playbackRate = clamped;
    (activeAudio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
  }
  updatePlaybackState({ playbackRate: clamped });
}

/** Seek active synthesized audio to a position in seconds. */
export function seekSpeechAudio(timeSeconds: number): void {
  if (!activeAudio) return;
  const duration =
    Number.isFinite(activeAudio.duration) && activeAudio.duration > 0
      ? activeAudio.duration
      : playbackState.duration;
  if (duration <= 0) return;
  const clamped = Math.max(0, Math.min(duration, timeSeconds));
  activeAudio.currentTime = clamped;
  updatePlaybackState({ currentTime: clamped, duration, seekable: true });
}

/** Pause or resume active synthesized audio playback without losing current position. */
export function togglePauseSpeaking(): void {
  if (!activeAudio) return;
  if (activeAudio.paused) {
    activeAudio.playbackRate = playbackState.playbackRate;
    void activeAudio.play().catch(() => {});
  } else {
    activeAudio.pause();
  }
}

const ttsBlobCache = new Map<string, Blob>();
const ttsInFlight = new Map<string, Promise<Blob>>();

/** Clear cached synthesized TTS audio (e.g., when admin updates TTS settings). */
export function clearSpeechAudioCache(): void {
  ttsBlobCache.clear();
  ttsInFlight.clear();
}

function getOrSynthesizeSpeechBlob(cleanText: string, bypassCache = false): Promise<Blob> {
  if (!bypassCache) {
    const cached = ttsBlobCache.get(cleanText);
    if (cached) {
      ttsBlobCache.delete(cleanText);
      ttsBlobCache.set(cleanText, cached);
      return Promise.resolve(cached);
    }
    const existing = ttsInFlight.get(cleanText);
    if (existing) {
      return existing;
    }
  }

  const req = synthesizeSpeechAudio(cleanText)
    .then((blob) => {
      if (ttsBlobCache.size >= TTS_CACHE_LIMIT) {
        const oldestKey = ttsBlobCache.keys().next().value;
        if (oldestKey !== undefined) ttsBlobCache.delete(oldestKey);
      }
      ttsBlobCache.set(cleanText, blob);
      return blob;
    })
    .finally(() => {
      if (ttsInFlight.get(cleanText) === req) {
        ttsInFlight.delete(cleanText);
      }
    });

  if (!bypassCache) {
    ttsInFlight.set(cleanText, req);
  }
  return req;
}

/**
 * Call synchronously inside a click/tap handler before async TTS synthesis so mobile
 * browsers keep user-gesture activation on the shared audio element.
 */
export function unlockSpeechAudio(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined') return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = 'auto';
  }
  try {
    sharedAudioEl.src = SILENT_WAV_DATA_URI;
    const p = sharedAudioEl.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    // ignore
  }
  return sharedAudioEl;
}

export function stopSpeaking(): void {
  playbackToken += 1;
  stopProgressTicker();
  if (activeAudio) {
    try {
      activeAudio.onended = null;
      activeAudio.onerror = null;
      activeAudio.ontimeupdate = null;
      activeAudio.ondurationchange = null;
      activeAudio.onloadedmetadata = null;
      activeAudio.onplay = null;
      activeAudio.onpause = null;
      activeAudio.onseeked = null;
      activeAudio.pause();
      activeAudio.src = '';
    } catch {
      // ignore
    }
    activeAudio = null;
  }
  if (activeAudioUrl) {
    try {
      URL.revokeObjectURL(activeAudioUrl);
    } catch {
      // ignore
    }
    activeAudioUrl = null;
  }
  if (isSpeechSynthesisSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
  updatePlaybackState({
    status: 'idle',
    mode: null,
    currentTime: 0,
    duration: 0,
    seekable: false,
  });
}

export async function speakTextWithMode(
  text: string,
  mode: SpeechEngineMode,
  callbacks: {
    bypassCache?: boolean;
    onLoading?: () => void;
    onStart?: () => void;
    onEnd?: () => void;
    onError?: (message: string) => void;
  } = {}
): Promise<boolean> {
  const clean = markdownToSpeechText(text);
  if (!clean) {
    callbacks.onError?.('Nothing readable in this response');
    return false;
  }

  stopSpeaking();
  const myToken = playbackToken;

  if (mode === 'openai') {
    const unlockedAudio = unlockSpeechAudio();
    const hasCached = !callbacks.bypassCache && ttsBlobCache.has(clean);
    updatePlaybackState({
      status: hasCached ? 'playing' : 'loading',
      mode: 'openai',
      currentTime: 0,
      duration: 0,
      seekable: false,
    });
    if (!hasCached) {
      callbacks.onLoading?.();
    }
    try {
      const blob = await getOrSynthesizeSpeechBlob(clean, Boolean(callbacks.bypassCache));
      if (myToken !== playbackToken) return false;
      const url = URL.createObjectURL(blob);
      const audio = unlockedAudio ?? new Audio();
      audio.src = url;
      audio.playbackRate = playbackState.playbackRate;
      (audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
      activeAudio = audio;
      activeAudioUrl = url;

      const syncAudioMetrics = () => {
        if (myToken !== playbackToken || !activeAudio) return;
        const duration =
          Number.isFinite(activeAudio.duration) && activeAudio.duration > 0
            ? activeAudio.duration
            : 0;
        const currentTime = Number.isFinite(activeAudio.currentTime)
          ? activeAudio.currentTime
          : 0;
        updatePlaybackState({
          currentTime,
          duration,
          seekable: duration > 0,
        });
      };

      audio.onloadedmetadata = syncAudioMetrics;
      audio.ondurationchange = syncAudioMetrics;
      audio.ontimeupdate = syncAudioMetrics;
      audio.onseeked = syncAudioMetrics;
      audio.onplay = () => {
        if (myToken !== playbackToken) return;
        audio.playbackRate = playbackState.playbackRate;
        updatePlaybackState({ status: 'playing', mode: 'openai' });
        startProgressTicker();
      };
      audio.onpause = () => {
        if (myToken !== playbackToken || !activeAudio || activeAudio.ended) return;
        stopProgressTicker();
        updatePlaybackState({ status: 'paused', mode: 'openai' });
      };
      audio.onended = () => {
        if (myToken === playbackToken) stopSpeaking();
        callbacks.onEnd?.();
      };
      audio.onerror = () => {
        if (myToken === playbackToken) stopSpeaking();
        callbacks.onError?.('Failed to play synthesized audio');
      };

      await audio.play();
      if (myToken !== playbackToken) {
        stopSpeaking();
        return false;
      }
      audio.playbackRate = playbackState.playbackRate;
      syncAudioMetrics();
      updatePlaybackState({ status: 'playing', mode: 'openai' });
      startProgressTicker();
      callbacks.onStart?.();
      return true;
    } catch (err) {
      if (myToken === playbackToken) stopSpeaking();
      callbacks.onError?.(err instanceof Error ? err.message : 'Text-to-Speech failed');
      return false;
    }
  }

  if (!isSpeechSynthesisSupported()) {
    callbacks.onError?.('Text-to-Speech is not supported in this browser');
    return false;
  }

  try {
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = playbackState.playbackRate;
    utterance.onstart = () => {
      if (myToken !== playbackToken) return;
      updatePlaybackState({ status: 'playing', mode: 'web', seekable: false });
    };
    utterance.onend = () => {
      if (myToken === playbackToken) stopSpeaking();
      callbacks.onEnd?.();
    };
    utterance.onerror = () => {
      if (myToken === playbackToken) stopSpeaking();
      callbacks.onError?.('Browser speech synthesis error');
    };
    updatePlaybackState({ status: 'playing', mode: 'web', seekable: false });
    window.speechSynthesis.speak(utterance);
    callbacks.onStart?.();
    return true;
  } catch {
    if (myToken === playbackToken) stopSpeaking();
    callbacks.onError?.('Browser speech synthesis failed');
    return false;
  }
}
