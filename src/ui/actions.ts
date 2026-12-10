/** User actions with friendly feedback and undo. */
import { db, nowIso, today, upsert, uid, runAutomation } from '../store/store';
import { toast } from './components';
import { accountBalance } from '../lib/ledger';
import { occurrenceId, makeOccurrenceTxn } from '../lib/schedule';
import { rulePatternFor, normalisePayee } from '../lib/categorise';
import { money } from '../lib/money';
import type { Account, Schedule, Txn } from '../lib/types';
import type { Projected } from '../lib/schedule';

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
    updated_at: nowIso(),
    deleted: false,
    ...p,
  };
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
  toast(t.schedule_id ? 'Removed (won’t be re-created)' : 'Deleted', { label: 'Undo', run: () => upsert('transactions', { ...t }) });
}

export function confirmTxn(t: Txn, amount?: number) {
  upsert('transactions', { ...t, status: 'confirmed', amount_cents: amount ?? t.amount_cents });
  toast('Confirmed');
}

export function confirmAllPending() {
  const p = db.value.transactions.filter((t) => !t.deleted && t.status === 'pending' && t.date <= today.value);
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
