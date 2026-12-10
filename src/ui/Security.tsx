/**
 * Sign-in convenience and safety: the optional Face ID / fingerprint lock and the Security sheet.
 * Sign-in itself is email + password; each device then stays signed in until you sign out.
 */
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons';
import { Field, Sheet, toast } from './components';
import { closeSheet, openSheet } from './state';
import { getClient, session, signIn } from '../store/sync';
import { disableLock, enableLock, lockOn, lockSupported, unlock, unlockWithSignIn } from '../store/lock';

/** Offer the device lock once, right after signing in (only where the device supports it). */
export async function offerLock() {
  if (!lockOn.value && (await lockSupported())) openSheet({ type: 'security', offer: true });
}

/** Full screen while the app is locked. */
export function LockScreen() {
  const [mode, setMode] = useState<'bio' | 'password'>('bio');
  const [email, setEmail] = useState(session.value?.user.email ?? '');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const tryUnlock = async (quiet = false) => {
    try {
      if (!(await unlock()) && !quiet) toast('Not recognised — try again');
    } catch {
      if (!quiet) toast('Not recognised — try again, or use your password');
    }
  };
  useEffect(() => {
    void tryUnlock(true); // phones may need a tap first; then the button below does it
  }, []);
  const knownEmail = session.value?.user.email ?? '';
  useEffect(() => {
    if (!email && knownEmail) setEmail(knownEmail);
  }, [knownEmail]);
  const withPassword = async () => {
    setBusy(true);
    try {
      await signIn(email, pw);
      unlockWithSignIn();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'That didn’t work');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="onb fade-in lock-screen" role="dialog" aria-label="Mathai Money is locked">
      <div style={{ margin: 'auto 0', textAlign: 'center' }}>
        <div class="logo" style={{ width: 64, height: 64, borderRadius: 20, fontSize: 28, margin: '0 auto' }}>
          M
        </div>
        <h1 style={{ fontSize: 24 }}>Mathai Money is locked</h1>
        {mode === 'bio' && (
          <div class="stack" style={{ gap: 10, marginTop: 18 }}>
            <button class="btn primary block" onClick={() => void tryUnlock()}>
              <Icon name="fingerprint" size={20} /> Unlock
            </button>
            <button class="btn soft block" onClick={() => setMode('password')}>
              Use my password instead
            </button>
          </div>
        )}
        {mode === 'password' && (
          <div class="fields" style={{ textAlign: 'left', marginTop: 18 }}>
            <Field label="Email">
              <input class="input" type="email" autoComplete="email" value={email} onInput={(e) => setEmail(e.currentTarget.value.trim())} />
            </Field>
            <Field label="Password">
              <input class="input" type="password" autoComplete="current-password" value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
            </Field>
            <button class="btn primary block" disabled={busy || !email || !pw} onClick={() => void withPassword()}>
              {busy ? 'Please wait…' : 'Continue'}
            </button>
            <button class="btn soft block" onClick={() => setMode('bio')}>
              Back
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** More → Security. With `offer`, opened right after signing in. */
export function SecuritySheet({ offer }: { offer?: boolean }) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void lockSupported().then(setSupported);
  }, []);
  const signedIn = !!session.value;
  const turnOn = async () => {
    setBusy(true);
    try {
      await enableLock();
      toast('Face ID / fingerprint lock is on');
      if (offer) closeSheet();
    } catch {
      toast('That didn’t work — you can try again any time from More → Security');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title={offer ? 'One more thing' : 'Security & sign-in'} onClose={closeSheet}>
      <div class="fields">
        {!offer && (
          <div class="card" style={{ background: 'var(--surface-2)' }}>
            <div class="kv">
              <span>On this device</span>
              <span>{signedIn ? 'Stays signed in' : 'Signed out'}</span>
            </div>
            <div class="hint" style={{ marginTop: 6 }}>
              New devices need your email and password once, then stay signed in until you sign out.
            </div>
          </div>
        )}
        <div class="card">
          <div class="row" style={{ gap: 12, alignItems: 'flex-start' }}>
            <div class="avatar sm" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
              <Icon name="fingerprint" size={18} />
            </div>
            <div class="grow">
              <div style={{ fontWeight: 800 }}>{offer ? 'Unlock with Face ID or fingerprint?' : 'Face ID / fingerprint lock'}</div>
              <div class="muted" style={{ fontSize: 13.5, marginTop: 2 }}>
                Keeps others out if someone picks up your unlocked phone or computer. Asks when you open the app and after 5 minutes away.
              </div>
            </div>
          </div>
          <div style={{ marginTop: 12 }}>
            {supported === null ? null : !supported ? (
              <div class="muted" style={{ fontSize: 13.5 }}>This device doesn’t offer Face ID, fingerprint or a device PIN to apps (or it isn’t set up in its settings).</div>
            ) : !signedIn ? (
              <div class="muted" style={{ fontSize: 13.5 }}>Sign in first.</div>
            ) : lockOn.value ? (
              <button
                class="btn soft block"
                onClick={() => {
                  disableLock();
                  toast('Lock turned off');
                }}
              >
                Turn off
              </button>
            ) : (
              <div class="stack" style={{ gap: 8 }}>
                <button class="btn primary block" disabled={busy} onClick={() => void turnOn()}>
                  <Icon name="fingerprint" size={18} /> Turn on
                </button>
                {offer && (
                  <button class="btn soft block" onClick={closeSheet}>
                    Not now
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        {!offer && signedIn && (
          <button
            class="btn soft"
            disabled={busy}
            onClick={async () => {
              if (!confirm('Sign out on every other phone and computer? You stay signed in here.')) return;
              setBusy(true);
              try {
                const c = await getClient();
                const { error } = (await c?.auth.signOut({ scope: 'others' })) ?? { error: null };
                if (error) throw error;
                toast('Signed out everywhere else');
              } catch (e) {
                toast(e instanceof Error ? e.message : 'That didn’t work');
              } finally {
                setBusy(false);
              }
            }}
          >
            Sign out my other devices
          </button>
        )}
      </div>
    </Sheet>
  );
}
