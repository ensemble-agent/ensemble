const TARGET_SAMPLE_RATE = 24_000;
const CAMERA_MAX_DIM = 512;
const CAMERA_JPEG_QUALITY = 0.68;
const CAMERA_TICK_MS = 1400;
const CAMERA_MIN_SEND_MS = 1200;
const CAMERA_HEARTBEAT_MS = 6000;
const ECHO_TAIL_MS = 340;
const ECHO_GATE_RMS = 0.12;

export type CameraFacing = 'environment' | 'user';

export interface LiveTranscriptEntry {
  id: string;
  itemId?: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: number;
}

export interface LiveVoiceClientState {
  status: 'connecting' | 'listening' | 'speaking' | 'error' | 'closed';
  conversationId: string | null;
  model: string;
  liveModel: string;
  permissionPolicy: string | null;
  muted: boolean;
  cameraAllowed: boolean;
  cameraEnabled: boolean;
  cameraFacing: CameraFacing;
  cameraError: string | null;
  videoStreamVersion: number;
  delegating: boolean;
  delegatingPrompt: string;
  userTranscript: string;
  assistantTranscript: string;
  transcriptHistory: LiveTranscriptEntry[];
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
  if (sourceRate === targetRate) {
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
    this._buf = new Float32Array(1024);
    this._offset = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i += 1) {
      this._buf[this._offset++] = channel[i];
      if (this._offset >= this._buf.length) {
        this.port.postMessage(this._buf);
        this._buf = new Float32Array(1024);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('ensemble-pcm-capture', EnsemblePcmCaptureProcessor);
`;

const PLAYBACK_WORKLET_CODE = `
class EnsemblePcmPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.inputRate = 24000;
    this.cap = 24000 * 14;
    this.buf = new Float32Array(this.cap);
    this.writeCount = 0;
    this.readPos = 0;
    this.playing = false;
    this.utteranceEnded = false;
    this.prebufferSamples = 2400; // 100ms at 24kHz prevents start-of-sentence clipping
    this.fadeInRemaining = 0;
    this.flushFadeRemaining = 0;
    this.flushing = false;

    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'push' && msg.samples instanceof Float32Array) {
        const samples = msg.samples;
        if (this.flushing) {
          this.flushing = false;
          this.flushFadeRemaining = 0;
          this.writeCount = 0;
          this.readPos = 0;
        }
        this.utteranceEnded = false;
        const avail = this.writeCount - this.readPos;
        if (avail + samples.length > this.cap) {
          this.readPos = this.writeCount + samples.length - this.cap;
        }
        for (let i = 0; i < samples.length; i += 1) {
          this.buf[(this.writeCount + i) % this.cap] = samples[i];
        }
        this.writeCount += samples.length;
      } else if (msg.type === 'end_of_utterance') {
        this.utteranceEnded = true;
      } else if (msg.type === 'flush') {
        if (this.playing) {
          this.flushing = true;
          this.flushFadeRemaining = 128;
        } else {
          this.writeCount = 0;
          this.readPos = 0;
          this.utteranceEnded = false;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;

    const avail = this.writeCount - this.readPos;
    if (!this.playing) {
      if (avail >= this.prebufferSamples || (this.utteranceEnded && avail > 1)) {
        this.playing = true;
        this.fadeInRemaining = 64;
        this.port.postMessage({ type: 'playing', playing: true });
      } else {
        out.fill(0);
        return true;
      }
    }

    const step = this.inputRate / sampleRate;
    for (let i = 0; i < out.length; i += 1) {
      if (this.flushing) {
        if (this.flushFadeRemaining > 0 && this.readPos + 1 < this.writeCount) {
          const idx0 = Math.floor(this.readPos);
          const frac = this.readPos - idx0;
          const s0 = this.buf[idx0 % this.cap];
          const s1 = this.buf[(idx0 + 1) % this.cap];
          out[i] = (s0 + (s1 - s0) * frac) * (this.flushFadeRemaining / 128);
          this.flushFadeRemaining -= 1;
          this.readPos += step;
        } else {
          this.readPos = this.writeCount;
          this.playing = false;
          this.flushing = false;
          this.utteranceEnded = false;
          this.port.postMessage({ type: 'playing', playing: false });
          out.fill(0, i);
          break;
        }
        continue;
      }

      if (this.readPos + 1 >= this.writeCount) {
        if (this.readPos < this.writeCount) {
          out[i] = this.buf[Math.floor(this.readPos) % this.cap] * 0.5;
          i += 1;
        }
        this.readPos = this.writeCount;
        this.playing = false;
        this.utteranceEnded = false;
        if (this.writeCount > 10000000) {
          this.writeCount = 0;
          this.readPos = 0;
        }
        this.port.postMessage({ type: 'playing', playing: false });
        if (i < out.length) out.fill(0, i);
        break;
      }

      const idx0 = Math.floor(this.readPos);
      const frac = this.readPos - idx0;
      const s0 = this.buf[idx0 % this.cap];
      const s1 = this.buf[(idx0 + 1) % this.cap];
      let sample = s0 + (s1 - s0) * frac;
      if (this.fadeInRemaining > 0) {
        sample *= (64 - this.fadeInRemaining) / 64;
        this.fadeInRemaining -= 1;
      }
      out[i] = sample;
      this.readPos += step;
    }
    return true;
  }
}
registerProcessor('ensemble-pcm-playback', EnsemblePcmPlaybackProcessor);
`;

export class LiveVoiceClient {
  private ws: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private mediaStream: MediaStream | null = null;
  private captureNode: AudioNode | null = null;
  private playbackNode: AudioWorkletNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private captureWorkletUrl: string | null = null;
  private playbackWorkletUrl: string | null = null;
  private scheduledSources = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private playbackActive = false;
  private echoTailUntil = 0;
  private closed = false;
  private state: LiveVoiceClientState;
  private onState: (next: LiveVoiceClientState) => void;

  // Camera capture state
  private videoStream: MediaStream | null = null;
  private activeVideoDeviceId: string | null = null;
  private hiddenVideoEl: HTMLVideoElement | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private diffCanvas: HTMLCanvasElement | null = null;
  private lastDiffPixels: Uint8Array | null = null;
  private cameraTimer: number | null = null;
  private lastImageSentAt = 0;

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
      permissionPolicy: null,
      muted: false,
      cameraAllowed: true,
      cameraEnabled: false,
      cameraFacing: 'environment',
      cameraError: null,
      videoStreamVersion: 0,
      delegating: false,
      delegatingPrompt: '',
      userTranscript: '',
      assistantTranscript: '',
      transcriptHistory: [],
      micLevel: 0,
      error: null,
    };
  }

  private upsertTranscript(
    role: LiveTranscriptEntry['role'],
    text: string,
    finalize = false,
    itemId?: string
  ): void {
    const clean = text.trim();
    if (!clean) return;
    const prev = this.state.transcriptHistory;

    // Update existing entry if matching itemId (prevents delta -> done -> response.done duplicates)
    if (itemId) {
      const idx = prev.findIndex((e) => e.role === role && e.itemId === itemId);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = { ...next[idx], text: clean };
        this.emit({ transcriptHistory: next });
        return;
      }
    }

    const last = prev[prev.length - 1];
    // Coalesce streaming draft (no itemId yet) with its finalized message, or skip exact adjacent duplicate
    if (
      last &&
      last.role === role &&
      ((!finalize && !last.itemId) ||
        (finalize && !last.itemId && (itemId || last.text === clean || clean.startsWith(last.text))) ||
        last.text === clean)
    ) {
      const next = prev.slice(0, -1).concat({
        ...last,
        text: clean,
        itemId: itemId ?? last.itemId,
      });
      this.emit({ transcriptHistory: next });
      return;
    }

    const entry: LiveTranscriptEntry = {
      id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      itemId,
      role,
      text: clean,
      timestamp: Date.now(),
    };
    this.emit({ transcriptHistory: [...prev.slice(-199), entry] });
  }

  clearTranscriptHistory(): void {
    this.emit({ transcriptHistory: [], userTranscript: '', assistantTranscript: '' });
  }

  getVideoStream(): MediaStream | null {
    return this.videoStream;
  }

  private emit(patch: Partial<LiveVoiceClientState>): void {
    this.state = { ...this.state, ...patch };
    this.onState(this.state);
  }

  private setPlaybackActive(active: boolean): void {
    if (this.playbackActive && !active) {
      this.echoTailUntil = Date.now() + ECHO_TAIL_MS;
    }
    this.playbackActive = active;
    if (active) {
      this.echoTailUntil = Date.now() + ECHO_TAIL_MS;
      if (this.state.status !== 'speaking' && !this.closed) {
        this.emit({ status: 'speaking' });
      }
    } else if (this.state.status === 'speaking' && !this.closed) {
      this.emit({ status: 'listening' });
    }
  }

  private flushPlayback(): void {
    if (this.playbackNode) {
      this.playbackNode.port.postMessage({ type: 'flush' });
    }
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
    this.setPlaybackActive(false);
  }

  private enqueueOutputPcm(base64Audio: string): void {
    const ctx = this.audioCtx;
    if (!ctx || this.closed) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const floats = base64ToFloat32Pcm16(base64Audio);
    if (floats.length === 0) return;

    if (this.playbackNode) {
      this.echoTailUntil = Date.now() + ECHO_TAIL_MS;
      this.playbackNode.port.postMessage({ type: 'push', samples: floats }, [floats.buffer]);
      return;
    }

    // Fallback when AudioWorklet is unavailable
    const audioBuf = ctx.createBuffer(1, floats.length, TARGET_SAMPLE_RATE);
    audioBuf.getChannelData(0).set(floats);

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);

    const leadIn = this.scheduledSources.size === 0 ? 0.09 : 0.02;
    const startAt = Math.max(ctx.currentTime + leadIn, this.nextPlayTime);
    this.nextPlayTime = startAt + audioBuf.duration;
    this.scheduledSources.add(src);
    this.setPlaybackActive(true);

    src.onended = () => {
      this.scheduledSources.delete(src);
      if (this.scheduledSources.size === 0 && !this.closed) {
        this.setPlaybackActive(false);
      }
    };
    src.start(startAt);
  }

  async start(params: { conversationId?: string | null; modelEntryId?: string | null }): Promise<void> {
    this.emit({ status: 'connecting', error: null });

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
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

    // Use native hardware sample rate so WebRTC AEC stays synchronized and glitch-free
    this.audioCtx = new AudioCtx();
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
          conversationId:
            typeof msg.conversationId === 'string' ? msg.conversationId : this.state.conversationId,
          model: typeof msg.model === 'string' ? msg.model : '',
          liveModel: typeof msg.liveModel === 'string' ? msg.liveModel : '',
          permissionPolicy: typeof msg.permissionPolicy === 'string' ? msg.permissionPolicy : null,
          cameraAllowed: msg.cameraAllowed !== false,
        });
        void this.startAudioPipelines();
      } else if (type === 'audio' && typeof msg.data === 'string') {
        this.enqueueOutputPcm(msg.data);
      } else if (type === 'response_done') {
        this.playbackNode?.port.postMessage({ type: 'end_of_utterance' });
      } else if (type === 'speech_started') {
        this.flushPlayback();
        this.emit({ assistantTranscript: '' });
        if (this.state.cameraEnabled) {
          this.captureAndSendFrame(true);
        }
      } else if (type === 'user_transcript') {
        const isFinal = typeof msg.text === 'string';
        const itemId = typeof msg.itemId === 'string' && msg.itemId ? msg.itemId : undefined;
        const next = isFinal
          ? String(msg.text)
          : `${this.state.userTranscript}${typeof msg.delta === 'string' ? msg.delta : ''}`;
        this.emit({ userTranscript: next });
        this.upsertTranscript('user', next, isFinal, itemId);
      } else if (type === 'assistant_transcript') {
        const isFinal = typeof msg.text === 'string';
        const itemId = typeof msg.itemId === 'string' && msg.itemId ? msg.itemId : undefined;
        const next = isFinal
          ? String(msg.text)
          : `${this.state.assistantTranscript}${typeof msg.delta === 'string' ? msg.delta : ''}`;
        this.emit({ assistantTranscript: next });
        this.upsertTranscript('assistant', next, isFinal, itemId);
      } else if (type === 'agent_status') {
        const delegatingPrompt = typeof msg.prompt === 'string' ? msg.prompt : '';
        this.emit({
          delegating: msg.status === 'delegating',
          delegatingPrompt,
        });
        if (msg.status === 'delegating' && delegatingPrompt) {
          this.upsertTranscript(
            'system',
            `Delegated task: ${delegatingPrompt}`,
            true,
            `deleg-${delegatingPrompt.slice(0, 64)}`
          );
        }
      } else if (type === 'error') {
        if (msg.fatal === false) return;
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

    // Suppress residual speaker echo while assistant is actively playing (or during brief echo tail)
    // so speaker bleed doesn't cut off sentences or transcribe the agent as a user message.
    const inEchoWindow = this.playbackActive || Date.now() < this.echoTailUntil;
    const echoSuppressed = inEchoWindow && rms < ECHO_GATE_RMS;

    const displayLevel = echoSuppressed ? 0 : rms;
    if (Math.abs(displayLevel - this.state.micLevel) > 0.04) {
      this.emit({ micLevel: displayLevel });
    }

    const sourceRate = this.audioCtx?.sampleRate || TARGET_SAMPLE_RATE;
    const pcm16 = downsampleFloatToPcm16(samples, sourceRate, TARGET_SAMPLE_RATE);
    if (pcm16.length === 0) return;

    if (echoSuppressed) {
      const silent = new Int16Array(pcm16.length);
      this.ws.send(JSON.stringify({ type: 'audio', data: int16ToBase64(silent) }));
    } else {
      this.ws.send(JSON.stringify({ type: 'audio', data: int16ToBase64(pcm16) }));
    }
  }

  private async startAudioPipelines(): Promise<void> {
    if (!this.audioCtx || !this.mediaStream || this.closed) return;
    const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
    this.sourceNode = source;

    if (this.audioCtx.audioWorklet) {
      try {
        const pbBlob = new Blob([PLAYBACK_WORKLET_CODE], { type: 'application/javascript' });
        const pbUrl = URL.createObjectURL(pbBlob);
        this.playbackWorkletUrl = pbUrl;
        await this.audioCtx.audioWorklet.addModule(pbUrl);
        if (this.closed) return;
        const pbNode = new AudioWorkletNode(this.audioCtx, 'ensemble-pcm-playback');
        pbNode.port.onmessage = (ev) => {
          if (ev.data?.type === 'playing') {
            this.setPlaybackActive(Boolean(ev.data.playing));
          }
        };
        pbNode.connect(this.audioCtx.destination);
        this.playbackNode = pbNode;
      } catch {
        this.playbackNode = null;
      }

      try {
        const capBlob = new Blob([CAPTURE_WORKLET_CODE], { type: 'application/javascript' });
        const capUrl = URL.createObjectURL(capBlob);
        this.captureWorkletUrl = capUrl;
        await this.audioCtx.audioWorklet.addModule(capUrl);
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
        // Fall through to ScriptProcessorNode fallback
      }
    }

    const processor = this.audioCtx.createScriptProcessor(1024, 1, 1);
    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      this.handleCapturedFloatFrame(new Float32Array(input));
    };
    source.connect(processor);
    processor.connect(this.audioCtx.destination);
    this.captureNode = processor;
  }

  private stopCameraStream(): void {
    if (this.cameraTimer !== null) {
      window.clearInterval(this.cameraTimer);
      this.cameraTimer = null;
    }
    if (this.hiddenVideoEl) {
      try {
        this.hiddenVideoEl.pause();
        this.hiddenVideoEl.srcObject = null;
      } catch {
        // ignore
      }
      this.hiddenVideoEl = null;
    }
    for (const track of this.videoStream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    this.videoStream = null;
    this.lastDiffPixels = null;
  }

  private async openCameraStream(facing: CameraFacing, excludeDeviceId?: string | null): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera access requires HTTPS or localhost.');
    }

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { exact: facing },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
    } catch {
      // Try picking another camera device if switching on devices where exact facingMode fails
      if (excludeDeviceId && navigator.mediaDevices.enumerateDevices) {
        try {
          const devices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = devices.filter((d) => d.kind === 'videoinput');
          const alt = videoInputs.find((d) => d.deviceId && d.deviceId !== excludeDeviceId);
          if (alt) {
            stream = await navigator.mediaDevices.getUserMedia({
              video: {
                deviceId: { exact: alt.deviceId },
                width: { ideal: 640 },
                height: { ideal: 480 },
              },
              audio: false,
            });
          }
        } catch {
          // fall through to ideal constraint
        }
      }
      if (!stream) {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
      }
    }

    if (this.closed) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }

    const track = stream.getVideoTracks()[0];
    this.activeVideoDeviceId = track?.getSettings?.().deviceId ?? null;
    this.videoStream = stream;

    const videoEl = document.createElement('video');
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.autoplay = true;
    videoEl.srcObject = stream;
    this.hiddenVideoEl = videoEl;

    const sendFirstFrame = () => {
      if (!this.closed && this.state.cameraEnabled) {
        this.captureAndSendFrame(true);
      }
    };
    videoEl.addEventListener('loadeddata', sendFirstFrame, { once: true });
    void videoEl.play().catch(() => {});

    this.cameraTimer = window.setInterval(() => {
      this.captureAndSendFrame(false);
    }, CAMERA_TICK_MS);
  }

  private captureAndSendFrame(force: boolean): void {
    if (
      this.closed ||
      !this.state.cameraEnabled ||
      !this.state.cameraAllowed ||
      !this.hiddenVideoEl ||
      !this.ws ||
      this.ws.readyState !== WebSocket.OPEN
    ) {
      return;
    }
    const video = this.hiddenVideoEl;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;

    const now = Date.now();
    const minInterval = force ? 750 : CAMERA_MIN_SEND_MS;
    if (now - this.lastImageSentAt < minInterval) return;

    // Smart change detection on 16x16 thumbnail so stationary scenes don't burn tokens
    if (!this.diffCanvas) {
      this.diffCanvas = document.createElement('canvas');
      this.diffCanvas.width = 16;
      this.diffCanvas.height = 16;
    }
    const dCtx = this.diffCanvas.getContext('2d', { willReadFrequently: true });
    let sceneChanged = true;
    let nextLuma: Uint8Array | null = null;
    if (dCtx) {
      dCtx.drawImage(video, 0, 0, 16, 16);
      const rgba = dCtx.getImageData(0, 0, 16, 16).data;
      nextLuma = new Uint8Array(256);
      let diffSum = 0;
      for (let i = 0; i < 256; i += 1) {
        const y = Math.round(rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114);
        nextLuma[i] = y;
        if (this.lastDiffPixels) {
          diffSum += Math.abs(y - this.lastDiffPixels[i]);
        }
      }
      if (this.lastDiffPixels) {
        const meanDiff = diffSum / 256;
        sceneChanged = meanDiff >= 4.5;
      }
    }

    const heartbeatDue = now - this.lastImageSentAt >= CAMERA_HEARTBEAT_MS;
    if (!force && !sceneChanged && !heartbeatDue) return;

    const maxSrc = Math.max(video.videoWidth, video.videoHeight);
    const scale = maxSrc > CAMERA_MAX_DIM ? CAMERA_MAX_DIM / maxSrc : 1;
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));

    if (!this.captureCanvas) {
      this.captureCanvas = document.createElement('canvas');
    }
    if (this.captureCanvas.width !== w || this.captureCanvas.height !== h) {
      this.captureCanvas.width = w;
      this.captureCanvas.height = h;
    }
    const ctx = this.captureCanvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, 0, 0, w, h);
    const dataUrl = this.captureCanvas.toDataURL('image/jpeg', CAMERA_JPEG_QUALITY);
    if (!dataUrl.startsWith('data:image/jpeg;base64,')) return;

    this.lastImageSentAt = now;
    if (nextLuma) this.lastDiffPixels = nextLuma;
    this.ws.send(JSON.stringify({ type: 'image', dataUrl }));
  }

  async setCameraEnabled(enabled: boolean): Promise<void> {
    if (this.closed) return;
    if (!enabled) {
      this.stopCameraStream();
      this.emit({
        cameraEnabled: false,
        cameraError: null,
        videoStreamVersion: this.state.videoStreamVersion + 1,
      });
      return;
    }
    if (!this.state.cameraAllowed) {
      this.emit({ cameraError: 'Camera mode is disabled by the administrator.' });
      return;
    }

    this.emit({ cameraEnabled: true, cameraError: null });
    this.stopCameraStream();
    try {
      await this.openCameraStream(this.state.cameraFacing);
      if (!this.closed && this.state.cameraEnabled) {
        this.emit({
          cameraError: null,
          videoStreamVersion: this.state.videoStreamVersion + 1,
        });
      }
    } catch {
      this.stopCameraStream();
      this.emit({
        cameraEnabled: false,
        cameraError: 'Camera permission denied or unavailable.',
        videoStreamVersion: this.state.videoStreamVersion + 1,
      });
    }
  }

  async switchCamera(): Promise<void> {
    if (this.closed || !this.state.cameraAllowed) return;
    const nextFacing: CameraFacing =
      this.state.cameraFacing === 'environment' ? 'user' : 'environment';
    const prevDeviceId = this.activeVideoDeviceId;
    this.emit({ cameraFacing: nextFacing, cameraError: null });

    if (!this.state.cameraEnabled) return;

    // Must stop active camera track before opening the opposite camera on mobile devices
    this.stopCameraStream();
    try {
      await this.openCameraStream(nextFacing, prevDeviceId);
      if (!this.closed) {
        this.emit({
          cameraEnabled: true,
          cameraFacing: nextFacing,
          cameraError: null,
          videoStreamVersion: this.state.videoStreamVersion + 1,
        });
      }
    } catch {
      this.stopCameraStream();
      this.emit({
        cameraEnabled: false,
        cameraError: `Could not switch to ${nextFacing === 'user' ? 'front' : 'back'} camera.`,
        videoStreamVersion: this.state.videoStreamVersion + 1,
      });
    }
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
    this.stopCameraStream();
    this.flushPlayback();
    try {
      this.captureNode?.disconnect();
    } catch {
      // ignore
    }
    this.captureNode = null;
    try {
      this.playbackNode?.disconnect();
    } catch {
      // ignore
    }
    this.playbackNode = null;
    try {
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    this.sourceNode = null;
    for (const url of [this.captureWorkletUrl, this.playbackWorkletUrl]) {
      if (url) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // ignore
        }
      }
    }
    this.captureWorkletUrl = null;
    this.playbackWorkletUrl = null;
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
    this.emit({
      status: 'closed',
      delegating: false,
      cameraEnabled: false,
      micLevel: 0,
      videoStreamVersion: this.state.videoStreamVersion + 1,
    });
  }
}
