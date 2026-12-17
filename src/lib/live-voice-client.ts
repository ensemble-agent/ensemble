const TARGET_SAMPLE_RATE = 24_000;

export interface LiveVoiceClientState {
  status: 'connecting' | 'listening' | 'speaking' | 'error' | 'closed';
  conversationId: string | null;
  model: string;
  liveModel: string;
  muted: boolean;
  delegating: boolean;
  delegatingPrompt: string;
  userTranscript: string;
  assistantTranscript: string;
  micLevel: number;
  error: string | null;
}

/** Resample mono Float32 samples into 16-bit signed PCM at target sample rate. */
export function downsampleFloatToPcm16(
  input: Float32Array,
  sourceRate: number,
  targetRate = TARGET_SAMPLE_RATE
): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  if (sourceRate <= targetRate && sourceRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[Math.min(idx, input.length - 1)];
    const s1 = input[Math.min(idx + 1, input.length - 1)];
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToFloat32Pcm16(b64: string): Float32Array {
  const binary = atob(b64);
  const byteLen = binary.length;
  const bytes = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(Math.floor(byteLen / 2));
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = view.getInt16(i * 2, true) / 0x8000;
  }
  return samples;
}

const CAPTURE_WORKLET_CODE = `
class EnsemblePcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(2048);
    this._offset = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i += 1) {
      this._buf[this._offset++] = channel[i];
      if (this._offset >= this._buf.length) {
        this.port.postMessage(this._buf);
        this._buf = new Float32Array(2048);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('ensemble-pcm-capture', EnsemblePcmCaptureProcessor);
`;

export class LiveVoiceClient {
  private ws: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private captureNode: AudioNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletUrl: string | null = null;
  private scheduledSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private closed = false;
  private state: LiveVoiceClientState;
  private onState: (next: LiveVoiceClientState) => void;

  constructor(
    initialConversationId: string | null,
    onState: (next: LiveVoiceClientState) => void
  ) {
    this.onState = onState;
    this.state = {
      status: 'connecting',
      conversationId: initialConversationId,
      model: '',
      liveModel: '',
      muted: false,
      delegating: false,
      delegatingPrompt: '',
      userTranscript: '',
      assistantTranscript: '',
      micLevel: 0,
      error: null,
    };
  }

  private emit(patch: Partial<LiveVoiceClientState>): void {
    this.state = { ...this.state, ...patch };
    this.onState(this.state);
  }

  private flushPlayback(): void {
    for (const node of this.scheduledSources) {
      try {
        node.onended = null;
        node.stop();
        node.disconnect();
      } catch {
        // ignore
      }
    }
    this.scheduledSources.clear();
    this.nextPlayTime = 0;
    if (this.state.status === 'speaking') {
      this.emit({ status: 'listening' });
    }
  }

  private enqueueOutputPcm(base64Audio: string): void {
    const ctx = this.audioCtx;
    if (!ctx || this.closed) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const floats = base64ToFloat32Pcm16(base64Audio);
    if (floats.length === 0) return;

    const audioBuf = ctx.createBuffer(1, floats.length, TARGET_SAMPLE_RATE);
    audioBuf.getChannelData(0).set(floats);

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.02, this.nextPlayTime);
    this.nextPlayTime = startAt + audioBuf.duration;
    this.scheduledSources.add(src);
    if (this.state.status !== 'speaking') {
      this.emit({ status: 'speaking' });
    }

    src.onended = () => {
      this.scheduledSources.delete(src);
      if (this.scheduledSources.size === 0 && !this.closed && this.state.status === 'speaking') {
        this.emit({ status: 'listening' });
      }
    };
    src.start(startAt);
  }

  async start(params: { conversationId?: string | null; modelEntryId?: string | null }): Promise<void> {
    this.emit({ status: 'connecting', error: null });

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      this.emit({
        status: 'error',
        error: 'Microphone capture requires HTTPS or localhost.',
      });
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      this.emit({ status: 'error', error: 'Web Audio API is not supported in this browser.' });
      return;
    }

    // Create/resume AudioContext synchronously during click gesture for mobile Safari/Chrome
    try {
      this.audioCtx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
    } catch {
      this.audioCtx = new AudioCtx();
    }
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume().catch(() => {});
    }

    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch {
      this.emit({ status: 'error', error: 'Microphone permission denied or unavailable.' });
      this.stop();
      return;
    }

    if (this.closed) {
      this.stop();
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = new URLSearchParams();
    if (params.conversationId) qs.set('conversationId', params.conversationId);
    if (params.modelEntryId) qs.set('modelEntryId', params.modelEntryId);

    const ws = new WebSocket(`${proto}//${window.location.host}/ws/realtime?${qs.toString()}`);
    this.ws = ws;

    ws.onmessage = (ev) => {
      if (this.closed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      } catch {
        return;
      }

      const type = String(msg.type || '');
      if (type === 'ready') {
        this.emit({
          status: 'listening',
          conversationId: typeof msg.conversationId === 'string' ? msg.conversationId : this.state.conversationId,
          model: typeof msg.model === 'string' ? msg.model : '',
          liveModel: typeof msg.liveModel === 'string' ? msg.liveModel : '',
        });
        void this.startMicPipeline();
      } else if (type === 'audio' && typeof msg.data === 'string') {
        this.enqueueOutputPcm(msg.data);
      } else if (type === 'speech_started') {
        this.flushPlayback();
        this.emit({ assistantTranscript: '' });
      } else if (type === 'user_transcript') {
        const next =
          typeof msg.text === 'string'
            ? msg.text
            : `${this.state.userTranscript}${typeof msg.delta === 'string' ? msg.delta : ''}`;
        this.emit({ userTranscript: next });
      } else if (type === 'assistant_transcript') {
        const next =
          typeof msg.text === 'string'
            ? msg.text
            : `${this.state.assistantTranscript}${typeof msg.delta === 'string' ? msg.delta : ''}`;
        this.emit({ assistantTranscript: next });
      } else if (type === 'agent_status') {
        this.emit({
          delegating: msg.status === 'delegating',
          delegatingPrompt: typeof msg.prompt === 'string' ? msg.prompt : '',
        });
      } else if (type === 'error') {
        this.emit({
          status: 'error',
          error: typeof msg.error === 'string' ? msg.error : 'Live Voice error',
        });
      }
    };

    ws.onclose = () => {
      if (!this.closed && this.state.status !== 'error') {
        this.emit({ status: 'closed' });
      }
      this.cleanupMedia();
    };

    ws.onerror = () => {
      if (!this.closed) {
        this.emit({ status: 'error', error: 'Live Voice WebSocket connection failed.' });
      }
    };
  }

  private handleCapturedFloatFrame(samples: Float32Array): void {
    if (this.closed || this.state.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (this.state.micLevel !== 0) this.emit({ micLevel: 0 });
      return;
    }
    let sumSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      sumSq += samples[i] * samples[i];
    }
    const rms = Math.min(1, Math.sqrt(sumSq / samples.length) * 4);
    if (Math.abs(rms - this.state.micLevel) > 0.04) {
      this.emit({ micLevel: rms });
    }
    const sourceRate = this.audioCtx?.sampleRate || TARGET_SAMPLE_RATE;
    const pcm16 = downsampleFloatToPcm16(samples, sourceRate, TARGET_SAMPLE_RATE);
    if (pcm16.length > 0) {
      this.ws.send(JSON.stringify({ type: 'audio', data: int16ToBase64(pcm16) }));
    }
  }

  private async startMicPipeline(): Promise<void> {
    if (!this.audioCtx || !this.mediaStream || this.closed) return;
    const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
    this.sourceNode = source;

    if (this.audioCtx.audioWorklet) {
      try {
        const blob = new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        this.workletUrl = url;
        await this.audioCtx.audioWorklet.addModule(url);
        if (this.closed) return;
        const worklet = new AudioWorkletNode(this.audioCtx, 'ensemble-pcm-capture');
        worklet.port.onmessage = (ev) => {
          if (ev.data instanceof Float32Array) {
            this.handleCapturedFloatFrame(ev.data);
          }
        };
        source.connect(worklet);
        this.captureNode = worklet;
        return;
      } catch {
        // Fall through cleanly to ScriptProcessorNode fallback
      }
    }

    const processor = this.audioCtx.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      this.handleCapturedFloatFrame(new Float32Array(input));
    };
    source.connect(processor);
    processor.connect(this.audioCtx.destination);
    this.captureNode = processor;
  }

  setMuted(muted: boolean): void {
    for (const track of this.mediaStream?.getAudioTracks() ?? []) {
      track.enabled = !muted;
    }
    this.emit({ muted, micLevel: muted ? 0 : this.state.micLevel });
  }

  interrupt(): void {
    this.flushPlayback();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'interrupt' }));
    }
  }

  private cleanupMedia(): void {
    this.flushPlayback();
    try {
      this.captureNode?.disconnect();
    } catch {
      // ignore
    }
    this.captureNode = null;
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    if (this.workletUrl) {
      try {
        URL.revokeObjectURL(this.workletUrl);
      } catch {
        // ignore
      }
      this.workletUrl = null;
    }
    for (const track of this.mediaStream?.getTracks() ?? []) {
      track.stop();
    }
    this.mediaStream = null;
    if (this.audioCtx) {
      try {
        void this.audioCtx.close();
      } catch {
        // ignore
      }
      this.audioCtx = null;
    }
  }

  stop(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.cleanupMedia();
    this.emit({ status: 'closed', delegating: false, micLevel: 0 });
  }
}
