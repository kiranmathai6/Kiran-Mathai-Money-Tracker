/**
 * Optional app lock with Face ID / Touch ID / fingerprint / Windows Hello (WebAuthn, platform authenticator).
 * It keeps other people out of the app on an unlocked phone or computer. It does not replace the sign-in:
 * your data in the cloud is protected by your password + 6-digit code (enforced by the database).
 * Locks when the app opens and when you come back after LOCK_AFTER_MS away. Nothing leaves the device.
 */
import { signal } from '@preact/signals';
import { DEMO } from './store';

const KEY = 'mm_lock';
const LOCK_AFTER_MS = 5 * 60_000;

interface LockConf {
  credId: string; // base64url
  createdAt: string;
}

function conf(): LockConf | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || 'null');
    return c?.credId ? c : null;
  } catch {
    return null;
  }
}

export const lockOn = signal<boolean>(!!conf());
/** true while the lock screen is showing */
export const locked = signal<boolean>(!!conf() && !DEMO);

const b64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

/** Can this device unlock with Face ID / fingerprint / device PIN? */
export async function lockSupported(): Promise<boolean> {
  try {
    return !!window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch {
    return false;
  }
}

export async function enableLock(): Promise<void> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Mathai Money', id: location.hostname },
      user: { id: random(16), name: 'Mathai Money app lock', displayName: 'Mathai Money app lock' },
      challenge: random(32),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      attestation: 'none',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('Face ID / fingerprint wasn’t set up');
  localStorage.setItem(KEY, JSON.stringify({ credId: b64u(cred.rawId), createdAt: new Date().toISOString() } satisfies LockConf));
  lockOn.value = true;
}

export function disableLock() {
  localStorage.removeItem(KEY);
  lockOn.value = false;
  locked.value = false;
}

/** Ask for Face ID / fingerprint. Resolves true when the person was verified. */
export async function unlock(): Promise<boolean> {
  const c = conf();
  if (!c) {
    locked.value = false;
    return true;
  }
  const a = (await navigator.credentials.get({
    publicKey: {
      challenge: random(32),
      allowCredentials: [{ type: 'public-key', id: fromB64u(c.credId) }],
      userVerification: 'required',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  const data = a ? new Uint8Array((a.response as AuthenticatorAssertionResponse).authenticatorData) : null;
  const verified = !!data && data.length > 32 && (data[32] & 0x04) !== 0; // "user verified" flag
  if (verified) locked.value = false;
  return verified;
}

/** Unlocked another way (password + code). */
export function unlockWithSignIn() {
  locked.value = false;
}

let hiddenAt = 0;
export function startLockWatch() {
  document.addEventListener('visibilitychange', () => {
    if (!lockOn.value) return;
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt >= LOCK_AFTER_MS) locked.value = true;
  });
}
