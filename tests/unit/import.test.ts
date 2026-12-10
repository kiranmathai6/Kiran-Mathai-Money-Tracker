import { describe, expect, it } from 'vitest';
import { parseBankDate, parseStatement, planImport } from '../../src/lib/csv';
import { suggestCategory } from '../../src/lib/categorise';
import { acc, makeDB, sched, txn, NOW } from './helpers';
import type { Category } from '../../src/lib/types';

const cat = (id: string, name: string, kind: 'expense' | 'income' = 'expense'): Category => ({ id, name, kind, color: '', icon: '', sort: 0, archived: false, updated_at: NOW, deleted: false });

describe('bank CSV', () => {
  it('parses CommBank headerless export', () => {
    const csv = '09/12/2026,"-45.20","WOOLWORTHS 1234 ADELAIDE AU","+1,000.00"\n08/12/2026,"+1500.00","Salary ACME PTY","+1045.20"\n';
    const r = parseStatement(csv);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ date: '2026-12-09', amount_cents: -4520 });
    expect(r.rows[1]).toMatchObject({ date: '2026-12-08', amount_cents: 150000 });
  });
  it('parses headed exports with debit/credit columns', () => {
    const csv = 'Date,Description,Debit,Credit,Balance\n10 Dec 2026,Coffee,4.50,,100\n11/12/26,Refund,,20.00,120\n';
    const r = parseStatement(csv);
    expect(r.rows.map((x) => [x.date, x.amount_cents])).toEqual([
      ['2026-12-10', -450],
      ['2026-12-11', 2000],
    ]);
  });
  it('dates', () => {
    expect(parseBankDate('1/2/2026')).toBe('2026-02-01');
    expect(parseBankDate('31/02/2026')).toBe(null);
  });
  it('identical lines in one file get distinct fingerprints', () => {
    const r = parseStatement('09/12/2026,-5.00,Coffee\n09/12/2026,-5.00,Coffee\n');
    expect(new Set(r.rows.map((x) => x.ref)).size).toBe(2);
  });
});

describe('import matching', () => {
  const cats = [cat('g', 'Groceries'), cat('s', 'Salary', 'income')];
  const pay = sched({ id: 'pay', kind: 'income', amount_cents: 150000, amount_varies: true, anchor_date: '2026-12-01', category_id: 's' });
  it('confirms scheduled items, skips duplicates, matches manual entries, categorises new', () => {
    const db = makeDB({
      accounts: [acc({ id: 'a1' })],
      categories: cats,
      schedules: [pay],
      transactions: [
        txn({ id: 'pay_2026-12-08', date: '2026-12-08', amount_cents: 150000, kind: 'income', schedule_id: 'pay', status: 'pending', source: 'schedule' }),
        txn({ id: 'm1', date: '2026-12-07', amount_cents: 1234 }),
        txn({ id: 'old', date: '2026-12-01', amount_cents: 999, import_ref: 'X' }),
      ],
    });
    const rows = [
      { date: '2026-12-08', amount_cents: 152300, description: 'SALARY', ref: 'A' },
      { date: '2026-12-08', amount_cents: -1234, description: 'Shop', ref: 'B' },
      { date: '2026-12-01', amount_cents: -999, description: 'x', ref: 'X' },
      { date: '2026-12-09', amount_cents: -4520, description: 'WOOLWORTHS 1234', ref: 'C' },
    ];
    const plan = planImport(db, rows, '2026-12-10');
    expect(plan.map((p) => p.type)).toEqual(['confirm', 'match', 'duplicate', 'new']);
    expect((plan[3] as any).category_id).toBe('g');
  });
  it('learned rules beat the built-in dictionary', () => {
    expect(suggestCategory('WOOLWORTHS METRO', 'expense', [{ id: 'r', pattern: 'woolworths metro', category_id: 'x', updated_at: '', deleted: false }], [...cats, cat('x', 'Lunch')])).toBe('x');
  });
});
