import { AnimatePresence, motion } from 'framer-motion';
import { Fingerprint, Lock, LogOut } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  hashPin,
  isWebAuthnPlatformSupported,
  verifyBiometricCredential,
  type BiometricLockConfig,
} from '../lib/biometricLock';

interface BiometricLockOverlayProps {
  open: boolean;
  username: string;
  config: BiometricLockConfig;
  onUnlock: () => void;
  onLogout: () => void;
}

export function BiometricLockOverlay({
  open,
  username,
  config,
  onUnlock,
  onLogout,
}: BiometricLockOverlayProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const canUseBiometric = Boolean(config.credentialId && isWebAuthnPlatformSupported());

  useEffect(() => {
    if (!open) {
      setPin('');
      setError(null);
      setBusy(false);
    }
  }, [open]);

  const handleBiometricUnlock = async () => {
    if (!config.credentialId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await verifyBiometricCredential(config.credentialId);
      if (ok) onUnlock();
      else setError('Biometric verification failed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Biometric unlock cancelled.');
    } finally {
      setBusy(false);
    }
  };

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config.pinHash || !config.pinSalt || busy) return;
    if (!pin.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const computed = await hashPin(pin.trim(), config.pinSalt);
      if (computed === config.pinHash) {
        onUnlock();
      } else {
        setError('Incorrect PIN. Please try again.');
        setPin('');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[200] flex items-center justify-center bg-[var(--cgpt-bg)]/92 p-4 backdrop-blur-2xl"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            className="w-full max-w-sm rounded-3xl border border-[var(--cgpt-border)] bg-[var(--cgpt-popover)] p-6 text-center shadow-2xl"
          >
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)]">
              <Lock className="h-6 w-6 text-[var(--cgpt-text)]" />
            </div>
            <h2 className="text-lg font-semibold text-[var(--cgpt-text)]">Ensemble is locked</h2>
            <p className="mt-1 text-xs text-[var(--cgpt-text-muted)]">
              Signed in as <span className="font-medium text-[var(--cgpt-text)]">{username}</span>
            </p>

            {canUseBiometric && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleBiometricUnlock()}
                className="mt-5 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--cgpt-text)] px-4 text-sm font-semibold text-[var(--cgpt-bg)] transition hover:opacity-90 disabled:opacity-50"
              >
                <Fingerprint className="h-4 w-4" />
                <span>Unlock with Biometrics</span>
              </button>
            )}

            {config.pinHash && (
              <form onSubmit={(e) => void handlePinSubmit(e)} className="mt-4 space-y-2.5">
                <input
                  type="password"
                  inputMode="numeric"
                  autoFocus={!canUseBiometric}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="Enter PIN"
                  className="h-10 w-full rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-bg)] px-3 text-center font-mono text-base tracking-[0.35em] text-[var(--cgpt-text)] outline-none focus:border-[var(--cgpt-text-muted)]"
                />
                <button
                  type="submit"
                  disabled={busy || pin.length < 4}
                  className="inline-flex h-9 w-full items-center justify-center rounded-xl border border-[var(--cgpt-border)] bg-[var(--cgpt-surface)] text-xs font-semibold text-[var(--cgpt-text)] transition hover:bg-[var(--cgpt-surface-hover)] disabled:opacity-40"
                >
                  Unlock with PIN
                </button>
              </form>
            )}

            {!canUseBiometric && !config.pinHash && (
              <button
                type="button"
                onClick={onUnlock}
                className="mt-5 inline-flex h-10 w-full items-center justify-center rounded-xl bg-[var(--cgpt-text)] text-sm font-semibold text-[var(--cgpt-bg)]"
              >
                Continue
              </button>
            )}

            {error && (
              <p className="mt-3 rounded-lg bg-rose-500/10 px-3 py-1.5 text-xs text-rose-400">
                {error}
              </p>
            )}

            <button
              type="button"
              onClick={onLogout}
              className="mt-5 inline-flex items-center gap-1.5 text-xs text-[var(--cgpt-text-muted)] transition hover:text-rose-400"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign out instead</span>
            </button>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
