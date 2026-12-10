/**
 * Date helpers. Every date in the app is a calendar date string 'YYYY-MM-DD'
 * interpreted in the Australia/Adelaide time zone. Arithmetic is done on
 * UTC-midnight Date objects so daylight-saving changes can never shift a day.
 */
export type ISODate = string;

export const TIME_ZONE = 'Australia/Adelaide';
const DAY_MS = 86_400_000;

const tzFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's date in Adelaide (not UTC, not the device's zone). */
export function todayAdelaide(now: Date = new Date()): ISODate {
  return tzFormatter.format(now);
}

export function parse(d: ISODate): Date {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day));
}

export function fmt(d: Date): ISODate {
  return d.toISOString().slice(0, 10);
}

export function isValidISODate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return fmt(parse(s)) === s;
}

export function addDays(d: ISODate, n: number): ISODate {
  return fmt(new Date(parse(d).getTime() + n * DAY_MS));
}

export function diffDays(a: ISODate, b: ISODate): number {
  return Math.round((parse(a).getTime() - parse(b).getTime()) / DAY_MS);
}

export function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

/** Builds a date, clamping the day to the month length (31 Feb → 28/29 Feb). Day -1 = last day. */
export function ymd(year: number, month0: number, day: number): ISODate {
  // normalise month overflow
  const y = year + Math.floor(month0 / 12);
  const m = ((month0 % 12) + 12) % 12;
  const last = daysInMonth(y, m);
  const dd = day === -1 ? last : Math.min(day, last);
  return fmt(new Date(Date.UTC(y, m, dd)));
}

export function addMonths(d: ISODate, n: number, day?: number): ISODate {
  const p = parse(d);
  return ymd(p.getUTCFullYear(), p.getUTCMonth() + n, day ?? p.getUTCDate());
}

/** 0 = Sunday … 6 = Saturday */
export function weekday(d: ISODate): number {
  return parse(d).getUTCDay();
}

export function startOfMonth(d: ISODate): ISODate {
  return d.slice(0, 8) + '01';
}
export function endOfMonth(d: ISODate): ISODate {
  const p = parse(d);
  return ymd(p.getUTCFullYear(), p.getUTCMonth(), -1);
}

/** Most recent date on/before d that falls on the given weekday. */
export function startOfWeek(d: ISODate, weekStart: number): ISODate {
  const back = (weekday(d) - weekStart + 7) % 7;
  return addDays(d, -back);
}

export function minDate(a: ISODate, b: ISODate): ISODate {
  return a < b ? a : b;
}
export function maxDate(a: ISODate, b: ISODate): ISODate {
  return a > b ? a : b;
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function monthName(month0: number, long = false): string {
  return (long ? MONTHS_LONG : MONTHS)[month0];
}

/** "Tue 10 Dec" (adds the year when not the current year). */
export function displayDate(d: ISODate, today: ISODate = todayAdelaide(), withWeekday = true): string {
  const p = parse(d);
  const base = `${p.getUTCDate()} ${MONTHS[p.getUTCMonth()]}`;
  const yr = d.slice(0, 4) !== today.slice(0, 4) ? ` ${d.slice(0, 4)}` : '';
  return (withWeekday ? WEEKDAYS_SHORT[p.getUTCDay()] + ' ' : '') + base + yr;
}

/** Friendly relative label: Today, Tomorrow, Yesterday, in 3 days, Fri 13 Dec. */
export function relativeDay(d: ISODate, today: ISODate = todayAdelaide()): string {
  const n = diffDays(d, today);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n > 1 && n < 7) return WEEKDAYS[weekday(d)];
  return displayDate(d, today);
}

export function displayMonth(d: ISODate): string {
  const p = parse(d);
  return `${MONTHS_LONG[p.getUTCMonth()]} ${p.getUTCFullYear()}`;
}

/** Inclusive list of dates from a to b. */
export function eachDay(a: ISODate, b: ISODate): ISODate[] {
  const out: ISODate[] = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
}
