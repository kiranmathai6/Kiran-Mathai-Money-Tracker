/** Personalised insights: comparisons, unusual spending, automatic summaries, subscriptions. */
import { addDays, diffDays, type ISODate } from './dates';
import { byCategory, live, personalTxns, totalsBetween } from './ledger';
import { money } from './money';
import { shiftPeriod, type Period, type PeriodPrefs } from './periods';
import { perYear } from './schedule';
import type { DB, Txn } from './types';
import { budgetStatuses, forecast, paydaySchedule, payHistory, periodPrefs, safeToSpend, settingsOf } from './planner';

export interface CategoryRow {
  category_id: string;
  current: number;
  previous: number;
  average: number; // average of the previous `n` periods
  change: number; // % vs average (or previous when no average)
}

/**
 * For a period that is still in progress, earlier periods are compared over the same
 * number of days ("so far this month vs. the first 10 days of previous months"),
 * so a half-finished month never looks like a big drop.
 */
export function comparableEnd(p: Period, current: Period, today?: ISODate): ISODate {
  if (!today || today < current.start || today >= current.end) return p.end;
  const e = addDays(p.start, diffDays(today, current.start));
  return e < p.end ? e : p.end;
}

export function compareCategories(txns: Txn[], per: Period, prefs: PeriodPrefs, n = 4, today?: ISODate): CategoryRow[] {
  const cur = byCategory(txns, per.start, per.end);
  const prevPer = shiftPeriod(per, -1, prefs);
  const prev = byCategory(txns, prevPer.start, comparableEnd(prevPer, per, today));
  const hist: Map<string, number>[] = [];
  let p = per;
  for (let i = 0; i < n; i++) {
    p = shiftPeriod(p, -1, prefs);
    hist.push(byCategory(txns, p.start, comparableEnd(p, per, today)));
  }
  const firstDate = live(txns).reduce<ISODate | null>((m, t) => (m == null || t.date < m ? t.date : m), null);
  const keys = new Set<string>([...cur.keys(), ...prev.keys()]);
  return [...keys]
    .map((k) => {
      // only average over periods after we have any data, so new users aren't compared to zero
      let total = 0;
      let count = 0;
      let q = per;
      for (let i = 0; i < n; i++) {
        q = shiftPeriod(q, -1, prefs);
        if (firstDate && q.end < firstDate) break;
        total += hist[i].get(k) ?? 0;
        count++;
      }
      const average = count ? Math.round(total / count) : 0;
      const current = cur.get(k) ?? 0;
      const previous = prev.get(k) ?? 0;
      const base = average || previous;
      return { category_id: k, current, previous, average, change: base ? ((current - base) / base) * 100 : 0 };
    })
    .sort((a, b) => b.current - a.current);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** A purchase far bigger than you usually spend in that category (needs some history). */
export function unusualTransactions(db: DB, from: ISODate, to: ISODate): { txn: Txn; typical: number }[] {
  const tx = personalTxns(db).filter((t) => t.kind === 'expense' && t.source !== 'schedule' && !t.loan_id);
  const out: { txn: Txn; typical: number }[] = [];
  for (const t of tx) {
    if (t.date < from || t.date > to) continue;
    const hist = tx.filter((h) => h.id !== t.id && h.category_id === t.category_id && h.date < t.date && h.date >= addDays(t.date, -180)).map((h) => h.amount_cents);
    if (hist.length < 5) continue;
    const med = median(hist);
    if (t.amount_cents >= Math.max(med * 3, med + 5000)) out.push({ txn: t, typical: Math.round(med) });
  }
  return out.sort((a, b) => b.txn.amount_cents - a.txn.amount_cents);
}

export interface Insight {
  id: string;
  tone: 'good' | 'warn' | 'bad' | 'info';
  icon: string;
  title: string;
  body: string;
  link?: string;
}

export function generateInsights(db: DB, today: ISODate, per: Period): Insight[] {
  const out: Insight[] = [];
  const prefs = periodPrefs(db);
  const catName = (id: string) => db.categories.find((c) => c.id === id)?.name ?? 'Uncategorised';
  const st = settingsOf(db);

  const pending = live(db.transactions).filter((t) => t.status === 'pending' && t.date <= today);
  if (pending.length) {
    out.push({ id: 'pending', tone: 'info', icon: 'check', title: `${pending.length} to confirm`, body: `Automatic entries waiting for a quick check — e.g. ${pending[0].payee}.`, link: '#/activity?filter=pending' });
  }

  // pay that varies is only estimated once there is some history; without it, look no further than payday
  const pay = paydaySchedule(db);
  const typical = payHistory(db, today).typical;
  const unknownPay = !!pay && pay.amount_varies && pay.amount_cents === 0 && !typical;
  const horizon = unknownPay ? Math.max(1, safeToSpend(db, today).daysToPayday - 1) : 45;
  const fc = forecast(db, today, horizon, true, typical);
  const alert = st?.low_balance_alert_cents ?? 0;
  if (fc.low.balance < alert && fc.low.date !== today) {
    out.push({ id: 'low', tone: fc.low.balance < 0 ? 'bad' : 'warn', icon: 'alert', title: fc.low.balance < 0 ? 'Shortfall ahead' : 'Low balance ahead', body: `Your spendable balance is forecast to dip to ${money(fc.low.balance)} around ${fc.low.date.slice(8)}/${fc.low.date.slice(5, 7)}${typical ? ' (if your pay is about usual)' : ''}.`, link: '#/insights?tab=forecast' });
  }

  for (const b of budgetStatuses(db, today)) {
    if (b.state === 'ok') continue;
    out.push({
      id: 'budget-' + b.budget.id,
      tone: b.state === 'over' ? 'bad' : 'warn',
      icon: 'target',
      title: b.state === 'over' ? `${catName(b.budget.category_id)} budget exceeded` : `${catName(b.budget.category_id)} at ${Math.round(b.pct)}%`,
      body: `${money(b.spent)} of ${money(b.limit)} this ${b.budget.period}, ${b.daysLeft} day${b.daysLeft === 1 ? '' : 's'} left.`,
      link: '#/plan?tab=budgets',
    });
  }

  const rows = compareCategories(personalTxns(db), per, prefs, 4, today);
  for (const r of rows.slice(0, 6)) {
    if (r.average > 0 && r.change >= 40 && r.current - r.average >= 3000) {
      out.push({ id: 'spike-' + r.category_id, tone: 'warn', icon: 'trend-up', title: `${catName(r.category_id)} is up ${Math.round(r.change)}%`, body: `${money(r.current)} so far vs. your usual ${money(r.average)}.` });
    } else if (r.average > 0 && r.change <= -30 && r.average - r.current >= 3000 && per.end < today) {
      out.push({ id: 'drop-' + r.category_id, tone: 'good', icon: 'trend-down', title: `Less on ${catName(r.category_id)}`, body: `${money(r.current)} vs. your usual ${money(r.average)} — nice.` });
    }
  }

  for (const u of unusualTransactions(db, addDays(today, -14), today).slice(0, 2)) {
    out.push({ id: 'unusual-' + u.txn.id, tone: 'warn', icon: 'spark', title: 'Unusual purchase', body: `${u.txn.payee || catName(u.txn.category_id ?? '')}: ${money(u.txn.amount_cents)} — you usually spend about ${money(u.typical)} in ${catName(u.txn.category_id ?? '')}.` });
  }

  const t = totalsBetween(personalTxns(db), per.start, per.end);
  if (t.income > 0 && per.end < today) {
    out.push({ id: 'rate', tone: t.savingsRate >= 10 ? 'good' : t.savingsRate >= 0 ? 'info' : 'bad', icon: 'piggy', title: `Saved ${Math.round(t.savingsRate)}% of income`, body: `${money(t.income)} in, ${money(t.expenses)} out.` });
  }

  const subs = db.schedules.filter((s) => !s.deleted && s.tag === 'subscription' && !s.paused);
  if (subs.length) {
    const yearly = subs.reduce((s, x) => s + x.amount_cents * perYear(x), 0);
    out.push({ id: 'subs', tone: 'info', icon: 'repeat', title: `Subscriptions: ${money(Math.round(yearly))}/yr`, body: `${subs.length} active. Worth a check that you still use them all.`, link: '#/plan?tab=schedules' });
  }
  return out;
}

export interface Summary {
  title: string;
  period: Period;
  income: number;
  expenses: number;
  net: number;
  topCategory: { id: string; cents: number } | null;
  vsPrevious: number; // spending change %
}

/** Automatic summaries: the pay week that just finished (shown after payday) and last month (first week of a month). */
export function automaticSummaries(db: DB, today: ISODate): Summary[] {
  const prefs = periodPrefs(db);
  const out: Summary[] = [];
  const mk = (title: string, per: Period): Summary => {
    const mine = personalTxns(db);
    const t = totalsBetween(mine, per.start, per.end);
    const prev = shiftPeriod(per, -1, prefs);
    const pt = totalsBetween(mine, prev.start, prev.end);
    const cats = [...byCategory(mine, per.start, per.end).entries()].sort((a, b) => b[1] - a[1]);
    return { title, period: per, income: t.income, expenses: t.expenses, net: t.net, topCategory: cats[0] ? { id: cats[0][0], cents: cats[0][1] } : null, vsPrevious: pt.expenses ? ((t.expenses - pt.expenses) / pt.expenses) * 100 : 0 };
  };
  const wk = shiftPeriod({ type: 'week', ...weekOf(today, prefs.weekStart) }, -1, prefs);
  if (live(db.transactions).some((t) => t.date >= wk.start && t.date <= wk.end)) out.push(mk('Last pay week', wk));
  if (Number(today.slice(8)) <= 7) {
    const lm = shiftPeriod({ type: 'month', start: today.slice(0, 8) + '01', end: today }, -1, prefs);
    if (live(db.transactions).some((t) => t.date >= lm.start && t.date <= lm.end)) out.push(mk('Last month', lm));
  }
  return out;
}

function weekOf(d: ISODate, ws: number) {
  const [y, m, dd] = d.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
  const start = addDays(d, -((wd - ws + 7) % 7));
  return { start, end: addDays(start, 6) };
}
