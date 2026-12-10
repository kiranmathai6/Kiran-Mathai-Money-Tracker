import { describe, expect, it } from 'vitest';
import { addDays, addMonths, diffDays, isValidISODate, startOfWeek, todayAdelaide, ymd } from '../../src/lib/dates';

describe('Adelaide dates', () => {
  it('uses Adelaide time, not UTC — 8am Adelaide is still "yesterday" in UTC', () => {
    // 2026-12-10 08:00 ACDT (UTC+10:30) = 2026-12-09 21:30 UTC
    expect(todayAdelaide(new Date('2026-12-09T21:30:00Z'))).toBe('2026-12-10');
    // 2026-12-10 23:59 ACDT = 13:29 UTC same day
    expect(todayAdelaide(new Date('2026-12-10T13:29:00Z'))).toBe('2026-12-10');
    expect(todayAdelaide(new Date('2026-12-10T13:31:00Z'))).toBe('2026-12-11');
  });
  it('handles winter time (ACST, UTC+9:30)', () => {
    expect(todayAdelaide(new Date('2026-06-30T14:29:00Z'))).toBe('2026-06-30');
    expect(todayAdelaide(new Date('2026-06-30T14:31:00Z'))).toBe('2026-07-01');
  });
  it('date arithmetic is immune to daylight saving changes', () => {
    // DST starts first Sunday of October, ends first Sunday of April
    expect(addDays('2026-10-03', 1)).toBe('2026-10-04');
    expect(addDays('2026-10-04', 1)).toBe('2026-10-05');
    expect(addDays('2026-04-04', 2)).toBe('2026-04-06');
    expect(diffDays('2026-10-10', '2026-09-26')).toBe(14);
  });
  it('clamps month ends', () => {
    expect(ymd(2026, 1, 31)).toBe('2026-02-28');
    expect(ymd(2028, 1, 31)).toBe('2028-02-29');
    expect(ymd(2026, 13, -1)).toBe('2027-02-28');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
  });
  it('week starts on the chosen weekday', () => {
    expect(startOfWeek('2026-12-10', 2)).toBe('2026-12-08'); // Thu → Tue
    expect(startOfWeek('2026-12-08', 2)).toBe('2026-12-08');
    expect(startOfWeek('2026-12-07', 2)).toBe('2026-12-01'); // Mon → previous Tue
  });
  it('validates dates', () => {
    expect(isValidISODate('2026-02-29')).toBe(false);
    expect(isValidISODate('2028-02-29')).toBe(true);
  });
});
