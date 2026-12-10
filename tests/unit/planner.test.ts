import { describe, expect, it } from 'vitest';
import { forecast, goalPlan, projectLoan, safeToSpend, budgetStatuses } from '../../src/lib/planner';
import { periodContaining, shiftPeriod } from '../../src/lib/periods';
import { accountBalance, totalsBetween } from '../../src/lib/ledger';
import { acc, makeDB, sched, txn } from './helpers';

// Pay $1,500 every Tuesday; rent $900 every second Thursday (from Thu 3 Dec 2026)
const pay = sched({ id: 'pay', kind: 'income', amount_cents: 150000, anchor_date: '2026-12-01', is_payday: true, generate_from: '2026-12-01' });
const rent = sched({ id: 'rent', tag: 'rent', amount_cents: 90000, anchor_date: '2026-12-03', interval: 2, generate_from: '2026-12-01' });

describe('safe to spend', () => {
  it('subtracts bills due before payday', () => {
    // Wed 2 Dec: rent due Thu 3 Dec (before next payday Tue 8 Dec)
    const db = makeDB({ accounts: [acc({ id: 'a1', opening_cents: 200000 })], schedules: [pay, rent] });
    const s = safeToSpend(db, '2026-12-02');
    expect(s.nextPayday).toBe('2026-12-08');
    expect(s.balance).toBe(200000);
    expect(s.safe).toBe(200000 - 90000);
    expect(s.daysToPayday).toBe(6);
    expect(s.perDay).toBe(Math.floor(110000 / 6));
  });
  it('sets aside half the fortnightly rent after the first payday of the cycle', () => {
    // Tue 8 Dec (payday): next rent Thu 17 Dec is after next payday (15 Dec) → reserve 1 of 2 paydays
    const db = makeDB({ accounts: [acc({ id: 'a1', opening_cents: 100000 })], schedules: [pay, rent] });
    const s = safeToSpend(db, '2026-12-08');
    const line = s.lines.find((l) => l.label.startsWith('Set aside'));
    expect(line?.cents).toBe(-45000);
    expect(s.safe).toBe(100000 - 45000);
  });
  it('ignores savings accounts and applies the buffer', () => {
    const db = makeDB({
      accounts: [acc({ id: 'a1', opening_cents: 50000 }), acc({ id: 's1', opening_cents: 999999, include_in_spendable: false })],
      schedules: [],
    });
    db.settings[0].buffer_cents = 10000;
    expect(safeToSpend(db, '2026-12-02').safe).toBe(40000);
  });
});

describe('balances & totals', () => {
  it('ignores skipped and deleted transactions; handles transfers', () => {
    const db = makeDB({
      accounts: [acc({ id: 'a1', opening_cents: 1000 }), acc({ id: 'a2' })],
      transactions: [
        txn({ id: '1', date: '2026-12-01', amount_cents: 300 }),
        txn({ id: '2', date: '2026-12-01', amount_cents: 300, status: 'skipped' }),
        txn({ id: '3', date: '2026-12-01', amount_cents: 300, deleted: true }),
        txn({ id: '4', date: '2026-12-02', amount_cents: 200, kind: 'transfer', to_account_id: 'a2', category_id: null }),
        txn({ id: '5', date: '2026-12-02', amount_cents: 5000, kind: 'income' }),
      ],
    });
    expect(accountBalance(db, db.accounts[0])).toBe(1000 - 300 - 200 + 5000);
    expect(accountBalance(db, db.accounts[1])).toBe(200);
    const t = totalsBetween(db.transactions, '2026-12-01', '2026-12-31');
    expect(t).toMatchObject({ income: 5000, expenses: 300, net: 4700 });
  });
});

describe('periods', () => {
  const prefs = { weekStart: 2, fortnightAnchor: '2026-12-03' };
  it('pay week, fortnight, month, financial year', () => {
    expect(periodContaining('week', '2026-12-10', prefs)).toMatchObject({ start: '2026-12-08', end: '2026-12-14' });
    expect(periodContaining('fortnight', '2026-12-10', prefs)).toMatchObject({ start: '2026-12-03', end: '2026-12-16' });
    expect(periodContaining('fortnight', '2026-12-01', prefs)).toMatchObject({ start: '2026-11-19', end: '2026-12-02' });
    expect(periodContaining('month', '2026-02-10', prefs)).toMatchObject({ start: '2026-02-01', end: '2026-02-28' });
    expect(periodContaining('fy', '2026-12-10', prefs)).toMatchObject({ start: '2026-07-01', end: '2027-06-30' });
    expect(periodContaining('fy', '2026-03-10', prefs)).toMatchObject({ start: '2025-07-01', end: '2026-06-30' });
  });
  it('navigates', () => {
    const m = periodContaining('month', '2026-03-31', prefs);
    expect(shiftPeriod(m, -1, prefs)).toMatchObject({ start: '2026-02-01', end: '2026-02-28' });
    const f = periodContaining('fortnight', '2026-12-10', prefs);
    expect(shiftPeriod(f, 1, prefs)).toMatchObject({ start: '2026-12-17', end: '2026-12-30' });
  });
});

describe('forecast', () => {
  it('projects salary and rent', () => {
    const db = makeDB({ accounts: [acc({ id: 'a1', opening_cents: 0 })], schedules: [pay, rent] });
    const f = forecast(db, '2026-12-01', 14, false);
    // after Tue 1 Dec (today, not yet generated in this pure test): +1500 on 8th, rent -900 on 3rd and 17th(out of range)
    expect(f.points.find((p) => p.date === '2026-12-03')!.balance).toBe(-90000);
    expect(f.points.find((p) => p.date === '2026-12-08')!.balance).toBe(60000);
    expect(f.low.balance).toBe(-90000);
  });
});

describe('budgets, goals, loans', () => {
  it('budget status', () => {
    const db = makeDB({
      accounts: [acc({ id: 'a1' })],
      schedules: [pay],
      budgets: [{ id: 'b', category_id: 'c1', period: 'week', amount_cents: 10000, updated_at: '', deleted: false }],
      transactions: [txn({ id: 't', date: '2026-12-09', amount_cents: 8500 })],
    });
    const [b] = budgetStatuses(db, '2026-12-10');
    expect(b.state).toBe('warn');
    expect(b.daysLeft).toBe(5);
  });
  it('goal per payday', () => {
    const db = makeDB({ schedules: [pay] });
    const g = goalPlan(db, { id: 'g', kind: 'personal', name: 'Trip', target_cents: 100000, saved_cents: 20000, target_date: '2027-01-12', account_id: null, color: '', icon: '', archived: false, updated_at: '', deleted: false }, '2026-12-10');
    expect(g.paysLeft).toBe(5); // 15, 22, 29 Dec, 5, 12 Jan
    expect(g.perPay).toBe(16000);
  });
  it('loan payoff', () => {
    const p = projectLoan({ id: 'l', name: 'Car', mode: 'interest', total_cents: 0, prior_paid_cents: 0, prior_paid_date: null, balance_cents: 1000000, balance_date: '2026-12-01', annual_rate: 0, repayment_cents: 100000, repayment_freq: 'monthly', schedule_id: null, archived: false, updated_at: '', deleted: false }, '2026-12-01');
    expect(p.payments).toBe(10);
    expect(p.totalInterest).toBe(0);
    const q = projectLoan({ id: 'l', name: 'Car', mode: 'interest', total_cents: 0, prior_paid_cents: 0, prior_paid_date: null, balance_cents: 1000000, balance_date: '2026-12-01', annual_rate: 12, repayment_cents: 5000, repayment_freq: 'monthly', schedule_id: null, archived: false, updated_at: '', deleted: false }, '2026-12-01');
    expect(q.neverPaysOff).toBe(true);
  });
});

import { compareCategories } from '../../src/lib/insights';
describe('comparisons for a period in progress', () => {
  it('compares the first N days with the first N days of earlier periods', () => {
    const prefs = { weekStart: 2, fortnightAnchor: '2026-12-03' };
    const tx = [
      txn({ id: 'a', date: '2026-11-05', amount_cents: 1000 }),
      txn({ id: 'b', date: '2026-11-25', amount_cents: 9000 }), // late in November: excluded from "so far" comparison
      txn({ id: 'c', date: '2026-12-04', amount_cents: 1000 }),
    ];
    const per = periodContaining('month', '2026-12-10', prefs);
    const [row] = compareCategories(tx, per, prefs, 1, '2026-12-10');
    expect(row.previous).toBe(1000);
    expect(row.change).toBe(0);
  });
});
