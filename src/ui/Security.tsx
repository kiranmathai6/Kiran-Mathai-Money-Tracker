/**
 * Sign-in security: the two-step code (and its one-time setup), the optional Face ID / fingerprint lock,
 * and the Security sheet. Kept deliberately simple — one thing on screen at a time.
 */
import { useEffect, useState } from 'preact/hooks';
import { Icon } from './icons';
import { Field, Sheet, toast } from './components';
import { closeSheet, openSheet } from './state';
import { finishMfaSetup, getClient, mfaState, session, signIn, signOut, skipMfaSetupForNow, startMfaSetup, verifyCode, type MfaSetup } from '../store/sync';
import { disableLock, enableLock, lockOn, lockSupported, unlock, unlockWithSignIn } from '../store/lock';

function CodeInput({ value, onInput, onDone }: { value: string; onInput: (v: string) => void; onDone: (v: string) => void }) {
  return (
    <input
      class="input code-input"
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="[0-9]*"
      maxLength={6}
      placeholder="123456"
      aria-label="6-digit code"
      value={value}
      onInput={(e) => {
        const v = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
        onInput(v);
        if (v.length === 6) onDone(v);
      }}
    />
  );
}

/** Offer the device lock once two-step sign-in is done (only where the device supports it). */
async function offerLock() {
  if (!lockOn.value && (await lockSupported())) openSheet({ type: 'security', offer: true });
}

async function leave() {
  try {
    await signOut();
  } catch {
    await signOut(true);
  }
}

/** Full screen: shown while signed in but the 6-digit code step isn't done (or not set up yet). */
export function MfaGate() {
  return mfaState.value === 'needs-setup' ? <MfaSetupScreen /> : <MfaCodeScreen />;
}

function MfaCodeScreen() {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (v = code) => {
    if (busy || v.length !== 6) return;
    setBusy(true);
    try {
      await verifyCode(v);
      toast('Signed in — syncing');
      void offerLock();
    } catch (e) {
      setCode('');
      toast(e instanceof Error ? e.message : 'That didn’t work');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="onb fade-in">
      <div class="logo" style={{ width: 56, height: 56, borderRadius: 18, fontSize: 24, marginTop: 30 }}>
        <Icon name="shield" size={26} />
      </div>
      <h1>Enter your code</h1>
      <p class="lead">Open your authenticator app and type the 6-digit code for Mathai Money. You only need to do this once on each device.</p>
      <CodeInput value={code} onInput={setCode} onDone={submit} />
      <button class="btn primary block" style={{ marginTop: 14 }} disabled={busy || code.length !== 6} onClick={() => void submit()}>
        {busy ? 'Checking…' : 'Continue'}
      </button>
      <p class="note" style={{ marginTop: 'auto', paddingTop: 24 }}>
        Lost your phone? Add your saved setup key to an authenticator app on another device and use its code.{' '}
        <button class="linkish" onClick={() => void leave()}>
          Sign out
        </button>
      </p>
    </div>
  );
}

function MfaSetupScreen() {
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [err, setErr] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const start = () => {
    setErr('');
    startMfaSetup()
      .then(setSetup)
      .catch((e) => setErr(e instanceof Error ? e.message : 'Couldn’t start the setup'));
  };
  useEffect(start, []);
  const submit = async (v = code) => {
    if (!setup || busy || v.length !== 6) return;
    setBusy(true);
    try {
      await finishMfaSetup(setup.factorId, v);
      toast('Two-step sign-in is on 🔒');
      void offerLock();
    } catch (e) {
      setCode('');
      toast(e instanceof Error ? e.message : 'That didn’t work');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div class="onb fade-in">
      <div class="logo" style={{ width: 56, height: 56, borderRadius: 18, fontSize: 24, marginTop: 30 }}>
        <Icon name="shield" size={26} />
      </div>
      <h1>Protect your account</h1>
      <p class="lead">
        A one-time setup. When you sign in on a new phone or computer, you’ll also type a 6-digit code from an authenticator app — so your password alone is never enough. After that, each device keeps you signed in.
      </p>
      {err && (
        <div class="card" style={{ marginBottom: 12 }}>
          <div class="out" style={{ fontWeight: 650 }}>{err}</div>
          <div class="row" style={{ gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <button class="btn soft sm" onClick={start}>
              Try again
            </button>
            <button class="btn soft sm" onClick={skipMfaSetupForNow}>
              Continue without it for now
            </button>
          </div>
          <div class="hint" style={{ marginTop: 8 }}>You’ll be asked again next time you open the app.</div>
        </div>
      )}
      {!setup && !err && <p class="muted">Preparing…</p>}
      {setup && (
        <div class="stack" style={{ gap: 14 }}>
          <div class="card">
            <div style={{ fontWeight: 800, marginBottom: 4 }}>1. Add Mathai Money to an authenticator app</div>
            <div class="muted" style={{ fontSize: 13.5, marginBottom: 12 }}>
              iPhone’s Passwords app, Google Authenticator or Microsoft Authenticator all work.
            </div>
            <a class="btn primary block touch-only" href={setup.uri}>
              Open in my authenticator app
            </a>
            <div class="qr-wrap">
              <img src={setup.qr} alt="Setup QR code — scan with your authenticator app" width={176} height={176} />
              <div class="muted" style={{ fontSize: 12.5 }}>On a computer? Scan this with your phone’s camera.</div>
            </div>
            <div class="muted" style={{ fontSize: 12.5, marginTop: 10 }}>Or type this setup key into the app:</div>
            <div class="row" style={{ gap: 8, marginTop: 4 }}>
              <code class="setup-key" aria-label="Setup key">{setup.secret}</code>
              <button
                class="btn soft sm"
                onClick={() =>
                  navigator.clipboard
                    ?.writeText(setup.secret)
                    .then(() => toast('Setup key copied'))
                    .catch(() => toast('Copy didn’t work — select the key instead'))
                }
              >
                Copy
              </button>
            </div>
            <div class="hint" style={{ marginTop: 8 }}>
              Save this key somewhere safe too (e.g. your password manager). It’s your backup if you ever lose your phone.
            </div>
          </div>
          <div class="card">
            <div style={{ fontWeight: 800, marginBottom: 8 }}>2. Type the 6-digit code it shows</div>
            <CodeInput value={code} onInput={setCode} onDone={submit} />
            <button class="btn primary block" style={{ marginTop: 12 }} disabled={busy || code.length !== 6} onClick={() => void submit()}>
              {busy ? 'Checking…' : 'Turn on two-step sign-in'}
            </button>
          </div>
        </div>
      )}
      <p class="note" style={{ marginTop: 'auto', paddingTop: 24 }}>
        Not now?{' '}
        <button class="linkish" onClick={() => void leave()}>
          Sign out
        </button>{' '}
        — your money data stays safe in the cloud.
      </p>
    </div>
  );
}

/** Full screen while the app is locked. */
export function LockScreen() {
  const [mode, setMode] = useState<'bio' | 'password' | 'code'>('bio');
  const [email, setEmail] = useState(session.value?.user.email ?? '');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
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
      const m = await signIn(email, pw);
      if (m === 'needs-code') setMode('code');
      else unlockWithSignIn();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'That didn’t work');
    } finally {
      setBusy(false);
    }
  };
  const withCode = async (v = code) => {
    if (busy || v.length !== 6) return;
    setBusy(true);
    try {
      await verifyCode(v);
      unlockWithSignIn();
    } catch (e) {
      setCode('');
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
        {mode === 'code' && (
          <div style={{ textAlign: 'left', marginTop: 18 }}>
            <p class="lead">Type the 6-digit code from your authenticator app.</p>
            <CodeInput value={code} onInput={setCode} onDone={(v) => void withCode(v)} />
            <button class="btn primary block" style={{ marginTop: 12 }} disabled={busy || code.length !== 6} onClick={() => void withCode()}>
              {busy ? 'Checking…' : 'Unlock'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** More → Security & sign-in. With `offer`, opened right after two-step sign-in was set up. */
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
              <span>Two-step sign-in</span>
              <span class={mfaState.value === 'ok' && signedIn ? 'in' : ''}>{!signedIn ? 'Sign in to use it' : mfaState.value === 'ok' ? 'On ✓' : 'Not finished'}</span>
            </div>
            <div class="kv">
              <span>On this device</span>
              <span>{signedIn ? 'Stays signed in' : 'Signed out'}</span>
            </div>
            <div class="hint" style={{ marginTop: 6 }}>
              New devices need your password and a 6-digit code from your authenticator app. Devices you’ve signed in on stay signed in until you sign out.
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
