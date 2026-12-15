import { useState } from 'preact/hooks';
import { db, nowIso, today, uid, upsert, updateSettings, runAutomation } from '../store/store';
import { addDays, displayDate, weekday, WEEKDAYS_SHORT, isValidISODate } from '../lib/dates';
import { money, toCents } from '../lib/money';
import { newAccount } from '../lib/defaults';
import { getConf, session } from '../store/sync';
import { safeToSpend } from '../lib/planner';
import { accountBalance, SPLIT_ACCOUNT_ID } from '../lib/ledger';
import { Icon } from './icons';
import { Field, MoneyInput, Seg, toast, ToggleRow } from './components';
import { openSheet } from './state';
import { newSchedule, saveFixedLoan, setupJoint } from './actions';
import type { Schedule } from '../lib/types';

function nextWeekday(from: string, wd: number) {
  return addDays(from, (wd - weekday(from) + 7) % 7);
}

export function Onboarding() {
  const t = today.value;
  const cloud = !!getConf();
  const signedIn = !!session.value;
  const [step, setStep] = useState(0);
  const [accName, setAccName] = useState('Everyday account');
  const [accBal, setAccBal] = useState('');
  const [payAmt, setPayAmt] = useState('');
  const [payVaries, setPayVaries] = useState(true);
  const [payDay, setPayDay] = useState(2);
  const [payDate, setPayDate] = useState(nextWeekday(t, 2));
  const [payFreq, setPayFreq] = useState<'1' | '2'>('1');
  const [rentAmt, setRentAmt] = useState('');
  const [rentFreq, setRentFreq] = useState<'weekly' | 'fortnightly' | 'monthly'>('fortnightly');
  const [rentDate, setRentDate] = useState(t);
  const [loanName, setLoanName] = useState('');
  const [loanTotal, setLoanTotal] = useState('');
  const [loanPrior, setLoanPrior] = useState('');
  const [loanPriorDate, setLoanPriorDate] = useState('');
  const [loanReg, setLoanReg] = useState('');
  const [loanNext, setLoanNext] = useState(t);
  const [jointAmt, setJointAmt] = useState('');
  const [jointDay, setJointDay] = useState(weekday(t));
  const [jointNext, setJointNext] = useState(t);

  const accountId = () => db.value.accounts.find((a) => !a.deleted && !a.joint && a.id !== SPLIT_ACCOUNT_ID)?.id;
  // Setup never adds a second copy: if a commitment already exists (setup run again), it is updated instead.
  const liveSched = (f: (s: Schedule) => boolean) => db.value.schedules.find((s) => !s.deleted && f(s));
  const saveSched = (existing: Schedule | undefined, fields: Partial<Schedule>) =>
    upsert('schedules', existing ? { ...existing, ...fields, id: existing.id, generate_from: existing.generate_from } : newSchedule(fields));

  const saveAccount = () => {
    const bal = toCents(accBal || '0');
    const existing = db.value.accounts.find((a) => !a.deleted);
    if (existing) {
      // keep history: shift the opening balance so today's balance equals what was entered
      if (accBal && Number.isFinite(bal)) upsert('accounts', { ...existing, name: accName.trim() || existing.name, opening_cents: existing.opening_cents + (bal - accountBalance(db.value, existing, t)) });
    } else upsert('accounts', newAccount(uid(), accName.trim() || 'Everyday account', nowIso(), Number.isFinite(bal) ? bal : 0, 0));
    setStep(2);
  };

  const salaryCat = () => db.value.categories.find((c) => !c.deleted && c.kind === 'income' && /salary|pay|wage/i.test(c.name))?.id ?? null;
  const rentCat = () => db.value.categories.find((c) => !c.deleted && c.kind === 'expense' && /rent/i.test(c.name))?.id ?? null;

  const savePay = () => {
    const c = payVaries ? 0 : toCents(payAmt);
    if (!payVaries && !(c > 0)) return toast('Enter your pay');
    saveSched(
      liveSched((s) => s.is_payday || s.tag === 'salary'),
      { name: 'Salary', kind: 'income', tag: 'salary', amount_cents: c, amount_varies: payVaries, auto_confirm: !payVaries, account_id: accountId() ?? '', category_id: salaryCat(), freq: 'weekly', interval: Number(payFreq), anchor_date: payDate, is_payday: true, set_aside: false, generate_from: t },
    );
    updateSettings({ week_start: weekday(payDate) });
    setStep(3);
  };

  const saveRent = (skip = false) => {
    if (!skip) {
      const c = toCents(rentAmt);
      if (!(c > 0)) return toast('Enter your rent, or skip');
      saveSched(
        liveSched((s) => s.tag === 'rent'),
        { name: 'Rent', kind: 'expense', tag: 'rent', amount_cents: c, auto_confirm: true, account_id: accountId() ?? '', category_id: rentCat(), freq: rentFreq === 'monthly' ? 'monthly' : 'weekly', interval: rentFreq === 'fortnightly' ? 2 : 1, anchor_date: rentDate, generate_from: t },
      );
      if (rentFreq === 'fortnightly') updateSettings({ fortnight_anchor: rentDate });
    }
    runAutomation();
    setStep(4);
  };

  const saveLoan = (skip = false) => {
    if (!skip) {
      const tc = toCents(loanTotal);
      const rc = toCents(loanReg);
      if (!(tc > 0) || !(rc > 0)) return toast('Enter the total and the repayment, or skip');
      const name = loanName.trim() || 'Loan';
      const same = db.value.loans.find((l) => !l.deleted && !l.archived && l.mode === 'fixed' && l.name.trim().toLowerCase() === name.toLowerCase());
      saveFixedLoan({
        loan: { ...(same ?? {}), id: same?.id ?? uid(), name, mode: 'fixed', total_cents: tc, prior_paid_cents: toCents(loanPrior || '0') || 0, prior_paid_date: isValidISODate(loanPriorDate) ? loanPriorDate : null, balance_cents: 0, balance_date: t, annual_rate: 0, repayment_cents: rc, repayment_freq: 'monthly', schedule_id: same?.schedule_id ?? null, archived: false, updated_at: nowIso(), deleted: false },
        regular: rc,
        freq: 'monthly',
        nextDate: loanNext,
        accountId: accountId() ?? '',
      });
    }
    setStep(5);
  };

  const saveJoint = (skip = false) => {
    if (!skip) {
      const c = toCents(jointAmt);
      if (!(c > 0)) return toast('Enter your contribution, or skip');
      const jointAcc = db.value.accounts.find((a) => !a.deleted && a.joint);
      const jointSched = jointAcc && liveSched((s) => s.kind === 'transfer' && s.to_account_id === jointAcc.id);
      if (jointAcc && jointSched) upsert('schedules', { ...jointSched, amount_cents: c, freq: 'weekly', interval: 1, anchor_date: jointNext });
      else setupJoint({ name: 'Joint savings', amount: c, freq: 'weekly', nextDate: jointNext, fromAccountId: accountId() ?? '', startingBalance: 0 });
    }
    runAutomation();
    setStep(6);
  };

  const finish = () => {
    updateSettings({ onboarded: true });
    location.hash = '#/home';
  };

  const steps = 7;
  return (
    <div class="onb">
      <div class="steps" aria-hidden="true">
        {Array.from({ length: steps }, (_, i) => (
          <i key={i} class={i <= step ? 'on' : ''} />
        ))}
      </div>

      {step === 0 && (
        <div class="fade-in" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <div class="logo" style={{ width: 56, height: 56, borderRadius: 18, fontSize: 24, marginTop: 30 }}>
            M
          </div>
          <h1>Your money, on autopilot.</h1>
          <p class="lead">Set up your account, payday and rent once. From then on, the app records them for you, tells you what's safe to spend, and warns you before money gets tight.</p>
          <div class="stack" style={{ gap: 10, marginBottom: 24 }}>
            {[
              ['wallet', 'Safe to spend until payday — always up to date'],
              ['repeat', 'Pay, rent and bills added automatically'],
              ['chart', 'Weekly, fortnightly and monthly breakdowns'],
              ['lock', 'Private: only you can see your data'],
            ].map(([i, s]) => (
              <div class="row" key={s} style={{ gap: 12, fontWeight: 600 }}>
                <div class="avatar sm" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                  <Icon name={i} size={17} />
                </div>
                {s}
              </div>
            ))}
          </div>
          <div style={{ marginTop: 'auto' }} class="stack">
            {cloud && !signedIn ? (
              <>
                <button class="btn primary block" onClick={() => openSheet({ type: 'cloud' })}>
                  <Icon name="cloud" size={18} /> Sign in to my account
                </button>
                <p class="note" style={{ textAlign: 'center', margin: '2px 0' }}>
                  Already set up on another phone or computer? Sign in and everything appears here — nothing is set up twice.
                </p>
                <button class="btn soft block" onClick={() => setStep(1)}>
                  I’m new — set up from scratch
                </button>
              </>
            ) : (
              <>
                <button class="btn primary block" onClick={() => setStep(1)}>
                  Get started
                </button>
                {!signedIn && (
                  <button class="btn soft block" onClick={() => openSheet({ type: 'cloud' })}>
                    <Icon name="cloud" size={18} /> I already use cloud sync — sign in
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {step === 1 && (
        <div class="fade-in">
          <h1>Your main account</h1>
          <p class="lead">The account your pay goes into. You can add savings and other accounts later.</p>
          <div class="fields">
            <Field label="Name">
              <input class="input" value={accName} onInput={(e) => setAccName(e.currentTarget.value)} />
            </Field>
            <Field label="Balance right now" hint="Check your banking app — this is the starting point.">
              <MoneyInput value={accBal} onInput={setAccBal} autoFocus />
            </Field>
            <button class="btn primary block" onClick={saveAccount}>
              Continue
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div class="fade-in">
          <h1>Your pay</h1>
          <p class="lead">{payVaries ? 'Every payday the app asks what you were paid — one quick entry, and your whole plan updates. No guessing.' : "It'll be added automatically every payday."}</p>
          <div class="fields">
            <ToggleRow title="My pay changes each week" sub="No fixed amount — you'll be prompted to enter the actual pay" checked={payVaries} onChange={setPayVaries} />
            {!payVaries && (
              <Field label="Take-home pay">
                <MoneyInput value={payAmt} onInput={setPayAmt} />
              </Field>
            )}
            <Field label="Paid every">
              <Seg
                value={payFreq}
                onChange={setPayFreq}
                options={[
                  { value: '1', label: 'Week' },
                  { value: '2', label: 'Fortnight' },
                ]}
              />
            </Field>
            <div class="field">
              <label>On</label>
              <div class="weekday-pick">
                {WEEKDAYS_SHORT.map((w, i) => (
                  <button
                    key={w}
                    class={payDay === i ? 'on' : ''}
                    onClick={() => {
                      setPayDay(i);
                      setPayDate(nextWeekday(t, i));
                    }}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>
            <Field label="Next payday" hint={payFreq === '2' ? 'Pick the date of your next pay so the fortnight lines up.' : undefined}>
              <input class="input" type="date" value={payDate} onInput={(e) => isValidISODate(e.currentTarget.value) && (setPayDate(e.currentTarget.value), setPayDay(weekday(e.currentTarget.value)))} />
            </Field>
            <button class="btn primary block" onClick={savePay}>
              Continue
            </button>
            <button class="btn soft block" onClick={() => setStep(3)}>
              Skip for now
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div class="fade-in">
          <h1>Your rent</h1>
          <p class="lead">Recorded automatically on the day. Between rent days, the app quietly sets aside a share from each pay.</p>
          <div class="fields">
            <Field label="Rent amount">
              <MoneyInput value={rentAmt} onInput={setRentAmt} autoFocus />
            </Field>
            <Field label="Paid every">
              <Seg
                value={rentFreq}
                onChange={setRentFreq}
                options={[
                  { value: 'weekly', label: 'Week' },
                  { value: 'fortnightly', label: 'Fortnight' },
                  { value: 'monthly', label: 'Month' },
                ]}
              />
            </Field>
            <Field label="Next rent payment">
              <input class="input" type="date" value={rentDate} onInput={(e) => isValidISODate(e.currentTarget.value) && setRentDate(e.currentTarget.value)} />
            </Field>
            <button class="btn primary block" onClick={() => saveRent()}>
              Continue
            </button>
            <button class="btn soft block" onClick={() => saveRent(true)}>
              I don't pay rent / skip
            </button>
          </div>
        </div>
      )}

      {step === 4 && (
        <div class="fade-in">
          <h1>Money you're repaying</h1>
          <p class="lead">A set amount you've agreed to pay back — e.g. a loan from family. The app records each repayment, shows your progress and stops when it's repaid.</p>
          <div class="fields">
            <Field label="Name">
              <input class="input" value={loanName} placeholder="e.g. Student loan" onInput={(e) => setLoanName(e.currentTarget.value)} />
            </Field>
            <Field label="Total to repay">
              <MoneyInput value={loanTotal} onInput={setLoanTotal} />
            </Field>
            <div class="fields-2">
              <Field label="Already repaid">
                <MoneyInput value={loanPrior} onInput={setLoanPrior} placeholder="0.00" />
              </Field>
              <Field label="Last paid on">
                <input class="input" type="date" value={loanPriorDate} onInput={(e) => setLoanPriorDate(e.currentTarget.value)} />
              </Field>
            </div>
            <div class="fields-2">
              <Field label="Monthly repayment">
                <MoneyInput value={loanReg} onInput={setLoanReg} />
              </Field>
              <Field label="Next repayment">
                <input class="input" type="date" value={loanNext} onInput={(e) => isValidISODate(e.currentTarget.value) && setLoanNext(e.currentTarget.value)} />
              </Field>
            </div>
            <div class="hint">Repayments already made count towards your progress but aren't taken from today's balance. You can switch to weekly or fortnightly later.</div>
            <button class="btn primary block" onClick={() => saveLoan()}>
              Continue
            </button>
            <button class="btn soft block" onClick={() => saveLoan(true)}>
              No loan / skip
            </button>
          </div>
        </div>
      )}

      {step === 5 && (
        <div class="fade-in">
          <h1>Joint savings</h1>
          <p class="lead">Saving with a partner? Your regular contribution is recorded automatically as savings — kept apart from your spending and your personal savings.</p>
          <div class="fields">
            <Field label="Your weekly contribution">
              <MoneyInput value={jointAmt} onInput={setJointAmt} />
            </Field>
            <div class="field">
              <label>Every</label>
              <div class="weekday-pick">
                {WEEKDAYS_SHORT.map((w, i) => (
                  <button
                    key={w}
                    class={jointDay === i ? 'on' : ''}
                    onClick={() => {
                      setJointDay(i);
                      setJointNext(nextWeekday(t, i));
                    }}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>
            <Field label="Next contribution">
              <input class="input" type="date" value={jointNext} onInput={(e) => isValidISODate(e.currentTarget.value) && (setJointNext(e.currentTarget.value), setJointDay(weekday(e.currentTarget.value)))} />
            </Field>
            <button class="btn primary block" onClick={() => saveJoint()}>
              Continue
            </button>
            <button class="btn soft block" onClick={() => saveJoint(true)}>
              Skip
            </button>
          </div>
        </div>
      )}

      {step === 6 && (
        <div class="fade-in" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <h1>You're set 🎉</h1>
          {(() => {
            const s = safeToSpend(db.value, t);
            return (
              <div class="hero" style={{ marginBottom: 18 }}>
                <div class="hero-label">Safe to spend{s.nextPayday ? ' until payday' : ''}</div>
                <div class="hero-amt">{money(s.safe)}</div>
                {s.nextPayday && <div class="hero-sub">Next payday {displayDate(s.nextPayday, t)}</div>}
              </div>
            );
          })()}
          <p class="lead">Add other regular bills — phone, insurance, subscriptions, loans — under <b>Plan → Recurring</b>, and the app will handle them too.</p>
          <button class="btn primary block" style={{ marginTop: 'auto' }} onClick={finish}>
            Open my dashboard
          </button>
        </div>
      )}
    </div>
  );
}
