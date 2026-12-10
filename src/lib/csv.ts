/**
 * Bank statement CSV import (CommBank's headerless export and most banks' headed exports).
 * Rows are matched against existing records so nothing is imported twice, and against
 * scheduled payments so automatic entries get confirmed instead of duplicated.
 */
import { addDays, diffDays, isValidISODate, type ISODate } from './dates';
import { suggestCategory, normalisePayee } from './categorise';
import { occurrenceDateOf, occurrenceId, projectSchedules } from './schedule';
import type { DB, Txn } from './types';

export interface BankRow {
  date: ISODate;
  amount_cents: number; // signed: negative = money out
  description: string;
  ref: string;
}

export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows.map((r) => r.map((x) => x.trim()));
}

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** Australian-style dates: dd/mm/yyyy, d/m/yy, yyyy-mm-dd, dd-mm-yyyy, 10 Dec 2026. */
export function parseBankDate(s: string): ISODate | null {
  s = s.trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y: number, mo: number, d: number;
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/))) {
    [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (y < 100) y += 2000;
  } else if ((m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s-](\d{2,4})$/))) {
    d = Number(m[1]);
    mo = MON[m[2].toLowerCase()];
    y = Number(m[3]);
    if (y < 100) y += 2000;
    if (!mo) return null;
  } else return null;
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isValidISODate(iso) ? iso : null;
}

function parseAmount(s: string): number | null {
  if (!s) return null;
  let t = s.replace(/[$,\s]/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(t)) {
    neg = true;
    t = t.slice(1, -1);
  }
  if (/CR$/i.test(t)) t = t.slice(0, -2);
  else if (/DR$/i.test(t)) {
    neg = true;
    t = t.slice(0, -2);
  }
  if (!/^[+-]?\d*\.?\d+$/.test(t)) return null;
  const v = Math.round(Number(t) * 100);
  return neg ? -Math.abs(v) : v;
}

export interface ParseResult {
  rows: BankRow[];
  format: string;
  errors: number;
}

export function parseStatement(text: string): ParseResult {
  const table = parseCSV(text);
  if (!table.length) return { rows: [], format: 'empty', errors: 0 };
  const header = table[0].map((h) => h.toLowerCase());
  const hasHeader = header.some((h) => /date/.test(h)) && !parseBankDate(table[0][0] ?? '');
  let iDate = 0;
  let iAmt = -1;
  let iDebit = -1;
  let iCredit = -1;
  let iDesc = -1;
  let body = table;
  let format = 'CommBank (no header)';
  if (hasHeader) {
    body = table.slice(1);
    format = 'Bank CSV with header';
    iDate = header.findIndex((h) => /date/.test(h));
    iAmt = header.findIndex((h) => /^amount|amount$|^value$/.test(h));
    iDebit = header.findIndex((h) => /debit|withdrawal|money out|paid out/.test(h));
    iCredit = header.findIndex((h) => /credit|deposit|money in|paid in/.test(h));
    iDesc = header.findIndex((h) => /desc|narrat|details|memo|transaction$|particulars|payee|merchant/.test(h));
  } else {
    // CommBank: date, amount, description, balance — but detect by content to be safe
    const sample = table[0];
    iDate = sample.findIndex((c) => parseBankDate(c));
    iAmt = sample.findIndex((c, i) => i !== iDate && parseAmount(c) !== null);
    iDesc = sample.findIndex((c, i) => i !== iDate && i !== iAmt && parseAmount(c) === null && c.length > 0);
  }
  const rows: BankRow[] = [];
  let errors = 0;
  const seen = new Map<string, number>();
  for (const r of body) {
    const date = parseBankDate(r[iDate] ?? '');
    let amt: number | null = null;
    if (iAmt >= 0) amt = parseAmount(r[iAmt] ?? '');
    if (amt === null && (iDebit >= 0 || iCredit >= 0)) {
      const d = parseAmount(r[iDebit] ?? '');
      const c = parseAmount(r[iCredit] ?? '');
      if (d) amt = -Math.abs(d);
      else if (c) amt = Math.abs(c);
    }
    const desc = (iDesc >= 0 ? r[iDesc] : r.filter((_, i) => i !== iDate && i !== iAmt).join(' ')) ?? '';
    if (!date || amt === null || amt === 0) {
      errors++;
      continue;
    }
    const base = `${date}|${amt}|${normalisePayee(desc)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    rows.push({ date, amount_cents: amt, description: desc.replace(/\s+/g, ' ').trim(), ref: `${base}|${n}` });
  }
  return { rows, format, errors };
}

export type ImportAction =
  | { type: 'duplicate'; row: BankRow; existing: Txn }
  | { type: 'confirm'; row: BankRow; txnId: string; scheduleName: string; occurrence: ISODate; existing?: Txn }
  | { type: 'match'; row: BankRow; existing: Txn }
  | { type: 'new'; row: BankRow; category_id: string | null };

export function planImport(db: DB, rows: BankRow[], today: ISODate): ImportAction[] {
  const live = db.transactions.filter((t) => !t.deleted);
  const byRef = new Map(live.filter((t) => t.import_ref).map((t) => [t.import_ref!, t]));
  const used = new Set<string>();
  const ids = new Set(db.transactions.map((t) => t.id));
  const minDate = rows.reduce((m, r) => (r.date < m ? r.date : m), today);
  // scheduled occurrences that might match (already created, or still expected)
  const projected = projectSchedules(db.schedules, ids, addDays(minDate, -10), addDays(today, 10));
  const out: ImportAction[] = [];
  for (const row of rows) {
    const kind = row.amount_cents < 0 ? 'expense' : 'income';
    const amt = Math.abs(row.amount_cents);
    const dup = byRef.get(row.ref);
    if (dup) {
      out.push({ type: 'duplicate', row, existing: dup });
      continue;
    }
    const close = (a: number, b: number, varies: boolean) => varies || Math.abs(a - b) <= Math.max(100, Math.round(b * 0.02));
    // 1. a schedule-created entry not yet matched to the bank
    const sched = live.find((t) => {
      if (used.has(t.id) || t.import_ref || !t.schedule_id || t.kind !== kind || t.status === 'skipped') return false;
      const s = db.schedules.find((x) => x.id === t.schedule_id);
      return Math.abs(diffDays(t.date, row.date)) <= 4 && close(amt, t.amount_cents, !!s?.amount_varies);
    });
    if (sched) {
      used.add(sched.id);
      out.push({ type: 'confirm', row, txnId: sched.id, scheduleName: sched.payee, occurrence: occurrenceDateOf(sched), existing: sched });
      continue;
    }
    // 2. an expected occurrence that hasn't been created yet (bank paid early)
    const p = projected.find((x) => !used.has(x.id) && x.kind === kind && Math.abs(diffDays(x.date, row.date)) <= 4 && close(amt, x.amount_cents, x.schedule.amount_varies));
    if (p) {
      used.add(p.id);
      out.push({ type: 'confirm', row, txnId: occurrenceId(p.schedule.id, p.date), scheduleName: p.schedule.name, occurrence: p.date });
      continue;
    }
    // 3. something you entered by hand
    const manual = live.find((t) => !used.has(t.id) && !t.import_ref && t.kind === kind && t.amount_cents === amt && Math.abs(diffDays(t.date, row.date)) <= 3);
    if (manual) {
      used.add(manual.id);
      out.push({ type: 'match', row, existing: manual });
      continue;
    }
    out.push({ type: 'new', row, category_id: suggestCategory(row.description, kind, db.rules, db.categories, live) });
  }
  return out;
}
