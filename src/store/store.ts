/**
 * App state. The full database lives in memory (a Preact signal), is saved to this
 * device after every change, and is synced to Supabase row-by-row when signed in.
 * Rows are never hard-deleted (soft delete), so sync can't lose or resurrect data.
 */
import { signal, computed } from '@preact/signals';
import { todayAdelaide } from '../lib/dates';
import { defaultCategories, defaultSettings } from '../lib/defaults';
import { generateDue } from '../lib/schedule';
import { loanCaps } from '../lib/loans';
import { purgeOldRecords } from '../lib/purge';
import { emptyDB, TABLES, withDefaults, type BaseRow, type DB, type Settings, type TableName } from '../lib/types';

/** Demo mode (?demo in the address) uses separate storage and never touches real data. */
export const DEMO =
  import.meta.env.VITE_DEMO_ONLY === '1' ||
  (typeof location !== 'undefined' && new URLSearchParams(location.search).has('demo'));
const DB_KEY = DEMO ? 'mm_demo_db' : 'mm_db_v2';
const DIRTY_KEY = DEMO ? 'mm_demo_dirty' : 'mm_dirty_v2';

export const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

export const nowIso = () => new Date().toISOString();

export const db = signal<DB>(emptyDB());
export const today = signal<string>(todayAdelaide());
/** Rows changed on this device that the cloud hasn't seen yet: "table:id" */
export const dirty = signal<Set<string>>(new Set());

export const settings = computed<Settings>(() => db.value.settings[0] ?? defaultSettings(''));

type Listener = () => void;
const changeListeners: Listener[] = [];
export function onLocalChange(fn: Listener) {
  changeListeners.push(fn);
}

function persist() {
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(db.value));
    localStorage.setItem(DIRTY_KEY, JSON.stringify([...dirty.value]));
  } catch (e) {
    console.error('Could not save to this device', e);
  }
}

export function loadLocal(): boolean {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DB>;
      const fresh = emptyDB();
      for (const t of TABLES) (fresh as any)[t] = Array.isArray(parsed[t]) ? (parsed[t] as BaseRow[]).map((r) => withDefaults(t, r)) : [];
      db.value = fresh;
      dirty.value = new Set(JSON.parse(localStorage.getItem(DIRTY_KEY) || '[]'));
      return true;
    }
  } catch (e) {
    console.error('Local data unreadable', e);
  }
  return false;
}

/** First run: categories + settings. No accounts — onboarding asks for those. */
export function seed() {
  const now = nowIso();
  const fresh = emptyDB();
  fresh.categories = defaultCategories(now, uid);
  fresh.settings = [defaultSettings(now)];
  db.value = fresh;
  dirty.value = new Set([...fresh.categories.map((c) => 'categories:' + c.id), 'settings:settings']);
  persist();
}

/** Insert or update rows (marks them as changed for sync). */
export function upsert<T extends TableName>(table: T, rows: DB[T][number] | DB[T][number][], opts: { silent?: boolean } = {}) {
  const list = (Array.isArray(rows) ? rows : [rows]) as BaseRow[];
  if (!list.length) return;
  const now = nowIso();
  const next = { ...db.value };
  const arr = [...(next[table] as BaseRow[])];
  const index = new Map(arr.map((r, i) => [r.id, i]));
  const d = new Set(dirty.value);
  for (const r of list) {
    const row = { ...r, updated_at: now };
    const i = index.get(row.id);
    if (i === undefined) {
      index.set(row.id, arr.length);
      arr.push(row);
    } else arr[i] = row;
    d.add(`${table}:${row.id}`);
  }
  (next as any)[table] = arr;
  db.value = next;
  dirty.value = d;
  persist();
  if (!opts.silent) changeListeners.forEach((f) => f());
}

export function remove<T extends TableName>(table: T, id: string) {
  const row = (db.value[table] as BaseRow[]).find((r) => r.id === id);
  if (row) upsert(table, { ...(row as any), deleted: true });
}

export function updateSettings(patch: Partial<Settings>) {
  upsert('settings', { ...settings.value, ...patch, id: 'settings' });
}

/** Merge rows that came from the cloud. Local unsynced edits win if they are newer. */
export function mergeRemote(table: TableName, rows: BaseRow[]) {
  if (!rows.length) return;
  const next = { ...db.value };
  const arr = [...(next[table] as BaseRow[])];
  const index = new Map(arr.map((r, i) => [r.id, i]));
  for (const r0 of rows) {
    const remote = withDefaults(table, r0);
    const i = index.get(remote.id);
    if (i === undefined) {
      index.set(remote.id, arr.length);
      arr.push(remote);
      continue;
    }
    const local = arr[i];
    const localDirty = dirty.value.has(`${table}:${remote.id}`);
    if (localDirty && local.updated_at > remote.updated_at) continue;
    arr[i] = remote;
    if (localDirty) {
      const d = new Set(dirty.value);
      d.delete(`${table}:${remote.id}`);
      dirty.value = d;
    }
  }
  (next as any)[table] = arr;
  db.value = next;
  persist();
}

/**
 * Forget everything on this device (used when signing in to a login that already has data,
 * and when signing out). The cloud copy is untouched. Returns what was here, for a safety copy.
 */
/** Erase the old app's hidden records from this device for good (see lib/purge). Not uploaded — the cloud is cleared separately. */
export function purgeLocalOldRecords(): number {
  const { db: next, removed } = purgeOldRecords(db.value);
  if (!removed.length) return 0;
  db.value = next;
  const d = new Set(dirty.value);
  removed.forEach((k) => d.delete(k));
  dirty.value = d;
  persist();
  return removed.length;
}

export function resetLocal(): DB {
  const before = db.value;
  db.value = emptyDB();
  dirty.value = new Set();
  persist();
  changeListeners.forEach((f) => f());
  return before;
}

/** Mark every row on this device for upload (first device on a new login). */
export function markAllDirty() {
  const d = new Set(dirty.value);
  for (const t of TABLES) for (const r of db.value[t] as BaseRow[]) d.add(`${t}:${r.id}`);
  dirty.value = d;
  persist();
}

export function clearDirty(keys: string[]) {
  const d = new Set(dirty.value);
  keys.forEach((k) => d.delete(k));
  dirty.value = d;
  persist();
}

/**
 * Automation on this device: creates any scheduled transactions that are due.
 * The nightly database job does the same in the cloud (even when the app is closed);
 * deterministic ids mean the two can never create duplicates.
 */
export function runAutomation(): number {
  const t = todayAdelaide();
  today.value = t;
  const ids = new Set(db.value.transactions.map((x) => x.id));
  const created = generateDue(db.value.schedules, ids, t, nowIso(), loanCaps(db.value));
  if (created.length) upsert('transactions', created);
  return created.length;
}

export function replaceAll(next: DB) {
  db.value = next;
  const d = new Set<string>();
  for (const t of TABLES) for (const r of next[t] as BaseRow[]) d.add(`${t}:${r.id}`);
  dirty.value = d;
  persist();
  changeListeners.forEach((f) => f());
}

export function exportBackup(): string {
  return JSON.stringify({ app: 'mathai-money', version: 2, exported_at: nowIso(), data: db.value }, null, 2);
}

/** Restore merges by id (newer wins), so it can never wipe anything. */
export function importBackup(json: string): number {
  const o = JSON.parse(json);
  if (!o || o.app !== 'mathai-money' || !o.data) throw new Error('Not a Mathai Money backup');
  let n = 0;
  for (const t of TABLES) {
    const rows = (o.data[t] ?? []) as BaseRow[];
    const cur = new Map((db.value[t] as BaseRow[]).map((r) => [r.id, r]));
    const newer = rows.filter((r) => !cur.has(r.id) || cur.get(r.id)!.updated_at < r.updated_at);
    if (newer.length) {
      upsert(t, newer as any, { silent: true });
      n += newer.length;
    }
  }
  changeListeners.forEach((f) => f());
  return n;
}
