// All figures here are made up for testing.
import { describe, expect, it } from 'vitest';
import { acc, makeDB, sched, txn } from './helpers';
import { fixedLoanStatus, extraRepaymentEffect, loanCaps } from '../../src/lib/loans';
import { generateDue } from '../../src/lib/schedule';
import { safeUntil, safeToSpend, forecast } from '../../src/lib/planner';
import { budgetSuggestions, commitments, habits, jointSummaries, savingsAdvice, weekPlan, emergencyFund, coachInsights } from '../../src/lib/coach';
import { totalsBetween, personalTxns } from '../../src/lib/ledger';
import { addDays } from '../../src/lib/dates';
import type { Category, Loan, Txn } from '../../src/lib/types';

const TODAY = '2026-12-10'; // a Thursday

const cat = (id: string, name: string, kind: 'expense' | 'income' = 'expense'): Category => ({ id, name, kind, color: '#000', icon: 'tag', sort: 0, archived: false, updated_at: '', deleted: false });

const pay = sched({ id: 'pay', anchor_date: '2026-12-01', kind: 'income', tag: 'salary', amount_cents: 0, amount_varies: true, auto_confirm: false, is_payday: true, category_id: 'salary', generate_from: '2026-12-01' });
const rent = sched({ id: 'rent', anchor_date: '2026-12-03', interval: 2, amount_cents: 30000, tag: 'rent', category_id: 'rentc' });
const joint = sched({ id: 'joint', anchor_date: '2026-12-03', kind: 'transfer', to_account_id: 'j1', amount_cents: 4000, tag: 'savings', category_id: null, set_aside: false });
const loanSched = sched({ id: 'loanpay', anchor_date: '2026-12-20', freq: 'monthly', amount_cents: 60000, tag: 'loan', category_id: 'loanc', generate_from: '2026-12-20' });
const loan: Loan = { id: 'L', name: 'Family loan', mode: 'fixed', total_cents: 500000, prior_paid_cents: 50000, prior_paid_date: '2026-11-20', balance_cents: 0, balance_date: '2026-11-20', annual_rate: 0, repayment_cents: 60000, repayment_freq: 'monthly', schedule_id: 'loanpay', archived: false, updated_at: '', deleted: false };

function baseDB() {
  return makeDB({
    accounts: [acc({ id: 'a1', opening_cents: 200000 }), acc({ id: 'j1', name: 'Joint', type: 'savings', include_in_spendable: false, joint: true })],
    categories: [cat('salary', 'Salary', 'income'), cat('rentc', 'Rent'), cat('loanc', 'Loan Repayment'), cat('din', 'Dining Out'), cat('gro', 'Groceries'), cat('partner', 'Partner Contribution', 'income')],
    schedules: [pay, rent, joint, loanSched],
    loans: [loan],
  });
}

describe('fixed loan tracker', () => {
  it('tracks repaid, outstanding, remaining payments, final payment and completion', () => {
    const s = fixedLoanStatus(baseDB(), loan, TODAY);
    expect(s.repaid).toBe(50000);
    expect(s.outstanding).toBe(450000);
    expect(s.pct).toBeCloseTo(10);
    expect(s.nextDate).toBe('2026-12-20');
    expect(s.paymentsLeft).toBe(8); // 7 × 600 + 300
    expect(s.finalAmount).toBe(30000);
    expect(s.completion).toBe('2027-07-20');
    expect(s.history[0].type).toBe('before');
  });

  it('an extra repayment shortens the loan', () => {
    const e = extraRepaymentEffect(baseDB(), loan, TODAY, 60000);
    expect(e.after.outstanding).toBe(390000);
    expect(e.after.paymentsLeft).toBe(7);
    expect(e.after.finalAmount).toBe(30000);
    expect(e.paymentsSaved).toBe(1);
  });

  it('automation stops at the exact remainder and never overpays', () => {
    const db = baseDB();
    const out = generateDue([loanSched], new Set(), '2027-12-31', 'x', loanCaps(db)).filter((t) => t.schedule_id === 'loanpay');
    expect(out.length).toBe(8);
    expect(out[7].amount_cents).toBe(30000);
    expect(out.reduce((s, t) => s + t.amount_cents, 0)).toBe(450000);
    // once those exist, nothing more is created
    const db2 = { ...db, transactions: out };
    expect(generateDue([loanSched], new Set(out.map((t) => t.id)), '2028-06-30', 'x', loanCaps(db2))).toEqual([]);
    expect(fixedLoanStatus(db2, loan, '2028-01-01').done).toBe(true);
  });

  it('the repayment made before tracking is not taken from any balance', () => {
    const db = baseDB();
    expect(safeUntil(db, TODAY, TODAY).balance).toBe(200000);
  });
});

describe('safe to spend', () => {
  it('separates payments, savings transfers and set-aside, and never counts future pay', () => {
    const db = baseDB();
    const u = safeUntil(db, TODAY, '2026-12-31');
    const line = (k: string) => u.lines.find((l) => l.key === k)?.cents ?? 0;
    expect(line('balance')).toBe(200000);
    expect(line('bills')).toBe(-(30000 * 2 + 60000)); // rent 17 & 31 Dec + loan 20 Dec
    expect(line('savings')).toBe(-4000 * 3); // joint 17, 24, 31 Dec
    expect(u.safe).toBe(200000 - (30000 * 2 + 60000) - 4000 * 3);
  });

  it('week view covers only payments before next payday', () => {
    const db = baseDB();
    const s = safeToSpend(db, TODAY);
    expect(s.nextPayday).toBe('2026-12-15');
    expect(s.daysToPayday).toBe(5);
    // nothing due 11–14 Dec, but a share of the loan (due 20 Dec) is set aside
    expect(s.lines.find((l) => l.key === 'reserve')).toBeTruthy();
  });

  it('pay that varies is projected only when an estimate is given', () => {
    const db = baseDB();
    const noPay = forecast(db, TODAY, 14, false).points.at(-1)!.balance;
    const withPay = forecast(db, TODAY, 14, false, 80000).points.at(-1)!.balance;
    expect(withPay - noPay).toBe(80000 * 2); // paydays 15 & 22 Dec
  });
});

describe('weekly money plan', () => {
  it('waits for pay, then splits it: commitments → savings → spending money', () => {
    let db = baseDB();
    db = { ...db, transactions: [txn({ id: 'pay_2026-12-08', date: '2026-12-08', kind: 'income', amount_cents: 0, status: 'pending', source: 'schedule', schedule_id: 'pay', category_id: 'salary' })] };
    let p = weekPlan(db, TODAY);
    expect(p.state).toBe('awaiting-pay');
    expect(p.awaitingPay?.id).toBe('pay_2026-12-08');
    // pay entered
    db = { ...db, transactions: [{ ...db.transactions[0], amount_cents: 100000, status: 'confirmed' }, txn({ id: 'e1', date: '2026-12-09', amount_cents: 2500, category_id: 'din' })] };
    p = weekPlan(db, TODAY);
    expect(p.payReceived).toBe(100000);
    expect(p.commitmentsTotal).toBe(commitments(db, TODAY).reduce((s, c) => s + c.perWeek, 0));
    expect(p.flexible).toBe(100000 - p.commitmentsTotal - p.savingsPlanned);
    expect(p.spent).toBe(2500);
    expect(p.left).toBe(p.flexible - 2500);
  });

  it('low pay: savings shrink first, then a shortfall is reported', () => {
    let db = baseDB();
    db = { ...db, settings: [{ ...db.settings[0], savings_target_cents: 10000 }] };
    db = { ...db, transactions: [txn({ id: 'p', date: '2026-12-08', kind: 'income', amount_cents: 20000, category_id: 'salary' })] };
    const p = weekPlan(db, TODAY);
    expect(p.shortfall).toBe(p.commitmentsTotal - 20000);
    expect(p.savingsPlanned).toBe(0);
    expect(p.state).toBe('short');
    expect(coachInsights(db, TODAY).some((i) => i.id === 'short')).toBe(true);
  });

  it('weekly costs: fortnightly rent counts half, savings transfers are savings not bills', () => {
    const c = commitments(baseDB(), TODAY);
    expect(c.find((x) => x.schedule.id === 'rent')!.perWeek).toBe(15000);
    expect(c.find((x) => x.schedule.id === 'joint')!.type).toBe('savings');
    expect(c.find((x) => x.schedule.id === 'loanpay')!.type).toBe('loan');
  });
});

describe('learning from spending', () => {
  function withHistory() {
    const db = baseDB();
    const tx: Txn[] = [];
    // 4 full pay weeks (Tue–Mon) before this one: dining 40, 45, 50, 200 (one big week); groceries 100 each
    const weeks = ['2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01'];
    const dining = [4000, 4500, 5000, 20000];
    weeks.forEach((w, i) => {
      tx.push(txn({ id: 'd' + i, date: addDays(w, 1), amount_cents: dining[i], category_id: 'din' }));
      tx.push(txn({ id: 'g' + i, date: addDays(w, 2), amount_cents: 10000, category_id: 'gro' }));
      tx.push(txn({ id: 'p' + i, date: w, kind: 'income', amount_cents: 90000, category_id: 'salary' }));
    });
    return { ...db, transactions: tx };
  }

  it('needs 3 weeks before suggesting', () => {
    expect(habits(baseDB(), TODAY).ready).toBe(false);
    expect(budgetSuggestions(baseDB(), TODAY)).toEqual([]);
  });

  it('suggests a normal week for discretionary spending and the average for essentials', () => {
    const db = withHistory();
    const h = habits(db, TODAY);
    expect(h.weeksOfData).toBe(4);
    const s = budgetSuggestions(db, TODAY);
    const din = s.find((x) => x.category_id === 'din')!;
    expect(din.amount).toBe(5000); // median 47.50 → rounded up to $50, not the $83 average
    expect(din.saving).toBeGreaterThan(0);
    expect(s.find((x) => x.category_id === 'gro')!.amount).toBe(10000);
  });

  it('savings suggestion = usual surplus minus room for an expensive week', () => {
    const a = savingsAdvice(withHistory(), TODAY);
    expect(a.ready).toBe(true);
    expect(a.typicalPay).toBe(90000);
    expect(a.suggested).toBe(Math.max(0, Math.floor((a.surplus - a.cushion) / 500) * 500));
    expect(a.suggested).toBeGreaterThan(0);
  });

  it('emergency fund is sized from essential costs', () => {
    const e = emergencyFund(withHistory(), TODAY);
    expect(e.monthlyEssentials).toBeGreaterThan(0);
    expect(e.target).toBe(e.monthlyEssentials * 3);
  });
});

describe('joint savings', () => {
  it('counts my contributions and partner contributions separately, outside my income', () => {
    let db = baseDB();
    db = {
      ...db,
      transactions: [
        txn({ id: 'joint_2026-12-03', date: '2026-12-03', kind: 'transfer', to_account_id: 'j1', amount_cents: 4000, category_id: null, schedule_id: 'joint', source: 'schedule' }),
        txn({ id: 'x', date: '2026-12-05', kind: 'income', account_id: 'j1', amount_cents: 6000, category_id: 'partner' }),
      ],
    };
    const j = jointSummaries(db, TODAY)[0];
    expect(j.mine).toBe(4000);
    expect(j.partner).toBe(6000);
    expect(j.balance).toBe(10000);
    // neither the transfer nor the partner's money counts as my income/spending
    const t = totalsBetween(personalTxns(db), '2026-12-01', '2026-12-31');
    expect(t.income).toBe(0);
    expect(t.expenses).toBe(0);
    // and the transfer is a savings line, not an expense, in safe-to-spend
    expect(safeUntil(db, TODAY, '2026-12-17').lines.find((l) => l.key === 'savings')!.cents).toBe(-4000);
  });
});

describe('deleting mistakes', () => {
  it('lists deleted and skipped entries newest first and restores them correctly', async () => {
    const { removedTxns, restoredTxn, live } = await import('../../src/lib/ledger');
    const base = { kind: 'expense', status: 'confirmed', deleted: false, amount_cents: 1234 } as any;
    const a = { ...base, id: 'a', deleted: true, updated_at: '2026-12-09T01:00:00Z' };
    const b = { ...base, id: 'b', status: 'skipped', schedule_id: 's', updated_at: '2026-12-10T01:00:00Z' };
    const pay = { ...base, id: 'p', kind: 'income', amount_cents: 0, status: 'skipped', schedule_id: 'pay', updated_at: '2026-12-08T01:00:00Z' };
    const old = { ...base, id: 'o', deleted: true, updated_at: '2026-01-01T00:00:00Z' };
    const kept = { ...base, id: 'k', updated_at: '2026-12-10T02:00:00Z' };
    const list = removedTxns([a, b, pay, old, kept], '2026-09-01T00:00:00Z');
    expect(list.map((t: any) => t.id)).toEqual(['b', 'a', 'p']);
    expect(live([a, b, kept]).map((t: any) => t.id)).toEqual(['k']);
    expect(restoredTxn(a).deleted).toBe(false);
    expect(restoredTxn(b).status).toBe('confirmed');
    expect(restoredTxn(pay).status).toBe('pending');
  });
});
