import { useState } from 'preact/hooks';
import { db, today, settings, updateSettings } from '../../store/store';
import { syncState } from '../../store/sync';
import { safeToSpend, budgetStatuses, paydaySchedule, periodPrefs } from '../../lib/planner';
import { generateInsights, automaticSummaries } from '../../lib/insights';
import { activeAccounts, accountBalance, live } from '../../lib/ledger';
import { periodContaining } from '../../lib/periods';
import { addDays, diffDays, displayDate, relativeDay, todayAdelaide, WEEKDAYS_SHORT, weekday } from '../../lib/dates';
import { money, moneyWhole } from '../../lib/money';
import { projectSchedules } from '../../lib/schedule';
import { Icon } from '../icons';
import { Amount, Avatar, Bar, Ring } from '../components';
import { catOf, go, openSheet, txnVisual } from '../state';
import { confirmAllPending, projectedToTxn } from '../actions';
import type { Insight } from '../../lib/insights';

function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-AU', { hour: 'numeric', hour12: false, timeZone: 'Australia/Adelaide' }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function SyncButton() {
  const s = syncState.value;
  const icon = s === 'synced' || s === 'syncing' ? 'cloud' : 'cloud-off';
  const color = s === 'synced' ? 'var(--in)' : s === 'error' ? 'var(--out)' : s === 'syncing' ? 'var(--accent)' : 'var(--ink-3)';
  const label = { off: 'Saved on this device', 'signed-out': 'Signed out', syncing: 'Syncing…', synced: 'Synced', offline: 'Offline', error: 'Sync problem' }[s];
  return (
    <>
      <button class="icon-btn" aria-label={label} title={label} onClick={() => openSheet({ type: 'cloud' })} style={{ color }}>
        <Icon name={icon} />
      </button>
      <a class="icon-btn mobile-only" href="#/more" aria-label="More and settings" title="More & settings">
        <Icon name="settings" />
      </a>
    </>
  );
}

export function InsightCard({ i }: { i: Insight }) {
  const body = (
    <div class={'insight t-' + i.tone}>
      <div class="ico">
        <Icon name={i.icon} size={18} />
      </div>
      <div class="grow">
        <div class="t1">{i.title}</div>
        <div class="t2">{i.body}</div>
      </div>
      {i.link && <Icon name="chev-right" size={18} class="muted" />}
    </div>
  );
  return i.link ? (
    <a href={i.link} style={{ color: 'inherit' }}>
      {body}
    </a>
  ) : (
    body
  );
}

function Hero() {
  const [open, setOpen] = useState(false);
  const d = db.value;
  const t = today.value;
  const s = safeToSpend(d, t);
  const pay = paydaySchedule(d);
  const cycleDays = s.nextPayday && s.lastPayday ? diffDays(s.nextPayday, s.lastPayday) : 7;
  const elapsed = cycleDays - s.daysToPayday;
  const [dollars, cents] = money(Math.abs(s.safe)).split('.');
  const negative = s.safe < 0;
  return (
    <section class="hero" aria-label="Safe to spend">
      <div class="hero-label">
        <Icon name="wallet" size={15} /> Safe to spend{pay ? ' until payday' : ' this week'}
      </div>
      <div class="hero-amt" style={{ paddingRight: 92 }}>
        {negative ? '−' : ''}
        {dollars}
        <span class="cents">.{cents}</span>
      </div>
      <div class="hero-sub">
        {negative ? (
          <>Your upcoming bills are more than your spendable balance.</>
        ) : (
          <>
            About <b class="num">{moneyWhole(s.perDay)}</b> a day for {s.daysToPayday} day{s.daysToPayday === 1 ? '' : 's'}
          </>
        )}
      </div>
      {pay && s.nextPayday && (
        <div class="hero-ring">
          <Ring pct={(elapsed / cycleDays) * 100} color="#7CF5C8">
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
            <Icon name="briefcase" size={14} /> Payday {relativeDay(s.nextPayday, t)}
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
          {s.lines.map((l) => (
            <div class="row between" key={l.label}>
              <div>
                <div style={{ fontWeight: 650 }}>{l.label}</div>
                {l.detail && <div style={{ opacity: 0.6, fontSize: 12 }}>{l.detail}</div>}
              </div>
              <span class="amt">{l.cents < 0 ? '−' : ''}{money(Math.abs(l.cents))}</span>
            </div>
          ))}
          <div class="row between total">
            <span>Safe to spend</span>
            <span class="amt">{money(s.safe)}</span>
          </div>
        </div>
      )}
    </section>
  );
}

function ComingUp() {
  const d = db.value;
  const t = today.value;
  const ids = new Set(d.transactions.map((x) => x.id));
  const proj = projectSchedules(d.schedules, ids, t, addDays(t, 10));
  const future = live(d.transactions).filter((x) => x.date > t && x.date <= addDays(t, 10));
  const items = [...proj.map((p) => ({ key: p.id, date: p.date, name: p.schedule.name, cents: p.amount_cents, kind: p.kind, varies: p.schedule.amount_varies, catId: p.schedule.category_id, p })), ...future.map((x) => ({ key: x.id, date: x.date, name: x.payee || txnVisual(x).name, cents: x.amount_cents, kind: x.kind, varies: false, catId: x.category_id, txn: x }))].sort((a, b) => (a.date < b.date ? -1 : 1));
  return (
    <section class="card flush">
      <div class="card-h">
        <h2>Coming up</h2>
        <button class="link" onClick={() => go('#/plan?tab=calendar')}>
          Calendar
        </button>
      </div>
      {!items.length && <div class="empty" style={{ padding: '14px 18px 18px' }}>Nothing scheduled in the next 10 days.</div>}
      {items.slice(0, 7).map((it) => {
        const v = txnVisual({ kind: it.kind, category_id: it.catId });
        const days = diffDays(it.date, t);
        return (
          <button
            class="lrow"
            key={it.key}
            onClick={() => ('p' in it && it.p ? openSheet({ type: 'txn', txn: projectedToTxn(it.p), defaults: { status: 'confirmed' } }) : 'txn' in it && it.txn ? openSheet({ type: 'txn', txn: it.txn }) : null)}
          >
            <Avatar icon={v.icon} color={v.color} />
            <div class="grow">
              <div class="t1">{it.name}</div>
              <div class="t2">
                <span class={days <= 2 ? 'warn' : ''} style={{ fontWeight: days <= 2 ? 700 : 500 }}>
                  {relativeDay(it.date, t)}
                </span>{' '}
                · {it.varies ? 'estimate' : 'expected'}
              </div>
            </div>
            <div class="amt" style={{ color: it.kind === 'income' ? 'var(--in)' : undefined }}>
              {it.kind === 'income' ? '+' : it.kind === 'expense' ? '−' : ''}
              {money(it.cents)}
            </div>
          </button>
        );
      })}
    </section>
  );
}

function PayWeek() {
  const d = db.value;
  const t = today.value;
  const prefs = periodPrefs(d);
  const wk = periodContaining('week', t, prefs);
  const tx = live(d.transactions).filter((x) => x.kind === 'expense' && x.date >= wk.start && x.date <= wk.end);
  const spent = tx.reduce((s, x) => s + x.amount_cents, 0);
  const everyday = tx.filter((x) => x.source !== 'schedule').reduce((s, x) => s + x.amount_cents, 0);
  const days = Array.from({ length: 7 }, (_, i) => addDays(wk.start, i));
  const perDay = days.map((day) => tx.filter((x) => x.date === day && x.source !== 'schedule').reduce((s, x) => s + x.amount_cents, 0));
  const max = Math.max(1, ...perDay);
  const budgets = budgetStatuses(d, t).filter((b) => b.budget.period === 'week');
  const bTotal = budgets.reduce((s, b) => s + b.limit, 0);
  const bSpent = budgets.reduce((s, b) => s + b.spent, 0);
  // average everyday spend for previous 6 weeks (comparison)
  let prevTotal = 0;
  let weeks = 0;
  for (let i = 1; i <= 6; i++) {
    const s0 = addDays(wk.start, -7 * i);
    const e0 = addDays(s0, 6);
    const w = live(d.transactions).filter((x) => x.kind === 'expense' && x.source !== 'schedule' && x.date >= s0 && x.date <= e0);
    if (w.length) {
      prevTotal += w.reduce((s, x) => s + x.amount_cents, 0);
      weeks++;
    }
  }
  const avg = weeks ? Math.round(prevTotal / weeks) : 0;
  return (
    <section class="card">
      <div class="card-h">
        <h2>This pay week</h2>
        <button class="link" onClick={() => go('#/insights?p=week')}>
          Details
        </button>
      </div>
      <div class="row between" style={{ alignItems: 'flex-end' }}>
        <div>
          <div class="muted" style={{ fontSize: 12.5, fontWeight: 700 }}>
            Everyday spending
          </div>
          <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: '-0.03em' }} class="amt">
            {money(everyday)}
          </div>
          <div class="muted" style={{ fontSize: 12.5, fontWeight: 600 }}>
            {avg ? (
              <>
                usual week <span class="amt">{money(avg)}</span>
              </>
            ) : (
              <>
                {money(spent)} incl. bills
              </>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end', height: 64 }} aria-hidden="true">
          {days.map((day, i) => (
            <div key={day} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
              <div style={{ width: 14, height: 46, borderRadius: 6, background: 'var(--surface-3)', display: 'flex', alignItems: 'flex-end', overflow: 'hidden' }}>
                <div style={{ width: '100%', height: `${(perDay[i] / max) * 100}%`, background: day === t ? 'var(--accent)' : day > t ? 'transparent' : 'color-mix(in srgb, var(--accent) 45%, transparent)', borderRadius: 6 }} />
              </div>
              <span style={{ fontSize: 10, fontWeight: 700, color: day === t ? 'var(--accent)' : 'var(--ink-3)' }}>{WEEKDAYS_SHORT[weekday(day)][0]}</span>
            </div>
          ))}
        </div>
      </div>
      {bTotal > 0 && (
        <div style={{ marginTop: 14 }}>
          <div class="row between" style={{ fontSize: 13, fontWeight: 650, marginBottom: 6 }}>
            <span class="ink2">Weekly budgets</span>
            <span class="amt">
              {money(bSpent)} / {money(bTotal)}
            </span>
          </div>
          <Bar pct={(bSpent / bTotal) * 100} color={bSpent > bTotal ? 'var(--out)' : bSpent > bTotal * 0.8 ? 'var(--warn)' : 'var(--in)'} />
        </div>
      )}
    </section>
  );
}

function Accounts() {
  const d = db.value;
  const accs = activeAccounts(d);
  if (!accs.length) return null;
  return (
    <section class="card flush">
      <div class="card-h">
        <h2>Accounts</h2>
        <button class="link" onClick={() => go('#/more')}>
          Manage
        </button>
      </div>
      {accs.map((a) => (
        <button class="lrow" key={a.id} onClick={() => openSheet({ type: 'reconcile', account: a })}>
          <Avatar icon={a.type === 'savings' ? 'piggy' : a.type === 'credit' ? 'wallet' : 'bank'} color={a.color} size="sm" />
          <div class="grow">
            <div class="t1">{a.name}</div>
            <div class="t2">{a.include_in_spendable ? 'Spendable' : 'Not in safe-to-spend'} · tap to match your bank</div>
          </div>
          <Amount cents={accountBalance(d, a, today.value)} />
        </button>
      ))}
    </section>
  );
}

export function Home() {
  const d = db.value;
  const t = today.value;
  const prefs = periodPrefs(d);
  const per = periodContaining('month', t, prefs);
  const insights = generateInsights(d, t, per).filter((i) => i.id !== 'pending');
  const summaries = automaticSummaries(d, t);
  const pending = live(d.transactions).filter((x) => x.status === 'pending' && x.date <= t);
  const st = settings.value;
  return (
    <div class="page wide">
      <div class="topbar">
        <div class="grow">
          <div class="sub">{displayDate(todayAdelaide(), t)}</div>
          <h1>{greeting()}</h1>
        </div>
        <button class="icon-btn" aria-label={st.hide_amounts ? 'Show amounts' : 'Hide amounts'} onClick={() => updateSettings({ hide_amounts: !st.hide_amounts })}>
          <Icon name={st.hide_amounts ? 'eye-off' : 'eye'} />
        </button>
        <SyncButton />
      </div>
      <div class="grid-2">
        <div class="stack">
          <Hero />
          {pending.length > 0 && (
            <div class="banner">
              <Icon name="check" size={18} class="pend" />
              <div class="grow">
                <b>{pending.length}</b> automatic {pending.length === 1 ? 'entry' : 'entries'} to confirm
                <div class="muted" style={{ fontSize: 12.5 }}>{pending.slice(0, 2).map((p) => p.payee).join(', ')}</div>
              </div>
              <button class="btn sm outline" onClick={() => go('#/activity?filter=pending')}>
                Review
              </button>
              {pending.every((p) => !d.schedules.find((s) => s.id === p.schedule_id)?.amount_varies) && (
                <button class="btn sm primary" onClick={confirmAllPending}>
                  Confirm
                </button>
              )}
            </div>
          )}
          <ComingUp />
          {insights.length > 0 && (
            <div>
              <div class="section-title">For you</div>
              <div class="h-scroll">
                {insights.slice(0, 6).map((i) => (
                  <InsightCard i={i} key={i.id} />
                ))}
              </div>
            </div>
          )}
        </div>
        <div class="stack">
          <PayWeek />
          {summaries.map((s) => {
            const top = s.topCategory ? catOf(s.topCategory.id) : undefined;
            return (
              <section class="card" key={s.title}>
                <div class="card-h">
                  <h2>{s.title}</h2>
                  <span class="muted" style={{ fontSize: 12.5, fontWeight: 650 }}>
                    {displayDate(s.period.start, t, false)} – {displayDate(s.period.end, t, false)}
                  </span>
                </div>
                <div class="tiles" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
                  <div>
                    <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>In</div>
                    <div class="amt in" style={{ fontWeight: 800, fontSize: 17 }}>{money(s.income)}</div>
                  </div>
                  <div>
                    <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>Out</div>
                    <div class="amt" style={{ fontWeight: 800, fontSize: 17 }}>{money(s.expenses)}</div>
                  </div>
                  <div>
                    <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>Saved</div>
                    <div class={'amt ' + (s.net >= 0 ? 'in' : 'out')} style={{ fontWeight: 800, fontSize: 17 }}>{money(s.net)}</div>
                  </div>
                </div>
                <div class="muted" style={{ fontSize: 13, marginTop: 10, fontWeight: 550 }}>
                  {top && s.topCategory && (
                    <>
                      Biggest: <b class="ink2">{top.name}</b> <span class="amt">{money(s.topCategory.cents)}</span>.{' '}
                    </>
                  )}
                  {s.vsPrevious !== 0 && (
                    <>
                      Spending {s.vsPrevious > 0 ? 'up' : 'down'} <b class={s.vsPrevious > 0 ? 'out' : 'in'}>{Math.abs(Math.round(s.vsPrevious))}%</b> on the period before.
                    </>
                  )}
                </div>
              </section>
            );
          })}
          <Accounts />
          {syncState.value === 'off' && (
            <button class="banner" style={{ border: 0, textAlign: 'left', background: 'var(--accent-soft)' }} onClick={() => openSheet({ type: 'cloud' })}>
              <Icon name="cloud" size={18} />
              <div class="grow">
                Turn on cloud sync
                <div class="muted" style={{ fontSize: 12.5 }}>Back up automatically, use any device, and let bills add themselves overnight.</div>
              </div>
              <Icon name="chev-right" size={18} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
