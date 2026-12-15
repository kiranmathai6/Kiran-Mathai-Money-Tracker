import { useState } from 'preact/hooks';
import { db, today } from '../../store/store';
import { addDays, addMonths, displayDate, displayMonth, endOfMonth, relativeDay, startOfMonth, startOfWeek, WEEKDAYS_SHORT } from '../../lib/dates';
import { money, moneyCompact } from '../../lib/money';
import { describeFrequency, nextOccurrence, perYear } from '../../lib/schedule';
import { budgetStatuses, goalPlan, project, projectLoan, settingsOf } from '../../lib/planner';
import { JointCards, LoanTracker, MoneyPlan } from './Money';
import { live } from '../../lib/ledger';
import { Icon } from '../icons';
import { Avatar, Bar, Empty, Ring, Seg } from '../components';
import { catOf, go, openSheet, route, txnVisual } from '../state';
import { SyncButton } from './Home';
import { TxnRow } from './Activity';
import { SplitwiseTab } from './Splitwise';
import { projectedToTxn } from '../actions';
import type { Loan, Schedule } from '../../lib/types';
import { nowIso, uid } from '../../store/store';

function newDebt(name: string): Loan {
  return { id: uid(), name, mode: 'fixed', total_cents: 0, prior_paid_cents: 0, prior_paid_date: null, balance_cents: 0, balance_date: today.value, annual_rate: 0, repayment_cents: 0, repayment_freq: 'monthly', schedule_id: null, archived: false, updated_at: nowIso(), deleted: false };
}

type PlanTab = 'calendar' | 'schedules' | 'money' | 'budgets' | 'goals' | 'loans' | 'split';

export const SCHEDULE_PRESETS: { label: string; icon: string; preset: Partial<Schedule> }[] = [
  { label: 'Salary / pay', icon: 'briefcase', preset: { tag: 'salary', kind: 'income', name: 'Salary', freq: 'weekly', amount_varies: true, auto_confirm: false, is_payday: true } },
  { label: 'Rent', icon: 'home', preset: { tag: 'rent', kind: 'expense', name: 'Rent', freq: 'weekly', interval: 2, auto_confirm: true } },
  { label: 'Bill', icon: 'bolt', preset: { tag: 'bill', kind: 'expense', freq: 'monthly', auto_confirm: false } },
  { label: 'Subscription', icon: 'repeat', preset: { tag: 'subscription', kind: 'expense', freq: 'monthly', auto_confirm: true } },
  { label: 'Insurance', icon: 'shield', preset: { tag: 'insurance', kind: 'expense', freq: 'monthly', auto_confirm: true } },
  { label: 'Loan repayment', icon: 'bank', preset: { tag: 'loan', kind: 'expense', freq: 'monthly', auto_confirm: true } },
  { label: 'Savings transfer', icon: 'piggy', preset: { tag: 'savings', kind: 'transfer', name: 'Savings', freq: 'weekly', auto_confirm: true, set_aside: false } },
  { label: 'Other income', icon: 'plus', preset: { tag: 'other', kind: 'income', freq: 'monthly', auto_confirm: false } },
];

function Calendar() {
  const t = today.value;
  const d = db.value;
  const [month, setMonth] = useState(startOfMonth(t));
  const [sel, setSel] = useState(t);
  const ws = settingsOf(d)?.week_start ?? 1;
  const gridStart = startOfWeek(month, ws);
  const monthEnd = endOfMonth(month);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i)).filter((x, i) => i < 35 || x <= addDays(startOfWeek(monthEnd, ws), 6));
  const proj = project(d, t, cells[cells.length - 1]);
  const tx = live(d.transactions).filter((x) => x.date >= cells[0] && x.date <= cells[cells.length - 1]);
  const info = (day: string) => {
    const a = tx.filter((x) => x.date === day);
    const p = proj.filter((x) => x.date === day);
    const net = a.reduce((s, x) => s + (x.kind === 'income' ? x.amount_cents : x.kind === 'expense' ? -x.amount_cents : 0), 0) + p.reduce((s, x) => s + (x.kind === 'income' ? x.amount_cents : x.kind === 'expense' ? -x.amount_cents : 0), 0);
    return { inc: a.some((x) => x.kind === 'income') || p.some((x) => x.kind === 'income'), exp: a.some((x) => x.kind === 'expense'), exp2: p.some((x) => x.kind !== 'income'), net, count: a.length + p.length };
  };
  const selTx = tx.filter((x) => x.date === sel);
  const selProj = proj.filter((x) => x.date === sel);
  const dows = Array.from({ length: 7 }, (_, i) => WEEKDAYS_SHORT[(ws + i) % 7]);
  return (
    <div class="stack">
      <section class="card">
        <div class="row between" style={{ marginBottom: 10 }}>
          <button class="icon-btn" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1, 1))}>
            <Icon name="chev-left" />
          </button>
          <div style={{ fontWeight: 800, fontSize: 16 }}>{displayMonth(month)}</div>
          <button class="icon-btn" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1, 1))}>
            <Icon name="chev-right" />
          </button>
        </div>
        <div class="cal">
          {dows.map((w) => (
            <div class="dow" key={w}>
              {w}
            </div>
          ))}
          {cells.map((day) => {
            const i = info(day);
            return (
              <button key={day} class={(day.slice(0, 7) !== month.slice(0, 7) ? 'other ' : '') + (day === t ? 'today ' : '') + (day === sel ? 'sel' : '')} onClick={() => setSel(day)} aria-label={displayDate(day, t)}>
                <span>{Number(day.slice(8))}</span>
                <span class="dots">
                  {i.inc && <i style={{ background: 'var(--in)' }} />}
                  {i.exp && <i style={{ background: 'var(--out)' }} />}
                  {i.exp2 && <i style={{ background: 'var(--pending)' }} />}
                </span>
                {i.count > 0 && Math.abs(i.net) >= 100 && (
                  <span class="net num" style={{ color: day === sel ? 'inherit' : i.net > 0 ? 'var(--in)' : 'var(--ink-3)' }}>
                    {moneyCompact(i.net).replace('$', '')}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div class="legend" style={{ marginTop: 12 }}>
          <span>
            <i style={{ background: 'var(--in)' }} />
            Income
          </span>
          <span>
            <i style={{ background: 'var(--out)' }} />
            Spent
          </span>
          <span>
            <i style={{ background: 'var(--pending)' }} />
            Expected
          </span>
        </div>
      </section>
      <section class="card flush">
        <div class="card-h">
          <h2>{relativeDay(sel, t) === displayDate(sel, t) ? displayDate(sel, t) : `${relativeDay(sel, t)}, ${displayDate(sel, t, false)}`}</h2>
          <button class="link" onClick={() => openSheet({ type: 'txn', defaults: { date: sel } })}>
            + Add
          </button>
        </div>
        {!selTx.length && !selProj.length && <div class="empty" style={{ padding: '10px 18px 18px' }}>Nothing on this day.</div>}
        {selProj.map((p) => {
          const v = p.kind === 'transfer' ? { icon: 'piggy', color: '#EC4899' } : txnVisual({ kind: p.kind, category_id: p.schedule.category_id });
          return (
            <button class="lrow" key={p.id} onClick={() => (p.schedule.is_payday && p.schedule.amount_varies ? openSheet({ type: 'pay', entry: projectedToTxn(p, 'pending') }) : openSheet({ type: 'txn', txn: projectedToTxn(p) }))}>
              <Avatar icon={v.icon} color={v.color} />
              <div class="grow">
                <div class="t1">{p.schedule.name}</div>
                <div class="t2">{describeFrequency(p.schedule)}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                {p.schedule.amount_varies && !p.amount_cents ? (
                  <div class="muted" style={{ fontSize: 13, fontWeight: 700 }}>Enter on the day</div>
                ) : (
                  <div class="amt" style={{ color: p.kind === 'income' ? 'var(--in)' : undefined }}>
                    {p.kind === 'income' ? '+' : '−'}
                    {money(p.amount_cents)}
                  </div>
                )}
                <span class="badge expected">{p.kind === 'transfer' ? 'Savings' : 'Expected'}</span>
              </div>
            </button>
          );
        })}
        {selTx.map((x) => (
          <TxnRow t={x} key={x.id} />
        ))}
      </section>
    </div>
  );
}

export function ScheduleRow({ s }: { s: Schedule }) {
  const t = today.value;
  const v = s.kind === 'transfer' ? { icon: 'piggy', color: '#14B8A6' } : txnVisual({ kind: s.kind, category_id: s.category_id });
  const next = nextOccurrence(s, addDays(t, -1));
  const ended = s.end_date && s.end_date < t;
  return (
    <button class="lrow" onClick={() => openSheet({ type: 'schedule', schedule: s })} style={{ opacity: s.paused || ended ? 0.6 : 1 }}>
      <Avatar icon={v.icon} color={v.color} />
      <div class="grow">
        <div class="t1">
          {s.name} {s.is_payday && <span class="badge in">Payday</span>}
        </div>
        <div class="t2">
          {describeFrequency(s)}
          {ended ? ' · ended' : next ? ` · next ${relativeDay(next, t).toLowerCase() === 'today' ? 'today' : displayDate(next, t)}` : ''}
        </div>
      </div>
      <div style={{ textAlign: 'right' }}>
        <div class="amt" style={{ color: s.kind === 'income' ? 'var(--in)' : undefined }}>
          {s.amount_varies && !s.amount_cents ? 'Varies' : (s.amount_varies ? '~' : '') + money(s.amount_cents)}
        </div>
        {s.paused ? <span class="badge paused">Paused</span> : s.amount_varies ? <span class="badge pending">You enter it</span> : s.auto_confirm ? <span class="muted" style={{ fontSize: 11, fontWeight: 650 }}>auto</span> : <span class="muted" style={{ fontSize: 11, fontWeight: 650 }}>confirm</span>}
      </div>
    </button>
  );
}

function Schedules() {
  const d = db.value;
  const list = d.schedules.filter((s) => !s.deleted);
  const active = list.filter((s) => !s.paused && !(s.end_date && s.end_date < today.value));
  const monthly = (kind: string) => active.filter((s) => s.kind === kind).reduce((sum, s) => sum + (s.amount_cents * perYear(s)) / 12, 0);
  const inc = monthly('income');
  const out = monthly('expense');
  const sav = monthly('transfer');
  const groups: [string, Schedule[]][] = [
    ['Income', list.filter((s) => s.kind === 'income')],
    ['Bills & payments', list.filter((s) => s.kind === 'expense')],
    ['Savings & transfers', list.filter((s) => s.kind === 'transfer')],
  ];
  return (
    <div class="stack">
      <section class="card">
        <div class="muted" style={{ fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>
          Your regular money, per month (average)
        </div>
        <div class="tiles" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
          <div>
            <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>
              In
            </div>
            <div class="amt in" style={{ fontWeight: 800, fontSize: 18 }}>
              {money(Math.round(inc))}
            </div>
          </div>
          <div>
            <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>
              Committed
            </div>
            <div class="amt" style={{ fontWeight: 800, fontSize: 18 }}>
              {money(Math.round(out + sav))}
            </div>
          </div>
          <div>
            <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>
              Left over
            </div>
            <div class={'amt ' + (inc - out - sav >= 0 ? '' : 'out')} style={{ fontWeight: 800, fontSize: 18 }}>
              {money(Math.round(inc - out - sav))}
            </div>
          </div>
        </div>
        {inc > 0 && (
          <div style={{ marginTop: 12 }}>
            <Bar pct={((out + sav) / inc) * 100} color={out + sav > inc ? 'var(--out)' : 'var(--accent)'} />
            <div class="muted" style={{ fontSize: 12, marginTop: 6, fontWeight: 600 }}>
              {Math.round(((out + sav) / inc) * 100)}% of your regular income is already committed.
            </div>
          </div>
        )}
      </section>
      <div class="chips">
        {SCHEDULE_PRESETS.map((p) => (
          <button key={p.label} class="chip" onClick={() => openSheet({ type: 'schedule', preset: p.preset })}>
            <span class="row" style={{ gap: 6 }}>
              <Icon name={p.icon} size={15} /> {p.label}
            </span>
          </button>
        ))}
      </div>
      {!list.length && (
        <section class="card">
          <Empty icon="repeat" text="Add your salary, rent and regular bills once — they'll appear automatically from then on." />
        </section>
      )}
      {groups.map(([title, items]) =>
        items.length ? (
          <section class="card flush" key={title}>
            <div class="card-h">
              <h2>{title}</h2>
              <span class="muted" style={{ fontSize: 12.5, fontWeight: 650 }}>
                {items.length}
              </span>
            </div>
            {items
              .sort((a, b) => Number(a.paused) - Number(b.paused) || b.amount_cents - a.amount_cents)
              .map((s) => (
                <ScheduleRow s={s} key={s.id} />
              ))}
          </section>
        ) : null,
      )}
    </div>
  );
}

function Budgets() {
  const d = db.value;
  const st = budgetStatuses(d, today.value);
  return (
    <div class="stack">
      <section class="card flush">
        <div class="card-h">
          <h2>Budgets</h2>
          <button class="link" onClick={() => openSheet({ type: 'budget' })}>
            + New
          </button>
        </div>
        {!st.length && <Empty icon="target" text="Set a limit for categories like Dining Out or Shopping — per pay week, fortnight or month. You'll get a heads-up at 80%." />}
        {st.map((b) => {
          const c = catOf(b.budget.category_id);
          const color = b.state === 'over' ? 'var(--out)' : b.state === 'warn' ? 'var(--warn)' : 'var(--in)';
          const left = b.limit - b.spent;
          return (
            <button class="lrow" key={b.budget.id} onClick={() => openSheet({ type: 'budget', budget: b.budget })} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
              <div class="row">
                <Avatar icon={c?.icon ?? 'tag'} color={c?.color ?? '#999'} size="sm" />
                <div class="grow">
                  <div class="t1">{c?.name ?? 'Category'}</div>
                  <div class="t2">
                    per {b.budget.period === 'week' ? 'pay week' : b.budget.period} · {b.daysLeft} day{b.daysLeft === 1 ? '' : 's'} left
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div class="amt">
                    {money(b.spent)} <span class="muted">/ {money(b.limit)}</span>
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 700, color }}>{left >= 0 ? `${money(left)} left` : `${money(-left)} over`}</div>
                </div>
              </div>
              <Bar pct={b.pct} color={color} />
            </button>
          );
        })}
      </section>
    </div>
  );
}

function Goals() {
  const d = db.value;
  const t = today.value;
  const goals = d.goals.filter((g) => !g.deleted && !g.archived && g.kind !== 'joint');
  return (
    <div class="stack">
      <div class="section-title" style={{ margin: '0 4px' }}>
        Joint savings
      </div>
      <JointCards />
      <div class="section-title" style={{ margin: '6px 4px 0' }}>
        Personal savings
      </div>
      <section class="card flush">
        <div class="card-h">
          <h2>Your goals</h2>
          <button class="link" onClick={() => openSheet({ type: 'goal' })}>
            + New
          </button>
        </div>
        {!goals.length && <Empty icon="piggy" text="Saving for something? Add a goal and a date — the app works out how much to put aside each payday. Start with an emergency fund (see Money plan)." />}
        {!goals.some((g) => g.icon === 'plane') && (
          <div style={{ padding: '4px 18px 14px' }}>
            <button
              class="btn soft block"
              onClick={() => openSheet({ type: 'goal', goal: { id: uid(), kind: 'personal', name: 'Trip', target_cents: 0, saved_cents: 0, target_date: endOfMonth(t), account_id: null, color: '#06B6D4', icon: 'plane', archived: false, updated_at: nowIso(), deleted: false } })}
            >
              <Icon name="plane" size={16} /> Plan a trip
            </button>
          </div>
        )}
        {goals.map((g) => {
          const p = goalPlan(d, g, t);
          return (
            <button class="lrow" key={g.id} onClick={() => openSheet({ type: 'goal', goal: g })}>
              <Ring pct={p.pct} size={52} stroke={6} color={g.color} track="var(--surface-3)">
                <span style={{ fontSize: 11.5, fontWeight: 800 }}>{Math.round(p.pct)}%</span>
              </Ring>
              <div class="grow">
                <div class="t1">
                  {g.name} {g.kind === 'emergency' && <span class="badge in">Emergency</span>}
                </div>
                <div class="t2">
                  {p.done ? 'Reached — well done!' : p.perPay ? `${money(p.perPay)} per payday to reach it by ${displayDate(g.target_date!, t, false)}` : `${money(p.remaining)} to go`}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div class="amt">{money(g.saved_cents)}</div>
                <div class="muted amt" style={{ fontSize: 12 }}>
                  of {money(g.target_cents)}
                </div>
              </div>
            </button>
          );
        })}
      </section>
    </div>
  );
}

function Loans() {
  const d = db.value;
  const fixed = d.loans.filter((l) => !l.deleted && !l.archived && l.mode === 'fixed');
  const loans = d.loans.filter((l) => !l.deleted && !l.archived && l.mode !== 'fixed');
  return (
    <div class="stack">
      {fixed.map((l) => (
        <LoanTracker loan={l} key={l.id} />
      ))}
      {(loans.length > 0 || !fixed.length) && (
        <section class="card flush">
          <div class="card-h">
            <h2>{fixed.length ? 'Other loans' : 'Loans & debts'}</h2>
          </div>
          {!loans.length && <Empty icon="bank" text="Track money you owe: a set amount to repay (like a loan from family), or a loan with interest (car, personal, credit card)." />}
          {loans.map((l) => {
            const p = projectLoan(l, today.value);
            return (
              <button class="lrow" key={l.id} onClick={() => openSheet({ type: 'loan', loan: l })}>
                <Avatar icon="bank" color="#8B5CF6" />
                <div class="grow">
                  <div class="t1">{l.name}</div>
                  <div class="t2">{p.neverPaysOff ? 'Repayments don’t cover the interest' : p.payoffDate ? `Paid off ${displayMonth(p.payoffDate)} · ${money(p.totalInterest)} interest to go` : 'Paid off'}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div class="amt">{money(p.currentBalance)}</div>
                  <div class="muted" style={{ fontSize: 12, fontWeight: 650 }}>
                    {l.annual_rate}% p.a.
                  </div>
                </div>
              </button>
            );
          })}
        </section>
      )}
      <div class="stack" style={{ gap: 8 }}>
        <button class="btn soft block" onClick={() => openSheet({ type: 'loan-fixed' })}>
          <Icon name="plus" size={16} /> Loan with a set amount to repay
        </button>
        <button class="btn soft block" onClick={() => openSheet({ type: 'loan-fixed', flexible: true, loan: newDebt('') })}>
          <Icon name="plus" size={16} /> Money I owe, paid off whenever I can
        </button>
        <button class="btn soft block" onClick={() => go('#/plan?tab=split')}>
          <Icon name="users" size={16} /> Shared bills with friends (Splitwise)
        </button>
        <button class="btn soft block" onClick={() => openSheet({ type: 'loan' })}>
          <Icon name="plus" size={16} /> Loan with interest
        </button>
      </div>
    </div>
  );
}

export function Plan() {
  const tab = (route.value.params.get('tab') as PlanTab) || 'calendar';
  const set = (v: PlanTab) => go('#/plan?tab=' + v);
  return (
    <div class="page">
      <div class="topbar">
        <h1>Plan</h1>
        <SyncButton />
      </div>
      <div style={{ marginBottom: 14 }}>
        <Seg
          scroll
          value={tab}
          onChange={set}
          options={[
            { value: 'calendar', label: 'Calendar' },
            { value: 'money', label: 'Money plan' },
            { value: 'schedules', label: 'Recurring' },
            { value: 'budgets', label: 'Budgets' },
            { value: 'goals', label: 'Savings' },
            { value: 'loans', label: 'Loans' },
            { value: 'split', label: 'Splitwise' },
          ]}
        />
      </div>
      {tab === 'calendar' && <Calendar />}
      {tab === 'schedules' && <Schedules />}
      {tab === 'money' && <MoneyPlan />}
      {tab === 'budgets' && <Budgets />}
      {tab === 'goals' && <Goals />}
      {tab === 'loans' && <Loans />}
      {tab === 'split' && <SplitwiseTab />}
    </div>
  );
}
