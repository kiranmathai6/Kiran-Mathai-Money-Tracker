/**
 * The money coach: a budgeting method for a weekly, variable income.
 *
 * Method ("commitments first, then savings, then everyday spending"):
 *  1. Every regular commitment (rent, loan repayments, bills, savings transfers) is turned into a
 *     WEEKLY cost — e.g. a fortnightly bill costs half of it each week, a monthly one 12/52 of it.
 *  2. When this week's pay arrives, those weekly costs come off the top, then the savings target.
 *     What's left is this week's spending money ("flexible").
 *  3. If pay is lower than usual, savings shrink first; if pay doesn't cover commitments there is
 *     a shortfall warning with the exact amount.
 *  4. Budgets and the savings suggestion are LEARNED from your own spending (median weeks, so one
 *     big week doesn't distort them). No fixed percentages are imposed.
 *
 * Everything here is a pure function of (db, today) and is covered by tests/unit/coach.test.ts.
 */
import { addDays, diffDays, type ISODate } from './dates';
import { personalTxns, spendableAccounts, accountBalance, SPLIT_ACCOUNT_ID } from './ledger';
import { loanCaps, fixedLoans, fixedLoanStatus } from './loans';
import { money } from './money';
import { periodContaining } from './periods';
import { median, paydaySchedule, payHistory, periodPrefs, settingsOf, isPayIn, type PayHistory } from './planner';
import { perYear } from './schedule';
import type { Category, DB, Schedule, Txn } from './types';
import type { Insight } from './insights';

const WEEKS_PER_YEAR = 52.18;

/* ---------------- Category types ---------------- */

const ESSENTIAL = /rent|grocer|transport|fuel|bill|health|insurance|loan|medical|pharmac|utilit|phone|internet|education|childcare/i;

export function isEssential(c: Pick<Category, 'name'> | undefined): boolean {
  return !!c && ESSENTIAL.test(c.name);
}

/** Everyday spending: your own expenses that aren't scheduled commitments or loan repayments. */
export function everydayExpenses(db: DB): Txn[] {
  const spendIds = new Set(spendableAccounts(db).map((a) => a.id));
  spendIds.add(SPLIT_ACCOUNT_ID); // your share of a bill a friend paid is your spending too
  return personalTxns(db).filter((t) => t.kind === 'expense' && t.source !== 'schedule' && t.schedule_id == null && !t.loan_id && t.source !== 'adjustment' && spendIds.has(t.account_id));
}

/* ---------------- Commitments ---------------- */

export interface Commitment {
  schedule: Schedule;
  type: 'bill' | 'savings' | 'loan';
  perWeek: number;
  perMonth: number;
}

/** Your regular outgoings (bills, loan repayments, savings transfers), as weekly and monthly costs. */
export function commitments(db: DB, today: ISODate): Commitment[] {
  const spendIds = new Set(spendableAccounts(db).map((a) => a.id));
  const caps = loanCaps(db);
  const out: Commitment[] = [];
  for (const s of db.schedules) {
    if (s.deleted || s.kind === 'income') continue;
    if (s.paused && !s.pause_until) continue;
    if (s.end_date && s.end_date < today) continue;
    if (!spendIds.has(s.account_id)) continue;
    if (s.kind === 'transfer' && s.to_account_id && spendIds.has(s.to_account_id)) continue; // between your own spending accounts
    if (caps.has(s.id) && caps.get(s.id)! <= 0) continue; // loan repaid
    const yearly = s.amount_cents * perYear(s);
    out.push({
      schedule: s,
      type: s.kind === 'transfer' ? 'savings' : s.tag === 'loan' || caps.has(s.id) ? 'loan' : 'bill',
      perWeek: Math.round(yearly / WEEKS_PER_YEAR),
      perMonth: Math.round(yearly / 12),
    });
  }
  return out.sort((a, b) => b.perWeek - a.perWeek);
}

/* ---------------- Learning from spending ---------------- */

export interface CategoryHabit {
  category_id: string;
  weeks: number[]; // most recent full week first
  typical: number; // median week
  average: number;
  thisWeek: number;
  essential: boolean;
}

export interface Habits {
  weeksOfData: number; // full pay weeks since the first everyday expense
  ready: boolean; // enough history (3+ weeks) to make suggestions
  cats: CategoryHabit[];
  weeklyTotals: number[];
  typicalWeek: number; // median weekly everyday spending
  averageWeek: number;
  spread: number; // how much weeks vary (standard deviation)
}

export function habits(db: DB, today: ISODate, maxWeeks = 8): Habits {
  const prefs = periodPrefs(db);
  const tx = everydayExpenses(db);
  const cur = periodContaining('week', today, prefs);
  const first = tx.reduce<ISODate | null>((m, t) => (m == null || t.date < m ? t.date : m), null);
  const weeks: { start: ISODate; end: ISODate }[] = [];
  for (let i = 1; i <= maxWeeks; i++) {
    const start = addDays(cur.start, -7 * i);
    const end = addDays(start, 6);
    if (!first || end < first) break;
    weeks.push({ start, end });
  }
  const catIds = new Set(tx.map((t) => t.category_id ?? 'uncategorised'));
  const sumIn = (cat: string | null, a: ISODate, b: ISODate) => tx.filter((t) => (cat == null || (t.category_id ?? 'uncategorised') === cat) && t.date >= a && t.date <= b).reduce((s, t) => s + t.amount_cents, 0);
  const cats: CategoryHabit[] = [...catIds].map((id) => {
    const w = weeks.map((x) => sumIn(id, x.start, x.end));
    return {
      category_id: id,
      weeks: w,
      typical: median(w),
      average: w.length ? Math.round(w.reduce((s, x) => s + x, 0) / w.length) : 0,
      thisWeek: sumIn(id, cur.start, today),
      essential: isEssential(db.categories.find((c) => c.id === id)),
    };
  });
  const weeklyTotals = weeks.map((x) => sumIn(null, x.start, x.end));
  const averageWeek = weeklyTotals.length ? Math.round(weeklyTotals.reduce((s, x) => s + x, 0) / weeklyTotals.length) : 0;
  const spread = weeklyTotals.length > 1 ? Math.round(Math.sqrt(weeklyTotals.reduce((s, x) => s + (x - averageWeek) ** 2, 0) / (weeklyTotals.length - 1))) : 0;
  return {
    weeksOfData: weeks.length,
    ready: weeks.length >= 3,
    cats: cats.sort((a, b) => b.average - a.average),
    weeklyTotals,
    typicalWeek: median(weeklyTotals),
    averageWeek,
    spread,
  };
}

const up5 = (c: number) => Math.ceil(c / 500) * 500;
const down5 = (c: number) => Math.floor(c / 500) * 500;

export interface BudgetSuggestion {
  category_id: string;
  amount: number; // per week
  reason: string;
  saving: number; // per year, vs. your current average (0 if none)
  existing: number | null; // current weekly budget, if any
}

/**
 * Weekly budget per category, learned from your own weeks:
 * essentials = your average (they're needed); everything else = a normal (median) week,
 * which trims the expensive weeks without asking for unrealistic cuts.
 */
export function budgetSuggestions(db: DB, today: ISODate): BudgetSuggestion[] {
  const h = habits(db, today);
  if (!h.ready) return [];
  const existing = new Map(db.budgets.filter((b) => !b.deleted && b.period === 'week').map((b) => [b.category_id, b.amount_cents]));
  const out: BudgetSuggestion[] = [];
  for (const c of h.cats) {
    if (c.category_id === 'uncategorised' || c.average < 500) continue;
    const amount = c.essential ? up5(c.average) : up5(Math.max(c.typical, 500));
    const saving = Math.max(0, Math.round((c.average - amount) * WEEKS_PER_YEAR));
    out.push({
      category_id: c.category_id,
      amount,
      saving,
      existing: existing.get(c.category_id) ?? null,
      reason: c.essential ? `What you usually need (average ${money(c.average)} a week).` : c.typical < c.average ? `A normal week for you is ${money(c.typical)}; some weeks run higher (average ${money(c.average)}).` : `Your usual ${money(c.average)} a week.`,
    });
  }
  return out;
}

/* ---------------- Savings ---------------- */

export interface SavingsAdvice {
  ready: boolean;
  weeksNeeded: number;
  typicalPay: number;
  commitmentsPerWeek: number;
  everydayPerWeek: number;
  surplus: number; // typical pay − commitments − typical everyday spending
  cushion: number; // room kept for an above-average week
  suggested: number; // per week
}

/**
 * Suggested personal savings per week: what is normally left after commitments and everyday
 * spending, minus a cushion equal to how much your spending normally varies week to week —
 * so a more expensive week doesn't break the plan.
 */
export function savingsAdvice(db: DB, today: ISODate): SavingsAdvice {
  const pay = payHistory(db, today);
  const h = habits(db, today);
  const commit = commitments(db, today).reduce((s, c) => s + c.perWeek, 0);
  const surplus = pay.typical - commit - h.averageWeek;
  const cushion = h.spread;
  const ready = h.ready && pay.typical > 0;
  return {
    ready,
    weeksNeeded: Math.max(0, 3 - h.weeksOfData, pay.typical ? 0 : 2 - pay.count),
    typicalPay: pay.typical,
    commitmentsPerWeek: commit,
    everydayPerWeek: h.averageWeek,
    surplus,
    cushion,
    suggested: ready ? Math.max(0, down5(surplus - cushion)) : 0,
  };
}

/** True when a schedule already moves money into one of your own (non-joint) savings accounts. */
export function hasPersonalSavingsTransfer(db: DB, today: ISODate): boolean {
  const savings = new Set(db.accounts.filter((a) => !a.deleted && !a.joint && !a.include_in_spendable && a.id !== SPLIT_ACCOUNT_ID).map((a) => a.id));
  return commitments(db, today).some((c) => c.type === 'savings' && !!c.schedule.to_account_id && savings.has(c.schedule.to_account_id));
}

/* ---------------- Emergency fund ---------------- */

export interface EmergencyFund {
  monthlyEssentials: number;
  months: number;
  target: number;
  saved: number;
  monthsCovered: number;
  pct: number;
  hasGoal: boolean;
}

/** Emergency fund sized from YOUR essential costs: regular bills + loan repayments + essential everyday spending. */
export function emergencyFund(db: DB, today: ISODate): EmergencyFund {
  const st = settingsOf(db);
  const months = st?.emergency_months || 3;
  const commit = commitments(db, today).filter((c) => c.type !== 'savings').reduce((s, c) => s + c.perMonth, 0);
  const h = habits(db, today);
  const essentialWeekly = h.cats.filter((c) => c.essential).reduce((s, c) => s + c.average, 0);
  const monthlyEssentials = commit + Math.round((essentialWeekly * WEEKS_PER_YEAR) / 12);
  const goals = db.goals.filter((g) => !g.deleted && !g.archived && g.kind === 'emergency');
  const saved = goals.reduce((s, g) => s + goalSaved(db, g, today), 0);
  const target = goals.length && goals[0].target_cents ? goals.reduce((s, g) => s + g.target_cents, 0) : monthlyEssentials * months;
  return {
    monthlyEssentials,
    months,
    target,
    saved,
    monthsCovered: monthlyEssentials ? saved / monthlyEssentials : 0,
    pct: target ? Math.min(100, (saved / target) * 100) : 0,
    hasGoal: goals.length > 0,
  };
}

/** A goal's saved amount: a joint goal linked to a joint account follows that account's balance. */
export function goalSaved(db: DB, g: DB['goals'][number], today: ISODate): number {
  if (g.kind === 'joint' && g.account_id) {
    const a = db.accounts.find((x) => x.id === g.account_id && !x.deleted);
    if (a) return accountBalance(db, a, today);
  }
  return g.saved_cents;
}

/* ---------------- Joint savings ---------------- */

export interface JointSummary {
  accountId: string;
  name: string;
  balance: number;
  mine: number; // your contributions (transfers in from your accounts)
  partner: number; // contributions recorded as from your partner
  withdrawn: number;
  history: Txn[]; // newest first
  schedule: Schedule | null;
  thisMonth: number;
}

export function jointSummaries(db: DB, today: ISODate): JointSummary[] {
  const tx = db.transactions.filter((t) => !t.deleted && t.status !== 'skipped' && t.date <= today);
  return db.accounts
    .filter((a) => !a.deleted && a.joint)
    .map((a) => {
      const inTx = tx.filter((t) => t.to_account_id === a.id || t.account_id === a.id);
      const mine = inTx.filter((t) => t.kind === 'transfer' && t.to_account_id === a.id).reduce((s, t) => s + t.amount_cents, 0);
      const partner = inTx.filter((t) => t.kind === 'income' && t.account_id === a.id).reduce((s, t) => s + t.amount_cents, 0);
      const withdrawn = inTx.filter((t) => t.account_id === a.id && t.kind !== 'income').reduce((s, t) => s + t.amount_cents, 0);
      const schedule = db.schedules.find((s) => !s.deleted && s.kind === 'transfer' && s.to_account_id === a.id && !(s.end_date && s.end_date < today)) ?? null;
      const ms = today.slice(0, 8) + '01';
      return {
        accountId: a.id,
        name: a.name,
        balance: accountBalance(db, a, today),
        mine,
        partner,
        withdrawn,
        history: [...inTx].sort((x, y) => (x.date < y.date ? 1 : -1)),
        schedule,
        thisMonth: inTx.filter((t) => t.kind === 'transfer' && t.to_account_id === a.id && t.date >= ms).reduce((s, t) => s + t.amount_cents, 0),
      };
    });
}

/* ---------------- This week's plan ---------------- */

export interface WeekPlan {
  start: ISODate;
  end: ISODate;
  daysLeft: number; // including today
  awaitingPay: Txn | null; // payday entry waiting for its amount
  payReceived: number;
  pay: PayHistory;
  commitments: Commitment[];
  commitmentsTotal: number;
  savingsTarget: number; // what the plan would like to save this week
  savingsPlanned: number; // after adjusting for this week's pay
  savingsSource: 'set' | 'suggested' | 'transfer' | 'none';
  shortfall: number; // pay doesn't cover commitments by this much
  flexible: number; // spending money from this week's pay
  spent: number; // everyday spending so far this week
  left: number;
  perDayLeft: number;
  lowPay: number; // how much below your usual pay (0 = not low)
  state: 'awaiting-pay' | 'on-track' | 'tight' | 'over' | 'short';
}

export function weekPlan(db: DB, today: ISODate): WeekPlan {
  const prefs = periodPrefs(db);
  const wk = periodContaining('week', today, prefs);
  const spendIds = new Set(spendableAccounts(db).map((a) => a.id));
  const mine = personalTxns(db);
  const payReceived = mine.filter((t) => isPayIn(t, spendIds) && t.date >= wk.start && t.date <= today).reduce((s, t) => s + t.amount_cents, 0);
  const paySched = paydaySchedule(db);
  const awaitingPay =
    mine.find((t) => t.kind === 'income' && t.status === 'pending' && t.date <= today && t.date >= addDays(today, -13) && !!paySched && t.schedule_id === paySched.id) ??
    mine.find((t) => t.kind === 'income' && t.status === 'pending' && t.date <= today && t.date >= addDays(today, -13) && t.amount_cents === 0) ??
    null;
  const pay = payHistory(db, today);
  const com = commitments(db, today);
  const commitmentsTotal = com.reduce((s, c) => s + c.perWeek, 0);
  const st = settingsOf(db);
  const advice = savingsAdvice(db, today);
  const transfer = hasPersonalSavingsTransfer(db, today);
  const savingsSource: WeekPlan['savingsSource'] = transfer ? 'transfer' : st?.savings_target_cents ? 'set' : advice.suggested ? 'suggested' : 'none';
  const savingsTarget = savingsSource === 'set' ? st!.savings_target_cents : savingsSource === 'suggested' ? advice.suggested : 0;
  const afterCommit = payReceived - commitmentsTotal;
  const shortfall = payReceived > 0 && afterCommit < 0 ? -afterCommit : 0;
  const savingsPlanned = Math.max(0, Math.min(savingsTarget, afterCommit));
  const flexible = Math.max(0, afterCommit - savingsPlanned);
  const spent = everydayExpenses(db)
    .filter((t) => t.date >= wk.start && t.date <= today)
    .reduce((s, t) => s + t.amount_cents, 0);
  const daysLeft = diffDays(wk.end, today) + 1;
  const left = flexible - spent;
  const lowPay = pay.typical && payReceived > 0 && payReceived < pay.typical * 0.85 ? pay.typical - payReceived : 0;
  const elapsed = 7 - daysLeft + 1;
  let state: WeekPlan['state'];
  if (payReceived === 0) state = 'awaiting-pay';
  else if (shortfall > 0) state = 'short';
  else if (left < 0) state = 'over';
  else if (flexible > 0 && spent > (flexible * elapsed) / 7 + 2000) state = 'tight';
  else state = 'on-track';
  return {
    start: wk.start,
    end: wk.end,
    daysLeft,
    awaitingPay,
    payReceived,
    pay,
    commitments: com,
    commitmentsTotal,
    savingsTarget,
    savingsPlanned,
    savingsSource,
    shortfall,
    flexible,
    spent,
    left,
    perDayLeft: daysLeft > 0 ? Math.floor(Math.max(0, left) / daysLeft) : 0,
    lowPay,
    state,
  };
}

/* ---------------- Coaching insights ---------------- */

export function coachInsights(db: DB, today: ISODate): Insight[] {
  const out: Insight[] = [];
  const plan = weekPlan(db, today);
  const catName = (id: string) => db.categories.find((c) => c.id === id)?.name ?? 'Uncategorised';

  if (plan.shortfall > 0) {
    out.push({ id: 'short', tone: 'bad', icon: 'alert', title: `This week is ${money(plan.shortfall)} short`, body: `Your pay (${money(plan.payReceived)}) doesn't cover this week's share of commitments (${money(plan.commitmentsTotal)}). Savings are paused this week — keep spending to essentials.`, link: '#/plan?tab=money' });
  } else if (plan.lowPay > 0) {
    out.push({ id: 'lowpay', tone: 'warn', icon: 'trend-down', title: 'Lower pay this week', body: `${money(plan.payReceived)} is ${money(plan.lowPay)} under your usual ${money(plan.pay.typical)}. Your spending money is now ${money(plan.flexible)}${plan.savingsPlanned < plan.savingsTarget ? ' and savings were reduced' : ''}.`, link: '#/plan?tab=money' });
  }
  if (plan.state === 'over') {
    out.push({ id: 'over', tone: 'bad', icon: 'alert', title: `${money(-plan.left)} over this week`, body: `You've spent ${money(plan.spent)} of ${money(plan.flexible)} spending money. Anything more comes out of next week or savings.`, link: '#/plan?tab=money' });
  } else if (plan.state === 'tight') {
    out.push({ id: 'pace', tone: 'warn', icon: 'gauge', title: 'Spending is ahead of pace', body: `${money(plan.spent)} spent with ${plan.daysLeft} day${plan.daysLeft === 1 ? '' : 's'} to go — ${money(plan.perDayLeft)} a day keeps you on plan.`, link: '#/plan?tab=money' });
  }

  const h = habits(db, today);
  if (!h.ready) {
    out.push({ id: 'learning', tone: 'info', icon: 'spark', title: 'Learning your habits', body: h.weeksOfData ? `${h.weeksOfData} of 3 weeks recorded. Keep adding your spending — personal budget suggestions unlock next.` : 'Record your everyday spending this week. After 3 weeks you’ll get budgets and a savings plan built from your own habits.' });
  } else {
    const trim = budgetSuggestions(db, today)
      .filter((b) => b.saving >= 10000)
      .sort((a, b) => b.saving - a.saving)[0];
    if (trim) {
      out.push({ id: 'trim-' + trim.category_id, tone: 'info', icon: 'scissors', title: `Easy win: ${catName(trim.category_id)}`, body: `Keeping ${catName(trim.category_id)} to a normal week (${money(trim.amount)}) would save about ${money(trim.saving)} a year.`, link: '#/plan?tab=money' });
    }
    const adv = savingsAdvice(db, today);
    const st = settingsOf(db);
    if (adv.ready && adv.suggested > 0 && !st?.savings_target_cents && !hasPersonalSavingsTransfer(db, today)) {
      out.push({ id: 'save', tone: 'good', icon: 'piggy', title: `You could save ${money(adv.suggested)} a week`, body: `That's what's normally left after commitments and everyday spending, with room for a pricier week. About ${money(Math.round(adv.suggested * WEEKS_PER_YEAR))} a year.`, link: '#/plan?tab=money' });
    }
  }

  const ef = emergencyFund(db, today);
  if (ef.monthlyEssentials > 0 && ef.monthsCovered < 1) {
    out.push({ id: 'emergency', tone: 'info', icon: 'shield', title: ef.hasGoal ? `Emergency fund: ${Math.round(ef.pct)}%` : 'Start an emergency fund', body: `Your essentials cost about ${money(ef.monthlyEssentials)} a month. A ${ef.months}-month cushion (${money(ef.target)}) protects you if pay drops.`, link: '#/plan?tab=goals' });
  }

  for (const l of fixedLoans(db)) {
    const s = fixedLoanStatus(db, l, today);
    if (s.done) out.push({ id: 'loan-done-' + l.id, tone: 'good', icon: 'check', title: `${l.name} repaid!`, body: `All ${money(s.total)} paid back. Consider moving that repayment into savings.`, link: '#/plan?tab=loans' });
    else if (s.nextDate && diffDays(s.nextDate, today) <= 3 && diffDays(s.nextDate, today) >= 0)
      out.push({ id: 'loan-next-' + l.id, tone: 'info', icon: 'bank', title: `${l.name}: ${money(s.nextAmount)} ${diffDays(s.nextDate, today) === 0 ? 'today' : 'soon'}`, body: `${Math.round(s.pct)}% repaid · ${s.paymentsLeft} payment${s.paymentsLeft === 1 ? '' : 's'} to go.`, link: '#/plan?tab=loans' });
  }
  return out;
}
