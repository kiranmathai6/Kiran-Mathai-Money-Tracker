/**
 * Cloud sync with Supabase.
 *  - push: rows changed on this device are upserted one by one (never delete-all / re-insert)
 *  - pull: rows changed in the cloud since the last pull (by server timestamp `synced_at`)
 *  - security: you must sign in; Row Level Security limits every row to its owner
 */
import { signal } from '@preact/signals';
import type { SupabaseClient, Session } from '@supabase/supabase-js';
import { TABLES, type BaseRow, type TableName } from '../lib/types';
import { clearDirty, db, dirty, mergeRemote, onLocalChange, runAutomation, DEMO } from './store';

export type SyncState = 'off' | 'signed-out' | 'syncing' | 'synced' | 'offline' | 'error';
export const syncState = signal<SyncState>('off');
export const syncError = signal<string>('');
export const lastSynced = signal<string | null>(localStorage.getItem('mm_last_synced'));
export const session = signal<Session | null>(null);

const CONF_KEY = 'mm_cloud';
const PULL_KEY = 'mm_pull_marks';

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
  client.auth.onAuthStateChange((_e, s) => {
    session.value = s;
    syncState.value = s ? syncState.value : 'signed-out';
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
  const userId = session.value.user.id;
  syncState.value = 'syncing';
  try {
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
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    syncError.value = msg;
    syncState.value = navigator.onLine === false ? 'offline' : 'error';
    console.error('Sync failed', e);
  }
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
    setInterval(() => {
      if (document.visibilityState === 'visible') void syncNow();
    }, 120_000);
  }
}

export async function signIn(email: string, password: string) {
  const c = await getClient();
  if (!c) throw new Error('Cloud not configured');
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  await syncNow();
}

export async function signUp(email: string, password: string) {
  const c = await getClient();
  if (!c) throw new Error('Cloud not configured');
  const { data, error } = await c.auth.signUp({ email, password });
  if (error) throw error;
  if (data.session) await syncNow();
  return !!data.session;
}

export async function signOut() {
  const c = await getClient();
  await c?.auth.signOut();
  session.value = null;
  syncState.value = 'signed-out';
}

/** Reads the previous version's cloud tables (read-only) for the one-time import. */
export async function fetchLegacyTables(): Promise<Record<string, unknown[]> | null> {
  const c = await getClient();
  if (!c) return null;
  const out: Record<string, unknown[]> = {};
  for (const t of ['banks', 'expense_categories', 'income_categories', 'expenses', 'income', 'recurring_expenses']) {
    const { data, error } = await c.from(t).select('*');
    if (error) {
      if (t === 'banks') return null; // no old tables (or no access)
      continue;
    }
    out[t] = data ?? [];
  }
  return out;
}
