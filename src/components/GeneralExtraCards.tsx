import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Fingerprint,
  Lock,
  Plus,
  Server,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  generateSalt,
  hashPin,
  isWebAuthnPlatformSupported,
  loadBiometricLockConfig,
  registerBiometricCredential,
  saveBiometricLockConfig,
  type BiometricLockConfig,
} from '../lib/biometricLock';
import {
  getCurrentServerOrigin,
  loadServerProfiles,
  normalizeServerUrl,
  pingServerProfile,
  saveServerProfiles,
  type ServerProfile,
} from '../lib/serverProfiles';
import { notifySaved } from '../lib/toast';
import { ThemedSelect } from './ThemedSelect';
import { ADMIN_BTN, ADMIN_CARD, ADMIN_INPUT, AdminSwitch } from './admin/adminUi';

export function MultiServerSwitcherCard() {
  const currentOrigin = getCurrentServerOrigin();
  const [profiles, setProfiles] = useState<ServerProfile[]>(() => loadServerProfiles());
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [statusMap, setStatusMap] = useState<
    Record<string, { ok: boolean; latencyMs: number; error?: string }>
  >({});

  useEffect(() => {
    setProfiles(loadServerProfiles());
  }, []);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const normalized = normalizeServerUrl(url);
    if (!normalized) {
      setError('Enter a valid http:// or https:// server URL.');
      return;
    }
    if (normalized === currentOrigin) {
      setError('This is already your active server.');
      return;
    }
    if (profiles.some((p) => p.url === normalized)) {
      setError('This server is already saved.');
      return;
    }
    const nextProfile: ServerProfile = {
      id: `srv-${Date.now()}`,
      name: name.trim() || new URL(normalized).host,
      url: normalized,
      addedAt: Date.now(),
    };
    const next = [...profiles, nextProfile];
    setProfiles(next);
    saveServerProfiles(next);
    setName('');
    setUrl('');
    notifySaved(`Added ${nextProfile.name}`);
    const ping = await pingServerProfile(normalized);
    setStatusMap((prev) => ({ ...prev, [nextProfile.id]: ping }));
  };

  const handleRemove = (id: string) => {
    const next = profiles.filter((p) => p.id !== id);
    setProfiles(next);
    saveServerProfiles(next);
  };

  return (
    <div className={`${ADMIN_CARD} space-y-3`}>
      <div className="flex items-center gap-2">
        <Server className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
        <div>
          <div className="text-[13px] font-semibold text-[var(--cgpt-text)]">Servers</div>
          <div className="text-[11px] text-[var(--cgpt-text-muted)]">
            Active: <span className="font-mono text-[var(--cgpt-text)]">{currentOrigin}</span>
          </div>
        </div>
      </div>

      {profiles.length > 0 && (
        <div className="space-y-1.5">
          {profiles.map((p) => {
            const st = statusMap[p.id];
            return (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)]/60 px-2.5 py-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] font-medium text-[var(--cgpt-text)]">
                      {p.name}
                    </span>
                    {st && (
                      <span
                        title={st.ok ? `Reachable (${st.latencyMs}ms)` : st.error}
                        className={`inline-flex items-center gap-0.5 text-[10px] ${
                          st.ok ? 'text-emerald-400' : 'text-amber-400'
                        }`}
                      >
                        {st.ok ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <XCircle className="h-3 w-3" />
                        )}
                        {st.ok ? `${st.latencyMs}ms` : 'Check'}
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[10.5px] text-[var(--cgpt-text-muted)]">
                    {p.url}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <a
                    href={p.url}
                    className={ADMIN_BTN.secondary}
                    title={`Switch to ${p.name}`}
                  >
                    <ExternalLink className="h-3 w-3" />
                    <span>Switch</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => handleRemove(p.id)}
                    aria-label={`Remove ${p.name}`}
                    className={ADMIN_BTN.iconDanger}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <form onSubmit={(e) => void handleAdd(e)} className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Label (e.g. Home Lab)"
          className={ADMIN_INPUT}
        />
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://ensemble.example.com"
          className={ADMIN_INPUT}
        />
        <button type="submit" className={ADMIN_BTN.secondary}>
          <Plus className="h-3.5 w-3.5" />
          <span>Add</span>
        </button>
      </form>
      {error && <p className="text-[11px] text-rose-400">{error}</p>}
    </div>
  );
}

export function BiometricLockSettingsCard({
  user,
  onConfigChanged,
  onLockNow,
}: {
  user: { id: string; username: string };
  onConfigChanged?: (cfg: BiometricLockConfig) => void;
  onLockNow?: () => void;
}) {
  const [config, setConfig] = useState<BiometricLockConfig>(() =>
    loadBiometricLockConfig(user.id)
  );
  const [pinInput, setPinInput] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const webAuthnSupported = isWebAuthnPlatformSupported();

  useEffect(() => {
    setConfig(loadBiometricLockConfig(user.id));
  }, [user.id]);

  const persist = (next: BiometricLockConfig) => {
    setConfig(next);
    saveBiometricLockConfig(user.id, next);
    onConfigChanged?.(next);
  };

  const handleSetPin = async () => {
    const clean = pinInput.replace(/\D/g, '');
    if (clean.length < 4 || clean.length > 8) {
      setMsg({ kind: 'err', text: 'PIN must be 4–8 digits.' });
      return;
    }
    const salt = generateSalt();
    const pinHash = await hashPin(clean, salt);
    persist({ ...config, enabled: true, pinSalt: salt, pinHash });
    setPinInput('');
    setMsg({ kind: 'ok', text: 'PIN lock saved on this device.' });
    notifySaved('App lock PIN saved');
  };

  const handleRegisterBiometric = async () => {
    setMsg(null);
    try {
      const credentialId = await registerBiometricCredential(user);
      persist({ ...config, enabled: true, credentialId });
      setMsg({ kind: 'ok', text: 'Biometric unlock registered on this device.' });
      notifySaved('Biometric lock enabled');
    } catch (err) {
      setMsg({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to register biometrics.',
      });
    }
  };

  return (
    <div className={`${ADMIN_CARD} space-y-3`}>
      <div className="flex items-center gap-2">
        <Lock className="h-4 w-4 text-[var(--cgpt-text-secondary)]" />
        <div className="text-[13px] font-semibold text-[var(--cgpt-text)]">
          Biometric & PIN App Lock
        </div>
      </div>

      <AdminSwitch
        checked={config.enabled}
        onChange={(checked) => {
          if (checked && !config.credentialId && !config.pinHash) {
            setMsg({ kind: 'err', text: 'Set up Biometrics or a PIN below first.' });
            return;
          }
          persist({ ...config, enabled: checked });
        }}
        label="Enable app lock"
        description="Lock Ensemble on this device when idle or reloaded"
      />

      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex items-center gap-2">
          <input
            type="password"
            inputMode="numeric"
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 8))}
            placeholder={config.pinHash ? 'Change PIN (4-8 digits)' : 'Set PIN (4-8 digits)'}
            className={`${ADMIN_INPUT} min-w-0 flex-1`}
          />
          <button
            type="button"
            onClick={() => void handleSetPin()}
            className={ADMIN_BTN.secondary}
          >
            Save PIN
          </button>
        </div>

        <button
          type="button"
          disabled={!webAuthnSupported}
          onClick={() => void handleRegisterBiometric()}
          title={
            webAuthnSupported
              ? 'Register Touch ID, Face ID, or Windows Hello'
              : 'Platform biometrics require HTTPS or localhost'
          }
          className={ADMIN_BTN.secondary}
        >
          <Fingerprint className="h-3.5 w-3.5" />
          <span>{config.credentialId ? 'Re-register Biometrics' : 'Setup Biometrics'}</span>
        </button>
      </div>

      {!webAuthnSupported && (
        <p className="text-[11px] text-[var(--cgpt-text-muted)]">
          Note: WebAuthn biometrics require HTTPS or localhost; PIN lock works over HTTP LAN too.
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          <span className="text-[11px] text-[var(--cgpt-text-muted)]">Auto-lock:</span>
          <div className="w-40">
            <ThemedSelect
              variant="field"
              size="sm"
              ariaLabel="Auto-lock delay"
              value={String(config.autoLockSeconds)}
              onChange={(v) => persist({ ...config, autoLockSeconds: Number(v) })}
              options={[
                { value: '0', label: 'On reload only' },
                { value: '60', label: 'After 1 minute' },
                { value: '300', label: 'After 5 minutes' },
                { value: '900', label: 'After 15 minutes' },
                { value: '-1', label: 'Manual only' },
              ]}
            />
          </div>
        </div>

        {config.enabled && (config.pinHash || config.credentialId) && onLockNow && (
          <button type="button" onClick={onLockNow} className={ADMIN_BTN.secondary}>
            <Lock className="h-3.5 w-3.5" />
            <span>Lock now</span>
          </button>
        )}
      </div>

      {msg && (
        <p
          className={`text-[11px] ${
            msg.kind === 'ok' ? 'text-emerald-400' : 'text-rose-400'
          }`}
        >
          {msg.text}
        </p>
      )}
    </div>
  );
}
