const TARGET_WAV_SAMPLE_RATE = 16_000;

/**
 * Encode mono float PCM samples (-1..1) as a standard 16-bit little-endian RIFF/WAVE buffer.
 */
export function encodeWavPcm16(samples: Float32Array, sampleRate = TARGET_WAV_SAMPLE_RATE): ArrayBuffer {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // IEEE PCM = 1
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate = sampleRate * channels * bytesPerSample
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return buffer;
}

function mixDownToMono(buffer: AudioBuffer): Float32Array {
  const channels = buffer.numberOfChannels;
  const length = buffer.length;
  if (channels <= 1) {
    return buffer.getChannelData(0);
  }
  const mono = new Float32Array(length);
  for (let ch = 0; ch < channels; ch += 1) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      mono[i] += data[i] / channels;
    }
  }
  return mono;
}

/**
 * Transcode browser MediaRecorder blobs (e.g. WebM/Opus, MP4/AAC, Ogg) into universal
 * 16 kHz mono 16-bit WAV using native Web Audio decoding, falling back safely if unsupported.
 */
export async function convertAudioBlobToWav(blob: Blob): Promise<Blob> {
  if (typeof window === 'undefined') return blob;
  if ((blob.type || '').toLowerCase().includes('wav')) return blob;

  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;

  if (!OfflineCtx && !AudioCtx) return blob;

  let decodeCtx: AudioContext | null = null;
  try {
    const raw = await blob.arrayBuffer();
    if (raw.byteLength === 0) return blob;

    let decoded: AudioBuffer;
    if (OfflineCtx) {
      const offline = new OfflineCtx(1, 1, TARGET_WAV_SAMPLE_RATE);
      decoded = await offline.decodeAudioData(raw.slice(0));
    } else if (AudioCtx) {
      decodeCtx = new AudioCtx();
      decoded = await decodeCtx.decodeAudioData(raw.slice(0));
    } else {
      return blob;
    }

    let mono: Float32Array;
    let outRate = decoded.sampleRate;

    if (OfflineCtx && decoded.sampleRate !== TARGET_WAV_SAMPLE_RATE) {
      const targetFrames = Math.max(1, Math.round(decoded.duration * TARGET_WAV_SAMPLE_RATE));
      const resampler = new OfflineCtx(1, targetFrames, TARGET_WAV_SAMPLE_RATE);
      const src = resampler.createBufferSource();
      src.buffer = decoded;
      src.connect(resampler.destination);
      src.start(0);
      const rendered = await resampler.startRendering();
      mono = rendered.getChannelData(0);
      outRate = rendered.sampleRate;
    } else {
      mono = mixDownToMono(decoded);
    }

    const wavBuffer = encodeWavPcm16(mono, outRate);
    return new Blob([wavBuffer], { type: 'audio/wav' });
  } catch {
    return blob;
  } finally {
    if (decodeCtx) {
      try {
        await decodeCtx.close();
      } catch {
        // ignore
      }
    }
  }
}
