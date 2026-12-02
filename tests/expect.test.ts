import { describe, expect, test } from 'vitest';
import { markLanded } from '../src/lib/actions';
import { emptyDraft, estimateWeeks } from '../src/lib/estimate';
import { forecast } from '../src/lib/forecast';
import { fromRow, toRow } from '../src/lib/remote/rows';
import { payFor } from '../src/lib/schedule';
import { loungeWeeks } from '../src/lib/split';
import { expectNext, expectPay, setPaused } from '../src/lib/streams';
import type { AppData } from '../src/lib/types';
import { seed, stream } from './helpers';

const TODAY = '2026-11-29';
const weekly = (data: AppData) => data.streams.find((s) => s.cadence === 'weekly')!;
const upcoming = (data: AppData) => payFor(data, weekly(data), TODAY, '2027-01-31');

describe('a payday expected at its own amount', () => {
  test('the next three checks take the amount; the fourth is back to the planning amount', () => {
    const start = seed();
    const s = weekly(start);
    const { data, dates } = expectNext(start, s.id, 42900, 3, TODAY);
    expect(dates).toEqual(upcoming(start).slice(0, 3).map((p) => p.datedDate));
    const pays = upcoming(data);
    expect(pays.slice(0, 4).map((p) => [p.cents, p.plannedCents, p.ownAmount, p.status])).toEqual([
      [42900, 42900, true, 'expected'], [42900, 42900, true, 'expected'], [42900, 42900, true, 'expected'],
      [s.plannedCents, s.plannedCents, false, 'expected'],
    ]);
  });

  test('the forecast and the estimate weeks use it', () => {
    const start = seed();
    const s = weekly(start);
    const { data } = expectNext(start, s.id, s.plannedCents - 10000, 3, TODAY);
    const last = (d: AppData) => forecast(d, TODAY).at(-1)!.balanceCents;
    expect(last(data)).toBe(last(start) - 30000);
    const end = (d: AppData) => estimateWeeks(d, emptyDraft(), TODAY, 8).at(-1)!.leftCents;
    expect(end(data)).toBe(end(start) - 30000);
  });

  test('one payday can be set and put back; landing it replaces the expected amount', () => {
    const start = seed();
    const s = weekly(start);
    const dated = upcoming(start)[1].datedDate;
    const set = expectPay(start, s.id, dated, 99900);
    expect(upcoming(set)[1].cents).toBe(99900);
    expect(expectPay(set, s.id, dated, null).payOverrides).toEqual(start.payOverrides);
    const landed = markLanded(set, s.id, dated, 50000, dated);
    const pay = payFor(landed, s, dated, dated)[0];
    expect([pay.status, pay.cents, pay.ownAmount, pay.plannedCents]).toEqual(['landed', 50000, false, s.plannedCents]);
    // a landed payday is never turned back into an expected one
    expect(expectPay(landed, s.id, dated, 100)).toBe(landed);
  });

  test('it does not count as a lounge week, and it survives the trip to the database', () => {
    const start = seed();
    const check = stream(start, 'check');
    const { data, dates } = expectNext(start, check.id, 42900, 2, TODAY);
    expect(loungeWeeks(data)).toEqual(loungeWeeks(start));
    const rec = data.payOverrides.find((o) => o.streamId === check.id && o.datedDate === dates[0])!;
    const back = fromRow('payOverrides', { ...toRow('payOverrides', rec as never, 'h'), server_updated_at: '2026-12-01T00:00:00Z' } as never).record!;
    expect([back.status, back.actualCents]).toEqual(['expected', 42900]);
  });

  test('pausing a stream takes its expected pay out of the estimate', () => {
    const start = seed();
    const tips = stream(start, 'tips');
    const paused = setPaused(start, tips.id, true);
    const names = (d: AppData) => estimateWeeks(d, emptyDraft(), TODAY, 4).flatMap((w) => w.ins).filter((p) => !p.landed).map((p) => p.label);
    expect(names(start)).toContain(tips.label);
    expect(names(paused)).not.toContain(tips.label);
  });
});

describe('an extra check that has not landed yet', () => {
  test('a bonus is expected on its day, in the forecast and the estimate, and can be removed', async () => {
    const { addExtraPay } = await import('../src/lib/streams');
    const { undoLanded } = await import('../src/lib/actions');
    const start = seed();
    const s = start.streams.find((x) => x.cadence === 'biweekly')!;
    const made = addExtraPay(start, s.id, '2026-12-11', 100000, 'Bonus') as AppData;
    const pay = payFor(made, s, '2026-12-11', '2026-12-11')[0];
    expect([pay.landDate, pay.cents, pay.status, pay.extra, pay.note]).toEqual(['2026-12-11', 100000, 'expected', true, 'Bonus']);
    const last = (d: AppData) => forecast(d, TODAY).at(-1)!.balanceCents;
    expect(last(made)).toBe(last(start) + 100000);
    const week = estimateWeeks(made, emptyDraft(), TODAY, 3)[2];
    expect(week.ins.find((p) => p.label.endsWith('(extra)'))!.cents).toBe(100000);
    // the regular paydays are untouched
    expect(payFor(made, s, TODAY, '2027-01-31').filter((p) => !p.extra)).toEqual(payFor(start, s, TODAY, '2027-01-31'));
    expect(undoLanded(made, s.id, pay.datedDate).payOverrides).toEqual(start.payOverrides);
    // a day that already has a payday is refused
    const regular = payFor(start, s, TODAY, '2027-01-31')[0];
    expect(typeof addExtraPay(start, s.id, regular.landDate, 5000, '')).toBe('string');
  });
});

describe('the first check of each month', () => {
  test('only the first payday of each later month is set; the rest keep the planning amount', async () => {
    const { expectFirstOfMonth } = await import('../src/lib/streams');
    const start = seed();
    const s = weekly(start);
    const { data, dates } = expectFirstOfMonth(start, s.id, 90000, 3, TODAY); // today is Nov 29
    expect(dates).toEqual(['2026-12-04', '2027-01-01', '2027-02-05']);
    const pays = payFor(data, s, TODAY, '2027-03-31');
    expect(pays.filter((p) => p.ownAmount).map((p) => [p.datedDate, p.cents])).toEqual([
      ['2026-12-04', 90000], ['2027-01-01', 90000], ['2027-02-05', 90000],
    ]);
    expect(pays.filter((p) => !p.ownAmount).every((p) => p.cents === s.plannedCents)).toBe(true);
    // twelve months gives twelve paydays, none in the current month
    const year = expectFirstOfMonth(start, s.id, 90000, 12, TODAY).dates;
    expect(year).toHaveLength(12);
    expect(year.every((d) => d > '2026-11-30')).toBe(true);
    expect(new Set(year.map((d) => d.slice(0, 7))).size).toBe(12);
  });

  test('a first check that already landed is left alone', async () => {
    const { expectFirstOfMonth } = await import('../src/lib/streams');
    const start = seed();
    const s = weekly(start);
    const landed = markLanded(start, s.id, '2026-12-04', 50000, '2026-12-04');
    const { data, dates } = expectFirstOfMonth(landed, s.id, 90000, 2, TODAY);
    expect(dates).toEqual(['2027-01-01']);
    expect(payFor(data, s, '2026-12-04', '2026-12-04')[0].cents).toBe(50000);
  });
});
