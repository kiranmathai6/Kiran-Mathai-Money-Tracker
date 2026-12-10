import type { DB } from './types';

/**
 * The owner chose to erase the old app's records for good (fresh start). Those rows are already hidden
 * (soft-deleted) everywhere; this removes them from a device's own storage too, so they can't be restored
 * from "Recently deleted". Only ever touches rows that are BOTH hidden and from the old app:
 *  - transactions imported from the old app (source 'legacy')
 *  - the old app's bank account (id 'legacy-acc-…') and hidden entries that pointed at it.
 * Anything current (not deleted) is never touched.
 */
export function purgeOldRecords(d: DB): { db: DB; removed: string[] } {
  const oldAccounts = new Set(d.accounts.filter((a) => a.deleted && a.id.startsWith('legacy-acc-')).map((a) => a.id));
  const removed: string[] = [];
  const transactions = d.transactions.filter((t) => {
    const old = t.deleted && (t.source === 'legacy' || oldAccounts.has(t.account_id) || (!!t.to_account_id && oldAccounts.has(t.to_account_id)));
    if (old) removed.push(`transactions:${t.id}`);
    return !old;
  });
  const accounts = d.accounts.filter((a) => {
    if (oldAccounts.has(a.id)) removed.push(`accounts:${a.id}`);
    return !oldAccounts.has(a.id);
  });
  return removed.length ? { db: { ...d, transactions, accounts }, removed } : { db: d, removed };
}
