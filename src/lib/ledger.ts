/** Balances and period totals, computed from transactions. */
import type { ISODate } from './dates';
import type { Account, DB, Txn } from './types';

/** Transactions that count towards balances and totals (not skipped, not deleted). */
export function live(txns: Txn[]): Txn[] {
  return txns.filter((t) => !t.deleted && t.status !== 'skipped');
}

/** Entries the owner deleted or skipped, newest change first, for the "Recently deleted" list. */
export function removedTxns(txns: Txn[], sinceIso: string): Txn[] {
  return txns
    .filter((t) => (t.deleted || t.status === 'skipped') && t.updated_at >= sinceIso)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
}

/** The entry as it was before it was deleted/skipped. Varying pay without an amount goes back to waiting for one. */
export function restoredTxn(t: Txn): Txn {
  if (t.deleted) return { ...t, deleted: false };
  return { ...t, status: t.amount_cents === 0 ? 'pending' : 'confirmed' };
}

/** Effect of a transaction on one account, in cents. */
export function effectOn(t: Txn, accountId: string): number {
  if (t.kind === 'income') return t.account_id === accountId ? t.amount_cents : 0;
  if (t.kind === 'expense') return t.account_id === accountId ? -t.amount_cents : 0;
  // transfer
  let e = 0;
  if (t.account_id === accountId) e -= t.amount_cents;
  if (t.to_account_id === accountId) e += t.amount_cents;
  return e;
}

export function accountBalance(db: DB, acc: Account, asOf?: ISODate): number {
  let b = acc.opening_cents;
  for (const t of live(db.transactions)) {
    if (asOf && t.date > asOf) continue;
    b += effectOn(t, acc.id);
  }
  return b;
}

/**
 * Your own income and spending: leaves out money paid into or spent from a joint account
 * (e.g. a partner's contributions), which has its own section. Transfers are never income/spending.
 */
export function personalTxns(db: DB): Txn[] {
  const joint = new Set(db.accounts.filter((a) => a.joint).map((a) => a.id));
  return live(db.transactions).filter((t) => (t.kind === 'transfer' || !joint.has(t.account_id)) && !isEarlierDebt(t));
}

/** A Splitwise debt from before the app (owed to one friend): changes who owes whom, but is not new spending. */
export function isEarlierDebt(t: Pick<Txn, 'source' | 'account_id'>): boolean {
  return t.source === 'adjustment' && t.account_id === 'acc-splitwise';
}

/** The Splitwise account (money shared with friends) — shown in its own section, never as a normal account. */
export const SPLIT_ACCOUNT_ID = 'acc-splitwise';

export function activeAccounts(db: DB): Account[] {
  return db.accounts.filter((a) => !a.deleted && !a.archived && a.id !== SPLIT_ACCOUNT_ID).sort((a, b) => a.sort - b.sort);
}

export function spendableAccounts(db: DB): Account[] {
  return activeAccounts(db).filter((a) => a.include_in_spendable && !a.joint);
}

export function totalBalance(db: DB, accounts: Account[], asOf?: ISODate): number {
  return accounts.reduce((s, a) => s + accountBalance(db, a, asOf), 0);
}

export interface Totals {
  income: number;
  expenses: number;
  net: number;
  savingsRate: number; // 0–100
  pendingCount: number;
}

export function totalsBetween(txns: Txn[], start: ISODate, end: ISODate): Totals {
  let income = 0;
  let expenses = 0;
  let pendingCount = 0;
  for (const t of live(txns)) {
    if (t.date < start || t.date > end) continue;
    if (t.kind === 'income') income += t.amount_cents;
    else if (t.kind === 'expense') expenses += t.amount_cents;
    if (t.status === 'pending') pendingCount++;
  }
  const net = income - expenses;
  return { income, expenses, net, savingsRate: income > 0 ? Math.max(-100, (net / income) * 100) : 0, pendingCount };
}

export function byCategory(txns: Txn[], start: ISODate, end: ISODate, kind: 'expense' | 'income' = 'expense'): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of live(txns)) {
    if (t.kind !== kind || t.date < start || t.date > end) continue;
    const k = t.category_id ?? 'uncategorised';
    m.set(k, (m.get(k) ?? 0) + t.amount_cents);
  }
  return m;
}
