import { useState } from 'preact/hooks';
import { db, today, settings, updateSettings } from '../../store/store';
import { addDays, displayDate, isValidISODate, weekday } from '../../lib/dates';
import { centsToInput, money, toCents } from '../../lib/money';
import { describeFrequency, occurrences, ordinal, perYear } from '../../lib/schedule';
import { activeAccounts } from '../../lib/ledger';
import { Icon } from '../icons';
import { Avatar, Field, MoneyInput, Seg, Sheet, toast, ToggleRow } from '../components';
import { closeSheet } from '../state';
import { deleteSchedule, endSchedule, newSchedule, pauseSchedule, resumeSchedule, saveSchedule } from '../actions';
import type { Schedule } from '../../lib/types';

type FreqChoice = 'weekly' | 'fortnightly' | '4weekly' | 'monthly' | 'quarterly' | 'yearly' | 'custom';

function choiceOf(s: Schedule): FreqChoice {
  if (s.freq === 'weekly' && s.interval === 1) return 'weekly';
  if (s.freq === 'weekly' && s.interval === 2) return 'fortnightly';
  if (s.freq === 'weekly' && s.interval === 4) return '4weekly';
  if (s.freq === 'monthly' && s.interval === 1) return 'monthly';
  if (s.freq === 'monthly' && s.interval === 3) return 'quarterly';
  if (s.freq === 'yearly' && s.interval === 1) return 'yearly';
  return 'custom';
}
const CHOICES: Record<Exclude<FreqChoice, 'custom'>, Pick<Schedule, 'freq' | 'interval'>> = {
  weekly: { freq: 'weekly', interval: 1 },
  fortnightly: { freq: 'weekly', interval: 2 },
  '4weekly': { freq: 'weekly', interval: 4 },
  monthly: { freq: 'monthly', interval: 1 },
  quarterly: { freq: 'monthly', interval: 3 },
  yearly: { freq: 'yearly', interval: 1 },
};

export function ScheduleSheet({ schedule, preset }: { schedule?: Schedule; preset?: Partial<Schedule> }) {
  const isNew = !schedule || !db.value.schedules.some((x) => x.id === schedule.id);
  const [s, setS] = useState<Schedule>(() => schedule ?? newSchedule(preset));
  const [amount, setAmount] = useState(s.amount_cents ? centsToInput(s.amount_cents) : '');
  const [choice, setChoice] = useState<FreqChoice>(choiceOf(s));
  const [ends, setEnds] = useState<'never' | 'date' | 'count'>(s.end_date ? 'date' : s.max_count ? 'count' : 'never');
  const [backfill, setBackfill] = useState(false);
  const [pausing, setPausing] = useState(false);
  const [pauseUntil, setPauseUntil] = useState('');
  const d = db.value;
  const t = today.value;
  const accounts = activeAccounts(d);
  const cats = d.categories.filter((c) => !c.deleted && !c.archived && c.kind === (s.kind === 'income' ? 'income' : 'expense')).sort((a, b) => a.sort - b.sort);
  const set = (p: Partial<Schedule>) => setS((x) => ({ ...x, ...p }));
  const cents = toCents(amount);
  const preview = isValidISODate(s.anchor_date) ? occurrences({ ...s, paused: false }, s.anchor_date < t ? t : s.anchor_date, addDays(t, 800)).slice(0, 4) : [];

  const save = () => {
    if (!s.name.trim()) return toast('Give it a name');
    if (!(cents >= 0) || (!s.amount_varies && !(cents > 0))) return toast('Enter the amount');
    if (!s.account_id) return toast('Choose an account');
    if (s.kind === 'transfer' && (!s.to_account_id || s.to_account_id === s.account_id)) return toast('Choose where the money goes');
    if (!isValidISODate(s.anchor_date)) return toast('Choose a date');
    const final: Schedule = {
      ...s,
      name: s.name.trim(),
      amount_cents: cents || 0,
      end_date: ends === 'date' ? s.end_date : null,
      max_count: ends === 'count' ? s.max_count : null,
      auto_confirm: s.amount_varies ? false : s.auto_confirm,
      category_id: s.kind === 'transfer' ? null : s.category_id,
      to_account_id: s.kind === 'transfer' ? s.to_account_id : null,
    };
    if (isNew) final.generate_from = backfill && s.anchor_date < t ? s.anchor_date : t;
    saveSchedule(final, isNew);
    // sensible automatic preferences: weeks start on payday; fortnights follow the rent cycle
    if (final.is_payday && final.freq === 'weekly') updateSettings({ week_start: weekday(final.anchor_date) });
    if (final.tag === 'rent' && final.freq === 'weekly' && final.interval === 2 && !settings.value.fortnight_anchor) updateSettings({ fortnight_anchor: final.anchor_date });
    closeSheet();
  };

  const dayOfMonth = Number(s.anchor_date.slice(8));
  return (
    <Sheet
      title={isNew ? (s.name ? `New: ${s.name}` : 'New recurring') : s.name}
      onClose={closeSheet}
      footer={
        <button class="btn primary" onClick={save}>
          {isNew ? 'Start schedule' : 'Save changes'}
        </button>
      }
    >
      {!isNew && (
        <div class="btn-row" style={{ marginBottom: 14 }}>
          {s.paused ? (
            <button
              class="btn sm soft"
              onClick={() => {
                resumeSchedule(s);
                closeSheet();
              }}
            >
              <Icon name="play" size={16} /> Resume
            </button>
          ) : (
            <button class="btn sm soft" onClick={() => setPausing(!pausing)}>
              <Icon name="pause" size={16} /> Pause
            </button>
          )}
          <button
            class="btn sm soft"
            onClick={() => {
              endSchedule(s);
              closeSheet();
            }}
          >
            <Icon name="x" size={16} /> End
          </button>
          <button
            class="btn sm danger"
            onClick={() => {
              deleteSchedule(s);
              closeSheet();
            }}
          >
            <Icon name="trash" size={16} /> Delete
          </button>
        </div>
      )}
      {pausing && (
        <div class="card fade-in" style={{ marginBottom: 14, background: 'var(--surface-2)' }}>
          <div class="label" style={{ marginBottom: 8 }}>
            Pause until (nothing is created while paused)
          </div>
          <div class="row">
            <input class="input" type="date" value={pauseUntil} min={t} onInput={(e) => setPauseUntil(e.currentTarget.value)} aria-label="Pause until" />
            <button
              class="btn sm primary"
              onClick={() => {
                pauseSchedule(s, isValidISODate(pauseUntil) ? pauseUntil : null);
                closeSheet();
              }}
            >
              {isValidISODate(pauseUntil) ? 'Pause' : 'Pause indefinitely'}
            </button>
          </div>
        </div>
      )}
      {s.paused && (
        <div class="banner" style={{ marginBottom: 12 }}>
          <Icon name="pause" size={18} />
          <div class="grow" style={{ fontSize: 13 }}>
            {s.pause_until ? `Paused until ${displayDate(s.pause_until, t)}.` : 'Paused.'} {s.notes}
          </div>
        </div>
      )}
      <div class="fields">
        {isNew && (
          <Seg
            value={s.kind}
            onChange={(k) => set({ kind: k, category_id: null, is_payday: false, to_account_id: k === 'transfer' ? (accounts.find((a) => a.id !== s.account_id)?.id ?? null) : null })}
            options={[
              { value: 'expense', label: 'Payment' },
              { value: 'income', label: 'Income' },
              { value: 'transfer', label: 'Transfer' },
            ]}
          />
        )}
        <Field label="Name">
          <input class="input" value={s.name} placeholder={s.kind === 'income' ? 'e.g. Salary' : 'e.g. Electricity'} onInput={(e) => set({ name: e.currentTarget.value })} />
        </Field>
        <Field label={s.amount_varies ? 'Usual amount (estimate)' : 'Amount'} hint={s.amount_varies ? 'Added as "to confirm" so you can enter the exact figure each time.' : undefined}>
          <MoneyInput value={amount} onInput={setAmount} />
        </Field>
        <ToggleRow title="Amount changes each time" sub="e.g. a salary with varying hours" checked={s.amount_varies} onChange={(v) => set({ amount_varies: v, auto_confirm: v ? false : s.auto_confirm })} />
        <Field label="How often">
          <select
            class="input"
            value={choice}
            onChange={(e) => {
              const v = e.currentTarget.value as FreqChoice;
              setChoice(v);
              if (v !== 'custom') set(CHOICES[v]);
            }}
          >
            <option value="weekly">Every week</option>
            <option value="fortnightly">Every fortnight</option>
            <option value="4weekly">Every 4 weeks</option>
            <option value="monthly">Every month</option>
            <option value="quarterly">Every 3 months</option>
            <option value="yearly">Every year</option>
            <option value="custom">Custom…</option>
          </select>
        </Field>
        {choice === 'custom' && (
          <div class="fields-2">
            <Field label="Every">
              <input class="input" type="number" min={1} max={366} value={s.interval} onInput={(e) => set({ interval: Math.max(1, Math.min(366, Number(e.currentTarget.value) || 1)) })} />
            </Field>
            <Field label="Unit">
              <select class="input" value={s.freq} onChange={(e) => set({ freq: e.currentTarget.value as Schedule['freq'] })}>
                <option value="daily">days</option>
                <option value="weekly">weeks</option>
                <option value="monthly">months</option>
                <option value="yearly">years</option>
              </select>
            </Field>
          </div>
        )}
        <Field label={isNew ? 'Next payment date' : 'A payment date (sets the rhythm)'} hint={describeFrequency(s)}>
          <input class="input" type="date" value={s.anchor_date} onInput={(e) => isValidISODate(e.currentTarget.value) && set({ anchor_date: e.currentTarget.value })} />
        </Field>
        {s.freq === 'monthly' && (
          <Field label="Day of the month">
            <select class="input" value={String(s.month_day ?? 0)} onChange={(e) => set({ month_day: Number(e.currentTarget.value) === 0 ? null : Number(e.currentTarget.value) })}>
              <option value="0">The {ordinal(dayOfMonth)} (same as the date above)</option>
              <option value="-1">Last day of the month</option>
            </select>
          </Field>
        )}
        {isNew && s.anchor_date < t && <ToggleRow title="Also record past payments" sub={`Add every payment from ${displayDate(s.anchor_date, t)} until today`} checked={backfill} onChange={setBackfill} />}
        {preview.length > 0 && (
          <div class="muted" style={{ fontSize: 13, fontWeight: 600 }}>
            <Icon name="calendar" size={14} style={{ display: 'inline', verticalAlign: -2 }} /> Next: {preview.map((p) => displayDate(p, t)).join(' · ')}
          </div>
        )}
        {s.kind !== 'transfer' && (
          <div class="field">
            <label>Category</label>
            <div class="cat-grid">
              {cats.map((c) => (
                <button key={c.id} class={'cat-btn' + (s.category_id === c.id ? ' on' : '')} onClick={() => set({ category_id: c.id })}>
                  <Avatar icon={c.icon} color={c.color} size="sm" />
                  <span>{c.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div class={s.kind === 'transfer' ? 'fields-2' : ''}>
          <Field label={s.kind === 'income' ? 'Paid into' : 'Paid from'}>
            <select class="input" value={s.account_id} onChange={(e) => set({ account_id: e.currentTarget.value })}>
              <option value="">Choose…</option>
              {accounts.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          {s.kind === 'transfer' && (
            <Field label="Into">
              <select class="input" value={s.to_account_id ?? ''} onChange={(e) => set({ to_account_id: e.currentTarget.value })}>
                <option value="">Choose…</option>
                {accounts
                  .filter((a) => a.id !== s.account_id)
                  .map((a) => (
                    <option value={a.id} key={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </Field>
          )}
        </div>
        <Field label="Ends">
          <Seg
            value={ends}
            onChange={setEnds}
            options={[
              { value: 'never', label: 'Never' },
              { value: 'date', label: 'On a date' },
              { value: 'count', label: 'After…' },
            ]}
          />
        </Field>
        {ends === 'date' && <input class="input" type="date" value={s.end_date ?? ''} aria-label="End date" onInput={(e) => set({ end_date: isValidISODate(e.currentTarget.value) ? e.currentTarget.value : null })} />}
        {ends === 'count' && (
          <div class="row">
            <input class="input" type="number" min={1} value={s.max_count ?? ''} aria-label="Number of payments" onInput={(e) => set({ max_count: Math.max(1, Number(e.currentTarget.value) || 1) })} />
            <span class="muted" style={{ whiteSpace: 'nowrap' }}>
              payments in total
            </span>
          </div>
        )}
        <div class="divider" />
        {!s.amount_varies && <ToggleRow title="Confirm automatically" sub="Recorded as confirmed on the day. Turn off to check each one." checked={s.auto_confirm} onChange={(v) => set({ auto_confirm: v })} />}
        {s.kind === 'income' && <ToggleRow title="This is my main payday" sub="Drives the payday countdown and safe-to-spend" checked={s.is_payday} onChange={(v) => set({ is_payday: v })} />}
        {s.kind !== 'income' && (
          <ToggleRow title="Set aside from each pay" sub="Reserve a share of this bill every payday so it's never spent by accident" checked={s.set_aside} onChange={(v) => set({ set_aside: v })} />
        )}
        <Field label="Type">
          <select class="input" value={s.tag} onChange={(e) => set({ tag: e.currentTarget.value as Schedule['tag'] })}>
            <option value="salary">Salary / wages</option>
            <option value="rent">Rent</option>
            <option value="bill">Bill</option>
            <option value="subscription">Subscription</option>
            <option value="insurance">Insurance</option>
            <option value="loan">Loan repayment</option>
            <option value="savings">Savings</option>
            <option value="other">Other</option>
          </select>
        </Field>
        {cents > 0 && (
          <div class="muted" style={{ fontSize: 13 }}>
            ≈ {money(Math.round((cents * perYear(s)) / 12))} a month · {money(Math.round(cents * perYear(s)))} a year
          </div>
        )}
      </div>
    </Sheet>
  );
}
