import { describe, expect, it } from 'vitest';
import { acc, makeDB, txn } from './helpers';
import { planEarlierDebt, splitItems, planMarkPaid, paidIdFor, divide, equalShare, knownFriends, parseFriends, planSettle, planSplitBill, splitSummary, SPLIT_ACCOUNT_ID, describeSplitTxn } from '../../src/lib/splitwise';
import { accountBalance, activeAccounts, personalTxns, spendableAccounts, totalsBetween } from '../../src/lib/ledger';
import { everydayExpenses } from '../../src/lib/coach';
import { safeUntil } from '../../src/lib/planner';
import type { Txn } from '../../src/lib/types';

const D = '2026-12-15';
const split = acc({ id: SPLIT_ACCOUNT_ID, name: 'Splitwise', type: 'cash', include_in_spendable: false, opening_cents: -75000 });
const everyday = acc({ id: 'a1', name: 'Everyday', opening_cents: 100000 });
let n = 0;
const rows = (drafts: Partial<Txn>[]) => drafts.map((d) => txn({ id: 't' + n++, date: D, amount_cents: 0, ...d }));

describe('Splitwise', () => {
  it('parses friend lists', () => {
    expect(parseFriends('Sam, Priya & alex and Sam')).toEqual(['Sam', 'Priya', 'alex']);
    expect(parseFriends('  ')).toEqual([]);
  });

  it('splits amounts without losing a cent', () => {
    expect(equalShare(10000, 3)).toBe(3333);
    expect(divide(6667, 2)).toEqual([3334, 3333]);
    expect(divide(0, 2)).toEqual([0, 0]);
  });

  it('I paid: my share is spending, the rest is owed to me by each friend', () => {
    const plan = planSplitBill({ whoPaid: 'me', total: 9000, myShare: 3000, friends: ['Sam', 'Priya'], what: 'Dinner', categoryId: 'c1', date: D, accountId: 'a1' });
    expect(plan).toHaveLength(3);
    expect(plan[0]).toMatchObject({ kind: 'expense', amount_cents: 3000, account_id: 'a1', payee: 'Dinner' });
    expect(plan.slice(1).map((p) => [p.kind, p.to_account_id, p.payee, p.amount_cents])).toEqual([
      ['transfer', SPLIT_ACCOUNT_ID, 'Sam', 3000],
      ['transfer', SPLIT_ACCOUNT_ID, 'Priya', 3000],
    ]);
  });

  it('a friend paid: only my share is recorded, as owed to them', () => {
    const plan = planSplitBill({ whoPaid: 'friend', total: 8000, myShare: 4000, friends: ['Sam'], what: 'Movies', categoryId: 'c1', date: D, accountId: 'a1' });
    expect(plan).toEqual([expect.objectContaining({ kind: 'expense', amount_cents: 4000, account_id: SPLIT_ACCOUNT_ID, payee: 'Sam', note: 'Movies' })]);
  });

  it('balances per friend, both ways, with the earlier balance kept', () => {
    const t = rows([
      ...planSplitBill({ whoPaid: 'me', total: 9000, myShare: 3000, friends: ['Sam', 'Priya'], what: 'Dinner', categoryId: 'c1', date: D, accountId: 'a1' }),
      ...planSplitBill({ whoPaid: 'friend', total: 8000, myShare: 4000, friends: ['sam'], what: 'Movies', categoryId: 'c1', date: D, accountId: 'a1' }),
      planSettle({ direction: 'they-paid-me', friend: 'Priya', amount: 3000, date: D, accountId: 'a1' }),
      planSettle({ direction: 'i-paid-them', friend: '', amount: 25000, date: D, accountId: 'a1' }),
    ]);
    const db = makeDB({ accounts: [everyday, split], transactions: t });
    const s = splitSummary(db);
    const by = Object.fromEntries(s.friends.map((f) => [f.name, f.cents]));
    expect(by).toEqual({ 'Earlier balance': -50000, Sam: -1000, Priya: 0 });
    expect(s.iOwe).toBe(51000);
    expect(s.owedToMe).toBe(0);
    expect(s.net).toBe(-51000);
    expect(accountBalance(db, split)).toBe(-51000); // the account balance is the same number
    expect(s.friends[s.friends.length - 1].name).toBe('Priya'); // settled friends go last
    expect(knownFriends(db)).toEqual(expect.arrayContaining(['Sam', 'Priya']));
    // Everyday: −3000 share −6000 lent +3000 repaid −25000 paid back
    expect(accountBalance(db, everyday)).toBe(100000 - 3000 - 6000 + 3000 - 25000);
  });

  it('is never a normal or spendable account, and spending counts only my share', () => {
    const t = rows([
      ...planSplitBill({ whoPaid: 'me', total: 9000, myShare: 3000, friends: ['Sam', 'Priya'], what: 'Dinner', categoryId: 'c1', date: D, accountId: 'a1' }),
      ...planSplitBill({ whoPaid: 'friend', total: 8000, myShare: 4000, friends: ['Sam'], what: 'Movies', categoryId: 'c1', date: D, accountId: 'a1' }),
    ]);
    const db = makeDB({ accounts: [everyday, split], transactions: t });
    expect(activeAccounts(db).map((a) => a.id)).toEqual(['a1']);
    expect(spendableAccounts(db).map((a) => a.id)).toEqual(['a1']);
    expect(everydayExpenses(db).reduce((s, x) => s + x.amount_cents, 0)).toBe(7000);
    // money lent has left the bank: safe-to-spend starts from the real Everyday balance
    expect(safeUntil(db, D, D).lines[0].cents).toBe(100000 - 9000);
  });

  it('reads plainly in lists', () => {
    const [share, lent] = rows(planSplitBill({ whoPaid: 'me', total: 2000, myShare: 1000, friends: ['Sam'], what: 'Lunch', categoryId: 'c1', date: D, accountId: 'a1' }));
    expect(describeSplitTxn(lent, 'Eating out').title).toBe('Sam owes you');
    expect(share.payee).toBe('Lunch');
    const [theirs] = rows(planSplitBill({ whoPaid: 'friend', total: 2000, myShare: 1000, friends: ['Sam'], what: 'Lunch', categoryId: 'c1', date: D, accountId: 'a1' }));
    expect(describeSplitTxn(theirs, 'Eating out')).toEqual({ title: 'Lunch', sub: 'Sam paid · your share · Eating out' });
    const [back] = rows([planSettle({ direction: 'they-paid-me', friend: 'Sam', amount: 1000, date: D, accountId: 'a1' })]);
    expect(describeSplitTxn(back, '').title).toBe('Sam paid you back');
    const [mine] = rows([planSettle({ direction: 'i-paid-them', friend: 'Sam', amount: 1000, date: D, accountId: 'a1' })]);
    expect(describeSplitTxn(mine, '').title).toBe('Paid Sam back');
  });

  it('is empty without the account', () => {
    expect(splitSummary(makeDB({ accounts: [everyday] })).friends).toEqual([]);
  });

  it('each split can be marked paid (both ways), undone, and settled friends show as settled', () => {
    const t = rows([
      ...planSplitBill({ whoPaid: 'me', total: 30000, myShare: 10000, friends: ['Sam', 'Priya'], what: 'Trip', categoryId: 'c1', date: D, accountId: 'a1' }),
      ...planSplitBill({ whoPaid: 'friend', total: 4000, myShare: 2000, friends: ['Alex'], what: 'Taxi', categoryId: 'c1', date: D, accountId: 'a1' }),
    ]);
    let db = makeDB({ accounts: [everyday, split], transactions: t });
    const items = splitItems(db);
    expect(items.map((i) => [i.what, i.friend, i.owesMe, i.cents, i.status])).toEqual(
      expect.arrayContaining([
        ['Trip', 'Sam', true, 10000, 'open'],
        ['Trip', 'Priya', true, 10000, 'open'],
        ['Taxi', 'Alex', false, 2000, 'open'],
      ]),
    );
    const sam = items.find((i) => i.friend === 'Sam')!;
    const alex = items.find((i) => i.friend === 'Alex')!;
    const p1 = txn({ ...planMarkPaid(sam, 'a1', D), date: D });
    const p2 = txn({ ...planMarkPaid(alex, 'a1', D), date: D });
    expect(p1.id).toBe(paidIdFor(sam.entry.id));
    db = { ...db, transactions: [...db.transactions, p1, p2] };
    const after = splitItems(db);
    expect(after.find((i) => i.friend === 'Sam')!.status).toBe('paid');
    expect(after.find((i) => i.friend === 'Alex')!.status).toBe('paid');
    expect(after.find((i) => i.friend === 'Priya')!.status).toBe('open');
    expect(after).toHaveLength(3); // payments are not splits
    const by = Object.fromEntries(splitSummary(db).friends.map((f) => [f.name, f.cents]));
    expect(by).toMatchObject({ Sam: 0, Alex: 0, Priya: 10000 });
    expect(describeSplitTxn(p2, '').title).toBe('Paid Alex back');
    expect(describeSplitTxn(p1, '').title).toBe('Sam paid you back');
    // undo: the payment is soft-deleted → open again
    db = { ...db, transactions: db.transactions.map((x) => (x.id === p1.id ? { ...x, deleted: true } : x)) };
    expect(splitItems(db).find((i) => i.friend === 'Sam')!.status).toBe('open');
  });

  it('earlier debts per friend: who owes whom changes, spending does not, and each can be marked paid', () => {
    const sw0 = { ...split, opening_cents: 0 };
    const t = rows([planEarlierDebt('Robin', 40000, D), planEarlierDebt('Casey', 15000, D)]);
    let db = makeDB({ accounts: [everyday, sw0], transactions: t });
    const by = Object.fromEntries(splitSummary(db).friends.map((f) => [f.name, f.cents]));
    expect(by).toEqual({ Robin: -40000, Casey: -15000 });
    expect(splitSummary(db).iOwe).toBe(55000);
    expect(personalTxns(db)).toHaveLength(0);
    expect(everydayExpenses(db)).toHaveLength(0);
    expect(describeSplitTxn(t[1], '')).toEqual({ title: 'Earlier balance', sub: 'You owed Casey from before' });
    const items = splitItems(db);
    expect(items.map((i) => [i.what, i.friend, i.owesMe, i.status])).toEqual(expect.arrayContaining([['Earlier balance', 'Casey', false, 'open'], ['Earlier balance', 'Robin', false, 'open']]));
    const casey = items.find((i) => i.friend === 'Casey')!;
    db = { ...db, transactions: [...db.transactions, txn({ ...planMarkPaid(casey, 'a1', D), date: D })] };
    expect(splitItems(db).find((i) => i.friend === 'Casey')!.status).toBe('paid');
    expect(accountBalance(db, everyday)).toBe(100000 - 15000); // paying back comes out of the bank
    expect(totalsBetween(personalTxns(db), D, D).expenses).toBe(0); // and isn't spending
  });
});
