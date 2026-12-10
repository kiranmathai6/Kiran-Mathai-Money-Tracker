import { useState } from 'preact/hooks';
import { db, today, settings } from '../../store/store';
import { buckets, periodContaining, periodLabel, shiftPeriod, type Period, type PeriodType } from '../../lib/periods';
import { totalsBetween, live } from '../../lib/ledger';
import { compareCategories, comparableEnd, generateInsights, unusualTransactions } from '../../lib/insights';
import { forecast, periodPrefs } from '../../lib/planner';
import { displayDate, isValidISODate } from '../../lib/dates';
import { money, moneyCompact } from '../../lib/money';
import { normalisePayee } from '../../lib/categorise';
import { Icon } from '../icons';
import { Avatar, Bars, Donut, Empty, Line, Seg } from '../components';
import { catOf, go, route } from '../state';
import { InsightCard, SyncButton } from './Home';

const TYPES: { value: PeriodType; label: string }[] = [
  { value: 'week', label: 'Week' },
  { value: 'fortnight', label: 'Fortnight' },
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
  { value: 'fy', label: 'Fin. year' },
  { value: 'custom', label: 'Custom' },
];

function delta(cur: number, prev: number) {
  if (!prev) return null;
  return ((cur - prev) / prev) * 100;
}

function Spending({ per, setPer }: { per: Period; setPer: (p: Period) => void }) {
  const d = db.value;
  const t = today.value;
  const prefs = periodPrefs(d);
  const tot = totalsBetween(d.transactions, per.start, per.end);
  const prevPer = shiftPeriod(per, -1, prefs);
  const prev = totalsBetween(d.transactions, prevPer.start, comparableEnd(prevPer, per, t));
  const bks = buckets(per);
  const inc = bks.map((b) => totalsBetween(d.transactions, b.start, b.end).income);
  const exp = bks.map((b) => totalsBetween(d.transactions, b.start, b.end).expenses);
  const rows = compareCategories(d.transactions, per, prefs, 4, t).filter((r) => r.current > 0);
  const donut = rows.slice(0, 8).map((r) => ({ value: r.current, color: catOf(r.category_id)?.color ?? '#94A3B8', label: catOf(r.category_id)?.name ?? 'Uncategorised' }));
  if (rows.length > 8) donut.push({ value: rows.slice(8).reduce((s, r) => s + r.current, 0), color: '#CBD5E1', label: 'Other' });
  const insights = generateInsights(d, t, per).filter((i) => !['pending', 'low', 'subs'].includes(i.id));
  const unusual = unusualTransactions(d, per.start, per.end);
  // history: the last 6 periods of this type (great for fortnight / month comparisons)
  const history: Period[] = [];
  let h = per;
  for (let i = 0; i < 6; i++) {
    history.unshift(h);
    h = shiftPeriod(h, -1, prefs);
  }
  const hist = history.map((p) => ({ p, ...totalsBetween(d.transactions, p.start, p.end) }));
  const hmax = Math.max(1, ...hist.map((x) => Math.max(x.income, x.expenses)));
  // top payees
  const payees = new Map<string, { name: string; cents: number; n: number }>();
  for (const x of live(d.transactions)) {
    if (x.kind !== 'expense' || x.date < per.start || x.date > per.end || !x.payee) continue;
    const k = normalisePayee(x.payee) || x.payee;
    const e = payees.get(k) ?? { name: x.payee, cents: 0, n: 0 };
    e.cents += x.amount_cents;
    e.n++;
    payees.set(k, e);
  }
  const topPayees = [...payees.values()].sort((a, b) => b.cents - a.cents).slice(0, 5);
  const de = delta(tot.expenses, prev.expenses);
  const di = delta(tot.income, prev.income);

  return (
    <div class="grid-2">
      <div class="stack">
        <div class="tiles">
          <div class="tile">
            <div class="label">
              <Icon name="trend-up" size={14} /> Income
            </div>
            <div class="val amt in">{money(tot.income)}</div>
            {di !== null && <div class={'delta ' + (di >= 0 ? 'in' : 'out')}>{(di >= 0 ? '▲ ' : '▼ ') + Math.abs(Math.round(di))}% vs prev.</div>}
          </div>
          <div class="tile">
            <div class="label">
              <Icon name="trend-down" size={14} /> Spending
            </div>
            <div class="val amt">{money(tot.expenses)}</div>
            {de !== null && <div class={'delta ' + (de <= 0 ? 'in' : 'out')}>{(de >= 0 ? '▲ ' : '▼ ') + Math.abs(Math.round(de))}% vs prev.</div>}
          </div>
          <div class="tile">
            <div class="label">
              <Icon name="piggy" size={14} /> Saved
            </div>
            <div class={'val amt ' + (tot.net >= 0 ? '' : 'out')}>{money(tot.net)}</div>
            <div class="delta muted">{tot.income ? `${Math.round(tot.savingsRate)}% of income` : '—'}</div>
          </div>
          <div class="tile">
            <div class="label">
              <Icon name="clock" size={14} /> Per day
            </div>
            <div class="val amt">{money(Math.round(tot.expenses / Math.max(1, Math.min(bks.length, Math.max(1, (Date.parse(t < per.end ? t : per.end) - Date.parse(per.start)) / 864e5 + 1)))))}</div>
            <div class="delta muted">average spending</div>
          </div>
        </div>
        <section class="card">
          <div class="card-h">
            <h2>Money in & out</h2>
            <div class="legend">
              <span>
                <i style={{ background: 'var(--in)' }} />
                In
              </span>
              <span>
                <i style={{ background: 'var(--out)' }} />
                Out
              </span>
            </div>
          </div>
          <Bars series={[inc, exp]} labels={bks.map((b) => b.label)} colors={['var(--in)', 'var(--out)']} />
        </section>
        <section class="card">
          <div class="card-h">
            <h2>Where it went</h2>
            <span class="muted" style={{ fontSize: 12.5, fontWeight: 650 }}>
              vs. your average
            </span>
          </div>
          {!rows.length ? (
            <Empty icon="pie" text="No spending in this period." />
          ) : (
            <>
              <div class="row" style={{ justifyContent: 'center', marginBottom: 14 }}>
                <Donut
                  data={donut}
                  center={
                    <div>
                      <div class="muted" style={{ fontSize: 11.5, fontWeight: 700 }}>
                        Spent
                      </div>
                      <div class="amt" style={{ fontWeight: 800, fontSize: 19 }}>
                        {moneyCompact(tot.expenses)}
                      </div>
                    </div>
                  }
                />
              </div>
              {rows.map((r) => {
                const c = catOf(r.category_id);
                const pctOf = tot.expenses ? (r.current / tot.expenses) * 100 : 0;
                return (
                  <button key={r.category_id} class="lrow" style={{ padding: '9px 0', minHeight: 50 }} onClick={() => go('#/activity')}>
                    <Avatar icon={c?.icon ?? 'tag'} color={c?.color ?? '#94A3B8'} size="sm" />
                    <div class="grow">
                      <div class="row between">
                        <span class="t1" style={{ fontSize: 14 }}>
                          {c?.name ?? 'Uncategorised'}
                        </span>
                        <span class="amt" style={{ fontWeight: 700, fontSize: 14 }}>
                          {money(r.current)}
                        </span>
                      </div>
                      <div class="row between" style={{ marginTop: 5 }}>
                        <div class="bar thin grow">
                          <i style={{ width: pctOf + '%', background: c?.color }} />
                        </div>
                        <span style={{ fontSize: 11.5, fontWeight: 700, minWidth: 62, textAlign: 'right' }} class={r.average ? (r.change > 15 ? 'out' : r.change < -15 ? 'in' : 'muted') : 'muted'}>
                          {r.average ? `${r.change > 0 ? '+' : ''}${Math.round(r.change)}%` : `${Math.round(pctOf)}%`}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </>
          )}
        </section>
      </div>
      <div class="stack">
        {(insights.length > 0 || unusual.length > 0) && (
          <section class="card">
            <div class="card-h">
              <h2>Insights</h2>
            </div>
            <div class="stack" style={{ gap: 8 }}>
              {insights.map((i) => (
                <InsightCard i={i} key={i.id} />
              ))}
            </div>
          </section>
        )}
        {per.type !== 'custom' && (
          <section class="card">
            <div class="card-h">
              <h2>Last 6 {per.type === 'fy' ? 'financial years' : per.type === 'week' ? 'pay weeks' : per.type + 's'}</h2>
            </div>
            {hist.map((x) => (
              <button key={x.p.start} class="lrow" style={{ padding: '8px 0', minHeight: 0, display: 'block' }} onClick={() => setPer(x.p)}>
                <div class="row between" style={{ fontSize: 13, fontWeight: 700, marginBottom: 5 }}>
                  <span style={{ color: x.p.start === per.start ? 'var(--accent)' : undefined }}>{periodLabel(x.p, t)}</span>
                  <span class={'amt ' + (x.net >= 0 ? 'in' : 'out')}>
                    {x.net >= 0 ? '+' : '−'}
                    {money(Math.abs(x.net))}
                  </span>
                </div>
                <div style={{ display: 'grid', gap: 3 }}>
                  <div class="bar thin">
                    <i style={{ width: (x.income / hmax) * 100 + '%', background: 'var(--in)' }} />
                  </div>
                  <div class="bar thin">
                    <i style={{ width: (x.expenses / hmax) * 100 + '%', background: 'var(--out)' }} />
                  </div>
                </div>
              </button>
            ))}
          </section>
        )}
        {topPayees.length > 0 && (
          <section class="card">
            <div class="card-h">
              <h2>Top places</h2>
            </div>
            {topPayees.map((p) => (
              <div class="kv" key={p.name}>
                <span>
                  {p.name} <span class="muted">×{p.n}</span>
                </span>
                <span class="amt">{money(p.cents)}</span>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

function Forecast() {
  const d = db.value;
  const t = today.value;
  const [days, setDays] = useState<'30' | '60' | '90'>('60');
  const [everyday, setEveryday] = useState(true);
  const f = forecast(d, t, Number(days), everyday);
  const st = settings.value;
  const events = f.points.flatMap((p) => p.events.map((e) => ({ ...e, date: p.date }))).slice(0, 14);
  const end = f.points[f.points.length - 1];
  return (
    <div class="grid-2">
      <div class="stack">
        <section class="card">
          <div class="card-h">
            <h2>Balance forecast</h2>
            <Seg
              value={days}
              onChange={setDays}
              options={[
                { value: '30', label: '30d' },
                { value: '60', label: '60d' },
                { value: '90', label: '90d' },
              ]}
            />
          </div>
          <Line points={f.points.map((p) => p.balance)} labels={f.points.map((p) => displayDate(p.date, t, false))} threshold={st.low_balance_alert_cents} color={f.low.balance < 0 ? 'var(--out)' : 'var(--accent)'} />
          <div class="tiles" style={{ gridTemplateColumns: 'repeat(2,1fr)', marginTop: 14 }}>
            <div>
              <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>
                Lowest point
              </div>
              <div class={'amt ' + (f.low.balance < 0 ? 'out' : f.low.balance < st.low_balance_alert_cents ? 'warn' : '')} style={{ fontWeight: 800, fontSize: 18 }}>
                {money(f.low.balance)}
              </div>
              <div class="muted" style={{ fontSize: 12 }}>
                {displayDate(f.low.date, t)}
              </div>
            </div>
            <div>
              <div class="muted" style={{ fontSize: 12, fontWeight: 700 }}>
                In {days} days
              </div>
              <div class="amt" style={{ fontWeight: 800, fontSize: 18 }}>
                {money(end.balance)}
              </div>
              <div class="muted" style={{ fontSize: 12 }}>
                {displayDate(end.date, t)}
              </div>
            </div>
          </div>
          <div class="divider" style={{ margin: '14px 0 10px' }} />
          <div class="toggle-row">
            <div>
              <div class="t1">Include everyday spending</div>
              <div class="t2">Assumes about {money(f.dailySpend)} a day, based on the last 8 weeks.</div>
            </div>
            <label class="switch">
              <input type="checkbox" checked={everyday} onChange={(e) => setEveryday(e.currentTarget.checked)} aria-label="Include everyday spending" />
              <span />
            </label>
          </div>
        </section>
      </div>
      <section class="card flush">
        <div class="card-h">
          <h2>What's coming</h2>
        </div>
        {!events.length && <Empty icon="calendar" text="Add your pay and bills under Plan → Recurring to see them here." />}
        {events.map((e, i) => (
          <div class="lrow" key={i}>
            <div class="grow">
              <div class="t1">{e.name}</div>
              <div class="t2">{displayDate(e.date, t)}</div>
            </div>
            <span class={'amt ' + (e.cents > 0 ? 'in' : '')}>
              {e.cents > 0 ? '+' : '−'}
              {money(Math.abs(e.cents))}
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}

export function Insights() {
  const d = db.value;
  const t = today.value;
  const prefs = periodPrefs(d);
  const params = route.value.params;
  const [view, setView] = useState<'spending' | 'forecast'>(params.get('tab') === 'forecast' ? 'forecast' : 'spending');
  const [type, setType] = useState<PeriodType>((params.get('p') as PeriodType) || 'month');
  const [per, setPer] = useState<Period>(periodContaining(type === 'custom' ? 'month' : (type as Exclude<PeriodType, 'custom'>), t, prefs));
  const changeType = (v: PeriodType) => {
    setType(v);
    if (v === 'custom') setPer({ ...per, type: 'custom' });
    else setPer(periodContaining(v, t, prefs));
  };
  const isCurrent = per.start <= t && t <= per.end;
  return (
    <div class="page wide">
      <div class="topbar">
        <h1>Insights</h1>
        <SyncButton />
      </div>
      <div style={{ marginBottom: 12, maxWidth: 420 }}>
        <Seg
          value={view}
          onChange={setView}
          options={[
            { value: 'spending', label: 'Spending' },
            { value: 'forecast', label: 'Forecast' },
          ]}
        />
      </div>
      {view === 'forecast' ? (
        <Forecast />
      ) : (
        <>
          <div class="chips" style={{ marginBottom: 8 }}>
            {TYPES.map((o) => (
              <button key={o.value} class={'chip' + (type === o.value ? ' on' : '')} onClick={() => changeType(o.value)}>
                {o.label}
              </button>
            ))}
          </div>
          {type === 'custom' ? (
            <div class="fields-2" style={{ marginBottom: 14 }}>
              <input class="input" type="date" value={per.start} aria-label="From" onInput={(e) => isValidISODate(e.currentTarget.value) && setPer({ ...per, start: e.currentTarget.value })} />
              <input class="input" type="date" value={per.end} aria-label="To" onInput={(e) => isValidISODate(e.currentTarget.value) && setPer({ ...per, end: e.currentTarget.value })} />
            </div>
          ) : (
            <div class="row between" style={{ marginBottom: 14 }}>
              <button class="icon-btn" aria-label="Previous period" onClick={() => setPer(shiftPeriod(per, -1, prefs))}>
                <Icon name="chev-left" />
              </button>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontWeight: 800, fontSize: 16 }}>{periodLabel(per, t)}</div>
                <div class="muted" style={{ fontSize: 12, fontWeight: 650 }}>
                  {displayDate(per.start, t, false)} – {displayDate(per.end, t, false)}
                </div>
              </div>
              <button class="icon-btn" aria-label="Next period" disabled={isCurrent} style={{ opacity: isCurrent ? 0.35 : 1 }} onClick={() => setPer(shiftPeriod(per, 1, prefs))}>
                <Icon name="chev-right" />
              </button>
            </div>
          )}
          <Spending per={per} setPer={(p) => setPer(p)} />
        </>
      )}
    </div>
  );
}
