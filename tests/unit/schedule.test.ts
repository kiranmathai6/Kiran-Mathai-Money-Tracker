import { describe, expect, it } from 'vitest';
import { describeFrequency, generateDue, nextOccurrence, occurrences, projectSchedules } from '../../src/lib/schedule';
import { sched, NOW } from './helpers';

describe('schedule occurrences', () => {
  it('weekly salary every Tuesday', () => {
    const s = sched({ id: 'pay', anchor_date: '2026-12-01', freq: 'weekly' });
    expect(occurrences(s, '2026-12-01', '2026-12-31')).toEqual(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
    expect(describeFrequency(s)).toBe('Every Tuesday');
  });
  it('fortnightly rent keeps its rhythm across months and years', () => {
    const s = sched({ id: 'rent', anchor_date: '2026-12-03', freq: 'weekly', interval: 2 });
    expect(occurrences(s, '2026-12-20', '2027-01-31')).toEqual(['2026-12-31', '2027-01-14', '2027-01-28']);
    expect(describeFrequency(s)).toBe('Fortnightly (Thursday)');
  });
  it('monthly on the 31st clamps to short months', () => {
    const s = sched({ id: 'm', anchor_date: '2026-01-31', freq: 'monthly' });
    expect(occurrences(s, '2026-01-01', '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  });
  it('monthly on the last day', () => {
    const s = sched({ id: 'm', anchor_date: '2026-01-31', freq: 'monthly', month_day: -1 });
    expect(occurrences(s, '2026-02-01', '2026-03-31')).toEqual(['2026-02-28', '2026-03-31']);
  });
  it('quarterly', () => {
    const s = sched({ id: 'q', anchor_date: '2026-01-15', freq: 'monthly', interval: 3 });
    expect(occurrences(s, '2026-01-01', '2026-12-31')).toEqual(['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15']);
  });
  it('yearly on 29 Feb falls back to 28 Feb', () => {
    const s = sched({ id: 'y', anchor_date: '2028-02-29', freq: 'yearly' });
    expect(occurrences(s, '2028-01-01', '2030-12-31')).toEqual(['2028-02-29', '2029-02-28', '2030-02-28']);
  });
  it('respects end date and number of payments', () => {
    const s = sched({ id: 'l', anchor_date: '2026-01-01', freq: 'monthly', max_count: 3 });
    expect(occurrences(s, '2026-01-01', '2026-12-31')).toEqual(['2026-01-01', '2026-02-01', '2026-03-01']);
    const w = sched({ id: 'w', anchor_date: '2026-01-06', freq: 'weekly', max_count: 3 });
    expect(occurrences(w, '2026-01-14', '2026-12-31')).toEqual(['2026-01-20']);
    const e = sched({ id: 'e', anchor_date: '2026-01-01', freq: 'weekly', end_date: '2026-01-20' });
    expect(occurrences(e, '2026-01-01', '2026-12-31')).toEqual(['2026-01-01', '2026-01-08', '2026-01-15']);
  });
  it('skips paused dates (with and without an end to the pause)', () => {
    const s = sched({ id: 'p', anchor_date: '2026-01-06', paused: true, pause_from: '2026-01-10', pause_until: '2026-01-25' });
    expect(occurrences(s, '2026-01-01', '2026-02-05')).toEqual(['2026-01-06', '2026-01-27', '2026-02-03']);
    const forever = sched({ id: 'f', anchor_date: '2026-01-06', paused: true });
    expect(occurrences(forever, '2026-01-01', '2026-02-05')).toEqual([]);
  });
  it('next occurrence', () => {
    const s = sched({ id: 'pay', anchor_date: '2026-12-01' });
    expect(nextOccurrence(s, '2026-12-08')).toBe('2026-12-15');
    expect(nextOccurrence(s, '2026-12-07')).toBe('2026-12-08');
  });
});

describe('automatic generation', () => {
  const pay = sched({ id: 'pay', kind: 'income', anchor_date: '2026-12-01', amount_varies: true });
  const rent = sched({ id: 'rent', anchor_date: '2026-12-03', interval: 2, generate_from: '2026-12-01' });

  it('creates due items, catching up on missed days', () => {
    const out = generateDue([pay, rent], new Set(), '2026-12-17', NOW);
    expect(out.map((t) => t.id).sort()).toEqual(['pay_2026-12-01', 'pay_2026-12-08', 'pay_2026-12-15', 'rent_2026-12-03', 'rent_2026-12-17'].sort());
  });
  it('never duplicates', () => {
    const first = generateDue([pay, rent], new Set(), '2026-12-10', NOW);
    const ids = new Set(first.map((t) => t.id));
    expect(generateDue([pay, rent], ids, '2026-12-10', NOW)).toEqual([]);
  });
  it('variable amounts are pending; fixed auto-confirm are confirmed', () => {
    const out = generateDue([pay, rent], new Set(), '2026-12-03', NOW);
    expect(out.find((t) => t.schedule_id === 'pay')!.status).toBe('pending');
    expect(out.find((t) => t.schedule_id === 'rent')!.status).toBe('confirmed');
  });
  it('does not back-fill before generate_from', () => {
    const s = sched({ id: 'x', anchor_date: '2025-01-07', generate_from: '2026-12-08' });
    expect(generateDue([s], new Set(), '2026-12-16', NOW).map((t) => t.date)).toEqual(['2026-12-08', '2026-12-15']);
  });
  it('skipped occurrences (kept as rows) are not re-created and not projected', () => {
    const ids = new Set(['pay_2026-12-15']);
    expect(generateDue([pay], ids, '2026-12-15', NOW).map((t) => t.date)).toEqual(['2026-12-01', '2026-12-08']);
    expect(projectSchedules([pay], new Set(['pay_2026-12-22']), '2026-12-15', '2026-12-31').map((p) => p.date)).toEqual(['2026-12-29']);
  });
  it('deleted schedules do nothing', () => {
    expect(generateDue([{ ...pay, deleted: true }], new Set(), '2026-12-31', NOW)).toEqual([]);
  });
});
