/** All money is stored as integer cents to avoid floating-point rounding errors. */
export type Cents = number;

const aud = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' });
const audWhole = new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', maximumFractionDigits: 0, minimumFractionDigits: 0 });

export function toCents(input: string | number): Cents {
  if (typeof input === 'number') return Math.round(input * 100);
  const cleaned = input.replace(/[^0-9.\-]/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '.') return NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

export function fromCents(c: Cents): number {
  return c / 100;
}

/** $1,234.56 */
export function money(c: Cents): string {
  return aud.format(c / 100);
}

/** $1,235 — for large headline numbers / chart labels. */
export function moneyWhole(c: Cents): string {
  return audWhole.format(Math.round(c / 100));
}

/** +$12.00 / −$12.00 */
export function signedMoney(c: Cents): string {
  const s = money(Math.abs(c));
  return c < 0 ? '−' + s : '+' + s;
}

/** Compact: $1.2k, $15k */
export function moneyCompact(c: Cents): string {
  const v = Math.abs(c) / 100;
  const sign = c < 0 ? '−' : '';
  if (v >= 1000) return `${sign}$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`;
  return `${sign}$${Math.round(v)}`;
}

export function centsToInput(c: Cents): string {
  return (c / 100).toFixed(2);
}

export function sum<T>(items: T[], f: (x: T) => number): number {
  let s = 0;
  for (const i of items) s += f(i);
  return s;
}

export function pct(part: number, whole: number): number {
  if (!whole) return 0;
  return (part / whole) * 100;
}
