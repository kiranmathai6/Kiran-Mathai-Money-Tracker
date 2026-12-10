import { describe, expect, it } from 'vitest';
import { purgeOldRecords } from '../../src/lib/purge';
import { emptyDB, type Account, type Txn } from '../../src/lib/types';

const acc = (id: string, deleted: boolean) => ({ id, name: id, deleted }) as unknown as Account;
const tx = (id: string, p: Partial<Txn>) => ({ id, account_id: 'everyday', source: 'manual', deleted: false, to_account_id: null, ...p }) as unknown as Txn;

describe('purgeOldRecords', () => {
  const d = emptyDB();
  d.accounts = [acc('everyday', false), acc('legacy-acc-old-bank', true), acc('dup', true)];
  d.transactions = [
    tx('sept', { source: 'legacy', deleted: true, account_id: 'legacy-acc-old-bank' }),
    tx('old-acc-dup', { source: 'schedule', deleted: true, account_id: 'legacy-acc-old-bank' }),
    tx('current', {}),
    tx('current-legacy-looking', { source: 'legacy', deleted: false }), // live: never touched
    tx('my-own-deleted', { deleted: true }), // the owner's own deletion: stays restorable
  ];
  const { db, removed } = purgeOldRecords(d);
  it('erases only hidden old-app records and the old bank account', () => {
    expect(removed.sort()).toEqual(['accounts:legacy-acc-old-bank', 'transactions:old-acc-dup', 'transactions:sept']);
    expect(db.transactions.map((t) => t.id)).toEqual(['current', 'current-legacy-looking', 'my-own-deleted']);
    expect(db.accounts.map((a) => a.id)).toEqual(['everyday', 'dup']);
  });
  it('does nothing when there is nothing old', () => {
    const again = purgeOldRecords(db);
    expect(again.removed).toEqual([]);
    expect(again.db).toBe(db);
  });
});
