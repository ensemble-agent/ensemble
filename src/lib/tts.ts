import type { SpeechEngineMode } from '../../shared/types';
import { synthesizeSpeechAudio } from './api';

export function markdownToSpeechText(markdown: string): string {
  if (!markdown) return '';
  return markdown
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>-]{1,3}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

let sharedAudioEl: HTMLAudioElement | null = null;
let activeAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let playbackToken = 0;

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
    callbacks.onLoading?.();
    try {
      const blob = await synthesizeSpeechAudio(clean);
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
