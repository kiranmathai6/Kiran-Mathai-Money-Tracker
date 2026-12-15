/** User actions with friendly feedback and undo. */
import { db, nowIso, today, upsert, uid, runAutomation } from '../store/store';
import { toast } from './components';
import { accountBalance, restoredTxn } from '../lib/ledger';
import { occurrenceId, makeOccurrenceTxn } from '../lib/schedule';
import { rulePatternFor, normalisePayee } from '../lib/categorise';
import { money } from '../lib/money';
import type { Account, Loan, Schedule, Txn } from '../lib/types';
import type { Projected } from '../lib/schedule';
import { planMarkPaid, planSettle, planSplitBill, SPLIT_ACCOUNT_ID, SPLIT_COLOR, type SettleInput, type SplitBillInput, type SplitItem } from '../lib/splitwise';

export function newTxn(p: Partial<Txn> = {}): Txn {
  const firstAcc = db.value.accounts.find((a) => !a.deleted && !a.archived && a.include_in_spendable) ?? db.value.accounts.find((a) => !a.deleted);
  return {
    id: uid(),
    date: today.value,
    kind: 'expense',
    amount_cents: 0,
    account_id: firstAcc?.id ?? '',
    to_account_id: null,
    category_id: null,
    payee: '',
    note: '',
    status: 'confirmed',
    source: 'manual',
    schedule_id: null,
    import_ref: null,
    loan_id: null,
    updated_at: nowIso(),
    deleted: false,
    ...p,
  } as Txn;
}

export function saveTxn(t: Txn, original?: Txn) {
  upsert('transactions', t);
  // learn: when you pick a category for a payee, remember it for next time / imports
  if (t.payee && t.category_id && t.kind !== 'transfer' && (!original || original.category_id !== t.category_id)) {
    const pattern = rulePatternFor(t.payee);
    if (pattern.length >= 3 && t.source !== 'schedule') {
      const existing = db.value.rules.find((r) => !r.deleted && r.pattern === pattern);
      if (!existing) upsert('rules', { id: uid(), pattern, category_id: t.category_id, updated_at: nowIso(), deleted: false });
      else if (existing.category_id !== t.category_id) upsert('rules', { ...existing, category_id: t.category_id });
    }
  }
  toast(original ? 'Saved' : t.kind === 'income' ? 'Income added' : t.kind === 'transfer' ? 'Transfer added' : 'Expense added');
}

export function deleteTxn(t: Txn) {
  // scheduled occurrences are kept as "skipped" so automation never re-creates them
  const next: Txn = t.schedule_id ? { ...t, status: 'skipped' } : { ...t, deleted: true };
  upsert('transactions', next);
  toast(t.schedule_id ? 'Removed — it won’t be re-created' : 'Deleted — find it in Recently deleted', { label: 'Undo', run: () => upsert('transactions', { ...t }) });
}

export function restoreTxn(t: Txn) {
  upsert('transactions', restoredTxn(t));
  toast('Restored — your balance and plan are updated');
}

export function confirmTxn(t: Txn, amount?: number) {
  upsert('transactions', { ...t, status: 'confirmed', amount_cents: amount ?? t.amount_cents });
  toast('Confirmed');
}

export function confirmAllPending() {
  const p = db.value.transactions.filter((t) => !t.deleted && t.status === 'pending' && t.date <= today.value && t.amount_cents > 0); // pay waiting for its amount is entered separately
  upsert('transactions', p.map((t) => ({ ...t, status: 'confirmed' as const })));
  toast(`${p.length} confirmed`);
}

/** Record an expected (future) payment now — e.g. paid early, or a different amount. */
export function projectedToTxn(p: Projected, status: Txn['status'] = 'confirmed'): Txn {
  return { ...makeOccurrenceTxn(p.schedule, p.date, nowIso()), status };
}

export function skipProjected(p: Projected) {
  const t = projectedToTxn(p, 'skipped');
  upsert('transactions', t);
  toast(`Skipped ${p.schedule.name}`, { label: 'Undo', run: () => upsert('transactions', { ...t, deleted: true }) });
}

export function newSchedule(p: Partial<Schedule> = {}): Schedule {
  const firstAcc = db.value.accounts.find((a) => !a.deleted && !a.archived && a.include_in_spendable);
  return {
    id: uid(),
    name: '',
    kind: 'expense',
    tag: 'bill',
    amount_cents: 0,
    amount_varies: false,
    account_id: firstAcc?.id ?? '',
    to_account_id: null,
    category_id: null,
    freq: 'monthly',
    interval: 1,
    anchor_date: today.value,
    month_day: null,
    end_date: null,
    max_count: null,
    generate_from: today.value,
    auto_confirm: true,
    paused: false,
    pause_from: null,
    pause_until: null,
    set_aside: true,
    is_payday: false,
    notes: '',
    updated_at: nowIso(),
    deleted: false,
    ...p,
  };
}

export function saveSchedule(s: Schedule, isNew: boolean) {
  if (s.is_payday) {
    // only one main payday
    const others = db.value.schedules.filter((x) => x.id !== s.id && x.is_payday && !x.deleted);
    if (others.length) upsert('schedules', others.map((o) => ({ ...o, is_payday: false })));
  }
  upsert('schedules', s);
  const n = runAutomation();
  toast(isNew ? `${s.name} scheduled${n ? ` · ${n} added` : ''}` : 'Schedule updated');
}

export function pauseSchedule(s: Schedule, until: string | null) {
  upsert('schedules', { ...s, paused: true, pause_from: today.value, pause_until: until });
  toast(until ? `Paused until ${until.split('-').reverse().join('/')}` : 'Paused');
}

export function resumeSchedule(s: Schedule) {
  // don't back-fill the paused period
  upsert('schedules', { ...s, paused: false, pause_from: null, pause_until: null, generate_from: s.generate_from > today.value ? s.generate_from : today.value });
  runAutomation();
  toast('Resumed');
}

export function endSchedule(s: Schedule) {
  upsert('schedules', { ...s, end_date: today.value });
  toast(`${s.name} ended — past entries kept`);
}

export function deleteSchedule(s: Schedule) {
  upsert('schedules', { ...s, deleted: true });
  toast(`${s.name} deleted — past entries kept`, { label: 'Undo', run: () => upsert('schedules', { ...s }) });
}

/** "Tally": make the app match your real bank balance by recording the difference. */
export function reconcile(a: Account, actualCents: number) {
  const current = accountBalance(db.value, a, today.value);
  const diff = actualCents - current;
  if (diff === 0) {
    toast('Already matches your bank 👍');
    return;
  }
  upsert('transactions', {
    ...newTxn(),
    kind: diff > 0 ? 'income' : 'expense',
    amount_cents: Math.abs(diff),
    account_id: a.id,
    payee: 'Balance adjustment',
    note: `Matched to bank balance ${money(actualCents)}`,
    source: 'adjustment',
    category_id: null,
  });
  toast(`Adjusted by ${money(diff)}`);
}

export function payeeSuggestions(prefix: string, kind: Txn['kind']): { payee: string; category_id: string | null; amount: number }[] {
  const p = normalisePayee(prefix);
  const seen = new Map<string, { payee: string; category_id: string | null; amount: number; n: number }>();
  for (const t of db.value.transactions) {
    if (t.deleted || t.kind !== kind || !t.payee || t.source === 'schedule') continue;
    const k = normalisePayee(t.payee);
    if (p && !k.includes(p)) continue;
    const e = seen.get(k);
    if (e) {
      e.n++;
      e.category_id = t.category_id;
      e.amount = t.amount_cents;
    } else seen.set(k, { payee: t.payee, category_id: t.category_id, amount: t.amount_cents, n: 1 });
  }
  return [...seen.values()].sort((a, b) => b.n - a.n).slice(0, 6);
}

export { occurrenceId };

/* ---------------- Money plan actions ---------------- */

export function catIdByName(kind: 'expense' | 'income', re: RegExp): string | null {
  return db.value.categories.find((c) => !c.deleted && c.kind === kind && re.test(c.name))?.id ?? null;
}

/** Record this payday's actual pay (fills in the automatic "amount varies" entry). */
export function enterPay(entry: Txn | null, cents: number, date?: string) {
  const sched = db.value.schedules.find((s) => !s.deleted && s.is_payday);
  const t: Txn = entry
    ? { ...entry, amount_cents: cents, status: 'confirmed', date: date ?? entry.date }
    : newTxn({ kind: 'income', amount_cents: cents, date: date ?? today.value, payee: sched?.name ?? 'Pay', category_id: sched?.category_id ?? catIdByName('income', /salary|pay|wage/i), account_id: sched?.account_id || newTxn().account_id });
  upsert('transactions', t);
  toast(`Pay of ${money(cents)} added — your plan is updated`, entry ? { label: 'Undo', run: () => upsert('transactions', { ...entry }) } : undefined);
}

export interface FixedLoanInput {
  loan: Loan;
  regular: number;
  freq: 'weekly' | 'fortnightly' | 'monthly';
  nextDate: string;
  accountId: string;
}

/** Save a fixed-total loan and its repayment schedule (created or updated together). */
export function saveFixedLoan({ loan, regular, freq, nextDate, accountId }: FixedLoanInput) {
  const existing = loan.schedule_id ? db.value.schedules.find((s) => s.id === loan.schedule_id) : undefined;
  const revived = !!existing?.deleted;
  const rhythm = { freq: (freq === 'monthly' ? 'monthly' : 'weekly') as Schedule['freq'], interval: freq === 'fortnightly' ? 2 : 1 };
  let schedule: Schedule;
  if (existing) {
    const moved = revived || existing.anchor_date !== nextDate || existing.freq !== rhythm.freq || existing.interval !== rhythm.interval;
    schedule = {
      ...existing,
      name: loan.name,
      amount_cents: regular,
      account_id: accountId,
      ...rhythm,
      anchor_date: moved ? nextDate : existing.anchor_date,
      month_day: null,
      // a changed rhythm only applies from now on — never back-fills
      generate_from: moved ? (nextDate > today.value ? nextDate : today.value) : existing.generate_from,
      paused: false,
      deleted: false,
    };
  } else {
    schedule = newSchedule({
      name: loan.name,
      kind: 'expense',
      tag: 'loan',
      amount_cents: regular,
      account_id: accountId,
      category_id: catIdByName('expense', /loan/i),
      ...rhythm,
      anchor_date: nextDate,
      generate_from: nextDate > today.value ? nextDate : today.value,
      auto_confirm: true,
      set_aside: true,
    });
  }
  upsert('schedules', schedule);
  upsert('loans', { ...loan, mode: 'fixed', schedule_id: schedule.id, repayment_cents: regular, repayment_freq: freq, name: loan.name.trim() });
  runAutomation();
  toast('Loan saved');
}

/** A debt with no fixed repayments (e.g. Splitwise): paid off whenever you can. Ends any old schedule; past entries stay. */
export function saveFlexibleDebt(loan: Loan) {
  const sched = loan.schedule_id ? db.value.schedules.find((s) => s.id === loan.schedule_id && !s.deleted) : undefined;
  // the old schedule is retired (soft delete) but stays linked, so its past repayments still count
  if (sched) upsert('schedules', { ...sched, deleted: true });
  upsert('loans', { ...loan, mode: 'fixed', repayment_cents: 0, name: loan.name.trim() });
  toast('Saved — record a payment whenever you pay some off');
}

export function addExtraRepayment(loan: Loan, cents: number, date: string, accountId: string) {
  const t = newTxn({ kind: 'expense', amount_cents: cents, date, account_id: accountId, payee: `${loan.name} — extra repayment`, category_id: catIdByName('expense', /loan/i), loan_id: loan.id });
  upsert('transactions', t);
  toast(`Extra ${money(cents)} repaid 💪`, { label: 'Undo', run: () => upsert('transactions', { ...t, deleted: true }) });
}

export interface JointInput {
  name: string;
  amount: number;
  freq: 'weekly' | 'fortnightly' | 'monthly';
  nextDate: string;
  fromAccountId: string;
  startingBalance: number;
}

/** Joint savings = a joint account + a regular transfer into it (a transfer is savings, not spending). */
export function setupJoint(j: JointInput) {
  const now = nowIso();
  const accounts = db.value.accounts.filter((a) => !a.deleted);
  const acc: Account = { id: uid(), name: j.name.trim() || 'Joint savings', type: 'savings', opening_cents: j.startingBalance, include_in_spendable: false, archived: false, sort: accounts.length, color: '#EC4899', joint: true, updated_at: now, deleted: false };
  upsert('accounts', acc);
  if (j.amount > 0) {
    upsert(
      'schedules',
      newSchedule({
        name: acc.name,
        kind: 'transfer',
        tag: 'savings',
        amount_cents: j.amount,
        account_id: j.fromAccountId,
        to_account_id: acc.id,
        category_id: null,
        freq: j.freq === 'monthly' ? 'monthly' : 'weekly',
        interval: j.freq === 'fortnightly' ? 2 : 1,
        anchor_date: j.nextDate,
        generate_from: j.nextDate > today.value ? j.nextDate : today.value,
        auto_confirm: true,
        set_aside: false,
      }),
    );
  }
  runAutomation();
  toast(`${acc.name} set up`);
  return acc;
}

/** Archive a loan: hides it and stops its repayments from today. Past repayments are kept. */
export function archiveLoan(loan: Loan) {
  const s = loan.schedule_id ? db.value.schedules.find((x) => x.id === loan.schedule_id) : undefined;
  upsert('loans', { ...loan, archived: true });
  if (s && !s.end_date) upsert('schedules', { ...s, end_date: today.value });
  toast(`${loan.name} archived`, {
    label: 'Undo',
    run: () => {
      upsert('loans', { ...loan });
      if (s) upsert('schedules', { ...s });
    },
  });
}

/* ---------------- Splitwise (shared bills with friends) ---------------- */

/** The Splitwise account is created the first time you split a bill (it is never a normal, spendable account). */
export function ensureSplitAccount(): Account {
  const existing = db.value.accounts.find((a) => a.id === SPLIT_ACCOUNT_ID);
  if (existing && !existing.deleted && !existing.archived) return existing;
  const acc: Account = existing
    ? { ...existing, deleted: false, archived: false }
    : { id: SPLIT_ACCOUNT_ID, name: 'Splitwise', type: 'cash', opening_cents: 0, include_in_spendable: false, archived: false, sort: 99, color: SPLIT_COLOR, joint: false, updated_at: nowIso(), deleted: false };
  upsert('accounts', acc);
  return acc;
}

export function saveSplitBill(input: SplitBillInput) {
  ensureSplitAccount();
  const rows = planSplitBill(input).map((p) => newTxn(p));
  upsert('transactions', rows);
  const owed = input.total - Math.min(input.myShare, input.total);
  const who = input.friends.length ? input.friends.join(', ') : 'Friends';
  const msg = input.whoPaid === 'me' ? (owed > 0 ? `${who} owe${input.friends.length === 1 ? 's' : ''} you ${money(owed)}` : 'Saved') : `You owe ${input.friends[0] || 'them'} ${money(Math.min(input.myShare, input.total))}`;
  toast(msg, { label: 'Undo', run: () => upsert('transactions', rows.map((r) => ({ ...r, deleted: true }))) });
}

export function settleUp(input: SettleInput) {
  ensureSplitAccount();
  const t = newTxn(planSettle(input));
  upsert('transactions', t);
  toast(input.direction === 'they-paid-me' ? `${input.friend || 'Friend'} paid you ${money(input.amount)} 🎉` : `You paid ${input.friend || 'them'} ${money(input.amount)}`, { label: 'Undo', run: () => upsert('transactions', { ...t, deleted: true }) });
}

/** Mark one split as paid (records the payment) — or undo that. */
export function markSplitPaid(item: SplitItem) {
  const acc = db.value.accounts.find((a) => !a.deleted && !a.archived && a.include_in_spendable && !a.joint && a.id !== SPLIT_ACCOUNT_ID);
  const p = planMarkPaid(item, acc?.id ?? '', today.value);
  const t = newTxn(p);
  upsert('transactions', t);
  toast(item.owesMe ? `${item.friend || 'Friend'} paid you ${money(item.cents)} ✓` : `You paid ${item.friend || 'them'} ${money(item.cents)} ✓`, { label: 'Undo', run: () => upsert('transactions', { ...t, deleted: true }) });
}

export function unmarkSplitPaid(item: SplitItem) {
  if (!item.payment) return;
  const p = item.payment;
  upsert('transactions', { ...p, deleted: true });
  toast('Marked as not paid', { label: 'Undo', run: () => upsert('transactions', { ...p, deleted: false }) });
}
