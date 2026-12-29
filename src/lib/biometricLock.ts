export interface BiometricLockConfig {
  enabled: boolean;
  /** Idle seconds before auto-lock: 0 = on reload only, -1 = manual only */
  autoLockSeconds: number;
  credentialId: string | null;
  pinSalt: string | null;
  pinHash: string | null;
}

const DEFAULT_CONFIG: BiometricLockConfig = {
  enabled: false,
  autoLockSeconds: 300,
  credentialId: null,
  pinSalt: null,
  pinHash: null,
};

function storageKey(userId: string): string {
  return `ensemble_biometric_lock_${userId}`;
}

export function isWebAuthnPlatformSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator.credentials?.create === 'function' &&
    typeof navigator.credentials?.get === 'function'
  );
}

export function loadBiometricLockConfig(userId: string): BiometricLockConfig {
  if (typeof window === 'undefined' || !userId) return { ...DEFAULT_CONFIG };
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<BiometricLockConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      autoLockSeconds:
        typeof parsed.autoLockSeconds === 'number' && Number.isFinite(parsed.autoLockSeconds)
          ? parsed.autoLockSeconds
          : 300,
      credentialId: typeof parsed.credentialId === 'string' ? parsed.credentialId : null,
      pinSalt: typeof parsed.pinSalt === 'string' ? parsed.pinSalt : null,
      pinHash: typeof parsed.pinHash === 'string' ? parsed.pinHash : null,
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveBiometricLockConfig(userId: string, config: BiometricLockConfig): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(config));
  } catch {
    // ignore storage failures
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function fallbackHash(input: string): string {
  // Deterministic non-empty fallback only for non-secure HTTP contexts where crypto.subtle is unavailable
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export async function hashPin(pin: string, salt: string): Promise<string> {
  const payload = `${salt}:${pin}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const encoded = new TextEncoder().encode(payload);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return bytesToBase64Url(new Uint8Array(digest));
  }
  return `fb_${fallbackHash(payload)}`;
}

export function generateSalt(): string {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return bytesToBase64Url(bytes);
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export async function registerBiometricCredential(user: {
  id: string;
  username: string;
}): Promise<string> {
  if (!isWebAuthnPlatformSupported()) {
    throw new Error('Platform biometrics require HTTPS or localhost in a supported browser.');
  }
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userIdBytes = new TextEncoder().encode(user.id.slice(0, 64));

  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'Ensemble' },
      user: {
        id: userIdBytes,
        name: user.username,
        displayName: user.username,
      },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 }, // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
      },
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;

  if (!cred) throw new Error('Biometric registration was cancelled.');
  return bytesToBase64Url(new Uint8Array(cred.rawId));
}

export async function verifyBiometricCredential(credentialId: string): Promise<boolean> {
  if (!isWebAuthnPlatformSupported()) {
    throw new Error('Platform biometrics require HTTPS or localhost.');
  }
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [
        {
          type: 'public-key',
          id: base64UrlToBytes(credentialId),
        },
      ],
      userVerification: 'required',
      timeout: 60_000,
    },
  });
  return Boolean(assertion);
}
