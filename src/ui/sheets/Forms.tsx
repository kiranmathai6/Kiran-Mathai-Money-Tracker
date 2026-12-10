import { useEffect, useState } from 'preact/hooks';
import { db, today, uid, nowIso, upsert, settings, updateSettings } from '../../store/store';
import { disablePush, enablePush, pushState, refreshPushState } from '../../store/push';
import { accountBalance } from '../../lib/ledger';
import { centsToInput, money, toCents } from '../../lib/money';
import { addDays, isValidISODate, displayDate, displayMonth, WEEKDAYS } from '../../lib/dates';
import { nextOccurrence } from '../../lib/schedule';
import { goalPlan, projectLoan } from '../../lib/planner';
import { PALETTE } from '../../lib/defaults';
import { Icon, CATEGORY_ICONS } from '../icons';
import { Avatar, Field, MoneyInput, Seg, Sheet, toast, ToggleRow } from '../components';
import { catOf, closeSheet, openSheet } from '../state';
import { reconcile } from '../actions';
import type { Account, Budget, Category, Goal, Loan } from '../../lib/types';

/* ---------------- account ---------------- */
export function AccountSheet({ account }: { account?: Account }) {
  const isNew = !account;
  const [a, setA] = useState<Account>(
    account ?? { id: uid(), name: '', type: 'everyday', opening_cents: 0, include_in_spendable: true, archived: false, sort: db.value.accounts.length, color: PALETTE[db.value.accounts.length % PALETTE.length], joint: false, updated_at: nowIso(), deleted: false },
  );
  const current = isNew ? 0 : accountBalance(db.value, a, today.value);
  const [bal, setBal] = useState(isNew ? '' : centsToInput(current));
  const set = (p: Partial<Account>) => setA((x) => ({ ...x, ...p }));
  const save = () => {
    if (!a.name.trim()) return toast('Name the account');
    const target = toCents(bal || '0');
    if (isNew) {
      upsert('accounts', { ...a, name: a.name.trim(), opening_cents: Number.isFinite(target) ? target : 0 });
      toast('Account added');
    } else {
      // changing the balance on an existing account adjusts the opening balance so history stays intact
      const diff = Number.isFinite(target) ? target - current : 0;
      upsert('accounts', { ...a, name: a.name.trim(), opening_cents: a.opening_cents + diff });
      toast('Account saved');
    }
    closeSheet();
  };
  return (
    <Sheet
      title={isNew ? 'New account' : a.name}
      onClose={closeSheet}
      footer={
        <>
          {!isNew && (
            <button
              class="btn soft"
              onClick={() => {
                upsert('accounts', { ...a, archived: !a.archived });
                toast(a.archived ? 'Account restored' : 'Account archived — history kept');
                closeSheet();
              }}
            >
              {a.archived ? 'Unarchive' : 'Archive'}
            </button>
          )}
          <button class="btn primary" onClick={save}>
            Save
          </button>
        </>
      }
    >
      <div class="fields">
        <Field label="Name">
          <input class="input" value={a.name} placeholder="e.g. CommBank Smart Access" onInput={(e) => set({ name: e.currentTarget.value })} />
        </Field>
        <Field label="Type">
          <select class="input" value={a.type} onChange={(e) => { const type = e.currentTarget.value as Account['type']; set({ type, include_in_spendable: type === 'everyday' || type === 'cash' || type === 'offset' }); }}>
            <option value="everyday">Everyday</option>
            <option value="savings">Savings</option>
            <option value="credit">Credit card</option>
            <option value="cash">Cash</option>
            <option value="offset">Offset</option>
          </select>
        </Field>
        <Field label={isNew ? 'Current balance' : 'Balance today'} hint={a.type === 'credit' ? 'For a credit card, enter what you owe as a negative number, e.g. -450.' : isNew ? 'What your bank shows right now.' : 'Changing this keeps your history and simply corrects the starting point.'}>
          <input class="input num" inputMode="decimal" value={bal} placeholder="0.00" onInput={(e) => setBal(e.currentTarget.value.replace(/[^0-9.\-]/g, ''))} />
        </Field>
        <ToggleRow title="Include in safe to spend" sub="Turn off for savings you don't want to touch" checked={a.include_in_spendable} onChange={(v) => set({ include_in_spendable: v })} />
      </div>
    </Sheet>
  );
}

/* ---------------- reconcile ("tally") ---------------- */
export function ReconcileSheet({ account }: { account: Account }) {
  const current = accountBalance(db.value, account, today.value);
  const [v, setV] = useState('');
  const target = toCents(v);
  return (
    <Sheet
      title={`Match ${account.name}`}
      onClose={closeSheet}
      footer={
        <>
          <button class="btn soft" onClick={() => openSheet({ type: 'account', account })}>
            Edit account
          </button>
          <button
            class="btn primary"
            disabled={!Number.isFinite(target)}
            onClick={() => {
              reconcile(account, target);
              closeSheet();
            }}
          >
            Match
          </button>
        </>
      }
    >
      <p class="ink2" style={{ marginTop: 0, fontSize: 14 }}>
        The app thinks this account has <b class="amt">{money(current)}</b>. Type what your bank app shows and we'll record the difference as an adjustment.
      </p>
      <MoneyInput big value={v} onInput={setV} autoFocus />
      {Number.isFinite(target) && target !== current && (
        <div class="muted" style={{ textAlign: 'center', fontWeight: 650 }}>
          Difference: <span class="amt">{money(target - current)}</span>
        </div>
      )}
    </Sheet>
  );
}

/* ---------------- category ---------------- */
export function CategorySheet({ category, kind = 'expense' }: { category?: Category; kind?: 'expense' | 'income' }) {
  const isNew = !category;
  const [c, setC] = useState<Category>(category ?? { id: uid(), name: '', kind, color: PALETTE[db.value.categories.length % PALETTE.length], icon: 'tag', sort: 50 + db.value.categories.length, archived: false, updated_at: nowIso(), deleted: false });
  const set = (p: Partial<Category>) => setC((x) => ({ ...x, ...p }));
  const used = db.value.transactions.filter((t) => t.category_id === c.id && !t.deleted).length;
  return (
    <Sheet
      title={isNew ? 'New category' : c.name}
      onClose={closeSheet}
      footer={
        <>
          {!isNew && (
            <button
              class="btn soft"
              onClick={() => {
                upsert('categories', { ...c, archived: !c.archived });
                toast(c.archived ? 'Restored' : 'Hidden — past records keep it');
                closeSheet();
              }}
            >
              {c.archived ? 'Show again' : 'Hide'}
            </button>
          )}
          <button
            class="btn primary"
            onClick={() => {
              if (!c.name.trim()) return toast('Name it');
              upsert('categories', { ...c, name: c.name.trim() });
              toast('Saved');
              closeSheet();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div class="fields">
        <div class="row" style={{ justifyContent: 'center' }}>
          <Avatar icon={c.icon} color={c.color} />
        </div>
        <Field label="Name" hint={!isNew && used ? `Used by ${used} transactions — renaming updates them all.` : undefined}>
          <input class="input" value={c.name} onInput={(e) => set({ name: e.currentTarget.value })} />
        </Field>
        {isNew && (
          <Seg
            value={c.kind}
            onChange={(k) => set({ kind: k })}
            options={[
              { value: 'expense', label: 'Spending' },
              { value: 'income', label: 'Income' },
            ]}
          />
        )}
        <div class="field">
          <label>Colour</label>
          <div class="row wrap" style={{ gap: 8 }}>
            {PALETTE.map((p) => (
              <button key={p} aria-label={'Colour ' + p} onClick={() => set({ color: p })} style={{ width: 34, height: 34, borderRadius: 11, background: p, border: c.color === p ? '3px solid var(--ink)' : '3px solid transparent' }} />
            ))}
          </div>
        </div>
        <div class="field">
          <label>Icon</label>
          <div class="row wrap" style={{ gap: 6 }}>
            {CATEGORY_ICONS.map((i) => (
              <button key={i} class="icon-btn" aria-label={i} onClick={() => set({ icon: i })} style={{ color: c.icon === i ? c.color : undefined, borderColor: c.icon === i ? c.color : undefined }}>
                <Icon name={i} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </Sheet>
  );
}

/* ---------------- budget ---------------- */
export function BudgetSheet({ budget }: { budget?: Budget }) {
  const d = db.value;
  const cats = d.categories.filter((c) => !c.deleted && !c.archived && c.kind === 'expense');
  const [b, setB] = useState<Budget>(budget ?? { id: uid(), category_id: cats[0]?.id ?? '', period: 'week', amount_cents: 0, updated_at: nowIso(), deleted: false });
  const [amt, setAmt] = useState(b.amount_cents ? centsToInput(b.amount_cents) : '');
  return (
    <Sheet
      title={budget ? 'Edit budget' : 'New budget'}
      onClose={closeSheet}
      footer={
        <>
          {budget && (
            <button
              class="btn danger"
              onClick={() => {
                upsert('budgets', { ...b, deleted: true });
                toast('Budget removed');
                closeSheet();
              }}
            >
              Remove
            </button>
          )}
          <button
            class="btn primary"
            onClick={() => {
              const c = toCents(amt);
              if (!(c > 0)) return toast('Enter a limit');
              upsert('budgets', { ...b, amount_cents: c });
              toast('Budget saved');
              closeSheet();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div class="fields">
        <div class="field">
          <label>Category</label>
          <div class="cat-grid">
            {cats.map((c) => (
              <button key={c.id} class={'cat-btn' + (b.category_id === c.id ? ' on' : '')} onClick={() => setB({ ...b, category_id: c.id })}>
                <Avatar icon={c.icon} color={c.color} size="sm" />
                <span>{c.name}</span>
              </button>
            ))}
          </div>
        </div>
        <Field label="Per">
          <Seg
            value={b.period}
            onChange={(p) => setB({ ...b, period: p })}
            options={[
              { value: 'week', label: 'Pay week' },
              { value: 'fortnight', label: 'Fortnight' },
              { value: 'month', label: 'Month' },
            ]}
          />
        </Field>
        <Field label="Limit">
          <MoneyInput value={amt} onInput={setAmt} />
        </Field>
      </div>
    </Sheet>
  );
}

/* ---------------- goals ---------------- */
export function GoalSheet({ goal }: { goal?: Goal }) {
  const [g, setG] = useState<Goal>(goal ?? { id: uid(), kind: 'personal', name: '', target_cents: 0, saved_cents: 0, target_date: null, account_id: null, color: '#10B981', icon: 'piggy', archived: false, updated_at: nowIso(), deleted: false });
  const [target, setTarget] = useState(g.target_cents ? centsToInput(g.target_cents) : '');
  const [saved, setSaved] = useState(g.saved_cents ? centsToInput(g.saved_cents) : '');
  const isSaved = !!goal && db.value.goals.some((x) => x.id === goal.id);
  const preview = goalPlan(db.value, { ...g, target_cents: toCents(target) || 0, saved_cents: toCents(saved) || 0 }, today.value);
  return (
    <Sheet
      title={isSaved ? g.name : g.name ? `New goal: ${g.name}` : 'New goal'}
      onClose={closeSheet}
      footer={
        <>
          {isSaved && (
            <button class="btn soft" onClick={() => openSheet({ type: 'goal-add', goal: g })}>
              <Icon name="plus" size={18} /> Add money
            </button>
          )}
          <button
            class="btn primary"
            onClick={() => {
              if (!g.name.trim()) return toast('Name your goal');
              const tc = toCents(target);
              if (!(tc > 0)) return toast('Enter a target');
              upsert('goals', { ...g, name: g.name.trim(), target_cents: tc, saved_cents: toCents(saved) || 0 });
              toast('Goal saved');
              closeSheet();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div class="fields">
        <Field label="What are you saving for?">
          <input class="input" value={g.name} placeholder="e.g. Holiday, emergency fund" onInput={(e) => setG({ ...g, name: e.currentTarget.value })} />
        </Field>
        <div class="fields-2">
          <Field label="Target">
            <MoneyInput value={target} onInput={setTarget} />
          </Field>
          <Field label="Saved so far">
            <MoneyInput value={saved} onInput={setSaved} />
          </Field>
        </div>
        <Field label="By (optional)">
          <input class="input" type="date" value={g.target_date ?? ''} onInput={(e) => setG({ ...g, target_date: isValidISODate(e.currentTarget.value) ? e.currentTarget.value : null })} />
        </Field>
        <div class="field">
          <label>Colour</label>
          <div class="row wrap" style={{ gap: 8 }}>
            {PALETTE.map((p) => (
              <button key={p} aria-label={'Colour ' + p} onClick={() => setG({ ...g, color: p })} style={{ width: 32, height: 32, borderRadius: 10, background: p, border: g.color === p ? '3px solid var(--ink)' : '3px solid transparent' }} />
            ))}
          </div>
        </div>
        {preview.perPay && !preview.done && (
          <div class="banner" style={{ background: 'var(--in-soft)' }}>
            <Icon name="piggy" size={18} class="in" />
            <div class="grow">
              Put aside <b class="amt">{money(preview.perPay)}</b> each payday ({preview.paysLeft} paydays).
            </div>
            <button
              class="btn sm outline"
              onClick={() => {
                const accs = db.value.accounts.filter((a) => !a.deleted && !a.archived);
                const from = accs.find((a) => a.include_in_spendable);
                const to = accs.find((a) => !a.include_in_spendable && a.id !== from?.id);
                const pay = db.value.schedules.find((s) => s.is_payday && !s.deleted);
                openSheet({
                  type: 'schedule',
                  preset: {
                    tag: 'savings',
                    kind: 'transfer',
                    name: `Save for ${g.name || 'goal'}`,
                    amount_cents: preview.perPay!,
                    freq: pay?.freq ?? 'weekly',
                    interval: pay?.interval ?? 1,
                    anchor_date: (pay && nextOccurrence(pay, addDays(today.value, -1))) || today.value,
                    account_id: from?.id ?? '',
                    to_account_id: to?.id ?? null,
                    end_date: g.target_date,
                    set_aside: false,
                    auto_confirm: true,
                  },
                });
              }}
            >
              Automate
            </button>
          </div>
        )}
        {goal && (
          <button
            class="btn soft"
            onClick={() => {
              upsert('goals', { ...g, archived: true });
              toast('Goal archived');
              closeSheet();
            }}
          >
            Archive goal
          </button>
        )}
      </div>
    </Sheet>
  );
}

export function GoalAddSheet({ goal }: { goal: Goal }) {
  const [v, setV] = useState('');
  const [sign, setSign] = useState<'add' | 'take'>('add');
  return (
    <Sheet
      title={goal.name}
      onClose={closeSheet}
      footer={
        <button
          class="btn primary"
          onClick={() => {
            const c = toCents(v);
            if (!(c > 0)) return toast('Enter an amount');
            const latest = db.value.goals.find((x) => x.id === goal.id) ?? goal;
            upsert('goals', { ...latest, saved_cents: Math.max(0, latest.saved_cents + (sign === 'add' ? c : -c)) });
            toast(sign === 'add' ? `Added ${money(c)} 🎉` : `Took out ${money(c)}`);
            closeSheet();
          }}
        >
          Save
        </button>
      }
    >
      <Seg
        value={sign}
        onChange={setSign}
        options={[
          { value: 'add', label: 'Add money' },
          { value: 'take', label: 'Take out' },
        ]}
      />
      <MoneyInput big value={v} onInput={setV} autoFocus />
    </Sheet>
  );
}

/* ---------------- loans ---------------- */
export function LoanSheet({ loan }: { loan?: Loan }) {
  const [l, setL] = useState<Loan>(loan ?? { id: uid(), name: '', mode: 'interest', total_cents: 0, prior_paid_cents: 0, prior_paid_date: null, balance_cents: 0, balance_date: today.value, annual_rate: 0, repayment_cents: 0, repayment_freq: 'monthly', schedule_id: null, archived: false, updated_at: nowIso(), deleted: false });
  const [bal, setBal] = useState(l.balance_cents ? centsToInput(l.balance_cents) : '');
  const [rep, setRep] = useState(l.repayment_cents ? centsToInput(l.repayment_cents) : '');
  const [rate, setRate] = useState(l.annual_rate ? String(l.annual_rate) : '');
  const [extra, setExtra] = useState(0);
  const draft: Loan = { ...l, balance_cents: toCents(bal) || 0, repayment_cents: toCents(rep) || 0, annual_rate: Number(rate) || 0 };
  const base = draft.balance_cents && draft.repayment_cents ? projectLoan(draft, today.value) : null;
  const withExtra = base && extra ? projectLoan(draft, today.value, extra * 100) : null;
  return (
    <Sheet
      title={loan ? l.name : 'New loan'}
      onClose={closeSheet}
      footer={
        <>
          {loan && (
            <button
              class="btn soft"
              onClick={() => {
                upsert('loans', { ...l, archived: true });
                toast('Loan archived');
                closeSheet();
              }}
            >
              Archive
            </button>
          )}
          <button
            class="btn primary"
            onClick={() => {
              if (!l.name.trim()) return toast('Name the loan');
              if (!(draft.balance_cents > 0)) return toast('Enter the balance');
              upsert('loans', { ...draft, name: l.name.trim() });
              toast('Loan saved');
              closeSheet();
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div class="fields">
        <Field label="Name">
          <input class="input" value={l.name} placeholder="e.g. Car loan" onInput={(e) => setL({ ...l, name: e.currentTarget.value })} />
        </Field>
        <div class="fields-2">
          <Field label="Balance owing">
            <MoneyInput value={bal} onInput={setBal} />
          </Field>
          <Field label="As at">
            <input class="input" type="date" value={l.balance_date} onInput={(e) => isValidISODate(e.currentTarget.value) && setL({ ...l, balance_date: e.currentTarget.value })} />
          </Field>
        </div>
        <div class="fields-2">
          <Field label="Interest rate % p.a.">
            <input class="input num" inputMode="decimal" value={rate} placeholder="e.g. 7.49" onInput={(e) => setRate(e.currentTarget.value.replace(/[^0-9.]/g, ''))} />
          </Field>
          <Field label="Repayment">
            <MoneyInput value={rep} onInput={setRep} />
          </Field>
        </div>
        <Field label="Repaid every">
          <Seg
            value={l.repayment_freq}
            onChange={(v) => setL({ ...l, repayment_freq: v })}
            options={[
              { value: 'weekly', label: 'Week' },
              { value: 'fortnightly', label: 'Fortnight' },
              { value: 'monthly', label: 'Month' },
            ]}
          />
        </Field>
        {base && (
          <div class="card" style={{ background: 'var(--surface-2)' }}>
            {base.neverPaysOff ? (
              <div class="out" style={{ fontWeight: 700 }}>
                These repayments don't cover the interest — the balance would keep growing.
              </div>
            ) : (
              <>
                <div class="kv">
                  <span>Balance today (estimated)</span>
                  <span class="amt">{money(base.currentBalance)}</span>
                </div>
                <div class="kv">
                  <span>Paid off</span>
                  <span>{base.payoffDate ? displayMonth(base.payoffDate) : '—'}</span>
                </div>
                <div class="kv">
                  <span>Interest still to pay</span>
                  <span class="amt">{money(base.totalInterest)}</span>
                </div>
                <div class="label" style={{ marginTop: 12 }}>
                  What if I paid an extra <span class="amt">{money(extra * 100)}</span> each time?
                </div>
                <input type="range" min={0} max={Math.max(50, Math.round((draft.repayment_cents / 100) * 1.5))} step={5} value={extra} onInput={(e) => setExtra(Number(e.currentTarget.value))} style={{ width: '100%' }} aria-label="Extra repayment" />
                {withExtra && !withExtra.neverPaysOff && (
                  <div class="in" style={{ fontWeight: 700, fontSize: 14 }}>
                    Paid off {withExtra.payoffDate ? displayMonth(withExtra.payoffDate) : ''} — {base.payments - withExtra.payments} fewer repayments, saving {money(base.totalInterest - withExtra.totalInterest)} interest.
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {!loan && (
          <button
            class="btn soft"
            onClick={() => {
              const repCents = toCents(rep);
              openSheet({
                type: 'schedule',
                preset: { tag: 'loan', kind: 'expense', name: l.name || 'Loan repayment', amount_cents: repCents > 0 ? repCents : 0, freq: l.repayment_freq === 'monthly' ? 'monthly' : 'weekly', interval: l.repayment_freq === 'fortnightly' ? 2 : 1, auto_confirm: true },
              });
            }}
          >
            <Icon name="repeat" size={18} /> Also schedule the repayments
          </button>
        )}
      </div>
    </Sheet>
  );
}

/* ---------------- preferences ---------------- */
export function SettingsSheet() {
  const s = settings.value;
  const [buffer, setBuffer] = useState(centsToInput(s.buffer_cents));
  const [alert, setAlert] = useState(centsToInput(s.low_balance_alert_cents));
  return (
    <Sheet
      title="Preferences"
      onClose={closeSheet}
      footer={
        <button
          class="btn primary"
          onClick={() => {
            updateSettings({ buffer_cents: Math.max(0, toCents(buffer) || 0), low_balance_alert_cents: Math.max(0, toCents(alert) || 0) });
            toast('Preferences saved');
            closeSheet();
          }}
        >
          Save
        </button>
      }
    >
      <div class="fields">
        <Reminders />
        <Field label="Safety buffer" hint="Always kept aside — safe to spend never counts it.">
          <MoneyInput value={buffer} onInput={setBuffer} />
        </Field>
        <Field label="Warn me if my balance is forecast below" hint="Shown on Home and in the forecast.">
          <MoneyInput value={alert} onInput={setAlert} />
        </Field>
        <Field label="Weeks start on" hint="Set automatically to your payday.">
          <select class="input" value={s.week_start} onChange={(e) => updateSettings({ week_start: Number(e.currentTarget.value) })}>
            {WEEKDAYS.map((w, i) => (
              <option key={w} value={i}>
                {w}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Fortnights start on" hint="Set automatically from your rent cycle. Any date that begins a fortnight.">
          <input class="input" type="date" value={s.fortnight_anchor ?? ''} onInput={(e) => isValidISODate(e.currentTarget.value) && updateSettings({ fortnight_anchor: e.currentTarget.value })} />
        </Field>
        <Field label="Appearance">
          <Seg
            value={s.theme}
            onChange={(v) => updateSettings({ theme: v })}
            options={[
              { value: 'system', label: 'Auto' },
              { value: 'light', label: 'Light' },
              { value: 'dark', label: 'Dark' },
            ]}
          />
        </Field>
        <ToggleRow title="Hide amounts" sub="Blurs figures — handy in public" checked={s.hide_amounts} onChange={(v) => updateSettings({ hide_amounts: v })} />
        {s.fortnight_anchor && (
          <div class="muted" style={{ fontSize: 12.5 }}>
            Current fortnight began {displayDate(s.fortnight_anchor, today.value)} (repeats every 14 days).
          </div>
        )}
      </div>
    </Sheet>
  );
}

export function HelpSheet() {
  const items: [string, string, string][] = [
    ['wallet', 'Safe to spend', 'Your spendable balance, minus bills due before your next payday, minus a fair share of bigger bills that come later (e.g. half the fortnightly rent after each weekly pay), minus your safety buffer. Tap “How?” on Home to see the sums.'],
    ['repeat', 'Automatic entries', 'Salary, rent and bills you set up under Plan → Recurring are added on their due date — by the cloud every hour even when the app is closed, and by the app whenever it opens. Each date can only ever be added once.'],
    ['check', 'Expected vs confirmed', 'Expected = in the future (shown dashed, not in your balance yet). To confirm = added automatically, waiting for a quick check (e.g. a salary that varies). Confirmed = final.'],
    ['skip', 'Skip, pause, change', 'Skip one payment, pause a schedule until a date, change the amount from now on, or end it. Past records are never changed.'],
    ['upload', 'Bank statements', 'Import a CSV from your bank: lines that match automatic or manual entries are linked instead of duplicated, and new ones are categorised for you.'],
    ['lock', 'Your data', 'Stored on this device and, if you turn on cloud sync, in your own private database that only your login can read. Nothing is ever moved in your real bank.'],
  ];
  return (
    <Sheet title="How it works" onClose={closeSheet}>
      <div class="stack" style={{ gap: 10 }}>
        {items.map(([i, t, b]) => (
          <div class="insight t-info" key={t}>
            <div class="ico">
              <Icon name={i} size={18} />
            </div>
            <div>
              <div class="t1">{t}</div>
              <div class="t2">{b}</div>
            </div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

export { catOf };

function Reminders() {
  const s = settings.value;
  const st = pushState.value;
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void refreshPushState();
  }, []);
  return (
    <div class="card" style={{ background: 'var(--surface-2)' }}>
      <div class="row" style={{ gap: 10, marginBottom: 6 }}>
        <Icon name="bell" size={18} />
        <b class="grow">Phone reminders</b>
        {st === 'on' && <span class="badge in">On for this phone</span>}
      </div>
      <div class="muted" style={{ fontSize: 13, fontWeight: 550, marginBottom: 8 }}>
        {st === 'needs-install'
          ? 'On iPhone, first add the app to your Home Screen (Share → Add to Home Screen), open it from there, then turn reminders on.'
          : st === 'unsupported'
            ? 'This browser can’t show reminders. Try the installed app on your phone.'
            : st === 'blocked'
              ? 'Notifications are blocked for this app — allow them in your phone’s settings.'
              : 'A nudge on payday to enter your pay, and a heads-up the day before a payment.'}
      </div>
      <ToggleRow title="Payday: enter my pay" checked={s.remind_pay} onChange={(v) => updateSettings({ remind_pay: v })} />
      <ToggleRow title="Payments due tomorrow" checked={s.remind_bills} onChange={(v) => updateSettings({ remind_bills: v })} />
      {(st === 'off' || st === 'on') && (
        <button
          class={'btn ' + (st === 'on' ? 'soft' : 'primary')}
          style={{ marginTop: 8 }}
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            if (st === 'on') {
              await disablePush();
              toast('Reminders off for this phone');
            } else {
              const msg = await enablePush();
              toast(msg || 'Reminders on 🔔');
            }
            setBusy(false);
          }}
        >
          {st === 'on' ? 'Turn off on this phone' : 'Turn on reminders on this phone'}
        </button>
      )}
    </div>
  );
}
