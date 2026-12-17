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

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
const TTS_CACHE_LIMIT = 24;

let sharedAudioEl: HTMLAudioElement | null = null;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let playbackToken = 0;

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
  if (activeAudio) {
    try {
      activeAudio.onended = null;
      activeAudio.onerror = null;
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
    if (!hasCached) {
      callbacks.onLoading?.();
    }
    try {
      const blob = await getOrSynthesizeSpeechBlob(clean, Boolean(callbacks.bypassCache));
      if (myToken !== playbackToken) return false;
      const url = URL.createObjectURL(blob);
      const audio = unlockedAudio ?? new Audio();
      audio.src = url;
      activeAudio = audio;
      activeAudioUrl = url;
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
    utterance.onstart = () => callbacks.onStart?.();
    utterance.onend = () => callbacks.onEnd?.();
    utterance.onerror = () => callbacks.onError?.('Browser speech synthesis error');
    window.speechSynthesis.speak(utterance);
    callbacks.onStart?.();
    return true;
  } catch {
    callbacks.onError?.('Browser speech synthesis failed');
    return false;
  }
}
