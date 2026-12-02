import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus, upsert } from '../src/lib/actions';
import { estimateWeeks, fillFromDue } from '../src/lib/estimate';
import { forecast } from '../src/lib/forecast';
import { fromRow, toRow } from '../src/lib/remote/rows';
import { dueDates, monthlyCents, occurrences, scheduleText } from '../src/lib/schedule';
import type { AppData, Obligation, Schedule } from '../src/lib/types';
import { namedUuid } from '../src/lib/uuid';
import { seed } from './helpers';

const TODAY = '2026-11-29';
const make = (schedule: Schedule, extra: Partial<Obligation> = {}): Obligation => ({
  id: namedUuid('testfood'), name: 'Food', kind: 'expense', amountCents: 20000, amountStatus: 'estimate',
  schedule, includeInForecast: true, review: 'done', status: 'active', startDate: '2026-11-01', notes: '', ...extra,
});
const mine = (data: AppData, from: string, to: string) => occurrences(data, from, to).filter((o) => o.name === 'Food');

describe('how often a bill can repeat', () => {
  test('every day', () => {
    expect(dueDates({ type: 'daily' }, '2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });

  test('every week and every two weeks keep their weekday, counted from the day given', () => {
    expect(dueDates({ type: 'weekly', date: '2026-12-04' }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25']);
    expect(dueDates({ type: 'two-weeks', date: '2026-12-04' }, '2026-12-01', '2027-01-05')).toEqual(['2026-12-04', '2026-12-18', '2027-01-01']);
    // before the day given, the same rhythm runs backwards
    expect(dueDates({ type: 'two-weeks', date: '2026-12-04' }, '2026-11-01', '2026-11-30')).toEqual(['2026-11-06', '2026-11-20']);
    expect(dueDates({ type: 'weekly', date: '2026-12-04' }, '2026-12-05', '2026-12-10')).toEqual([]);
  });

  test('every two months keeps the day of the month, held to the end of short months', () => {
    expect(dueDates({ type: 'two-months', date: '2026-12-31' }, '2026-11-01', '2027-07-01')).toEqual(['2026-12-31', '2027-02-28', '2027-04-30', '2027-06-30']);
    expect(dueDates({ type: 'two-months', date: '2026-12-10' }, '2026-08-01', '2026-11-30')).toEqual(['2026-08-10', '2026-10-10']);
  });

  test('the older schedules are unchanged', () => {
    expect(dueDates({ type: 'monthly', day: 31 }, '2027-01-01', '2027-03-31')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
    expect(dueDates({ type: 'twice-monthly', days: [13, 28] }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-13', '2026-12-28']);
    expect(dueDates({ type: 'once', date: '2026-12-01' }, '2026-11-01', '2026-12-31')).toEqual(['2026-12-01']);
  });

  test('an average month, and the words for each schedule', () => {
    expect(monthlyCents(make({ type: 'weekly', date: '2026-12-04' }))).toBe(86667);
    expect(monthlyCents(make({ type: 'two-weeks', date: '2026-12-04' }))).toBe(43333);
    expect(monthlyCents(make({ type: 'two-months', date: '2026-12-04' }))).toBe(10000);
    expect(monthlyCents(make({ type: 'twice-monthly', days: [1, 15] }))).toBe(40000);
    expect(scheduleText({ type: 'weekly', date: '2026-12-04' })).toBe('Every Friday');
    expect(scheduleText({ type: 'daily' })).toBe('Every day');
    expect(scheduleText({ type: 'two-months', date: '2026-12-04' })).toBe('Every two months on the 4th, counted from Dec 4');
    expect(scheduleText({ type: 'monthly', day: 22 })).toBe('Due the 22nd each month');
  });

  test('each new schedule survives the trip to the database', () => {
    const all: Schedule[] = [{ type: 'daily' }, { type: 'weekly', date: '2026-12-04' }, { type: 'two-weeks', date: '2026-12-04' }, { type: 'two-months', date: '2026-12-04' }];
    for (const schedule of all) {
      const row: Record<string, unknown> = { ...toRow('obligations', make(schedule) as never, 'h'), server_updated_at: '2026-12-01T00:00:00Z' };
      expect(fromRow('obligations', row as never).record!.schedule).toEqual(schedule);
      expect(row.kind).toBe('expense');
    }
  });
});

describe('spending that repeats', () => {
  test('a weekly expense comes out of the forecast and the estimate each week', () => {
    const start = seed();
    const data = upsert(start, 'obligations', make({ type: 'weekly', date: '2026-12-04' }, { startDate: '2026-12-01' }));
    const due = mine(data, '2026-12-01', '2026-12-31').map((o) => [o.dueDate, o.status]);
    expect(due).toEqual([['2026-12-04', 'unpaid'], ['2026-12-11', 'unpaid'], ['2026-12-18', 'unpaid'], ['2026-12-25', 'unpaid']]);
    const on = (d: AppData, day: string) => forecast(d, TODAY).find((x) => x.date === day)!.balanceCents;
    expect(on(data, '2026-12-31')).toBe(on(start, '2026-12-31') - 4 * 20000);
    const weeks = estimateWeeks(data, fillFromDue(data, TODAY), TODAY, 3);
    expect(weeks[1].bills.filter((b) => b.bill.occ.name === 'Food').map((b) => b.cents)).toEqual([20000]);
  });

  test('one that went by unticked before the balance was read is not owed; a bill would be', () => {
    const start = seed(); // balance as of Nov 28
    const weekly: Schedule = { type: 'weekly', date: '2026-11-06' };
    const spent = upsert(start, 'obligations', make(weekly));
    expect(mine(spent, '2026-11-01', '2026-12-05').map((o) => [o.dueDate, o.status])).toEqual([
      ['2026-11-06', 'skipped'], ['2026-11-13', 'skipped'], ['2026-11-20', 'skipped'], ['2026-11-27', 'skipped'], ['2026-12-04', 'unpaid'],
    ]);
    const first = (d: AppData) => forecast(d, TODAY)[0].balanceCents;
    expect(first(spent)).toBe(first(start));
    const owed = upsert(start, 'obligations', make(weekly, { kind: 'bill' }));
    expect(first(owed)).toBe(first(start) - 4 * 20000);
  });

  test('ticking a past one paid still counts as paid', () => {
    const start = upsert(seed(), 'obligations', make({ type: 'weekly', date: '2026-11-06' }));
    const data = setOccurrenceStatus(start, make({ type: 'daily' }).id, '2026-11-20', 'paid', { cents: 20000, date: '2026-11-20' });
    expect(mine(data, '2026-11-20', '2026-11-20')[0].status).toBe('paid');
  });
});
