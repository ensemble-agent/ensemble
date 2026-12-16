import { existsSync } from 'node:fs';
import type { SpeechApiPreset } from '../shared/types.js';
import { isSafeOutboundUrl } from './custom-mcp.js';
import { getSiteSettings, getSpeechSecretsInternal } from './db.js';

export const SPEECH_PRESET_DEFAULTS: Record<
  SpeechApiPreset,
  { baseUrl: string; sttModel: string; ttsModel: string; ttsVoice: string }
> = {
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    sttModel: 'openai/whisper-large-v3',
    ttsModel: 'openai/gpt-4o-mini-tts',
    ttsVoice: 'alloy',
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

export function sanitizeSpeechText(markdown: string): string {
  if (!markdown) return '';
  return markdown
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>-]{1,3}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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

function extensionForMime(mimeType: string): { ext: string; mime: string } {
  const clean = (mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  if (clean.includes('wav')) return { ext: 'wav', mime: 'audio/wav' };
  if (clean.includes('mpeg') || clean.includes('mp3')) return { ext: 'mp3', mime: 'audio/mpeg' };
  if (clean.includes('mp4') || clean.includes('m4a')) return { ext: 'm4a', mime: 'audio/mp4' };
  if (clean.includes('ogg')) return { ext: 'ogg', mime: 'audio/ogg' };
  if (clean.includes('flac')) return { ext: 'flac', mime: 'audio/flac' };
  return { ext: 'webm', mime: 'audio/webm' };
}

export async function transcribeAudioWithSettings(params: {
  audioBuffer: Buffer;
  mimeType: string;
  filename?: string;
}): Promise<{ text: string }> {
  const settings = getSiteSettings();
  if (!settings.voiceInputEnabled) {
    throw new Error('Voice input is disabled by administrator.');
  }
  if (settings.sttMode !== 'openai') {
    throw new Error('Server STT is only available when STT Engine is set to OpenAI-Compatible API.');
  }

  const preset = settings.sttPreset;
  const endpoint = buildSpeechEndpoint(settings.sttBaseUrl, preset, '/audio/transcriptions');
  if (!isSafeOutboundUrl(endpoint)) {
    throw new Error('Invalid STT API base URL.');
  }

  const model = settings.sttModel.trim() || SPEECH_PRESET_DEFAULTS[preset].sttModel;
  const { sttApiKey } = getSpeechSecretsInternal();
  const { ext, mime } = extensionForMime(params.mimeType);
  const fileName = params.filename?.trim() || `recording.${ext}`;

  const headers: Record<string, string> = {};
  if (sttApiKey) headers.Authorization = `Bearer ${sttApiKey}`;
  if (preset === 'openrouter' || endpoint.includes('openrouter.ai')) {
    headers['X-Title'] = 'Ensemble';
  }

  let lastErr = 'Transcription failed';
  for (const targetUrl of resolveFetchCandidates(endpoint)) {
    try {
      const form = new FormData();
      const blob = new Blob([new Uint8Array(params.audioBuffer)], { type: mime });
      form.append('file', blob, fileName);
      form.append('model', model);

      const res = await fetch(targetUrl, {
        method: 'POST',
        headers,
        body: form,
        signal: AbortSignal.timeout(45_000),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        // OpenRouter fallback if JSON input_audio payload is preferred by a route
        if (
          (preset === 'openrouter' || endpoint.includes('openrouter.ai')) &&
          (res.status === 400 || res.status === 415) &&
          /input_audio|json|content-type/i.test(errBody)
        ) {
          const jsonRes = await fetch(targetUrl, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              input_audio: { data: params.audioBuffer.toString('base64'), format: ext },
            }),
            signal: AbortSignal.timeout(45_000),
          });
          if (jsonRes.ok) {
            const j = (await jsonRes.json()) as { text?: string };
            return { text: String(j.text ?? '').trim() };
          }
        }
        lastErr = `STT HTTP ${res.status}: ${errBody.slice(0, 240)}`;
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
}): Promise<{ audioBuffer: Buffer; contentType: string }> {
  const settings = getSiteSettings();
  if (!settings.ttsEnabled) {
    throw new Error('Text-to-Speech is disabled by administrator.');
  }
  if (settings.ttsMode !== 'openai') {
    throw new Error('Server TTS is only available when TTS Engine is set to OpenAI-Compatible API.');
  }

  const cleanText = sanitizeSpeechText(params.text).slice(0, 4096);
  if (!cleanText) {
    throw new Error('No speakable text provided.');
  }

  const preset = settings.ttsPreset;
  const endpoint = buildSpeechEndpoint(settings.ttsBaseUrl, preset, '/audio/speech');
  if (!isSafeOutboundUrl(endpoint)) {
    throw new Error('Invalid TTS API base URL.');
  }

  const model = settings.ttsModel.trim() || SPEECH_PRESET_DEFAULTS[preset].ttsModel;
  const voice = settings.ttsVoice.trim() || SPEECH_PRESET_DEFAULTS[preset].ttsVoice;
  const responseFormat = preset === 'groqcloud' || /orpheus/i.test(model) ? 'wav' : 'mp3';

  const { ttsApiKey } = getSpeechSecretsInternal();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (ttsApiKey) headers.Authorization = `Bearer ${ttsApiKey}`;
  if (preset === 'openrouter' || endpoint.includes('openrouter.ai')) {
    headers['X-Title'] = 'Ensemble';
  }

  let lastErr = 'Speech synthesis failed';
  for (const targetUrl of resolveFetchCandidates(endpoint)) {
    try {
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
        lastErr = `TTS HTTP ${res.status}: ${errBody.slice(0, 240)}`;
        continue;
      }
      const arrayBuf = await res.arrayBuffer();
      const contentType =
        res.headers.get('content-type') ||
        (responseFormat === 'wav' ? 'audio/wav' : 'audio/mpeg');
      return {
        audioBuffer: Buffer.from(arrayBuf),
        contentType,
      };
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }

  throw new Error(lastErr);
}
