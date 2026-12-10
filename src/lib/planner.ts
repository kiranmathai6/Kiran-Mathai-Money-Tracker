/**
 * The "brain": safe-to-spend, payday countdown, forecast, budgets, goals, loans.
 * Pure functions of (db, today) so they are easy to test.
 */
import { addDays, diffDays, type ISODate } from './dates';
import { accountBalance, effectOn, live, personalTxns, spendableAccounts } from './ledger';
import { loanCaps } from './loans';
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
  key: 'balance' | 'bills' | 'savings' | 'reserve' | 'buffer';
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
  upcoming: Projected[]; // payments before next payday
  spentSincePayday: number;
}

/** Expected occurrences in (today, to], with fixed-loan repayments capped at what is still owed. */
export function project(db: DB, today: ISODate, to: ISODate): Projected[] {
  return projectSchedules(db.schedules, existingIds(db), today, to, loanCaps(db));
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

export interface SafeUntil {
  end: ISODate;
  days: number; // today..end inclusive
  safe: number;
  balance: number;
  lines: SafeToSpendLine[];
  bills: { name: string; date: ISODate; cents: number; kind: Txn['kind'] }[];
}

/**
 * How much of the money you have NOW can be spent between today and `end` while still
 * covering every payment due in that time, a fair share of bigger bills due later, and the buffer.
 * Future income is never counted (it isn't yours until it arrives).
 */
export function safeUntil(db: DB, today: ISODate, end: ISODate): SafeUntil {
  const st = settingsOf(db);
  const spend = spendableAccounts(db);
  const spendIds = new Set(spend.map((a) => a.id));
  const balance = spend.reduce((s, a) => s + accountBalance(db, a, today), 0);
  const pay = paydaySchedule(db);
  const lines: SafeToSpendLine[] = [{ key: 'balance', label: 'Money in your accounts', cents: balance, detail: spend.map((a) => a.name).join(', ') }];
  const bills: SafeUntil['bills'] = [];

  let billSum = 0;
  let saveSum = 0;
  let billN = 0;
  let saveN = 0;
  for (const p of project(db, today, end)) {
    const e = projectedEffect(p, spendIds);
    if (e >= 0) continue;
    bills.push({ name: p.schedule.name, date: p.date, cents: -e, kind: p.kind });
    if (p.kind === 'transfer') (saveSum += e), saveN++;
    else (billSum += e), billN++;
  }
  for (const t of live(db.transactions)) {
    if (t.date <= today || t.date > end) continue;
    const e = txnEffectOnPool(t, spendIds);
    if (e >= 0) continue;
    bills.push({ name: t.payee || 'Planned', date: t.date, cents: -e, kind: t.kind });
    if (t.kind === 'transfer') (saveSum += e), saveN++;
    else (billSum += e), billN++;
  }
  bills.sort((a, b) => (a.date < b.date ? -1 : 1));
  if (billSum) lines.push({ key: 'bills', label: 'Upcoming payments', cents: billSum, detail: `${billN} due by ${end}` });
  if (saveSum) lines.push({ key: 'savings', label: 'Savings transfers', cents: saveSum, detail: `${saveN} due — moved to savings, not spent` });

  // set-aside: the share of later, bigger bills that the pays already received should cover
  let reserve = 0;
  const reserveDetail: string[] = [];
  if (pay) {
    const caps = loanCaps(db);
    for (const s of db.schedules) {
      if (s.deleted || !s.set_aside || s.is_payday || s.kind === 'income') continue;
      if (!spendIds.has(s.account_id)) continue;
      if (s.kind === 'transfer' && s.to_account_id && spendIds.has(s.to_account_id)) continue;
      if (caps.has(s.id) && caps.get(s.id)! <= 0) continue; // loan already repaid
      const N = nextOccurrence(s, today);
      if (!N || N <= end) continue; // already counted in full above
      const cycle = Math.round(365.25 / perYear(s));
      const P = previousOccurrence(s, today) ?? addDays(N, -cycle);
      const paysInCycle = occurrences(pay, addDays(P, 1), addDays(N, -1)).length;
      if (!paysInCycle) continue;
      const paysPassed = occurrences(pay, addDays(P, 1), today).length;
      if (!paysPassed) continue;
      const amount = caps.has(s.id) ? Math.min(s.amount_cents, caps.get(s.id)!) : s.amount_cents;
      const share = Math.round((amount * paysPassed) / paysInCycle);
      if (share > 0) {
        reserve += share;
        reserveDetail.push(s.name);
      }
    }
  }
  if (reserve) lines.push({ key: 'reserve', label: 'Set aside for later bills', cents: -reserve, detail: reserveDetail.slice(0, 3).join(', ') + (reserveDetail.length > 3 ? '…' : '') });

  const buffer = st?.buffer_cents ?? 0;
  if (buffer) lines.push({ key: 'buffer', label: 'Safety buffer', cents: -buffer, detail: 'always kept aside' });

  return { end, days: diffDays(end, today) + 1, safe: balance + billSum + saveSum - reserve - buffer, balance, lines, bills };
}

export function safeToSpend(db: DB, today: ISODate): SafeToSpend {
  const spendIds = new Set(spendableAccounts(db).map((a) => a.id));
  const pay = paydaySchedule(db);
  const nextPayday = pay ? nextOccurrence(pay, today) : null;
  const lastPayday = pay ? previousOccurrence(pay, today) : null;
  const horizonEnd = nextPayday ? addDays(nextPayday, -1) : addDays(today, 6);
  const daysToPayday = nextPayday ? diffDays(nextPayday, today) : 7;
  const u = safeUntil(db, today, horizonEnd);
  const upcoming = project(db, today, horizonEnd).filter((p) => projectedEffect(p, spendIds) < 0);
  const spentSincePayday = live(db.transactions)
    .filter((t) => t.kind === 'expense' && t.date <= today && (!lastPayday || t.date >= lastPayday) && spendIds.has(t.account_id) && t.source !== 'schedule')
    .reduce((s, t) => s + t.amount_cents, 0);
  return {
    safe: u.safe,
    perDay: Math.floor(u.safe / Math.max(1, daysToPayday)),
    balance: u.balance,
    nextPayday,
    lastPayday,
    daysToPayday,
    lines: u.lines,
    upcoming,
    spentSincePayday,
  };
}

/** Average daily "everyday" spending (not from schedules) over the last `days` days. */
export function avgDailyDiscretionary(db: DB, today: ISODate, days = 56): number {
  const from = addDays(today, -days + 1);
  const tx = personalTxns(db).filter((t) => t.kind === 'expense' && t.source !== 'schedule' && t.schedule_id == null && !t.loan_id && t.date >= from && t.date <= today);
  if (!tx.length) return 0;
  const first = tx.reduce((m, t) => (t.date < m ? t.date : m), today);
  const span = Math.max(14, diffDays(today, first) + 1);
  return Math.round(tx.reduce((s, t) => s + t.amount_cents, 0) / Math.min(days, span));
}

export interface ForecastPoint {
  date: ISODate;
  balance: number;
  events: { name: string; cents: number; estimate?: boolean }[];
}

/**
 * Day-by-day projection of the spendable balance. Pay whose amount varies is projected at
 * `estimatedPay` (your recent typical pay) only when given — it is clearly an estimate.
 */
export function forecast(db: DB, today: ISODate, days = 60, includeEveryday = true, estimatedPay = 0): { points: ForecastPoint[]; low: ForecastPoint; dailySpend: number } {
  const spend = spendableAccounts(db);
  const spendIds = new Set(spend.map((a) => a.id));
  let bal = spend.reduce((s, a) => s + accountBalance(db, a, today), 0);
  const end = addDays(today, days);
  const proj = project(db, today, end);
  const futureTx = live(db.transactions).filter((t) => t.date > today && t.date <= end);
  const daily = includeEveryday ? avgDailyDiscretionary(db, today) : 0;
  const points: ForecastPoint[] = [{ date: today, balance: bal, events: [] }];
  const byDate = new Map<string, ForecastPoint['events']>();
  for (const p of proj) {
    const varies = p.kind === 'income' && p.schedule.amount_varies && p.amount_cents === 0;
    const e = varies ? (spendIds.has(p.schedule.account_id) ? estimatedPay : 0) : projectedEffect(p, spendIds);
    if (!e) continue;
    const l = byDate.get(p.date) ?? [];
    l.push({ name: p.schedule.name, cents: e, estimate: varies || undefined });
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

/* ---------------- Pay history (for variable pay) ---------------- */

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** Income that counts as "pay received": your own, confirmed, into a spendable account. */
export function isPayIn(t: Txn, spendIds: Set<string>): boolean {
  return t.kind === 'income' && t.status === 'confirmed' && t.amount_cents > 0 && t.source !== 'adjustment' && spendIds.has(t.account_id);
}

export interface PayHistory {
  weeks: number[]; // income per pay week, most recent finished week first (up to 8)
  typical: number; // median of weeks that had income (0 = not enough history yet)
  count: number;
  last: number;
}

/** Your recent weekly income, used for estimates only — never counted as money you have. */
export function payHistory(db: DB, today: ISODate, n = 8): PayHistory {
  const prefs = periodPrefs(db);
  const spendIds = new Set(spendableAccounts(db).map((a) => a.id));
  const tx = personalTxns(db).filter((t) => isPayIn(t, spendIds));
  let wk = periodContaining('week', today, prefs);
  const weeks: number[] = [];
  const first = tx.reduce<ISODate | null>((m, t) => (m == null || t.date < m ? t.date : m), null);
  for (let i = 0; i < n; i++) {
    wk = { type: 'week', start: addDays(wk.start, -7), end: addDays(wk.start, -1) };
    if (!first || wk.end < first) break;
    weeks.push(tx.filter((t) => t.date >= wk.start && t.date <= wk.end).reduce((s, t) => s + t.amount_cents, 0));
  }
  const nonZero = weeks.filter((w) => w > 0);
  return { weeks, typical: nonZero.length >= 2 ? median(nonZero) : 0, count: nonZero.length, last: weeks[0] ?? 0 };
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
  const tx = personalTxns(db);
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
