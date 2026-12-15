/** UI state: hash routing, open sheet, lookups. */
import { signal, computed } from '@preact/signals';
import type { Account, Budget, Category, Goal, Loan, Schedule, Txn } from '../lib/types';
import type { SplitPreset } from './sheets/SplitSheets';
import { db } from '../store/store';

export type Tab = 'home' | 'activity' | 'plan' | 'insights' | 'more';

function readHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query] = h.split('?');
  const tab = (['home', 'activity', 'plan', 'insights', 'more'].includes(path) ? path : 'home') as Tab;
  return { tab, params: new URLSearchParams(query ?? '') };
}
export const route = signal(readHash());
export function go(hash: string) {
  location.hash = hash;
}

export type SheetState =
  | { type: 'txn'; txn?: Txn; defaults?: Partial<Txn> }
  | { type: 'schedule'; schedule?: Schedule; preset?: Partial<Schedule> }
  | { type: 'account'; account?: Account }
  | { type: 'reconcile'; account: Account }
  | { type: 'category'; category?: Category; kind?: 'expense' | 'income' }
  | { type: 'budget'; budget?: Budget }
  | { type: 'goal'; goal?: Goal }
  | { type: 'goal-add'; goal: Goal }
  | { type: 'loan'; loan?: Loan }
  | { type: 'import' }
  | { type: 'cloud' }
  | { type: 'settings' }
  | { type: 'day'; date: string }
  | { type: 'help' }
  | { type: 'pay'; entry?: Txn | null }
  | { type: 'loan-fixed'; loan?: Loan; flexible?: boolean }
  | { type: 'loan-extra'; loan: Loan }
  | { type: 'joint-setup' }
  | { type: 'deleted' }
  | { type: 'security'; offer?: boolean }
  | { type: 'split'; preset?: SplitPreset; whoPaid?: 'me' | 'friend'; friend?: string }
  | { type: 'settle'; friend?: string };

export const sheet = signal<SheetState | null>(null);
export const openSheet = (s: SheetState) => (sheet.value = s);
export const closeSheet = () => (sheet.value = null);

window.addEventListener('hashchange', () => {
  route.value = readHash();
  sheet.value = null;
  window.scrollTo({ top: 0 });
});

export const catMap = computed(() => new Map(db.value.categories.map((c) => [c.id, c])));
export const accMap = computed(() => new Map(db.value.accounts.map((a) => [a.id, a])));
export const schedMap = computed(() => new Map(db.value.schedules.map((s) => [s.id, s])));

export function catOf(id: string | null | undefined): Category | undefined {
  return id ? catMap.value.get(id) : undefined;
}

export function txnVisual(t: Pick<Txn, 'kind' | 'category_id'>): { icon: string; color: string; name: string } {
  if (t.kind === 'transfer') return { icon: 'swap', color: '#64748B', name: 'Transfer' };
  const c = catOf(t.category_id);
  return c ? { icon: c.icon, color: c.color, name: c.name } : { icon: 'tag', color: '#94A3B8', name: 'Uncategorised' };
}
