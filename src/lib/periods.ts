/** Reporting periods: week (starting on payday), fortnight (aligned to the rent cycle), month, year, financial year, custom. */
import { addDays, addMonths, diffDays, displayDate, displayMonth, endOfMonth, parse, startOfMonth, startOfWeek, ymd, type ISODate } from './dates';

export type PeriodType = 'week' | 'fortnight' | 'month' | 'year' | 'fy' | 'custom';

export interface Period {
  type: PeriodType;
  start: ISODate;
  end: ISODate; // inclusive
}

export interface PeriodPrefs {
  weekStart: number; // 0–6
  fortnightAnchor: ISODate; // any date that begins a fortnight
}

export function periodContaining(type: Exclude<PeriodType, 'custom'>, d: ISODate, p: PeriodPrefs): Period {
  switch (type) {
    case 'week': {
      const start = startOfWeek(d, p.weekStart);
      return { type, start, end: addDays(start, 6) };
    }
    case 'fortnight': {
      const off = ((diffDays(d, p.fortnightAnchor) % 14) + 14) % 14;
      const start = addDays(d, -off);
      return { type, start, end: addDays(start, 13) };
    }
    case 'month':
      return { type, start: startOfMonth(d), end: endOfMonth(d) };
    case 'year': {
      const y = d.slice(0, 4);
      return { type, start: `${y}-01-01`, end: `${y}-12-31` };
    }
    case 'fy': {
      // Australian financial year: 1 July – 30 June
      const y = Number(d.slice(0, 4));
      const startY = Number(d.slice(5, 7)) >= 7 ? y : y - 1;
      return { type, start: `${startY}-07-01`, end: `${startY + 1}-06-30` };
    }
  }
}

export function shiftPeriod(per: Period, dir: 1 | -1, p: PeriodPrefs): Period {
  if (per.type === 'custom') {
    const len = diffDays(per.end, per.start) + 1;
    return { type: 'custom', start: addDays(per.start, dir * len), end: addDays(per.end, dir * len) };
  }
  if (per.type === 'month') return periodContaining('month', addMonths(per.start, dir, 1), p);
  if (per.type === 'year' || per.type === 'fy') return periodContaining(per.type, addMonths(per.start, dir * 12, 1), p);
  return periodContaining(per.type, dir === 1 ? addDays(per.end, 1) : addDays(per.start, -1), p);
}

export function periodDays(per: Period): number {
  return diffDays(per.end, per.start) + 1;
}

export function periodLabel(per: Period, today: ISODate): string {
  const cur = per.start <= today && today <= per.end;
  switch (per.type) {
    case 'week':
      if (cur) return 'This pay week';
      return `Week of ${displayDate(per.start, today, false)}`;
    case 'fortnight':
      if (cur) return 'This fortnight';
      return `${displayDate(per.start, today, false)} – ${displayDate(per.end, today, false)}`;
    case 'month':
      return displayMonth(per.start);
    case 'year':
      return per.start.slice(0, 4);
    case 'fy':
      return `FY ${per.start.slice(0, 4)}–${per.end.slice(2, 4)}`;
    case 'custom':
      return `${displayDate(per.start, today, false)} – ${displayDate(per.end, today, false)}`;
  }
}

/** Splits a period into chart buckets: days for week/fortnight/month, months for years. */
export function buckets(per: Period): { start: ISODate; end: ISODate; label: string }[] {
  const out: { start: ISODate; end: ISODate; label: string }[] = [];
  const days = periodDays(per);
  if (days <= 62) {
    for (let d = per.start; d <= per.end; d = addDays(d, 1)) {
      out.push({ start: d, end: d, label: String(parse(d).getUTCDate()) });
    }
    return out;
  }
  if (days <= 190) {
    for (let d = per.start; d <= per.end; d = addDays(d, 7)) {
      const e = addDays(d, 6) > per.end ? per.end : addDays(d, 6);
      out.push({ start: d, end: e, label: `${parse(d).getUTCDate()}/${parse(d).getUTCMonth() + 1}` });
    }
    return out;
  }
  let d = per.start;
  while (d <= per.end) {
    const p = parse(d);
    const e = ymd(p.getUTCFullYear(), p.getUTCMonth(), -1);
    out.push({ start: d, end: e > per.end ? per.end : e, label: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'][p.getUTCMonth()] });
    d = addDays(e, 1);
  }
  return out;
}
