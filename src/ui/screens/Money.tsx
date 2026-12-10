/** Money-plan building blocks: payday prompt, safe-to-spend hero, weekly plan, loan tracker, joint savings, coach. */
import { useState } from 'preact/hooks';
import { db, today, upsert, uid, nowIso, updateSettings, settings } from '../../store/store';
import { addDays, diffDays, displayDate, displayMonth, endOfMonth, relativeDay } from '../../lib/dates';
import { centsToInput, money, moneyWhole, toCents } from '../../lib/money';
import { paydaySchedule, periodPrefs, safeToSpend, safeUntil, type SafeToSpendLine } from '../../lib/planner';
import { periodContaining } from '../../lib/periods';
import { budgetSuggestions, commitments, emergencyFund, goalSaved, habits, jointSummaries, savingsAdvice, weekPlan, type WeekPlan } from '../../lib/coach';
import { fixedLoanStatus, type FixedLoanStatus } from '../../lib/loans';
import { describeFrequency, nextOccurrence as nextOcc, perYear } from '../../lib/schedule';
import type { Loan } from '../../lib/types';
import { Icon } from '../icons';
import { Avatar, Bar, Empty, MoneyInput, Ring, toast } from '../components';
import { catOf, go, openSheet } from '../state';
import { enterPay } from '../actions';
import { partnerDefaults } from '../sheets/MoneySheets';

/** "today", "tomorrow", or "Thu 17 Dec" — for use mid-sentence. */
function rel(d: string, t: string) {
  const r = relativeDay(d, t);
  return /^(Today|Tomorrow|Yesterday)$/.test(r) ? r.toLowerCase() : r;
}

/* ---------------- Payday prompt ---------------- */

export function PayPrompt() {
  const t = today.value;
  const plan = weekPlan(db.value, t);
  const [v, setV] = useState('');
  const e = plan.awaitingPay;
  if (!e) return null;
  const cents = toCents(v);
  return (
    <section class="pay-prompt fade-in" aria-label="Enter your pay">
      <div class="row" style={{ gap: 12, alignItems: 'flex-start' }}>
        <div class="pp-ico">
          <Icon name="briefcase" size={20} />
        </div>
        <div class="grow">
          <div class="pp-t1">{e.date === t ? 'It’s payday!' : `Pay from ${rel(e.date, t)}`}</div>
          <div class="pp-t2">How much landed in your account? Your plan, budget and safe-to-spend update instantly.</div>
        </div>
      </div>
      <div class="pp-entry">
        <span class="cur">$</span>
        <input
          inputMode="decimal"
          aria-label="Pay amount"
          placeholder={plan.pay.typical ? centsToInput(plan.pay.typical) : '0.00'}
          value={v}
          onInput={(ev) => setV(ev.currentTarget.value.replace(/[^0-9.]/g, ''))}
          onKeyDown={(ev) => ev.key === 'Enter' && cents > 0 && (enterPay(e, cents), setV(''))}
        />
        <button class="btn primary" disabled={!(cents > 0)} onClick={() => (enterPay(e, cents), setV(''))}>
          Save
        </button>
      </div>
      <div class="row between" style={{ marginTop: 8, fontSize: 12.5, fontWeight: 650 }}>
        <span style={{ opacity: 0.8 }}>{plan.pay.typical ? `Usually about ${money(plan.pay.typical)}` : 'Take-home pay, after tax'}</span>
        <button class="link-light" onClick={() => openSheet({ type: 'txn', defaults: { kind: 'income' } })}>
          + Other income
        </button>
      </div>
    </section>
  );
}

/* ---------------- Safe to spend hero ---------------- */

type Horizon = 'today' | 'week' | 'fortnight' | 'month';

function lineLabel(l: SafeToSpendLine) {
  return l.key === 'bills' ? 'Upcoming payments' : l.key === 'savings' ? 'Savings transfers' : l.key === 'reserve' ? 'Reserved for later bills' : l.label;
}

export function SafeHero() {
  const [h, setH] = useState<Horizon>('week');
  const [open, setOpen] = useState(false);
  const d = db.value;
  const t = today.value;
  const s = safeToSpend(d, t);
  const pay = paydaySchedule(d);
  const plan = weekPlan(d, t);
  const prefs = periodPrefs(d);
  const fortEnd = periodContaining('fortnight', t, prefs).end;
  const monthEnd = endOfMonth(t);
  const spentToday = d.transactions.filter((x) => !x.deleted && x.status !== 'skipped' && x.kind === 'expense' && x.date === t && x.source !== 'schedule' && !x.loan_id).reduce((a, x) => a + x.amount_cents, 0);
  const todayAllowance = Math.floor((s.safe + spentToday) / Math.max(1, s.daysToPayday));
  const u = h === 'fortnight' ? safeUntil(d, t, fortEnd) : h === 'month' ? safeUntil(d, t, monthEnd) : null;
  const value = h === 'today' ? todayAllowance - spentToday : h === 'week' ? s.safe : u!.safe;
  const lines = h === 'fortnight' || h === 'month' ? u!.lines : s.lines;
  const end = h === 'fortnight' ? fortEnd : h === 'month' ? monthEnd : s.nextPayday ? addDays(s.nextPayday, -1) : addDays(t, 6);
  const paysAhead = pay && (h === 'fortnight' || h === 'month') ? countPaydays(pay, t, end) : 0;
  const est = plan.pay.typical * paysAhead;
  const [dollars, cents] = money(Math.abs(value)).split('.');
  const negative = value < 0;
  const cycleDays = s.nextPayday && s.lastPayday ? diffDays(s.nextPayday, s.lastPayday) : 7;
  const elapsed = cycleDays - s.daysToPayday;
  const label = { today: 'Safe to spend today', week: pay ? 'Safe to spend until payday' : 'Safe to spend this week', fortnight: 'Safe to spend this fortnight', month: 'Safe to spend this month' }[h];
  return (
    <section class="hero" aria-label="Safe to spend">
      <div class="hero-tabs" role="tablist" aria-label="Period">
        {(['today', 'week', 'fortnight', 'month'] as Horizon[]).map((x) => (
          <button key={x} role="tab" aria-selected={h === x} class={h === x ? 'on' : ''} onClick={() => setH(x)}>
            {x === 'today' ? 'Today' : x === 'week' ? 'Week' : x === 'fortnight' ? 'Fortnight' : 'Month'}
          </button>
        ))}
      </div>
      <div class="hero-label">
        <Icon name="wallet" size={15} /> {label}
      </div>
      <div class="hero-amt" style={{ paddingRight: h === 'week' && pay ? 92 : 0 }}>
        {negative ? '−' : ''}
        {dollars}
        <span class="cents">.{cents}</span>
      </div>
      <div class="hero-sub">
        {h === 'today' ? (
          spentToday > 0 ? (
            <>
              <b class="num">{money(spentToday)}</b> spent today of a <b class="num">{moneyWhole(todayAllowance)}</b> daily allowance
            </>
          ) : (
            <>A daily allowance that keeps every bill covered until payday</>
          )
        ) : negative ? (
          <>Payments due by {displayDate(end, t, false)} are more than you have right now.</>
        ) : h === 'week' ? (
          <>
            About <b class="num">{moneyWhole(s.perDay)}</b> a day for {s.daysToPayday} day{s.daysToPayday === 1 ? '' : 's'}
          </>
        ) : (
          <>
            From money you have now, until {displayDate(end, t, false)}
            {est > 0 && (
              <>
                {' '}
                · about <b class="num">{moneyWhole(value + est)}</b> if your next {paysAhead} pay{paysAhead === 1 ? ' is' : 's are'} usual
              </>
            )}
          </>
        )}
      </div>
      {h === 'week' && pay && s.nextPayday && (
        <div class="hero-ring" style={{ top: 62 }}>
          <Ring pct={(elapsed / cycleDays) * 100} color="var(--hero-ring)" track="var(--hero-ring-track)">
            <div style={{ textAlign: 'center', lineHeight: 1.05 }}>
              <b style={{ fontSize: 22, fontWeight: 800, display: 'block' }}>{s.daysToPayday}</b>
              <span style={{ fontSize: 9.5, fontWeight: 750, opacity: 0.75, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{s.daysToPayday === 1 ? 'day to pay' : 'days to pay'}</span>
            </div>
          </Ring>
        </div>
      )}
      <div class="hero-foot">
        <span class="hero-pill">
          <Icon name="bank" size={14} /> <span class="amt">{money(s.balance)}</span>
        </span>
        {pay && s.nextPayday ? (
          <span class="hero-pill">
            <Icon name="briefcase" size={14} /> Payday {rel(s.nextPayday, t)}
          </span>
        ) : (
          <button class="hero-pill" style={{ border: 0 }} onClick={() => openSheet({ type: 'schedule', preset: { tag: 'salary', kind: 'income', name: 'Salary', freq: 'weekly', is_payday: true, amount_varies: true, auto_confirm: false } })}>
            <Icon name="plus" size={14} /> Set your payday
          </button>
        )}
        <button class="hero-pill" style={{ border: 0, marginLeft: 'auto' }} onClick={() => setOpen(!open)} aria-expanded={open}>
          How? <Icon name="chev-down" size={14} style={{ transform: open ? 'rotate(180deg)' : '' }} />
        </button>
      </div>
      {open && (
        <div class="breakdown fade-in">
          {lines.map((l) => (
            <div class="row between" key={l.key}>
              <div>
                <div style={{ fontWeight: 650 }}>{lineLabel(l)}</div>
                {l.detail && <div style={{ opacity: 0.6, fontSize: 12 }}>{l.key === 'bills' ? `${l.detail.split(' ')[0]} due by ${displayDate(end, t, false)}` : l.detail}</div>}
              </div>
              <span class="amt">
                {l.cents < 0 ? '−' : ''}
                {money(Math.abs(l.cents))}
              </span>
            </div>
          ))}
          <div class="row between total">
            <span>Available to spend</span>
            <span class="amt">{money(h === 'today' ? s.safe : value)}</span>
          </div>
          {h === 'today' && (
            <div class="row between" style={{ opacity: 0.8 }}>
              <span>÷ {s.daysToPayday} days to payday, less today's spending</span>
              <span class="amt">{money(value)}</span>
            </div>
          )}
          <div style={{ opacity: 0.6, fontSize: 12, marginTop: 6 }}>Pay you haven't received yet is never counted. Everyday spending you've already done is already out of your balance.</div>
        </div>
      )}
    </section>
  );
}

function countPaydays(pay: NonNullable<ReturnType<typeof paydaySchedule>>, t: string, end: string) {
  let n = 0;
  let d = t;
  for (let i = 0; i < 60; i++) {
    const next = nextOcc(pay, d);
    if (!next || next > end) break;
    n++;
    d = next;
  }
  return n;
}

/* ---------------- This week's plan ---------------- */

const STATE_TEXT: Record<WeekPlan['state'], [string, string]> = {
  'awaiting-pay': ['Waiting for pay', 'pending'],
  'on-track': ['On track', 'in'],
  tight: ['Ahead of pace', 'warn'],
  over: ['Over plan', 'out'],
  short: ['Short this week', 'out'],
};

export function WeekPlanCard({ detailed = false }: { detailed?: boolean }) {
  const t = today.value;
  const p = weekPlan(db.value, t);
  const [txt, tone] = STATE_TEXT[p.state];
  const base = Math.max(p.payReceived, p.commitmentsTotal + p.savingsPlanned + p.spent, 1);
  const seg = (v: number) => `${Math.max(0, (v / base) * 100)}%`;
  return (
    <section class="card">
      <div class="card-h">
        <h2>This week's plan</h2>
        <span class={'badge ' + tone}>{txt}</span>
      </div>
      <div class="muted" style={{ fontSize: 12.5, fontWeight: 650, marginTop: -6, marginBottom: 12 }}>
        {displayDate(p.start, t, false)} – {displayDate(p.end, t, false)} · {p.daysLeft} day{p.daysLeft === 1 ? '' : 's'} left
      </div>
      {p.state === 'awaiting-pay' ? (
        <div class="stack" style={{ gap: 10 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>
            Your commitments cost <b class="amt">{money(p.commitmentsTotal)}</b> a week{p.savingsTarget ? (
              <>
                , plus <b class="amt">{money(p.savingsTarget)}</b> savings
              </>
            ) : null}
            . Enter your pay to see this week's spending money.
          </div>
          <button class="btn primary" onClick={() => openSheet({ type: 'pay' })}>
            Enter this week's pay
          </button>
        </div>
      ) : (
        <>
          <div class="plan-bar" aria-hidden="true">
            <i style={{ width: seg(Math.min(p.commitmentsTotal, base)), background: 'var(--ink-3)' }} />
            <i style={{ width: seg(p.savingsPlanned), background: 'var(--pending)' }} />
            <i style={{ width: seg(Math.min(p.spent, Math.max(0, p.flexible))), background: 'var(--accent)' }} />
            <i style={{ width: seg(Math.max(0, p.left)), background: 'var(--in)' }} />
          </div>
          <div class="plan-legend">
            <div>
              <span class="dot" style={{ background: 'var(--ink-3)' }} />
              Commitments <b class="amt">{money(p.commitmentsTotal)}</b>
            </div>
            {p.savingsPlanned > 0 && (
              <div>
                <span class="dot" style={{ background: 'var(--pending)' }} />
                Savings <b class="amt">{money(p.savingsPlanned)}</b>
              </div>
            )}
            <div>
              <span class="dot" style={{ background: 'var(--accent)' }} />
              Spent <b class="amt">{money(p.spent)}</b>
            </div>
            <div>
              <span class="dot" style={{ background: 'var(--in)' }} />
              {p.left >= 0 ? 'Left' : 'Over'} <b class={'amt ' + (p.left < 0 ? 'out' : '')}>{money(Math.abs(p.left))}</b>
            </div>
          </div>
          <div class="row between" style={{ marginTop: 12, fontWeight: 650, fontSize: 13.5 }}>
            <span class="muted">Pay this week</span>
            <span class="amt">{money(p.payReceived)}</span>
          </div>
          {p.shortfall > 0 ? (
            <div class="note bad">
              Pay is <b>{money(p.shortfall)}</b> short of this week's commitments. Savings are paused; the gap comes from your balance.
            </div>
          ) : p.lowPay > 0 ? (
            <div class="note warn">
              Pay is <b>{money(p.lowPay)}</b> below your usual — spending money and savings have been adjusted.
            </div>
          ) : p.left > 0 ? (
            <div class="note good">
              About <b>{money(p.perDayLeft)}</b> a day keeps you on plan.
            </div>
          ) : null}
        </>
      )}
      {detailed && p.commitments.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div class="label" style={{ marginBottom: 6 }}>
            Weekly share of your commitments
          </div>
          {p.commitments.map((c) => (
            <div class="kv" key={c.schedule.id}>
              <span>
                {c.schedule.name} <span class="muted">· {describeFrequency(c.schedule).toLowerCase()}</span>
              </span>
              <span class="amt">{money(c.perWeek)}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ---------------- Loan tracker ---------------- */

export function LoanTracker({ loan, compact = false }: { loan: Loan; compact?: boolean }) {
  const t = today.value;
  const s = fixedLoanStatus(db.value, loan, t);
  const [showAll, setShowAll] = useState(false);
  if (compact)
    return (
      <button class="lrow" onClick={() => go('#/plan?tab=loans')}>
        <Ring pct={s.pct} size={52} stroke={6} color="var(--accent)" track="var(--surface-3)">
          <span style={{ fontSize: 11.5, fontWeight: 800 }}>{Math.round(s.pct)}%</span>
        </Ring>
        <div class="grow">
          <div class="t1">{loan.name}</div>
          <div class="t2">{s.done ? 'Repaid in full 🎉' : !s.schedule ? 'Pay when you can' : s.nextDate ? `${money(s.nextAmount)} ${rel(s.nextDate, t)} · ${s.paymentsLeft} to go` : `${money(s.outstanding)} left`}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div class="amt">{money(s.outstanding)}</div>
          <div class="muted" style={{ fontSize: 12, fontWeight: 650 }}>
            left
          </div>
        </div>
      </button>
    );
  const totalPays = s.history.filter((h) => h.type !== 'extra').length + s.paymentsLeft;
  const paidPays = s.history.filter((h) => h.type !== 'extra').length;
  const hist = [...s.history].reverse();
  return (
    <section class="card loan-card">
      <div class="card-h">
        <h2>{loan.name}</h2>
        <button class="link" onClick={() => openSheet({ type: 'loan-fixed', loan })}>
          Edit
        </button>
      </div>
      <div class="loan-top">
        <Ring pct={s.pct} size={128} stroke={12} color="var(--accent)" track="var(--surface-3)">
          <div style={{ textAlign: 'center', lineHeight: 1.1 }}>
            <b style={{ fontSize: 28, fontWeight: 800, letterSpacing: '-0.03em' }}>{Math.round(s.pct)}%</b>
            <div class="muted" style={{ fontSize: 11, fontWeight: 750 }}>
              repaid
            </div>
          </div>
        </Ring>
        <div class="grow stack" style={{ gap: 8 }}>
          <div>
            <div class="label">Left to repay</div>
            <div class="amt" style={{ fontSize: 26, fontWeight: 800, letterSpacing: '-0.03em' }}>
              {money(s.outstanding)}
            </div>
          </div>
          <div class="muted" style={{ fontWeight: 600, fontSize: 13 }}>
            <span class="amt">{money(s.repaid)}</span> of <span class="amt">{money(s.total)}</span> repaid
          </div>
        </div>
      </div>
      <div class="milestones" aria-label={`${Math.round(s.pct)}% repaid`}>
        <div class="fill" style={{ width: `${s.pct}%` }} />
        {[25, 50, 75, 100].map((m) => (
          <span key={m} class={s.pct >= m ? 'hit' : ''} style={{ left: `${m}%` }}>
            {m === 100 ? <Icon name="flag" size={12} /> : `${m}%`}
          </span>
        ))}
      </div>
      {!s.schedule && !s.done ? (
        <div class="tiles loan-tiles">
          <div>
            <div class="label">Payments made</div>
            <div class="v">{s.history.filter((h) => h.type !== 'before').length}</div>
            <div class="muted" style={{ fontSize: 12.5 }}>
              so far
            </div>
          </div>
          {[4, 8].map((w) => (
            <div key={w}>
              <div class="label">Clear in {w} weeks</div>
              <div class="v amt">{money(Math.ceil(s.outstanding / w / 100) * 100)}</div>
              <div class="muted" style={{ fontSize: 12.5 }}>
                a week
              </div>
            </div>
          ))}
        </div>
      ) : (
      <div class="tiles loan-tiles">
          <div>
            <div class="label">Next payment</div>
            <div class="v">{s.nextDate ? displayDate(s.nextDate, t, false) : '—'}</div>
            <div class="muted amt" style={{ fontSize: 12.5 }}>
              {s.nextDate ? money(s.nextAmount) : s.done ? 'all done' : ''}
            </div>
          </div>
          <div>
            <div class="label">Payments left</div>
            <div class="v">{s.paymentsLeft}</div>
            <div class="muted" style={{ fontSize: 12.5 }}>
              {s.monthsLeft} month{s.monthsLeft === 1 ? '' : 's'}
            </div>
          </div>
          <div>
            <div class="label">Finished</div>
            <div class="v">{s.completion ? displayMonth(s.completion) : '—'}</div>
            <div class="muted amt" style={{ fontSize: 12.5 }}>
              {s.paymentsLeft > 1 ? `last ${money(s.finalAmount)}` : ''}
            </div>
          </div>
        </div>
      )}
      {!!s.schedule && totalPays > 0 && totalPays <= 120 && (
        <div class="pay-dots" aria-label={`${paidPays} of ${totalPays} repayments made`}>
          {Array.from({ length: totalPays }, (_, i) => (
            <i key={i} class={i < paidPays ? 'on' : i === paidPays ? 'next' : ''} />
          ))}
        </div>
      )}
      <div class="btn-row" style={{ marginTop: 14 }}>
        <button class="btn primary" onClick={() => openSheet({ type: 'loan-extra', loan })} disabled={s.done}>
          <Icon name="plus" size={16} /> {s.schedule ? 'Extra repayment' : 'Record a payment'}
        </button>
      </div>
      <div class="label" style={{ margin: '16px 0 4px' }}>
        Repayment history
      </div>
      {hist.slice(0, showAll ? undefined : 6).map((h, i) => (
        <div class="kv hist" key={i}>
          <span>
            {h.date ? displayDate(h.date, t, false) : 'Before tracking'}
            {h.type === 'extra' && <span class="badge in" style={{ marginLeft: 6 }}>Extra</span>}
            {h.type === 'before' && <span class="badge" style={{ marginLeft: 6 }}>Before app</span>}
            {h.status === 'pending' && <span class="badge pending" style={{ marginLeft: 6 }}>To confirm</span>}
          </span>
          <span style={{ textAlign: 'right' }}>
            <span class="amt" style={{ fontWeight: 750 }}>{money(h.cents)}</span>
            <span class="muted amt" style={{ display: 'block', fontSize: 11.5 }}>
              {money(Math.max(0, h.balanceAfter))} left
            </span>
          </span>
        </div>
      ))}
      {hist.length > 6 && (
        <button class="link" style={{ marginTop: 6 }} onClick={() => setShowAll(!showAll)}>
          {showAll ? 'Show less' : `Show all ${hist.length}`}
        </button>
      )}
    </section>
  );
}

export function loanStatusList(): { loan: Loan; s: FixedLoanStatus }[] {
  const t = today.value;
  return db.value.loans.filter((l) => !l.deleted && !l.archived && l.mode === 'fixed').map((loan) => ({ loan, s: fixedLoanStatus(db.value, loan, t) }));
}

/* ---------------- Joint savings ---------------- */

export function JointCards({ compact = false }: { compact?: boolean }) {
  const t = today.value;
  const d = db.value;
  const list = jointSummaries(d, t);
  if (!list.length)
    return compact ? null : (
      <section class="card">
        <Empty icon="users" text="Saving together with a partner? Set up joint savings — your regular contribution is recorded automatically as savings, kept apart from your own." >
          <button class="btn primary" onClick={() => openSheet({ type: 'joint-setup' })}>
            Set up joint savings
          </button>
        </Empty>
      </section>
    );
  return (
    <>
      {list.map((j) => {
        const goals = d.goals.filter((g) => !g.deleted && !g.archived && g.kind === 'joint' && g.account_id === j.accountId);
        if (compact)
          return (
            <button class="lrow" key={j.accountId} onClick={() => go('#/plan?tab=goals')}>
              <Avatar icon="users" color="#EC4899" />
              <div class="grow">
                <div class="t1">{j.name}</div>
                <div class="t2">{j.schedule ? `${money(j.schedule.amount_cents)} ${describeFrequency(j.schedule).toLowerCase()}` : 'No regular contribution'} · you've put in {money(j.mine)}</div>
              </div>
              <div class="amt" style={{ fontWeight: 800 }}>
                {money(j.balance)}
              </div>
            </button>
          );
        return (
          <section class="card joint-card" key={j.accountId}>
            <div class="card-h">
              <h2>{j.name}</h2>
              {j.schedule && (
                <button class="link" onClick={() => openSheet({ type: 'schedule', schedule: j.schedule! })}>
                  Change contribution
                </button>
              )}
            </div>
            <div class="row between" style={{ alignItems: 'flex-end' }}>
              <div>
                <div class="label">Total in joint savings</div>
                <div class="amt" style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-0.03em' }}>
                  {money(j.balance)}
                </div>
              </div>
              <Avatar icon="users" color="#EC4899" />
            </div>
            <div class="tiles" style={{ gridTemplateColumns: 'repeat(3,1fr)', marginTop: 12 }}>
              <div>
                <div class="label">You've added</div>
                <div class="amt v">{money(j.mine)}</div>
              </div>
              <div>
                <div class="label">This month</div>
                <div class="amt v">{money(j.thisMonth)}</div>
              </div>
              <div>
                <div class="label">Partner</div>
                <div class="amt v">{j.partner ? money(j.partner) : '—'}</div>
              </div>
            </div>
            {j.schedule && (
              <div class="muted" style={{ fontSize: 13, fontWeight: 600, marginTop: 10 }}>
                {money(j.schedule.amount_cents)} {describeFrequency(j.schedule).toLowerCase()} — about {money(Math.round(j.schedule.amount_cents * perYear(j.schedule)))} a year from you
              </div>
            )}
            {goals.map((g) => {
              const saved = goalSaved(d, g, t);
              const pct = g.target_cents ? Math.min(100, (saved / g.target_cents) * 100) : 0;
              return (
                <button class="lrow" key={g.id} style={{ padding: '12px 0 0' }} onClick={() => openSheet({ type: 'goal', goal: g })}>
                  <div class="grow">
                    <div class="row between" style={{ fontWeight: 700, fontSize: 14 }}>
                      <span>{g.name}</span>
                      <span class="amt">
                        {money(saved)} / {money(g.target_cents)}
                      </span>
                    </div>
                    <Bar pct={pct} color="#EC4899" />
                  </div>
                </button>
              );
            })}
            <div class="btn-row" style={{ marginTop: 14 }}>
              <button class="btn soft sm" onClick={() => openSheet({ type: 'txn', defaults: partnerDefaults(j.accountId) })}>
                Partner added money
              </button>
              <button class="btn soft sm" onClick={() => openSheet({ type: 'goal', goal: newJointGoal(j.accountId) })}>
                + Joint goal
              </button>
            </div>
            {j.history.length > 0 && (
              <>
                <div class="label" style={{ margin: '14px 0 4px' }}>
                  Contribution history
                </div>
                {j.history.slice(0, 6).map((x) => (
                  <div class="kv hist" key={x.id}>
                    <span>
                      {displayDate(x.date, t, false)} <span class="muted">· {x.kind === 'transfer' && x.to_account_id === j.accountId ? 'you' : x.kind === 'income' ? 'partner' : 'withdrawal'}</span>
                    </span>
                    <span class={'amt ' + (x.account_id === j.accountId && x.kind !== 'income' ? 'out' : 'in')}>
                      {x.account_id === j.accountId && x.kind !== 'income' ? '−' : '+'}
                      {money(x.amount_cents)}
                    </span>
                  </div>
                ))}
              </>
            )}
          </section>
        );
      })}
    </>
  );
}

function newJointGoal(accountId: string) {
  return { id: uid(), kind: 'joint' as const, name: '', target_cents: 0, saved_cents: 0, target_date: null, account_id: accountId, color: '#EC4899', icon: 'users', archived: false, updated_at: nowIso(), deleted: false };
}

/* ---------------- Money plan (Plan tab) ---------------- */

export function MoneyPlan() {
  const t = today.value;
  const d = db.value;
  const st = settings.value;
  const adv = savingsAdvice(d, t);
  const h = habits(d, t);
  const sugg = budgetSuggestions(d, t);
  const ef = emergencyFund(d, t);
  const [target, setTarget] = useState(st.savings_target_cents ? centsToInput(st.savings_target_cents) : '');
  const com = commitments(d, t);
  const perMonth = (type: string) => com.filter((c) => c.type === type).reduce((s, c) => s + c.perMonth, 0);
  const useBudget = (category_id: string, amount: number) => {
    const ex = d.budgets.find((b) => !b.deleted && b.category_id === category_id && b.period === 'week');
    upsert('budgets', ex ? { ...ex, amount_cents: amount } : { id: uid(), category_id, period: 'week', amount_cents: amount, updated_at: nowIso(), deleted: false });
    toast(`${catOf(category_id)?.name ?? 'Budget'}: ${money(amount)} a week`);
  };
  return (
    <div class="stack">
      <section class="card explain">
        <div class="row" style={{ gap: 12, alignItems: 'flex-start' }}>
          <Avatar icon="spark" color="var(--accent)" />
          <div class="grow" style={{ fontSize: 14, fontWeight: 550 }}>
            <b>How your plan works.</b> Each payday, your pay is split in order: <b>1.</b> this week's share of rent, loan and bills, <b>2.</b> savings, <b>3.</b> what's left is yours to spend. If pay is low, savings shrink first. Budgets are learned from your own spending — no one-size-fits-all percentages.
          </div>
        </div>
      </section>
      <WeekPlanCard detailed />

      <section class="card">
        <div class="card-h">
          <h2>Your commitments</h2>
          <button class="link" onClick={() => go('#/plan?tab=schedules')}>
            Recurring
          </button>
        </div>
        <div class="tiles" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
          <div>
            <div class="label">Bills & rent</div>
            <div class="amt v">{money(perMonth('bill'))}</div>
          </div>
          <div>
            <div class="label">Loans</div>
            <div class="amt v">{money(perMonth('loan'))}</div>
          </div>
          <div>
            <div class="label">Savings</div>
            <div class="amt v">{money(perMonth('savings'))}</div>
          </div>
        </div>
        <div class="muted" style={{ fontSize: 12.5, fontWeight: 600, marginTop: 8 }}>
          Per month on average · {money(com.reduce((s, c) => s + c.perWeek, 0))} a week
          {adv.typicalPay > 0 && <> · {Math.round((com.reduce((s, c) => s + c.perWeek, 0) / adv.typicalPay) * 100)}% of your usual pay</>}
        </div>
      </section>

      <section class="card">
        <div class="card-h">
          <h2>Personal savings</h2>
        </div>
        {adv.ready ? (
          <div style={{ fontSize: 14, fontWeight: 550, marginBottom: 12 }}>
            Usual pay <b class="amt">{money(adv.typicalPay)}</b> − commitments <b class="amt">{money(adv.commitmentsPerWeek)}</b> − everyday spending <b class="amt">{money(adv.everydayPerWeek)}</b> leaves about <b class="amt">{money(Math.max(0, adv.surplus))}</b> a week.{' '}
            {adv.suggested > 0 ? (
              <>
                Keeping <b class="amt">{money(adv.cushion)}</b> for a pricier week, we suggest saving <b class="amt in">{money(adv.suggested)}</b> a week ({money(Math.round(adv.suggested * 52.18))} a year).
              </>
            ) : (
              adv.surplus > 0 ? (
                <>Your spending swings by about ±{money(adv.cushion)} a week, so a big fixed amount could leave some weeks short. Start small — a regular amount you won't miss builds the habit; trimming one budget below frees up more.</>
              ) : (
                <>Right now there isn't a reliable surplus — trimming one category below would create one.</>
              )
            )}
          </div>
        ) : (
          <div class="muted" style={{ fontSize: 14, fontWeight: 550, marginBottom: 12 }}>
            After about {Math.max(1, adv.weeksNeeded)} more week{adv.weeksNeeded === 1 ? '' : 's'} of pay and spending, you'll get a savings amount worked out from your own numbers. You can set one yourself in the meantime.
          </div>
        )}
        <div class="row" style={{ gap: 8 }}>
          <div class="grow">
            <MoneyInput value={target} onInput={setTarget} placeholder={adv.suggested ? centsToInput(adv.suggested) : 'Weekly amount'} />
          </div>
          <button class="btn primary" onClick={() => (updateSettings({ savings_target_cents: toCents(target || '0') || 0 }), toast('Savings target saved'))}>
            Save
          </button>
          {adv.suggested > 0 && (
            <button class="btn soft" onClick={() => (setTarget(centsToInput(adv.suggested)), updateSettings({ savings_target_cents: adv.suggested }), toast('Using the suggested amount'))}>
              Use {moneyWhole(adv.suggested)}
            </button>
          )}
        </div>
        <div class="hint" style={{ marginTop: 6 }}>
          Weekly amount set aside from each pay in your plan. Leave empty to follow the suggestion. To move it automatically, add a savings transfer in Recurring.
        </div>
      </section>

      <section class="card">
        <div class="card-h">
          <h2>Smart budgets</h2>
          <button class="link" onClick={() => go('#/plan?tab=budgets')}>
            All budgets
          </button>
        </div>
        {!h.ready ? (
          <div>
            <div class="muted" style={{ fontSize: 14, fontWeight: 550, marginBottom: 10 }}>
              Learning your spending — {h.weeksOfData} of 3 weeks. Add everyday purchases as you go (or import a bank statement) and weekly budgets will be suggested from your real habits.
            </div>
            <Bar pct={(h.weeksOfData / 3) * 100} color="var(--accent)" />
          </div>
        ) : !sugg.length ? (
          <div class="muted">Not enough everyday spending yet to suggest budgets.</div>
        ) : (
          sugg.map((b) => {
            const c = catOf(b.category_id);
            const same = b.existing === b.amount;
            return (
              <div class="lrow" key={b.category_id} style={{ padding: '10px 0', cursor: 'default' }}>
                <Avatar icon={c?.icon ?? 'tag'} color={c?.color ?? '#999'} size="sm" />
                <div class="grow">
                  <div class="t1">
                    {c?.name ?? 'Category'} <span class="amt">{money(b.amount)}</span>
                    <span class="muted" style={{ fontWeight: 600 }}>
                      /wk
                    </span>
                  </div>
                  <div class="t2">
                    {b.reason}
                    {b.saving > 0 && <b class="in"> Saves ~{moneyWhole(b.saving)}/yr.</b>}
                  </div>
                </div>
                <button class={'btn sm ' + (same ? 'soft' : 'outline')} disabled={same} onClick={() => useBudget(b.category_id, b.amount)}>
                  {same ? 'Set' : b.existing != null ? 'Update' : 'Use'}
                </button>
              </div>
            );
          })
        )}
      </section>

      <section class="card">
        <div class="card-h">
          <h2>Emergency fund</h2>
          <select class="input" style={{ width: 'auto', padding: '6px 30px 6px 10px', fontSize: 13 }} value={String(ef.months)} onChange={(e) => updateSettings({ emergency_months: Number(e.currentTarget.value) })} aria-label="Months of essentials">
            {[1, 2, 3, 4, 6].map((m) => (
              <option key={m} value={m}>
                {m} month{m === 1 ? '' : 's'}
              </option>
            ))}
          </select>
        </div>
        {ef.monthlyEssentials > 0 ? (
          <>
            <div style={{ fontSize: 14, fontWeight: 550 }}>
              Your essentials (rent, loan, bills, groceries, transport) cost about <b class="amt">{money(ef.monthlyEssentials)}</b> a month. A {ef.months}-month cushion is <b class="amt">{money(ef.target)}</b>.
            </div>
            <div style={{ margin: '12px 0 6px' }}>
              <Bar pct={ef.pct} color="var(--in)" />
            </div>
            <div class="row between muted" style={{ fontSize: 12.5, fontWeight: 650 }}>
              <span>
                <span class="amt">{money(ef.saved)}</span> saved · covers {ef.monthsCovered.toFixed(1)} months
              </span>
              <span>{Math.round(ef.pct)}%</span>
            </div>
            {!ef.hasGoal && (
              <button class="btn soft" style={{ marginTop: 12 }} onClick={() => openSheet({ type: 'goal', goal: { id: uid(), kind: 'emergency', name: 'Emergency fund', target_cents: ef.target, saved_cents: 0, target_date: null, account_id: null, color: '#10B981', icon: 'shield', archived: false, updated_at: nowIso(), deleted: false } })}>
                Start my emergency fund
              </button>
            )}
          </>
        ) : (
          <div class="muted">Add your rent and bills to size your emergency fund.</div>
        )}
        <div class="hint" style={{ marginTop: 10 }}>
          Why: with a weekly pay that varies, a cushion means a short week never turns into debt. Build it before extra loan repayments.
        </div>
      </section>
    </div>
  );
}

/* ---------------- Home: progress strip ---------------- */

export function ProgressCard() {
  const t = today.value;
  const d = db.value;
  const loans = loanStatusList();
  const joint = jointSummaries(d, t);
  const personal = d.goals.filter((g) => !g.deleted && !g.archived && g.kind !== 'joint');
  if (!loans.length && !joint.length && !personal.length) return null;
  return (
    <section class="card flush">
      <div class="card-h">
        <h2>Progress</h2>
        <button class="link" onClick={() => go('#/plan?tab=goals')}>
          Savings
        </button>
      </div>
      {loans.map(({ loan }) => (
        <LoanTracker loan={loan} compact key={loan.id} />
      ))}
      <JointCards compact />
      {personal.slice(0, 3).map((g) => {
        const saved = goalSaved(d, g, t);
        const pct = g.target_cents ? Math.min(100, (saved / g.target_cents) * 100) : 0;
        return (
          <button class="lrow" key={g.id} onClick={() => openSheet({ type: 'goal', goal: g })}>
            <Ring pct={pct} size={52} stroke={6} color={g.color} track="var(--surface-3)">
              <span style={{ fontSize: 11.5, fontWeight: 800 }}>{Math.round(pct)}%</span>
            </Ring>
            <div class="grow">
              <div class="t1">{g.name}</div>
              <div class="t2">{g.kind === 'emergency' ? 'Emergency fund' : 'Personal savings'} · {money(Math.max(0, g.target_cents - saved))} to go</div>
            </div>
            <div class="amt">{money(saved)}</div>
          </button>
        );
      })}
    </section>
  );
}
