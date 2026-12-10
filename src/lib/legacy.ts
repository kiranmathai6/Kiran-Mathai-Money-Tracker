/**
 * Brings records across from the previous version of the app (v1).
 * Sources: the v1 browser storage ('mathai_v2'), a v1 JSON backup file, or the v1 Supabase tables.
 * Every imported row gets a deterministic id ("legacy-…") so importing twice never duplicates.
 * The old data itself is never modified or deleted.
 */
import { addDays, isValidISODate, todayAdelaide, ymd, parse } from './dates';
import { styleFor } from './defaults';
import type { Account, Category, DB, Schedule, Txn } from './types';

export interface LegacyData {
  banks?: { name: string; opening?: number; balance?: number }[];
  expenses?: { id: number | string; date: string; amount: number | string; bank?: string; category?: string; desc?: string; recurringId?: string }[];
  incomes?: { id: number | string; date: string; amount: number | string; type?: string; bank?: string }[];
  expenseCategories?: string[];
  incomeCategories?: string[];
  recurring?: { id: string; name: string; amount: number | string; category?: string; bank?: string; dayOfMonth: number }[];
  recurringIncome?: { id: string; name: string; category?: string; bank?: string; dayOfMonth: number }[];
}

export function looksLikeLegacy(x: unknown): x is LegacyData {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return Array.isArray(o.expenses) || Array.isArray(o.incomes) || Array.isArray(o.banks);
}

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
const cents = (v: number | string) => Math.round(Number(v) * 100);

export interface LegacyResult {
  db: Partial<DB>;
  counts: { accounts: number; categories: number; expenses: number; incomes: number; schedules: number; skipped: number };
  totals: { expenses: number; incomes: number; opening: number };
}

/**
 * Converts v1 data. `existing` is used to re-use categories/accounts with the same name
 * rather than creating duplicates.
 */
export function convertLegacy(src: LegacyData, existing: DB, now: string): LegacyResult {
  const accounts: Account[] = [];
  const categories: Category[] = [];
  const transactions: Txn[] = [];
  const schedules: Schedule[] = [];
  let skipped = 0;

  const accByName = new Map<string, string>();
  for (const a of existing.accounts.filter((x) => !x.deleted)) accByName.set(a.name.toLowerCase(), a.id);
  const catKey = (kind: string, name: string) => `${kind}:${name.toLowerCase()}`;
  const catByName = new Map<string, string>();
  for (const c of existing.categories.filter((x) => !x.deleted)) catByName.set(catKey(c.kind, c.name), c.id);

  const account = (name: string | undefined, opening = 0): string => {
    const n = (name || 'Commonwealth Bank').trim();
    const k = n.toLowerCase();
    if (accByName.has(k)) return accByName.get(k)!;
    const id = 'legacy-acc-' + slug(n);
    accByName.set(k, id);
    accounts.push({ id, name: n, type: 'everyday', opening_cents: opening, include_in_spendable: true, archived: false, sort: existing.accounts.length + accounts.length, color: '#6366F1', joint: false, updated_at: now, deleted: false });
    return id;
  };
  const category = (kind: 'expense' | 'income', name: string | undefined): string | null => {
    if (!name) return null;
    const k = catKey(kind, name);
    if (catByName.has(k)) return catByName.get(k)!;
    const id = `legacy-cat-${kind}-${slug(name)}`;
    catByName.set(k, id);
    const st = styleFor(name, kind, categories.length);
    categories.push({ id, name: name.trim(), kind, icon: st.icon, color: st.color, sort: 100 + categories.length, archived: false, updated_at: now, deleted: false });
    return id;
  };

  let opening = 0;
  for (const b of src.banks ?? []) {
    const o = cents(b.opening ?? b.balance ?? 0);
    opening += o;
    const existingId = accByName.get(b.name.trim().toLowerCase());
    if (existingId && !existingId.startsWith('legacy-')) continue; // user already set it up; keep their balance
    account(b.name, o);
  }
  for (const c of src.expenseCategories ?? []) category('expense', c);
  for (const c of src.incomeCategories ?? []) category('income', c);

  let te = 0;
  let ti = 0;
  for (const e of src.expenses ?? []) {
    const amt = cents(e.amount);
    if (!isValidISODate(e.date) || !(amt > 0)) {
      skipped++;
      continue;
    }
    te += amt;
    transactions.push({
      id: `legacy-exp-${e.id}`,
      date: e.date,
      kind: 'expense',
      amount_cents: amt,
      account_id: account(e.bank),
      to_account_id: null,
      category_id: category('expense', e.category),
      payee: e.category || '',
      note: e.desc || '',
      status: 'confirmed',
      source: 'legacy',
      schedule_id: null,
      import_ref: null,
      loan_id: null,
      updated_at: now,
      deleted: false,
    });
  }
  for (const i of src.incomes ?? []) {
    const amt = cents(i.amount);
    if (!isValidISODate(i.date) || !(amt > 0)) {
      skipped++;
      continue;
    }
    ti += amt;
    transactions.push({
      id: `legacy-inc-${i.id}`,
      date: i.date,
      kind: 'income',
      amount_cents: amt,
      account_id: account(i.bank),
      to_account_id: null,
      category_id: category('income', i.type),
      payee: i.type || 'Income',
      note: '',
      status: 'confirmed',
      source: 'legacy',
      schedule_id: null,
      import_ref: null,
      loan_id: null,
      updated_at: now,
      deleted: false,
    });
  }

  // Old reminders become schedules, PAUSED, so they can be reviewed before anything is created automatically.
  const today = todayAdelaide();
  const anchorFor = (day: number) => {
    const p = parse(today);
    const d = ymd(p.getUTCFullYear(), p.getUTCMonth(), day);
    return d < today ? ymd(p.getUTCFullYear(), p.getUTCMonth() + 1, day) : d;
  };
  const sched = (id: string, name: string, kind: 'expense' | 'income', amount: number, cat: string | null, acc: string, day: number): Schedule => ({
    id,
    name,
    kind,
    tag: kind === 'income' ? 'salary' : /rent/i.test(name) ? 'rent' : 'bill',
    amount_cents: amount,
    amount_varies: kind === 'income',
    account_id: acc,
    to_account_id: null,
    category_id: cat,
    freq: 'monthly',
    interval: 1,
    anchor_date: anchorFor(day),
    month_day: day,
    end_date: null,
    max_count: null,
    generate_from: addDays(today, 1),
    auto_confirm: false,
    paused: true,
    pause_from: null,
    pause_until: null,
    set_aside: true,
    is_payday: false,
    notes: 'Imported from the previous version (monthly reminder). Review the frequency, then resume.',
    updated_at: now,
    deleted: false,
  });
  for (const r of src.recurring ?? []) {
    schedules.push(sched(`legacy-rec-${slug(String(r.id))}`, r.name, 'expense', cents(r.amount), category('expense', r.category), account(r.bank), r.dayOfMonth));
  }
  for (const r of src.recurringIncome ?? []) {
    schedules.push(sched(`legacy-reci-${slug(String(r.id))}`, r.name, 'income', 0, category('income', r.category), account(r.bank), r.dayOfMonth));
  }

  return {
    db: { accounts, categories, transactions, schedules },
    counts: { accounts: accounts.length, categories: categories.length, expenses: (src.expenses ?? []).length, incomes: (src.incomes ?? []).length, schedules: schedules.length, skipped },
    totals: { expenses: te, incomes: ti, opening },
  };
}

/** Reads v1 data saved in this browser (same web address as the old app). */
export function readLegacyLocal(): LegacyData | null {
  try {
    if (new URLSearchParams(location.search).has('demo')) return null;
    const raw = localStorage.getItem('mathai_v2');
    if (!raw) return null;
    const d = JSON.parse(raw);
    return looksLikeLegacy(d) ? d : null;
  } catch {
    return null;
  }
}

/** Old v1 cloud connection details saved in this browser, if any. */
export function readLegacyConn(): { url: string; key: string } | null {
  try {
    const c = JSON.parse(localStorage.getItem('mathai_supabase_conn') || 'null');
    return c && c.url && c.key ? c : null;
  } catch {
    return null;
  }
}

/** Maps the v1 Supabase table rows to the v1 local shape. */
export function legacyFromTables(t: {
  banks?: { name: string; opening: number }[];
  expense_categories?: { name: string }[];
  income_categories?: { name: string }[];
  expenses?: { id: number; date: string; amount: number; bank: string; category: string; description: string | null; recurring_id: string | null }[];
  income?: { id: number; date: string; amount: number; category: string; bank: string }[];
  recurring_expenses?: { id: string; name: string; amount: number; category: string; bank: string; day_of_month: number }[];
}): LegacyData {
  return {
    banks: t.banks ?? [],
    expenseCategories: (t.expense_categories ?? []).map((c) => c.name),
    incomeCategories: (t.income_categories ?? []).map((c) => c.name),
    expenses: (t.expenses ?? []).map((e) => ({ id: e.id, date: e.date, amount: Number(e.amount), bank: e.bank, category: e.category, desc: e.description ?? '', recurringId: e.recurring_id ?? undefined })),
    incomes: (t.income ?? []).map((i) => ({ id: i.id, date: i.date, amount: Number(i.amount), type: i.category, bank: i.bank })),
    recurring: (t.recurring_expenses ?? []).map((r) => ({ id: r.id, name: r.name, amount: Number(r.amount), category: r.category, bank: r.bank, dayOfMonth: r.day_of_month })),
  };
}
