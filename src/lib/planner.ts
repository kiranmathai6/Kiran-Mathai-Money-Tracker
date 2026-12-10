/**
 * The "brain": safe-to-spend, payday countdown, forecast, budgets, goals, loans.
 * Pure functions of (db, today) so they are easy to test.
 */
import { addDays, diffDays, type ISODate } from './dates';
import { accountBalance, effectOn, live, spendableAccounts } from './ledger';
import { nextOccurrence, occurrences, perYear, previousOccurrence, projectSchedules, type Projected } from './schedule';
import type { Budget, DB, Goal, Loan, Schedule, Txn } from './types';
import { periodContaining, type PeriodPrefs } from './periods';

export function settingsOf(db: DB) {
  return db.settings[0];
}

export function paydaySchedule(db: DB): Schedule | undefined {
  return db.schedules.find((s) => !s.deleted && s.is_payday && s.kind === 'income');
}

export function existingIds(db: DB): Set<string> {
  return new Set(db.transactions.map((t) => t.id));
}

export function periodPrefs(db: DB): PeriodPrefs {
  const st = settingsOf(db);
  const pay = paydaySchedule(db);
  const rent = db.schedules.find((s) => !s.deleted && s.tag === 'rent');
  const fortnightAnchor = st?.fortnight_anchor ?? rent?.anchor_date ?? pay?.anchor_date ?? '2025-01-07';
  return { weekStart: st?.week_start ?? 2, fortnightAnchor };
}

export interface SafeToSpendLine {
  label: string;
  cents: number; // negative = takes away from safe-to-spend
  detail?: string;
}

export interface SafeToSpend {
  safe: number;
  perDay: number;
  balance: number;
  nextPayday: ISODate | null;
  lastPayday: ISODate | null;
  daysToPayday: number;
  lines: SafeToSpendLine[];
  upcoming: Projected[]; // bills before next payday
  spentSincePayday: number;
}

/** Net effect of a projected occurrence on the spendable pool. */
function projectedEffect(p: Projected, spendIds: Set<string>): number {
  const s = p.schedule;
  const fromIn = spendIds.has(s.account_id);
  const toIn = s.to_account_id ? spendIds.has(s.to_account_id) : false;
  if (p.kind === 'income') return fromIn ? p.amount_cents : 0;
  if (p.kind === 'expense') return fromIn ? -p.amount_cents : 0;
  return (toIn ? p.amount_cents : 0) - (fromIn ? p.amount_cents : 0);
}

function txnEffectOnPool(t: Txn, spendIds: Set<string>): number {
  let e = 0;
  for (const id of spendIds) e += effectOn(t, id);
  return e;
}

export function safeToSpend(db: DB, today: ISODate): SafeToSpend {
  const st = settingsOf(db);
  const spend = spendableAccounts(db);
  const spendIds = new Set(spend.map((a) => a.id));
  const balance = spend.reduce((s, a) => s + accountBalance(db, a, today), 0);
  const pay = paydaySchedule(db);
  const nextPayday = pay ? nextOccurrence(pay, today) : null;
  const lastPayday = pay ? previousOccurrence(pay, today) : null;
  const horizonEnd = nextPayday ? addDays(nextPayday, -1) : addDays(today, 6);
  const daysToPayday = nextPayday ? diffDays(nextPayday, today) : 7;
  const ids = existingIds(db);

  const lines: SafeToSpendLine[] = [{ label: 'Spendable balance', cents: balance, detail: spend.map((a) => a.name).join(', ') }];

  // 1. bills (and transfers out to savings) due before next payday
  const upcoming = projectSchedules(db.schedules, ids, today, horizonEnd).filter((p) => projectedEffect(p, spendIds) < 0);
  const futureManual = live(db.transactions).filter((t) => t.date > today && t.date <= horizonEnd && txnEffectOnPool(t, spendIds) < 0);
  const commitments = upcoming.reduce((s, p) => s + projectedEffect(p, spendIds), 0) + futureManual.reduce((s, t) => s + txnEffectOnPool(t, spendIds), 0);
  if (commitments) lines.push({ label: 'Bills before payday', cents: commitments, detail: `${upcoming.length + futureManual.length} due` });

  // 2. set-aside: a fair share of bigger bills that fall after next payday
  let reserve = 0;
  const reserveDetail: string[] = [];
  if (pay && nextPayday) {
    for (const s of db.schedules) {
      if (s.deleted || !s.set_aside || s.is_payday) continue;
      if (s.kind === 'income') continue;
      if (!spendIds.has(s.account_id)) continue;
      if (s.kind === 'transfer' && s.to_account_id && spendIds.has(s.to_account_id)) continue;
      const N = nextOccurrence(s, today);
      if (!N || N <= horizonEnd) continue; // already counted as a bill before payday
      const cycle = Math.round(365.25 / perYear(s));
      const P = previousOccurrence(s, today) ?? addDays(N, -cycle);
      const paysInCycle = occurrences(pay, addDays(P, 1), addDays(N, -1)).length;
      if (!paysInCycle) continue;
      const paysPassed = occurrences(pay, addDays(P, 1), today).length;
      if (!paysPassed) continue;
      const share = Math.round((s.amount_cents * paysPassed) / paysInCycle);
      if (share > 0) {
        reserve += share;
        reserveDetail.push(s.name);
      }
    }
  }
  if (reserve) lines.push({ label: 'Set aside for upcoming bills', cents: -reserve, detail: reserveDetail.slice(0, 3).join(', ') + (reserveDetail.length > 3 ? '…' : '') });

  const buffer = st?.buffer_cents ?? 0;
  if (buffer) lines.push({ label: 'Safety buffer', cents: -buffer });

  const safe = balance + commitments - reserve - buffer;
  const spentSincePayday = live(db.transactions)
    .filter((t) => t.kind === 'expense' && t.date <= today && (!lastPayday || t.date >= lastPayday) && spendIds.has(t.account_id) && t.source !== 'schedule')
    .reduce((s, t) => s + t.amount_cents, 0);

  return {
    safe,
    perDay: Math.floor(safe / Math.max(1, daysToPayday)),
    balance,
    nextPayday,
    lastPayday,
    daysToPayday,
    lines,
    upcoming,
    spentSincePayday,
  };
}

/** Average daily "everyday" spending (not from schedules) over the last `days` days. */
export function avgDailyDiscretionary(db: DB, today: ISODate, days = 56): number {
  const from = addDays(today, -days + 1);
  const tx = live(db.transactions).filter((t) => t.kind === 'expense' && t.source !== 'schedule' && t.schedule_id == null && t.date >= from && t.date <= today);
  if (!tx.length) return 0;
  const first = tx.reduce((m, t) => (t.date < m ? t.date : m), today);
  const span = Math.max(14, diffDays(today, first) + 1);
  return Math.round(tx.reduce((s, t) => s + t.amount_cents, 0) / Math.min(days, span));
}

export interface ForecastPoint {
  date: ISODate;
  balance: number;
  events: { name: string; cents: number }[];
}

export function forecast(db: DB, today: ISODate, days = 60, includeEveryday = true): { points: ForecastPoint[]; low: ForecastPoint; dailySpend: number } {
  const spend = spendableAccounts(db);
  const spendIds = new Set(spend.map((a) => a.id));
  let bal = spend.reduce((s, a) => s + accountBalance(db, a, today), 0);
  const end = addDays(today, days);
  const proj = projectSchedules(db.schedules, existingIds(db), today, end);
  const futureTx = live(db.transactions).filter((t) => t.date > today && t.date <= end);
  const daily = includeEveryday ? avgDailyDiscretionary(db, today) : 0;
  const points: ForecastPoint[] = [{ date: today, balance: bal, events: [] }];
  const byDate = new Map<string, { name: string; cents: number }[]>();
  for (const p of proj) {
    const e = projectedEffect(p, spendIds);
    if (!e) continue;
    const l = byDate.get(p.date) ?? [];
    l.push({ name: p.schedule.name, cents: e });
    byDate.set(p.date, l);
  }
  for (const t of futureTx) {
    const e = txnEffectOnPool(t, spendIds);
    if (!e) continue;
    const l = byDate.get(t.date) ?? [];
    l.push({ name: t.payee || 'Planned', cents: e });
    byDate.set(t.date, l);
  }
  for (let i = 1; i <= days; i++) {
    const d = addDays(today, i);
    const ev = byDate.get(d) ?? [];
    bal += ev.reduce((s, e) => s + e.cents, 0) - daily;
    points.push({ date: d, balance: bal, events: ev });
  }
  const low = points.reduce((m, p) => (p.balance < m.balance ? p : m), points[0]);
  return { points, low, dailySpend: daily };
}

/* ---------------- Budgets ---------------- */

export interface BudgetStatus {
  budget: Budget;
  spent: number;
  limit: number;
  pct: number;
  start: ISODate;
  end: ISODate;
  daysLeft: number;
  state: 'ok' | 'warn' | 'over';
}

export function budgetStatuses(db: DB, today: ISODate): BudgetStatus[] {
  const prefs = periodPrefs(db);
  const tx = live(db.transactions);
  return db.budgets
    .filter((b) => !b.deleted)
    .map((b) => {
      const per = periodContaining(b.period, today, prefs);
      const spent = tx.filter((t) => t.kind === 'expense' && t.category_id === b.category_id && t.date >= per.start && t.date <= per.end).reduce((s, t) => s + t.amount_cents, 0);
      const pct = b.amount_cents ? (spent / b.amount_cents) * 100 : 0;
      return {
        budget: b,
        spent,
        limit: b.amount_cents,
        pct,
        start: per.start,
        end: per.end,
        daysLeft: diffDays(per.end, today) + 1,
        state: pct >= 100 ? 'over' : pct >= 80 ? 'warn' : 'ok',
      } as BudgetStatus;
    });
}

/* ---------------- Goals ---------------- */

export function goalPlan(db: DB, g: Goal, today: ISODate) {
  const remaining = Math.max(0, g.target_cents - g.saved_cents);
  const pct = g.target_cents ? Math.min(100, (g.saved_cents / g.target_cents) * 100) : 0;
  let perPay: number | null = null;
  let paysLeft: number | null = null;
  const pay = paydaySchedule(db);
  if (g.target_date && g.target_date > today) {
    paysLeft = pay ? occurrences(pay, addDays(today, 1), g.target_date).length : Math.ceil(diffDays(g.target_date, today) / 7);
    perPay = paysLeft > 0 ? Math.ceil(remaining / paysLeft) : remaining;
  }
  return { remaining, pct, perPay, paysLeft, done: remaining === 0 };
}

/* ---------------- Loans ---------------- */

const PER_YEAR = { weekly: 52, fortnightly: 26, monthly: 12 } as const;

export interface LoanProjection {
  payments: number;
  totalInterest: number;
  payoffDate: ISODate | null;
  currentBalance: number;
  neverPaysOff: boolean;
}

export function projectLoan(loan: Loan, today: ISODate, extraPerPayment = 0): LoanProjection {
  const n = PER_YEAR[loan.repayment_freq];
  const i = loan.annual_rate / 100 / n;
  const stepDays = loan.repayment_freq === 'weekly' ? 7 : loan.repayment_freq === 'fortnightly' ? 14 : 0;
  const nextDate = (d: ISODate) => (stepDays ? addDays(d, stepDays) : addDaysMonths(d));
  // roll balance forward from balance_date to today
  let bal = loan.balance_cents;
  let d = loan.balance_date;
  let guard = 0;
  while (nextDate(d) <= today && bal > 0 && guard++ < 3000) {
    bal = bal + Math.round(bal * i) - loan.repayment_cents;
    d = nextDate(d);
  }
  const currentBalance = Math.max(0, bal);
  const pay = loan.repayment_cents + extraPerPayment;
  if (currentBalance > 0 && pay <= Math.round(currentBalance * i)) {
    return { payments: Infinity, totalInterest: Infinity, payoffDate: null, currentBalance, neverPaysOff: true };
  }
  let payments = 0;
  let interest = 0;
  bal = currentBalance;
  while (bal > 0 && payments < 3000) {
    const int = Math.round(bal * i);
    interest += int;
    bal = bal + int - pay;
    d = nextDate(d);
    payments++;
  }
  return { payments, totalInterest: interest, payoffDate: payments ? d : today, currentBalance, neverPaysOff: false };
}

function addDaysMonths(d: ISODate): ISODate {
  const [y, m, day] = d.split('-').map(Number);
  const nd = new Date(Date.UTC(y, m, Math.min(day, new Date(Date.UTC(y, m + 1, 0)).getUTCDate())));
  return nd.toISOString().slice(0, 10);
}
