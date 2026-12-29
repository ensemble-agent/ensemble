import { existsSync } from 'node:fs';
import { sanitizeSpeechText } from '../shared/speech-text.js';
import type { SpeechApiPreset } from '../shared/types.js';
import { isSafeOutboundUrl } from './custom-mcp.js';
import {
  getSiteSettings,
  getSpeechSecretsInternal,
  getUserVoicePreferences,
  getUserVoiceSecretsInternal,
} from './db.js';

export { sanitizeSpeechText };

export const SPEECH_PRESET_DEFAULTS: Record<
  SpeechApiPreset,
  { baseUrl: string; sttModel: string; ttsModel: string; ttsVoice: string }
> = {
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    sttModel: 'openai/whisper-large-v3',
    ttsModel: 'google/gemini-3.8-flash-lite-tts',
    ttsVoice: 'zephyr',
  },
  groqcloud: {
    baseUrl: 'https://api.groq.com/openai/v1',
    sttModel: 'whisper-large-v3-turbo',
    ttsModel: 'canopylabs/orpheus-v1-english',
    ttsVoice: 'troy',
  },
  custom: {
    baseUrl: 'https://api.openai.com/v1',
    sttModel: 'whisper-1',
    ttsModel: 'tts-1',
    ttsVoice: 'alloy',
  },
};

function buildSpeechEndpoint(
  rawBaseUrl: string,
  preset: SpeechApiPreset,
  suffix: '/audio/transcriptions' | '/audio/speech'
): string {
  const base = (rawBaseUrl || SPEECH_PRESET_DEFAULTS[preset].baseUrl).trim().replace(/\/+$/, '');
  if (base.endsWith(suffix)) return base;
  if (base.endsWith('/audio')) return `${base}${suffix.replace('/audio', '')}`;
  return `${base}${suffix}`;
}

function resolveFetchCandidates(url: string): string[] {
  const out = [url];
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (existsSync('/.dockerenv') && (host === '127.0.0.1' || host === 'localhost' || host === '::1')) {
      const alt = new URL(u.toString());
      alt.hostname = 'host.docker.internal';
      out.push(alt.toString());
    }
  } catch {
    // ignore
  }
  return out;
}

function extensionForMime(mimeType: string, filename?: string): { ext: string; mime: string } {
  const clean = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (clean.includes('wav')) return { ext: 'wav', mime: 'audio/wav' };
  if (clean.includes('mpeg') || clean.includes('mp3')) return { ext: 'mp3', mime: 'audio/mpeg' };
  if (clean.includes('mp4') || clean.includes('m4a')) return { ext: 'm4a', mime: 'audio/mp4' };
  if (clean.includes('ogg') || clean.includes('opus')) return { ext: 'ogg', mime: 'audio/ogg' };
  if (clean.includes('flac')) return { ext: 'flac', mime: 'audio/flac' };
  if (clean.includes('aac')) return { ext: 'aac', mime: 'audio/aac' };
  if (clean.includes('webm')) return { ext: 'webm', mime: 'audio/webm' };

  const extFromName = filename?.trim().split('.').pop()?.toLowerCase() ?? '';
  if (extFromName === 'wav') return { ext: 'wav', mime: 'audio/wav' };
  if (extFromName === 'mp3') return { ext: 'mp3', mime: 'audio/mpeg' };
  if (extFromName === 'm4a' || extFromName === 'mp4') return { ext: 'm4a', mime: 'audio/mp4' };
  if (extFromName === 'ogg') return { ext: 'ogg', mime: 'audio/ogg' };
  if (extFromName === 'flac') return { ext: 'flac', mime: 'audio/flac' };
  if (extFromName === 'aac') return { ext: 'aac', mime: 'audio/aac' };
  return { ext: 'webm', mime: 'audio/webm' };
}

function extractUpstreamErrorMessage(errBody: string): string {
  const trimmed = errBody.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string' && parsed.error.trim()) return parsed.error.trim();
    if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      return parsed.error.message.trim();
    }
    if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
  } catch {
    // ignore non-JSON body
  }
  return trimmed.slice(0, 240);
}

const PLAYABLE_TTS_FORMAT_PRIORITY = ['wav', 'mp3', 'opus', 'aac', 'flac', 'ogg', 'pcm'] as const;

function chooseFallbackTtsFormat(triedFormats: Set<string>, errBody: string): string | null {
  if (!/response_format|supported[:\s]|unsupported.*format/i.test(errBody)) {
    return null;
  }

  const supportedMatch = errBody.match(/supported(?:\s+formats?)?\s*:\s*([a-z0-9,\s]+)/i);
  if (supportedMatch) {
    const mentioned = supportedMatch[1]
      .split(/[,\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    for (const preferred of PLAYABLE_TTS_FORMAT_PRIORITY) {
      if (mentioned.includes(preferred) && !triedFormats.has(preferred)) {
        return preferred;
      }
    }
  }

  for (const fallback of ['wav', 'mp3']) {
    if (!triedFormats.has(fallback)) return fallback;
  }
  return null;
}

function wrapPcmAsWav(pcmBuffer: Buffer, contentType: string): Buffer {
  const rateMatch = contentType.match(/rate=(\d+)/i);
  const chMatch = contentType.match(/channels=(\d+)/i);
  const sampleRate = rateMatch ? Math.max(8000, Number(rateMatch[1]) || 24000) : 24000;
  const channels = chMatch ? Math.max(1, Math.min(2, Number(chMatch[1]) || 1)) : 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmBuffer.length, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function mimeForTtsFormat(format: string): string {
  if (format === 'wav' || format === 'pcm') return 'audio/wav';
  if (format === 'opus' || format === 'ogg') return 'audio/ogg';
  if (format === 'aac') return 'audio/aac';
  if (format === 'flac') return 'audio/flac';
  return 'audio/mpeg';
}

export async function transcribeAudioWithSettings(params: {
  audioBuffer: Buffer;
  mimeType: string;
  filename?: string;
  userId?: string;
}): Promise<{ text: string }> {
  const settings = getSiteSettings();
  if (!settings.voiceInputEnabled) {
    throw new Error('Voice input is disabled by administrator.');
  }
  const userVoice = params.userId ? getUserVoicePreferences(params.userId) : null;
  const userSecrets = params.userId ? getUserVoiceSecretsInternal(params.userId) : null;
  const effectiveMode =
    userVoice && userVoice.sttMode !== 'default' ? userVoice.sttMode : settings.sttMode;
  if (effectiveMode !== 'openai') {
    throw new Error('Server STT is only available when STT Engine is set to OpenAI-Compatible API.');
  }

  const useUserStt = Boolean(userVoice && userVoice.sttMode === 'openai');
  const preset = useUserStt ? userVoice!.sttPreset : settings.sttPreset;
  const rawBaseUrl = useUserStt ? userVoice!.sttBaseUrl : settings.sttBaseUrl;
  const endpoint = buildSpeechEndpoint(rawBaseUrl, preset, '/audio/transcriptions');
  if (!isSafeOutboundUrl(endpoint)) {
    throw new Error('Invalid STT API base URL.');
  }

  const model =
    (useUserStt ? userVoice!.sttModel : settings.sttModel).trim() ||
    SPEECH_PRESET_DEFAULTS[preset].sttModel;
  const siteSecrets = getSpeechSecretsInternal();
  const sttApiKey =
    (useUserStt && userSecrets?.sttApiKey ? userSecrets.sttApiKey : siteSecrets.sttApiKey) || '';
  const { ext, mime } = extensionForMime(params.mimeType, params.filename);
  const fileName = params.filename?.trim() || `recording.${ext}`;
  const isOpenRouterTarget = preset === 'openrouter' || /openrouter\.ai/i.test(endpoint);

  const headers: Record<string, string> = {};
  if (sttApiKey) headers.Authorization = `Bearer ${sttApiKey}`;
  if (isOpenRouterTarget) {
    headers['X-Title'] = 'Ensemble';
  }

  const sendMultipart = async (targetUrl: string) => {
    const form = new FormData();
    const blob = new Blob([new Uint8Array(params.audioBuffer)], { type: mime });
    form.append('file', blob, fileName);
    form.append('model', model);
    return fetch(targetUrl, {
      method: 'POST',
      headers,
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
  };

  const sendJsonInputAudio = async (targetUrl: string) =>
    fetch(targetUrl, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input_audio: { data: params.audioBuffer.toString('base64'), format: ext },
      }),
      signal: AbortSignal.timeout(45_000),
    });

  let lastErr = 'Transcription failed';
  for (const targetUrl of resolveFetchCandidates(endpoint)) {
    try {
      const primary = isOpenRouterTarget ? sendJsonInputAudio : sendMultipart;
      const res = await primary(targetUrl);

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const shouldTryAlt =
          (res.status === 400 || res.status === 415 || res.status === 422) &&
          (isOpenRouterTarget || /input_audio|json|content-type/i.test(errBody));

        if (shouldTryAlt) {
          const fallbackRes = isOpenRouterTarget
            ? await sendMultipart(targetUrl)
            : await sendJsonInputAudio(targetUrl);
          if (fallbackRes.ok) {
            const j = (await fallbackRes.json()) as { text?: string };
            return { text: String(j.text ?? '').trim() };
          }
          const fallbackErr = await fallbackRes.text().catch(() => '');
          lastErr = `STT HTTP ${fallbackRes.status}: ${extractUpstreamErrorMessage(fallbackErr) || extractUpstreamErrorMessage(errBody)}`;
          continue;
        }

        lastErr = `STT HTTP ${res.status}: ${extractUpstreamErrorMessage(errBody)}`;
        continue;
      }

      const data = (await res.json()) as { text?: string };
      return { text: String(data.text ?? '').trim() };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(lastErr);
}

export async function synthesizeSpeechWithSettings(params: {
  text: string;
  userId?: string;
}): Promise<{ audioBuffer: Buffer; contentType: string }> {
  const settings = getSiteSettings();
  if (!settings.ttsEnabled) {
    throw new Error('Text-to-Speech is disabled by administrator.');
  }
  const userVoice = params.userId ? getUserVoicePreferences(params.userId) : null;
  const userSecrets = params.userId ? getUserVoiceSecretsInternal(params.userId) : null;
  const effectiveMode =
    userVoice && userVoice.ttsMode !== 'default' ? userVoice.ttsMode : settings.ttsMode;
  if (effectiveMode !== 'openai') {
    throw new Error('Server TTS is only available when TTS Engine is set to OpenAI-Compatible API.');
  }

  const cleanText = sanitizeSpeechText(params.text).slice(0, 4096);
  if (!cleanText) {
    throw new Error('No speakable text provided.');
  }

  const useUserTts = Boolean(userVoice && userVoice.ttsMode === 'openai');
  const preset = useUserTts ? userVoice!.ttsPreset : settings.ttsPreset;
  const rawBaseUrl = useUserTts ? userVoice!.ttsBaseUrl : settings.ttsBaseUrl;
  const endpoint = buildSpeechEndpoint(rawBaseUrl, preset, '/audio/speech');
  if (!isSafeOutboundUrl(endpoint)) {
    throw new Error('Invalid TTS API base URL.');
  }

  const model =
    (useUserTts ? userVoice!.ttsModel : settings.ttsModel).trim() ||
    SPEECH_PRESET_DEFAULTS[preset].ttsModel;
  const voice =
    (useUserTts ? userVoice!.ttsVoice : settings.ttsVoice).trim() ||
    SPEECH_PRESET_DEFAULTS[preset].ttsVoice;
  const initialFormat =
    preset === 'groqcloud' || /orpheus|gemini/i.test(model) ? 'wav' : 'mp3';
  const isOpenRouterTarget = preset === 'openrouter' || /openrouter\.ai/i.test(endpoint);

  const siteSecrets = getSpeechSecretsInternal();
  const ttsApiKey =
    (useUserTts && userSecrets?.ttsApiKey ? userSecrets.ttsApiKey : siteSecrets.ttsApiKey) || '';
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (ttsApiKey) headers.Authorization = `Bearer ${ttsApiKey}`;
  if (isOpenRouterTarget) {
    headers['X-Title'] = 'Ensemble';
  }

  let lastErr = 'Speech synthesis failed';
  for (const targetUrl of resolveFetchCandidates(endpoint)) {
    try {
      const triedFormats = new Set<string>();
      let responseFormat: string | null = initialFormat;

      while (responseFormat) {
        triedFormats.add(responseFormat);
        const res = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model,
            input: cleanText,
            voice,
            response_format: responseFormat,
          }),
          signal: AbortSignal.timeout(45_000),
        });

        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          lastErr = `TTS HTTP ${res.status}: ${extractUpstreamErrorMessage(errBody)}`;
          if (res.status === 400 || res.status === 422) {
            const nextFormat = chooseFallbackTtsFormat(triedFormats, errBody);
            if (nextFormat) {
              responseFormat = nextFormat;
              continue;
            }
          }
          break;
        }

        const rawBuf = Buffer.from(await res.arrayBuffer());
        const rawCt = res.headers.get('content-type') || mimeForTtsFormat(responseFormat);
        if (/audio\/pcm/i.test(rawCt)) {
          return {
            audioBuffer: wrapPcmAsWav(rawBuf, rawCt),
            contentType: 'audio/wav',
          };
        }
        return {
          audioBuffer: rawBuf,
          contentType: rawCt,
        };
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(lastErr);
}
