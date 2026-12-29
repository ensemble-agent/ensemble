import { useEffect, useState } from 'react';
import { Loader2, Mic, Play, Save, Volume2 } from 'lucide-react';
import type { SpeechApiPreset, SpeechEngineMode, UserVoicePreferences } from '../../shared/types';
import { fetchUserVoicePreferences, saveUserVoicePreferences } from '../lib/api';
import { getSpeechPlaybackState, setSpeechPlaybackRate, speakTextWithMode } from '../lib/tts';
import { notifySaved } from '../lib/toast';
import { ThemedSelect } from './ThemedSelect';
import { ADMIN_BTN, ADMIN_CARD, ADMIN_INPUT, AdminSwitch } from './admin/adminUi';

const MODE_OPTIONS = [
  { value: 'default', label: 'Use server default', description: 'Follow admin-configured engine' },
  { value: 'web', label: 'Browser Web API', description: 'On-device SpeechRecognition / SpeechSynthesis' },
  { value: 'openai', label: 'OpenAI-Compatible API', description: 'Custom endpoint, model, and API key' },
];

const PRESET_OPTIONS = [
  { value: 'groqcloud', label: 'GroqCloud' },
  { value: 'openrouter', label: 'OpenRouter' },
  { value: 'custom', label: 'Custom OpenAI-Compatible' },
];

export function UserVoiceSettingsTab() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<UserVoicePreferences>({
    sttMode: 'default',
    sttPreset: 'groqcloud',
    sttBaseUrl: '',
    sttModel: '',
    sttHasApiKey: false,
    ttsMode: 'default',
    ttsPreset: 'groqcloud',
    ttsBaseUrl: '',
    ttsModel: '',
    ttsVoice: '',
    ttsHasApiKey: false,
    ttsAutoPlay: false,
    ttsRate: getSpeechPlaybackState().playbackRate,
  });
  const [serverDefaults, setServerDefaults] = useState<{
    voiceInputEnabled: boolean;
    ttsEnabled: boolean;
    sttMode: SpeechEngineMode;
    sttPreset: string;
    sttModel: string;
    ttsMode: SpeechEngineMode;
    ttsPreset: string;
    ttsModel: string;
    ttsVoice: string;
  } | null>(null);
  const [sttApiKey, setSttApiKey] = useState('');
  const [ttsApiKey, setTtsApiKey] = useState('');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchUserVoicePreferences()
      .then((res) => {
        if (cancelled) return;
        setPrefs(res.prefs);
        setServerDefaults(res.serverDefaults);
        setSpeechPlaybackRate(res.prefs.ttsRate);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load voice settings.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await saveUserVoicePreferences({
        ...prefs,
        ...(sttApiKey.trim() ? { sttApiKey: sttApiKey.trim() } : {}),
        ...(ttsApiKey.trim() ? { ttsApiKey: ttsApiKey.trim() } : {}),
      });
      setPrefs(updated);
      setSttApiKey('');
      setTtsApiKey('');
      setSpeechPlaybackRate(updated.ttsRate);
      notifySaved('Voice settings saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save voice settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async (kind: 'stt' | 'tts') => {
    setSaving(true);
    setError(null);
    try {
      const updated = await saveUserVoicePreferences(
        kind === 'stt' ? { clearSttApiKey: true } : { clearTtsApiKey: true }
      );
      setPrefs(updated);
      notifySaved(`Cleared personal ${kind.toUpperCase()} API key`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear API key.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestVoice = async () => {
    setTesting(true);
    setError(null);
    try {
      const effectiveMode: SpeechEngineMode =
        prefs.ttsMode === 'default' ? serverDefaults?.ttsMode ?? 'web' : prefs.ttsMode;
      await speakTextWithMode('Hello! Ensemble voice playback is working.', effectiveMode, {
        onError: (msg) => setError(msg),
      });
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--cgpt-text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Loading voice settings…</span>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
          {error}
        </div>
      )}

      {/* STT */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Mic className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
            <div>
              <div className="text-[13px] font-semibold text-[var(--cgpt-text)]">
                Speech-to-Text (Dictation)
              </div>
              {serverDefaults && (
                <div className="text-[11px] text-[var(--cgpt-text-muted)]">
                  Server default: {serverDefaults.sttMode} ({serverDefaults.sttPreset}
                  {serverDefaults.sttModel ? ` · ${serverDefaults.sttModel}` : ''})
                </div>
              )}
            </div>
          </div>
        </div>

        <ThemedSelect
          variant="field"
          size="sm"
          ariaLabel="STT Engine"
          value={prefs.sttMode}
          onChange={(v) =>
            setPrefs((p) => ({ ...p, sttMode: v as SpeechEngineMode | 'default' }))
          }
          options={MODE_OPTIONS}
        />

        {prefs.sttMode === 'openai' && (
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--cgpt-text-muted)]">Preset</label>
              <ThemedSelect
                variant="field"
                size="sm"
                ariaLabel="STT Preset"
                value={prefs.sttPreset}
                onChange={(v) => setPrefs((p) => ({ ...p, sttPreset: v as SpeechApiPreset }))}
                options={PRESET_OPTIONS}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--cgpt-text-muted)]">Model</label>
              <input
                value={prefs.sttModel}
                onChange={(e) => setPrefs((p) => ({ ...p, sttModel: e.target.value }))}
                placeholder="whisper-large-v3-turbo"
                className={`${ADMIN_INPUT} w-full`}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] text-[var(--cgpt-text-muted)]">
                Custom Base URL (optional)
              </label>
              <input
                value={prefs.sttBaseUrl}
                onChange={(e) => setPrefs((p) => ({ ...p, sttBaseUrl: e.target.value }))}
                placeholder="Leave blank to use preset URL"
                className={`${ADMIN_INPUT} w-full`}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 flex items-center justify-between text-[11px] text-[var(--cgpt-text-muted)]">
                <span>Personal API key (encrypted at rest)</span>
                {prefs.sttHasApiKey && (
                  <button
                    type="button"
                    onClick={() => void handleClearKey('stt')}
                    className="text-rose-400 hover:underline"
                  >
                    Clear saved key
                  </button>
                )}
              </label>
              <input
                type="password"
                value={sttApiKey}
                onChange={(e) => setSttApiKey(e.target.value)}
                placeholder={prefs.sttHasApiKey ? '•••••••• (saved — leave blank to keep)' : 'Optional — falls back to server key'}
                className={`${ADMIN_INPUT} w-full`}
              />
            </div>
          </div>
        )}
      </div>

      {/* TTS */}
      <div className={`${ADMIN_CARD} space-y-3`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Volume2 className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
            <div>
              <div className="text-[13px] font-semibold text-[var(--cgpt-text)]">
                Text-to-Speech (Read Aloud)
              </div>
              {serverDefaults && (
                <div className="text-[11px] text-[var(--cgpt-text-muted)]">
                  Server default: {serverDefaults.ttsMode} ({serverDefaults.ttsPreset}
                  {serverDefaults.ttsVoice ? ` · ${serverDefaults.ttsVoice}` : ''})
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTestVoice()}
            className={ADMIN_BTN.secondary}
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            <span>Test</span>
          </button>
        </div>

        <ThemedSelect
          variant="field"
          size="sm"
          ariaLabel="TTS Engine"
          value={prefs.ttsMode}
          onChange={(v) =>
            setPrefs((p) => ({ ...p, ttsMode: v as SpeechEngineMode | 'default' }))
          }
          options={MODE_OPTIONS}
        />

        {prefs.ttsMode === 'openai' && (
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--cgpt-text-muted)]">Preset</label>
              <ThemedSelect
                variant="field"
                size="sm"
                ariaLabel="TTS Preset"
                value={prefs.ttsPreset}
                onChange={(v) => setPrefs((p) => ({ ...p, ttsPreset: v as SpeechApiPreset }))}
                options={PRESET_OPTIONS}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--cgpt-text-muted)]">Voice</label>
              <input
                value={prefs.ttsVoice}
                onChange={(e) => setPrefs((p) => ({ ...p, ttsVoice: e.target.value }))}
                placeholder="alloy / troy / zephyr"
                className={`${ADMIN_INPUT} w-full`}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--cgpt-text-muted)]">Model</label>
              <input
                value={prefs.ttsModel}
                onChange={(e) => setPrefs((p) => ({ ...p, ttsModel: e.target.value }))}
                placeholder="tts-1"
                className={`${ADMIN_INPUT} w-full`}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--cgpt-text-muted)]">
                Custom Base URL (optional)
              </label>
              <input
                value={prefs.ttsBaseUrl}
                onChange={(e) => setPrefs((p) => ({ ...p, ttsBaseUrl: e.target.value }))}
                placeholder="Leave blank for preset"
                className={`${ADMIN_INPUT} w-full`}
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 flex items-center justify-between text-[11px] text-[var(--cgpt-text-muted)]">
                <span>Personal API key (encrypted at rest)</span>
                {prefs.ttsHasApiKey && (
                  <button
                    type="button"
                    onClick={() => void handleClearKey('tts')}
                    className="text-rose-400 hover:underline"
                  >
                    Clear saved key
                  </button>
                )}
              </label>
              <input
                type="password"
                value={ttsApiKey}
                onChange={(e) => setTtsApiKey(e.target.value)}
                placeholder={prefs.ttsHasApiKey ? '•••••••• (saved — leave blank to keep)' : 'Optional — falls back to server key'}
                className={`${ADMIN_INPUT} w-full`}
              />
            </div>
          </div>
        )}

        <div className="border-t border-[var(--cgpt-border)] pt-3 space-y-3">
          <AdminSwitch
            checked={prefs.ttsAutoPlay}
            onChange={(checked) => setPrefs((p) => ({ ...p, ttsAutoPlay: checked }))}
            label="Auto-read replies"
            description="Automatically speak new assistant responses aloud"
          />

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <span className="text-[var(--cgpt-text-muted)]">Playback speed</span>
              <span className="font-mono font-medium text-[var(--cgpt-text)]">
                {prefs.ttsRate.toFixed(1)}×
              </span>
            </div>
            <input
              type="range"
              min={0.5}
              max={3.0}
              step={0.1}
              value={prefs.ttsRate}
              onChange={(e) => {
                const next = Number(e.target.value);
                setPrefs((p) => ({ ...p, ttsRate: next }));
                setSpeechPlaybackRate(next);
              }}
              className="w-full"
            />
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className={ADMIN_BTN.primary}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span>Save Voice Settings</span>
        </button>
      </div>
    </div>
  );
}
