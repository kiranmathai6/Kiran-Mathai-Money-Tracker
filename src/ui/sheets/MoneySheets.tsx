/** Sheets for the money plan: payday entry, fixed loans, extra repayments, joint savings. */
import { useState } from 'preact/hooks';
import { db, nowIso, today, uid } from '../../store/store';
import { addDays, displayDate, displayMonth, isValidISODate, weekday, WEEKDAYS_SHORT } from '../../lib/dates';
import { centsToInput, money, toCents } from '../../lib/money';
import { activeAccounts, spendableAccounts } from '../../lib/ledger';
import { extraRepaymentEffect, fixedLoanStatus } from '../../lib/loans';
import { weekPlan } from '../../lib/coach';
import type { Loan, Txn } from '../../lib/types';
import { Field, MoneyInput, Seg, Sheet, toast } from '../components';
import { closeSheet, openSheet } from '../state';
import { addExtraRepayment, archiveLoan, catIdByName, enterPay, saveFixedLoan, saveFlexibleDebt, setupJoint } from '../actions';
import { Icon } from '../icons';

function AccountPick({ value, onChange, spendOnly }: { value: string; onChange: (v: string) => void; spendOnly?: boolean }) {
  const accs = spendOnly ? spendableAccounts(db.value) : activeAccounts(db.value);
  return (
    <select class="input" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
      {accs.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
}

/* ---------------- payday ---------------- */

export function PaySheet({ entry }: { entry?: Txn | null }) {
  const t = today.value;
  const e = entry === undefined ? weekPlan(db.value, t).awaitingPay : entry;
  const [v, setV] = useState('');
  const [date, setDate] = useState(e?.date ?? t);
  const plan = weekPlan(db.value, t);
  const cents = toCents(v);
  const afterCommit = cents + plan.payReceived - plan.commitmentsTotal;
  const toSave = Math.min(plan.savingsTarget, Math.max(0, afterCommit));
  const preview = Math.max(0, afterCommit - toSave);
  const save = () => {
    if (!(cents > 0)) return toast('Enter the amount you were paid');
    enterPay(e ?? null, cents, date);
    closeSheet();
  };
  return (
    <Sheet
      title={e ? `Payday · ${displayDate(e.date, t)}` : 'Add pay'}
      onClose={closeSheet}
      footer={
        <>
          <button class="btn soft" onClick={() => openSheet({ type: 'txn', defaults: { kind: 'income' } })}>
            Other income
          </button>
          <button class="btn primary" onClick={save}>
            Save pay
          </button>
        </>
      }
    >
      <p class="muted" style={{ margin: '0 0 6px', fontWeight: 550 }}>
        What landed in your account? Take-home pay, after tax.
      </p>
      <MoneyInput big value={v} onInput={setV} autoFocus />
      {plan.pay.typical > 0 && (
        <div class="chips" style={{ justifyContent: 'center', marginTop: 4 }}>
          <button class="chip" onClick={() => setV(centsToInput(plan.pay.typical))}>
            Usual {money(plan.pay.typical)}
          </button>
          {plan.pay.last > 0 && plan.pay.last !== plan.pay.typical && (
            <button class="chip" onClick={() => setV(centsToInput(plan.pay.last))}>
              Last week {money(plan.pay.last)}
            </button>
          )}
        </div>
      )}
      {cents > 0 && plan.commitmentsTotal > 0 && (
        <div class="card fade-in" style={{ background: 'var(--surface-2)', marginTop: 14 }}>
          <div class="kv">
            <span>Commitments this week</span>
            <span class="amt">−{money(plan.commitmentsTotal)}</span>
          </div>
          {plan.savingsTarget > 0 && (
            <div class="kv">
              <span>Savings</span>
              <span class="amt">−{money(toSave)}</span>
            </div>
          )}
          <div class="kv" style={{ fontWeight: 800 }}>
            <span>Spending money this week</span>
            <span class={'amt ' + (afterCommit < 0 ? 'out' : 'in')}>{afterCommit < 0 ? `${money(-afterCommit)} short` : money(preview)}</span>
          </div>
        </div>
      )}
      <Field label="Date received">
        <input class="input" type="date" value={date} onInput={(ev) => isValidISODate(ev.currentTarget.value) && setDate(ev.currentTarget.value)} />
      </Field>
    </Sheet>
  );
}

/* ---------------- fixed-total loan ---------------- */

export function FixedLoanSheet({ loan, flexible: startFlexible }: { loan?: Loan; flexible?: boolean }) {
  const t = today.value;
  const d = db.value;
  const saved = !!loan && d.loans.some((x) => x.id === loan.id);
  const sched = loan?.schedule_id ? d.schedules.find((s) => s.id === loan.schedule_id && !s.deleted) : undefined;
  const status = saved ? fixedLoanStatus(d, loan!, t) : null;
  const [flexible, setFlexible] = useState(startFlexible ?? (saved && !sched));
  const [l, setL] = useState<Loan>(
    loan ?? { id: uid(), name: '', mode: 'fixed', total_cents: 0, prior_paid_cents: 0, prior_paid_date: null, balance_cents: 0, balance_date: t, annual_rate: 0, repayment_cents: 0, repayment_freq: 'monthly', schedule_id: null, archived: false, updated_at: nowIso(), deleted: false },
  );
  const [total, setTotal] = useState(l.total_cents ? centsToInput(l.total_cents) : '');
  const [prior, setPrior] = useState(l.prior_paid_cents ? centsToInput(l.prior_paid_cents) : '');
  const [regular, setRegular] = useState(sched ? centsToInput(sched.amount_cents) : l.repayment_cents ? centsToInput(l.repayment_cents) : '');
  const [freq, setFreq] = useState<Loan['repayment_freq']>(l.repayment_freq);
  const [next, setNext] = useState(status?.nextDate ?? sched?.anchor_date ?? t);
  const [account, setAccount] = useState(sched?.account_id ?? spendableAccounts(d)[0]?.id ?? '');
  const save = () => {
    const tc = toCents(total);
    const rc = toCents(regular);
    if (!l.name.trim()) return toast('Give the loan a name');
    if (!(tc > 0)) return toast('Enter the total to repay');
    if (flexible) {
      saveFlexibleDebt({ ...l, total_cents: tc, prior_paid_cents: toCents(prior || '0') || 0 });
      return closeSheet();
    }
    if (!(rc > 0)) return toast('Enter the regular repayment');
    if (!account) return toast('Add an account first');
    saveFixedLoan({ loan: { ...l, total_cents: tc, prior_paid_cents: toCents(prior || '0') || 0 }, regular: rc, freq, nextDate: next, accountId: account });
    closeSheet();
  };
  const tc = toCents(total) || 0;
  const pc = toCents(prior || '0') || 0;
  const rc = toCents(regular) || 0;
  const left = Math.max(0, tc - pc - (status ? status.repaid - (loan?.prior_paid_cents ?? 0) : 0));
  const n = rc > 0 ? Math.ceil(left / rc) : 0;
  return (
    <Sheet
      title={saved ? 'Edit' : flexible ? 'Money I owe' : 'New loan to repay'}
      onClose={closeSheet}
      footer={
        <>
          {saved && (
            <button
              class="btn soft"
              onClick={() => {
                archiveLoan(loan!);
                closeSheet();
              }}
            >
              Archive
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
          <input class="input" value={l.name} placeholder={flexible ? 'e.g. Money from a friend' : 'e.g. Student loan'} onInput={(e) => setL({ ...l, name: e.currentTarget.value })} />
        </Field>
        <Field label="How you'll pay it back">
          <Seg
            value={flexible ? 'flex' : 'regular'}
            onChange={(v) => setFlexible(v === 'flex')}
            options={[
              { value: 'regular', label: 'Same amount regularly' },
              { value: 'flex', label: 'Whenever I can' },
            ]}
          />
        </Field>
        <Field label={flexible ? 'Total I owe' : 'Total to repay'} hint={flexible ? 'If you owe more later (e.g. new shared bills), just edit this.' : "The full amount you've agreed to pay back. You can change it any time."}>
          <MoneyInput value={total} onInput={setTotal} />
        </Field>
        <div class="fields-2">
          <Field label="Already repaid">
            <MoneyInput value={prior} onInput={setPrior} placeholder="0.00" />
          </Field>
          <Field label="Last paid on">
            <input class="input" type="date" value={l.prior_paid_date ?? ''} onInput={(e) => setL({ ...l, prior_paid_date: isValidISODate(e.currentTarget.value) ? e.currentTarget.value : null })} />
          </Field>
        </div>
        <div class="hint" style={{ marginTop: -6 }}>
          Repayments made before you started using the app. They're counted as repaid but not taken from your balance again.
        </div>
        {!flexible && (
          <>
        <div class="fields-2">
          <Field label="Regular repayment">
            <MoneyInput value={regular} onInput={setRegular} />
          </Field>
          <Field label="Next repayment">
            <input class="input" type="date" value={next} onInput={(e) => isValidISODate(e.currentTarget.value) && setNext(e.currentTarget.value)} />
          </Field>
        </div>
        <Field label="Repaid every">
          <Seg
            value={freq}
            onChange={setFreq}
            options={[
              { value: 'monthly', label: 'Month' },
              { value: 'fortnightly', label: 'Fortnight' },
              { value: 'weekly', label: 'Week' },
            ]}
          />
        </Field>
        <Field label="Paid from">
          <AccountPick value={account} onChange={setAccount} spendOnly />
        </Field>
          </>
        )}
        {!flexible && tc > 0 && rc > 0 && (
          <div class="card" style={{ background: 'var(--surface-2)' }}>
            <div class="kv">
              <span>Still to repay</span>
              <span class="amt">{money(left)}</span>
            </div>
            <div class="kv">
              <span>Repayments left</span>
              <span>{n}</span>
            </div>
            {n > 0 && (
              <div class="kv">
                <span>Last one</span>
                <span class="amt">{money(left - (n - 1) * rc)}</span>
              </div>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

export function ExtraRepaymentSheet({ loan }: { loan: Loan }) {
  const t = today.value;
  const d = db.value;
  const sched = loan.schedule_id ? d.schedules.find((s) => s.id === loan.schedule_id) : undefined;
  const flexible = !sched || sched.deleted;
  const [v, setV] = useState('');
  const [date, setDate] = useState(t);
  const [account, setAccount] = useState(sched?.account_id ?? spendableAccounts(d)[0]?.id ?? '');
  const cents = toCents(v) || 0;
  const eff = cents > 0 ? extraRepaymentEffect(d, loan, t, cents) : null;
  return (
    <Sheet
      title={flexible ? 'Record a payment' : 'Extra repayment'}
      onClose={closeSheet}
      footer={
        <button
          class="btn primary block"
          onClick={() => {
            if (!(cents > 0)) return toast('Enter an amount');
            addExtraRepayment(loan, cents, date, account);
            closeSheet();
          }}
        >
          Record repayment
        </button>
      }
    >
      <MoneyInput big value={v} onInput={setV} autoFocus />
      {eff && (
        <div class="card fade-in" style={{ background: 'var(--in-soft)', borderColor: 'transparent', marginBottom: 12 }}>
          <div style={{ fontWeight: 800 }}>
            {eff.after.done ? 'This pays it off completely 🎉' : flexible ? `${money(eff.after.outstanding)} left after this` : eff.paymentsSaved > 0 ? `${eff.paymentsSaved} repayment${eff.paymentsSaved === 1 ? '' : 's'} sooner` : 'Smaller final repayment'}
          </div>
          <div class="muted" style={{ fontSize: 13.5, fontWeight: 550 }}>
            {eff.after.done ? `${money(eff.before.outstanding)} cleared.` : flexible ? `${Math.round(((eff.before.repaid + cents) / Math.max(1, eff.before.total)) * 100)}% paid off.` : `Left to repay ${money(eff.after.outstanding)} · finished ${eff.after.completion ? displayMonth(eff.after.completion) : '—'}${eff.before.completion && eff.after.completion !== eff.before.completion ? ` instead of ${displayMonth(eff.before.completion)}` : ''}.`}
          </div>
        </div>
      )}
      <div class="fields">
        <div class="fields-2">
          <Field label="Date">
            <input class="input" type="date" value={date} onInput={(e) => isValidISODate(e.currentTarget.value) && setDate(e.currentTarget.value)} />
          </Field>
          <Field label="Paid from">
            <AccountPick value={account} onChange={setAccount} />
          </Field>
        </div>
      </div>
    </Sheet>
  );
}

/* ---------------- joint savings ---------------- */

export function JointSetupSheet() {
  const t = today.value;
  const d = db.value;
  const [name, setName] = useState('Joint savings');
  const [amt, setAmt] = useState('');
  const [freq, setFreq] = useState<'weekly' | 'fortnightly' | 'monthly'>('weekly');
  const [wd, setWd] = useState(weekday(t));
  const [next, setNext] = useState(t);
  const [from, setFrom] = useState(spendableAccounts(d)[0]?.id ?? '');
  const [start, setStart] = useState('');
  return (
    <Sheet
      title="Joint savings"
      onClose={closeSheet}
      footer={
        <button
          class="btn primary block"
          onClick={() => {
            if (!from) return toast('Add your everyday account first');
            setupJoint({ name, amount: toCents(amt) || 0, freq, nextDate: next, fromAccountId: from, startingBalance: toCents(start || '0') || 0 });
            closeSheet();
          }}
        >
          Set up
        </button>
      }
    >
      <div class="banner" style={{ marginBottom: 14 }}>
        <Icon name="users" size={18} />
        <div class="grow" style={{ fontSize: 13.5 }}>
          Your contributions are recorded as <b>savings transfers</b> — not spending — and kept separate from your personal savings. Your partner's share is never assumed; add it only if you want to.
        </div>
      </div>
      <div class="fields">
        <Field label="Name">
          <input class="input" value={name} onInput={(e) => setName(e.currentTarget.value)} />
        </Field>
        <div class="fields-2">
          <Field label="Your contribution">
            <MoneyInput value={amt} onInput={setAmt} />
          </Field>
          <Field label="Every">
            <select class="input" value={freq} onChange={(e) => setFreq(e.currentTarget.value as typeof freq)}>
              <option value="weekly">Week</option>
              <option value="fortnightly">Fortnight</option>
              <option value="monthly">Month</option>
            </select>
          </Field>
        </div>
        {freq !== 'monthly' && (
          <div class="field">
            <label>On</label>
            <div class="weekday-pick">
              {WEEKDAYS_SHORT.map((w, i) => (
                <button
                  key={w}
                  class={wd === i ? 'on' : ''}
                  onClick={() => {
                    setWd(i);
                    setNext(addDays(t, (i - weekday(t) + 7) % 7));
                  }}
                >
                  {w}
                </button>
              ))}
            </div>
          </div>
        )}
        <div class="fields-2">
          <Field label="Next contribution">
            <input class="input" type="date" value={next} onInput={(e) => isValidISODate(e.currentTarget.value) && (setNext(e.currentTarget.value), setWd(weekday(e.currentTarget.value)))} />
          </Field>
          <Field label="From">
            <AccountPick value={from} onChange={setFrom} spendOnly />
          </Field>
        </div>
        <Field label="Already in the joint account (optional)" hint="Today's total, if you want the balance to match your bank. Leave blank to start from zero.">
          <MoneyInput value={start} onInput={setStart} />
        </Field>
      </div>
    </Sheet>
  );
}

export function partnerDefaults(accountId: string): Partial<Txn> {
  return { kind: 'income', account_id: accountId, payee: 'Partner contribution', category_id: catIdByName('income', /partner/i) };
}
