/**
 * Recurring schedule engine.
 *
 * IMPORTANT: the nightly database job (supabase/migrations/*_automation.sql,
 * function mm_occurrences) implements the SAME rules. If you change anything
 * here, change it there too — tests/sql compares both implementations.
 *
 * Rules
 *  - daily/weekly: anchor + k × interval × (1|7) days
 *  - monthly: month of anchor + k × interval, on month_day (or anchor's day);
 *    clamped to month length; -1 = last day of month
 *  - yearly: anchor year + k × interval, same month/day (29 Feb → 28 Feb)
 *  - an occurrence is never before anchor_date, after end_date, or beyond max_count
 *  - occurrences inside a pause window are not created
 *  - each occurrence has a deterministic id `${schedule.id}_${date}` → no duplicates, ever
 */
import { addDays, diffDays, parse, ymd, type ISODate, maxDate } from './dates';
import type { Schedule, Txn } from './types';

const MAX_ITER = 5000;

export function occurrenceId(scheduleId: string, date: ISODate): string {
  return `${scheduleId}_${date}`;
}

/** The scheduled date an auto-created transaction belongs to (its id encodes it). */
export function occurrenceDateOf(t: Pick<Txn, 'id' | 'schedule_id' | 'date'>): ISODate {
  if (t.schedule_id && t.id.startsWith(t.schedule_id + '_')) return t.id.slice(t.schedule_id.length + 1);
  return t.date;
}

function nth(s: Schedule, k: number): ISODate {
  const a = parse(s.anchor_date);
  const n = k * Math.max(1, s.interval);
  switch (s.freq) {
    case 'daily':
      return addDays(s.anchor_date, n);
    case 'weekly':
      return addDays(s.anchor_date, n * 7);
    case 'monthly':
      return ymd(a.getUTCFullYear(), a.getUTCMonth() + n, s.month_day ?? a.getUTCDate());
    case 'yearly':
      return ymd(a.getUTCFullYear() + n, a.getUTCMonth(), a.getUTCDate());
  }
}

export function isPausedOn(s: Schedule, d: ISODate): boolean {
  if (!s.paused) return false;
  if (s.pause_from && d < s.pause_from) return false;
  if (s.pause_until && d > s.pause_until) return false;
  return true;
}

/** All scheduled dates in [from, to] (inclusive), ignoring pauses. */
export function rawOccurrences(s: Schedule, from: ISODate, to: ISODate): ISODate[] {
  const out: ISODate[] = [];
  if (to < s.anchor_date) return out;
  const end = s.end_date && s.end_date < to ? s.end_date : to;
  let k = 0;
  // fast-forward fixed-step schedules
  if (s.freq === 'daily' || s.freq === 'weekly') {
    const step = Math.max(1, s.interval) * (s.freq === 'weekly' ? 7 : 1);
    const gap = diffDays(from, s.anchor_date);
    if (gap > 0) k = Math.floor(gap / step);
  }
  let counted = 0; // ordinal of included occurrences, for max_count (only exact for k starting at 0)
  if (k > 0) counted = k; // fixed-step: every k is an occurrence
  for (let i = 0; i < MAX_ITER; i++, k++) {
    const d = nth(s, k);
    if (d > end) break;
    if (d < s.anchor_date) continue; // monthly with month_day before anchor day
    counted++;
    if (s.max_count != null && counted > s.max_count) break;
    if (d >= from) out.push(d);
  }
  return out;
}

export function occurrences(s: Schedule, from: ISODate, to: ISODate): ISODate[] {
  return rawOccurrences(s, from, to).filter((d) => !isPausedOn(s, d));
}

export function nextOccurrence(s: Schedule, after: ISODate, horizonDays = 800): ISODate | null {
  const list = occurrences(s, addDays(after, 1), addDays(after, horizonDays));
  return list[0] ?? null;
}

export function previousOccurrence(s: Schedule, onOrBefore: ISODate, horizonDays = 800): ISODate | null {
  const list = rawOccurrences(s, addDays(onOrBefore, -horizonDays), onOrBefore);
  return list.length ? list[list.length - 1] : null;
}

export function statusForNew(s: Schedule): Txn['status'] {
  return s.auto_confirm && !s.amount_varies ? 'confirmed' : 'pending';
}

export function makeOccurrenceTxn(s: Schedule, date: ISODate, nowIso: string): Txn {
  return {
    id: occurrenceId(s.id, date),
    date,
    kind: s.kind,
    amount_cents: s.amount_cents,
    account_id: s.account_id,
    to_account_id: s.kind === 'transfer' ? s.to_account_id : null,
    category_id: s.kind === 'transfer' ? null : s.category_id,
    payee: s.name,
    note: '',
    status: statusForNew(s),
    source: 'schedule',
    schedule_id: s.id,
    import_ref: null,
    loan_id: null,
    updated_at: nowIso,
    deleted: false,
  };
}

/**
 * Creates every occurrence that is due (on or before today) and doesn't exist yet.
 * Catches up automatically after missed days. Never duplicates (deterministic ids,
 * and skipped / deleted occurrences are kept as rows so they are not re-created).
 */
export function generateDue(schedules: Schedule[], existingIds: Set<string>, today: ISODate, nowIso: string, caps?: Map<string, number>): Txn[] {
  const out: Txn[] = [];
  const left = new Map(caps ?? []);
  for (const s of schedules) {
    if (s.deleted) continue;
    const from = maxDate(s.generate_from, s.anchor_date);
    if (from > today) continue;
    for (const d of occurrences(s, from, today)) {
      const id = occurrenceId(s.id, d);
      if (existingIds.has(id)) continue;
      const amount = cappedAmount(s, left);
      if (amount === null) continue;
      out.push({ ...makeOccurrenceTxn(s, d, nowIso), amount_cents: amount });
    }
  }
  return out;
}

/**
 * Repayments linked to a fixed-total loan never pay more than is still owed:
 * `left` maps schedule id → cents still owed and is reduced as occurrences are planned.
 * Returns null when nothing is owed any more (the schedule stops by itself).
 */
function cappedAmount(s: Schedule, left: Map<string, number>): number | null {
  if (!left.has(s.id)) return s.amount_cents;
  const l = left.get(s.id)!;
  if (l <= 0) return null;
  const a = Math.min(s.amount_cents, l);
  left.set(s.id, l - a);
  return a;
}

export interface Projected {
  id: string; // the id it will have once created
  schedule: Schedule;
  date: ISODate;
  amount_cents: number;
  kind: Txn['kind'];
}

/** Expected (future, not-yet-created) occurrences in (today, to]. `caps`: see generateDue. */
export function projectSchedules(schedules: Schedule[], existingIds: Set<string>, today: ISODate, to: ISODate, caps?: Map<string, number>): Projected[] {
  const out: Projected[] = [];
  const left = new Map(caps ?? []);
  for (const s of schedules) {
    if (s.deleted) continue;
    const from = maxDate(addDays(today, 1), maxDate(s.generate_from, s.anchor_date));
    if (from > to) continue;
    for (const d of occurrences(s, from, to)) {
      const id = occurrenceId(s.id, d);
      if (existingIds.has(id)) continue;
      const amount = cappedAmount(s, left);
      if (amount === null) break;
      out.push({ id, schedule: s, date: d, amount_cents: amount, kind: s.kind });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const FREQ_WORD: Record<string, [string, string]> = {
  daily: ['day', 'days'],
  weekly: ['week', 'weeks'],
  monthly: ['month', 'months'],
  yearly: ['year', 'years'],
};

/** Human description, e.g. "Every Tuesday", "Every 2 weeks (Thu)", "Monthly on the 1st". */
export function describeFrequency(s: Pick<Schedule, 'freq' | 'interval' | 'anchor_date' | 'month_day'>): string {
  const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const wd = WD[parse(s.anchor_date).getUTCDay()];
  const i = Math.max(1, s.interval);
  if (s.freq === 'weekly') {
    if (i === 1) return `Every ${wd}`;
    if (i === 2) return `Fortnightly (${wd})`;
    return `Every ${i} weeks (${wd})`;
  }
  if (s.freq === 'monthly') {
    const day = s.month_day ?? parse(s.anchor_date).getUTCDate();
    const dayText = day === -1 ? 'last day' : ordinal(day);
    if (i === 1) return `Monthly on the ${dayText}`;
    if (i === 3) return `Quarterly on the ${dayText}`;
    return `Every ${i} months on the ${dayText}`;
  }
  if (s.freq === 'yearly') {
    const p = parse(s.anchor_date);
    const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.getUTCMonth()];
    return i === 1 ? `Yearly on ${p.getUTCDate()} ${m}` : `Every ${i} years`;
  }
  const [one, many] = FREQ_WORD[s.freq];
  return i === 1 ? `Every ${one}` : `Every ${i} ${many}`;
}

export function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

/** Approximate number of occurrences per year — for "yearly cost" and per-pay averages. */
export function perYear(s: Pick<Schedule, 'freq' | 'interval'>): number {
  const i = Math.max(1, s.interval);
  switch (s.freq) {
    case 'daily':
      return 365.25 / i;
    case 'weekly':
      return 52.18 / i;
    case 'monthly':
      return 12 / i;
    case 'yearly':
      return 1 / i;
  }
}
