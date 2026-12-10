/**
 * Cloud sync with Supabase.
 *  - push: rows changed on this device are upserted one by one (never delete-all / re-insert)
 *  - pull: rows changed in the cloud since the last pull (by server timestamp `synced_at`)
 *  - security: you must sign in; Row Level Security limits every row to its owner
 *  - one source of truth: a device is "bound" to one login. When it first meets a login that already
 *    has data (a second phone, a laptop, a reinstall), it adopts the cloud copy instead of uploading
 *    its own setup — so nothing is ever created twice. Only the very first device uploads its data.
 */
import { signal } from '@preact/signals';
import type { RealtimeChannel, SupabaseClient, Session } from '@supabase/supabase-js';
import { TABLES, type BaseRow, type TableName } from '../lib/types';
import { disableLock } from './lock';
import { clearDirty, db, dirty, markAllDirty, mergeRemote, onLocalChange, resetLocal, runAutomation, seed, DEMO } from './store';

export type SyncState = 'off' | 'signed-out' | 'mfa' | 'syncing' | 'synced' | 'offline' | 'error';
export const syncState = signal<SyncState>('off');
export const syncError = signal<string>('');
export const lastSynced = signal<string | null>(localStorage.getItem('mm_last_synced'));
export const session = signal<Session | null>(null);

/**
 * Two-step sign-in. 'ok' = this session passed the 6-digit code (or the login has no second step yet);
 * nothing is synced until it's 'ok' — the database refuses such sessions anyway.
 */
export type MfaState = 'unknown' | 'ok' | 'needs-code' | 'needs-setup';
export const mfaState = signal<MfaState>('unknown');

function tokenAal(s: Session | null): string | null {
  try {
    return JSON.parse(atob(s!.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).aal ?? null;
  } catch {
    return null;
  }
}

/** Work out whether this session still needs the code step (or setting one up). */
export async function refreshMfa(): Promise<MfaState> {
  const c = await getClient();
  const s = session.value;
  if (!c || !s) return (mfaState.value = 'unknown');
  if (tokenAal(s) === 'aal2') return (mfaState.value = 'ok');
  const { data, error } = await c.auth.mfa.getAuthenticatorAssuranceLevel(s.access_token);
  if (error || !data) return mfaState.value; // offline: try again later
  mfaState.value = data.currentLevel === 'aal2' ? 'ok' : data.nextLevel === 'aal2' ? 'needs-code' : 'needs-setup';
  return mfaState.value;
}

function friendlyMfaError(e: { message?: string; code?: string } | null): Error {
  const m = e?.message ?? '';
  if (/invalid|verification failed|code/i.test(m) || e?.code === 'mfa_verification_failed') return new Error('That code didn’t work — check the newest code in your authenticator app and try again.');
  return new Error(m || 'Something went wrong — please try again.');
}

/** The verified authenticator-app factor of this login, if any. */
async function totpFactorId(): Promise<string | null> {
  const c = await getClient();
  const { data } = (await c?.auth.mfa.listFactors()) ?? { data: null };
  return data?.totp?.[0]?.id ?? null;
}

/** Second step of signing in: the 6-digit code. */
export async function verifyCode(code: string) {
  const c = await getClient();
  if (!c) throw new Error('Cloud not configured');
  const factorId = await totpFactorId();
  if (!factorId) throw new Error('No authenticator app is set up for this login yet.');
  const { error } = await c.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
  if (error) throw friendlyMfaError(error);
  mfaState.value = 'ok';
  void syncNow();
}

export interface MfaSetup {
  factorId: string;
  qr: string;
  secret: string;
  uri: string;
}

/** Start adding an authenticator app (first time only). */
export async function startMfaSetup(): Promise<MfaSetup> {
  const c = await getClient();
  if (!c) throw new Error('Cloud not configured');
  // clear any half-finished setup from before
  const { data: list } = await c.auth.mfa.listFactors();
  for (const f of list?.all ?? []) if (f.status !== 'verified') await c.auth.mfa.unenroll({ factorId: f.id });
  const { data, error } = await c.auth.mfa.enroll({ factorType: 'totp', issuer: 'Mathai Money', friendlyName: `Mathai Money ${new Date().toISOString().slice(0, 16)}` });
  if (error && /disabled|not enabled/i.test(error.message))
    throw new Error('Two-step sign-in is switched off in your Supabase settings (Authentication → Multi-Factor → TOTP). Turn it on there, then tap Try again.');
  if (error || !data) throw new Error(error?.message || 'Couldn’t start the setup — please try again.');
  return { factorId: data.id, qr: svgDataUrl(data.totp.qr_code), secret: data.totp.secret, uri: data.totp.uri };
}

/**
 * Escape hatch if setup can't start (e.g. two-step sign-in switched off in Supabase): carry on for this visit.
 * Only possible while the login has no authenticator — the database then doesn't ask for one either.
 */
export function skipMfaSetupForNow() {
  if (mfaState.value === 'needs-setup') {
    mfaState.value = 'ok';
    void syncNow();
  }
}

/** supabase-js hands the QR code over as raw SVG text after "data:…,"; encode it so characters like # can't break the image. */
function svgDataUrl(qr: string): string {
  const i = qr.indexOf('<svg');
  return i < 0 ? qr : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qr.slice(i))}`;
}

export async function finishMfaSetup(factorId: string, code: string) {
  const c = await getClient();
  if (!c) throw new Error('Cloud not configured');
  const { error } = await c.auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
  if (error) throw friendlyMfaError(error);
  mfaState.value = 'ok';
  void syncNow();
}

const CONF_KEY = 'mm_cloud';
const PULL_KEY = 'mm_pull_marks';
const BOUND_KEY = 'mm_bound_user';
const SAFETY_KEY = 'mm_device_copy_before_signin';

/** Shown once after this device switched to the cloud copy. */
export const adoptedNotice = signal<string>('');

export interface CloudConf {
  url: string;
  key: string;
}

export function getConf(): CloudConf | null {
  if (DEMO) return null;
  try {
    const c = JSON.parse(localStorage.getItem(CONF_KEY) || 'null');
    if (c?.url && c?.key) return c;
  } catch {
    /* ignore */
  }
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return url && key ? { url, key } : null;
}

export function setConf(c: CloudConf | null) {
  if (c) localStorage.setItem(CONF_KEY, JSON.stringify(c));
  else localStorage.removeItem(CONF_KEY);
}

let client: SupabaseClient | null = null;
export async function getClient(): Promise<SupabaseClient | null> {
  if (client) return client;
  const c = getConf();
  if (!c) return null;
  const { createClient } = await import('@supabase/supabase-js');
  client = createClient(c.url, c.key, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'mm_auth' } });
  const { data } = await client.auth.getSession();
  session.value = data.session;
  if (tokenAal(data.session) === 'aal2') mfaState.value = 'ok';
  client.auth.onAuthStateChange((_e, s) => {
    session.value = s;
    syncState.value = s ? syncState.value : 'signed-out';
    if (!s) mfaState.value = 'unknown';
    else if (tokenAal(s) === 'aal2') mfaState.value = 'ok';
    else setTimeout(() => void refreshMfa(), 0); // (auth calls must not run inside this callback)
  });
  return client;
}

export function resetClient() {
  client = null;
  session.value = null;
}

function marks(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(PULL_KEY) || '{}');
  } catch {
    return {};
  }
}

const strip = (r: Record<string, unknown>) => {
  const { user_id: _u, synced_at: _s, ...rest } = r;
  // normalise the server's timestamp format so newer/older comparisons are reliable
  if (typeof rest.updated_at === 'string') rest.updated_at = new Date(rest.updated_at).toISOString();
  return rest as unknown as BaseRow;
};

let running: Promise<void> | null = null;
let again = false;

export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = doSync().finally(() => {
    running = null;
    if (again) {
      again = false;
      void syncNow();
    }
  });
  return running;
}

async function doSync() {
  const c = await getClient();
  if (!c) {
    syncState.value = 'off';
    return;
  }
  if (!session.value) {
    syncState.value = 'signed-out';
    return;
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    syncState.value = 'offline';
    return;
  }
  // two-step sign-in not finished: don't touch the cloud (it would refuse anyway, and an empty answer
  // must never be mistaken for "this login has no data yet")
  if (mfaState.value !== 'ok' && (await refreshMfa()) !== 'ok') {
    syncState.value = 'mfa';
    return;
  }
  const userId = session.value.user.id;
  syncState.value = 'syncing';
  try {
    await bindToUser(c, userId);
    // ---- push
    const keys = [...dirty.value];
    const byTable = new Map<TableName, string[]>();
    for (const k of keys) {
      const [t, ...rest] = k.split(':');
      const id = rest.join(':');
      if (!byTable.has(t as TableName)) byTable.set(t as TableName, []);
      byTable.get(t as TableName)!.push(id);
    }
    for (const t of TABLES) {
      const ids = byTable.get(t);
      if (!ids?.length) continue;
      const set = new Set(ids);
      const rows = (db.value[t] as BaseRow[]).filter((r) => set.has(r.id));
      for (let i = 0; i < rows.length; i += 400) {
        const chunk = rows.slice(i, i + 400);
        const { error } = await c.from(t).upsert(
          chunk.map((r) => ({ ...r, user_id: userId })),
          { onConflict: 'user_id,id' },
        );
        if (error) throw new Error(`${t}: ${error.message}`);
        // clear only rows that weren't edited again while uploading
        const done = chunk.filter((r) => (db.value[t] as BaseRow[]).find((x) => x.id === r.id)?.updated_at === r.updated_at).map((r) => `${t}:${r.id}`);
        clearDirty(done);
      }
    }
    // ---- pull
    const m = marks();
    for (const t of TABLES) {
      let since = m[t] ?? '1970-01-01T00:00:00Z';
      for (let page = 0; page < 50; page++) {
        const { data, error } = await c.from(t).select('*').gt('synced_at', since).order('synced_at', { ascending: true }).limit(1000);
        if (error) throw new Error(`${t}: ${error.message}`);
        if (!data?.length) break;
        mergeRemote(t, data.map(strip));
        since = data[data.length - 1].synced_at as string;
        m[t] = since;
        if (data.length < 1000) break;
      }
    }
    localStorage.setItem(PULL_KEY, JSON.stringify(m));
    const stamp = new Date().toISOString();
    lastSynced.value = stamp;
    localStorage.setItem('mm_last_synced', stamp);
    syncState.value = 'synced';
    syncError.value = '';
    // the cloud may have brought new schedules: create anything due locally too (ids are deterministic)
    runAutomation();
    startLive(c, userId);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    syncError.value = msg;
    syncState.value = navigator.onLine === false ? 'offline' : 'error';
    console.error('Sync failed', e);
  }
}

/** Does this login already hold someone's money setup? */
async function cloudHasData(c: SupabaseClient): Promise<boolean> {
  const s = await c.from('settings').select('id').eq('onboarded', true).eq('deleted', false).limit(1);
  if (s.error) throw new Error(`settings: ${s.error.message}`);
  if (s.data?.length) return true;
  for (const t of ['accounts', 'schedules', 'transactions'] as const) {
    const r = await c.from(t).select('id').eq('deleted', false).limit(1);
    if (r.error) throw new Error(`${t}: ${r.error.message}`);
    if (r.data?.length) return true;
  }
  return false;
}

/**
 * Make sure this device's data belongs to the signed-in login before anything is uploaded.
 *  - already bound to this login: nothing to do
 *  - synced before (older app version) with this login: just remember the binding
 *  - the login already has data: keep a private copy of what was on this device, then load the cloud copy
 *  - the login is empty (first device): upload everything here
 */
async function bindToUser(c: SupabaseClient, userId: string) {
  const bound = localStorage.getItem(BOUND_KEY);
  if (bound === userId) return;
  const syncedBefore = !bound && Object.keys(marks()).length > 0;
  if (syncedBefore) {
    localStorage.setItem(BOUND_KEY, userId);
    return;
  }
  if (await cloudHasData(c)) {
    const before = resetLocal();
    const hadData = before.accounts.length + before.schedules.length + before.transactions.length > 0;
    if (hadData) {
      try {
        localStorage.setItem(SAFETY_KEY, JSON.stringify({ at: new Date().toISOString(), data: before }));
      } catch {
        /* storage full: the cloud copy is the real one anyway */
      }
    }
    localStorage.removeItem(PULL_KEY);
    adoptedNotice.value = hadData
      ? 'Signed in — your saved money plan has been loaded. The setup on this device wasn’t needed, so nothing was added twice.'
      : 'Signed in — your money plan has been loaded.';
  } else {
    markAllDirty();
  }
  localStorage.setItem(BOUND_KEY, userId);
}

/**
 * Live updates: while the app is open, Supabase tells it (within a second or two) when another device
 * changed something, and it pulls the change. Best-effort — if live updates aren't available, the app
 * still syncs on focus, when it comes back online and every 30 seconds while open.
 */
let live: RealtimeChannel | null = null;
let liveUser = '';
let liveTimer: ReturnType<typeof setTimeout> | null = null;
function startLive(c: SupabaseClient, userId: string) {
  if (live && liveUser === userId) return;
  stopLive(c);
  liveUser = userId;
  try {
    let ch = c.channel(`mm-live-${userId}`);
    for (const t of TABLES) {
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table: t, filter: `user_id=eq.${userId}` }, () => {
        if (liveTimer) clearTimeout(liveTimer);
        liveTimer = setTimeout(() => void syncNow(), 400);
      });
    }
    live = ch.subscribe((status) => {
      // (re)connected: catch up on anything missed while the connection was down
      if (status === 'SUBSCRIBED') void syncNow();
    });
  } catch (e) {
    console.warn('Live updates unavailable', e);
    live = null;
  }
}
function stopLive(c: SupabaseClient | null) {
  if (live && c) void c.removeChannel(live);
  live = null;
  liveUser = '';
}

let timer: ReturnType<typeof setTimeout> | null = null;
export function startAutoSync() {
  onLocalChange(() => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void syncNow(), 1500);
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => void syncNow());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        runAutomation();
        void syncNow();
      }
    });
    // desktop: switching back to the browser window doesn't always count as "visible" again
    window.addEventListener('focus', () => void syncNow());
    setInterval(() => {
      if (document.visibilityState === 'visible') void syncNow();
    }, 30_000);
  }
}

export async function signIn(email: string, password: string) {
  const c = await getClient();
  if (!c) throw new Error('Cloud not configured');
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  session.value = data.session;
  const m = await refreshMfa();
  if (m === 'ok') await syncNow();
  return m;
}

/**
 * Sign out: upload anything not yet saved, then remove the money data from this device
 * (it stays safe in the cloud and comes back when you sign in). Refuses if changes couldn't be uploaded,
 * unless `force` — then those unsaved changes are lost.
 */
export async function signOut(force = false) {
  const c = await getClient();
  if (session.value) await syncNow();
  if (!force && dirty.value.size > 0) throw new Error(`UNSYNCED:${dirty.value.size}`);
  stopLive(c);
  await c?.auth.signOut();
  session.value = null;
  mfaState.value = 'unknown';
  disableLock(); // the lock protects this login's data on this device — nothing left to protect
  resetLocal();
  seed();
  for (const k of [BOUND_KEY, PULL_KEY, 'mm_last_synced']) localStorage.removeItem(k);
  lastSynced.value = null;
  syncState.value = 'signed-out';
}
