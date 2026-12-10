/**
 * Fixed-total loan tracker (e.g. money borrowed from family): a set amount to repay,
 * regular repayments from a schedule, optional extra repayments. No interest maths.
 *
 * Repaid = "repaid before tracking" + every live expense linked to the loan
 * (scheduled repayments via the loan's schedule, extra ones via transactions.loan_id).
 * The repayment schedule is capped by the outstanding amount (see generateDue), so it
 * stops by itself and the last payment is the exact remainder — here and in the database job.
 */
import { addDays, diffDays, type ISODate } from './dates';
import { live } from './ledger';
import { projectSchedules } from './schedule';
import type { DB, Loan, Schedule, Txn } from './types';

export function isLoanPayment(t: Txn, loan: Loan): boolean {
  return t.kind === 'expense' && (t.loan_id === loan.id || (!!loan.schedule_id && t.schedule_id === loan.schedule_id));
}

export function loanPayments(db: DB, loan: Loan): Txn[] {
  return live(db.transactions)
    .filter((t) => isLoanPayment(t, loan))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

export function fixedLoans(db: DB): Loan[] {
  return db.loans.filter((l) => !l.deleted && l.mode === 'fixed');
}

/** schedule id → cents still owed, for every fixed loan with a repayment schedule. */
export function loanCaps(db: DB): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of fixedLoans(db)) {
    if (!l.schedule_id || m.has(l.schedule_id)) continue;
    const paid = loanPayments(db, l).reduce((s, t) => s + t.amount_cents, 0);
    m.set(l.schedule_id, l.total_cents - l.prior_paid_cents - paid);
  }
  return m;
}

export interface LoanHistoryItem {
  date: ISODate | null;
  cents: number;
  type: 'before' | 'scheduled' | 'extra';
  status: Txn['status'] | 'confirmed';
  txn?: Txn;
  balanceAfter: number;
}

export interface FixedLoanStatus {
  total: number;
  repaid: number;
  outstanding: number;
  pct: number;
  regular: number; // the usual repayment
  schedule: Schedule | null;
  nextDate: ISODate | null;
  nextAmount: number;
  paymentsLeft: number;
  finalAmount: number;
  completion: ISODate | null; // date of the last expected payment (or of the last payment, once repaid)
  monthsLeft: number;
  history: LoanHistoryItem[]; // oldest first
  extraTotal: number;
  done: boolean;
}

export function fixedLoanStatus(db: DB, loan: Loan, today: ISODate): FixedLoanStatus {
  const payments = loanPayments(db, loan);
  const schedule = (loan.schedule_id && db.schedules.find((s) => s.id === loan.schedule_id && !s.deleted)) || null;
  const total = loan.total_cents;
  let running = total;
  const history: LoanHistoryItem[] = [];
  if (loan.prior_paid_cents > 0) {
    running -= loan.prior_paid_cents;
    history.push({ date: loan.prior_paid_date, cents: loan.prior_paid_cents, type: 'before', status: 'confirmed', balanceAfter: running });
  }
  let extraTotal = 0;
  for (const t of payments) {
    running -= t.amount_cents;
    const extra = t.schedule_id !== loan.schedule_id || !loan.schedule_id;
    if (extra) extraTotal += t.amount_cents;
    history.push({ date: t.date, cents: t.amount_cents, type: extra ? 'extra' : 'scheduled', status: t.status, txn: t, balanceAfter: running });
  }
  const repaid = total - running;
  const outstanding = Math.max(0, running);
  const regular = schedule?.amount_cents ?? loan.repayment_cents;
  let upcoming: { date: ISODate; amount: number }[] = [];
  if (schedule && outstanding > 0) {
    const ids = new Set(db.transactions.map((t) => t.id));
    // (yesterday, …]: an occurrence due today that hasn't been created yet still counts as upcoming
    upcoming = projectSchedules([schedule], ids, addDays(today, -1), addDays(today, 365 * 30), new Map([[schedule.id, outstanding]])).map((p) => ({ date: p.date, amount: p.amount_cents }));
  }
  const last = upcoming[upcoming.length - 1];
  const lastPaid = payments[payments.length - 1];
  const completion = outstanding <= 0 ? (lastPaid?.date ?? loan.prior_paid_date) : (last?.date ?? null);
  return {
    total,
    repaid,
    outstanding,
    pct: total > 0 ? Math.min(100, (repaid / total) * 100) : 0,
    regular,
    schedule,
    nextDate: upcoming[0]?.date ?? null,
    nextAmount: upcoming[0]?.amount ?? 0,
    paymentsLeft: upcoming.length,
    finalAmount: last?.amount ?? 0,
    completion,
    monthsLeft: completion && outstanding > 0 ? Math.max(0, Math.round(diffDays(completion, today) / 30.44)) : 0,
    history,
    extraTotal,
    done: outstanding <= 0 && total > 0,
  };
}

/** How much sooner the loan would finish with an extra one-off repayment. */
export function extraRepaymentEffect(db: DB, loan: Loan, today: ISODate, extraCents: number) {
  const before = fixedLoanStatus(db, loan, today);
  const fake: Txn = {
    id: '__extra_preview',
    date: today,
    kind: 'expense',
    amount_cents: extraCents,
    account_id: '',
    to_account_id: null,
    category_id: null,
    payee: '',
    note: '',
    status: 'confirmed',
    source: 'manual',
    schedule_id: null,
    import_ref: null,
    loan_id: loan.id,
    updated_at: '',
    deleted: false,
  };
  const after = fixedLoanStatus({ ...db, transactions: [...db.transactions, fake] }, loan, today);
  return { before, after, paymentsSaved: before.paymentsLeft - after.paymentsLeft };
}
