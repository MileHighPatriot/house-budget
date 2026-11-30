import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { parseBackup } from '../src/lib/backup';
import { monthSummary } from '../src/lib/forecast';
import { payOccurrences } from '../src/lib/schedule';
import { enterLoungeWeek, loungeStreams, loungeWeeks, splitAverages, splitWeek, undoSplit } from '../src/lib/split';
import type { AppData } from '../src/lib/types';
import { COMBINED_WEEKS, SPLIT_SUGGESTIONS } from './fixtures/household';
import { cents, seed } from './helpers';

const useAll = (data: AppData): AppData =>
  Object.entries(SPLIT_SUGGESTIONS).reduce((d, [date, s]) => splitWeek(d, date, s.checkCents) as AppData, data);
const income = (d: AppData, month: string) => monthSummary(d, month, '2026-12-05').inCents;

describe('suggested splits', () => {
  test('every suggestion sums to its week total', () => {
    expect(Object.keys(SPLIT_SUGGESTIONS)).toEqual(COMBINED_WEEKS.map(([d]) => d));
    for (const [date, amount] of COMBINED_WEEKS) {
      const s = SPLIT_SUGGESTIONS[date];
      expect(s.checkCents + s.tipsCents).toBe(cents(amount));
      expect(s.checkCents).toBeGreaterThanOrEqual(0);
      expect(s.tipsCents).toBeGreaterThanOrEqual(0);
    }
  });
  test('the six total check $1,860.00 and tips $1,410.00; averages $310.00 and $235.00', () => {
    const all = Object.values(SPLIT_SUGGESTIONS);
    const check = all.reduce((s, x) => s + x.checkCents, 0);
    const tips = all.reduce((s, x) => s + x.tipsCents, 0);
    expect([check, tips]).toEqual([cents(1860), cents(1410)]);
    expect([Math.round(check / 6), Math.round(tips / 6)]).toEqual([cents(310), cents(235)]);
    expect(splitAverages(useAll(seed()))).toEqual({ weeks: 6, checkCents: 31000, tipsCents: 23500 });
  });
  test('there is no suggestion for the open week', () => {
    expect(SPLIT_SUGGESTIONS['2026-11-27']).toBeUndefined();
  });
});

describe('splitting a week', () => {
  test('the seed has seven combined weeks, the last one open', () => {
    const weeks = loungeWeeks(seed());
    expect(weeks).toHaveLength(7);
    expect(weeks.every((w) => w.split === null)).toBe(true);
    expect(weeks.map((w) => w.open)).toEqual([false, false, false, false, false, false, true]);
    expect(splitAverages(seed())).toBeNull();
  });
  test('check and tips land on their own streams and add up to the week total', () => {
    const data = seed();
    const { check, tips } = loungeStreams(data);
    const next = splitWeek(data, '2026-11-06', 78000) as AppData;
    const on = (id: string) => payOccurrences(next.streams.find((s) => s.id === id)!, next.payOverrides, '2026-11-06', '2026-11-06');
    expect(on(check!.id).map((p) => [p.status, p.cents])).toEqual([['landed', 78000]]);
    expect(on(tips!.id).map((p) => [p.status, p.cents])).toEqual([['landed', 12000]]);
    expect(loungeWeeks(next).find((w) => w.datedDate === '2026-11-06')).toMatchObject({
      totalCents: 90000, split: { checkCents: 78000, tipsCents: 12000 },
    });
  });
  test('splitting never changes the week total or the monthly income total', () => {
    const data = seed();
    const all = useAll(data);
    expect(loungeWeeks(all).map((w) => w.totalCents)).toEqual(loungeWeeks(data).map((w) => w.totalCents));
    for (const w of loungeWeeks(all).filter((x) => x.split)) expect(w.split!.checkCents + w.split!.tipsCents).toBe(w.totalCents);
    for (const month of ['2026-10', '2026-11', '2026-12']) expect(income(all, month)).toBe(income(data, month));
    expect(income(data, '2026-10')).toBeGreaterThan(0);
    // re-splitting with a different check keeps the total too
    const again = splitWeek(all, '2026-10-16', 10000) as AppData;
    expect(loungeWeeks(again)[0]).toMatchObject({ totalCents: 25000, split: { checkCents: 10000, tipsCents: 15000 } });
    expect(income(again, '2026-10')).toBe(income(data, '2026-10'));
  });
  test('no negatives and nothing over the total', () => {
    const data = seed();
    expect(typeof splitWeek(data, '2026-10-16', -1)).toBe('string');
    expect(typeof splitWeek(data, '2026-10-16', 25001)).toBe('string');
    expect(typeof splitWeek(data, '2026-12-04', 100)).toBe('string'); // not a combined week
    expect((splitWeek(data, '2026-10-16', 25000) as AppData).payOverrides.length).toBe(data.payOverrides.length + 1);
    expect(loungeWeeks(splitWeek(data, '2026-10-30', 0) as AppData)[2].split).toEqual({ checkCents: 0, tipsCents: 52000 });
  });
  test('undo restores the combined week exactly', () => {
    const data = seed();
    const sort = (d: AppData) => [...d.payOverrides].sort((a, b) => a.id.localeCompare(b.id));
    const one = undoSplit(splitWeek(data, '2026-11-13', 52000) as AppData, '2026-11-13');
    expect(sort(one)).toEqual(sort(data));
    let all = useAll(data);
    for (const date of Object.keys(SPLIT_SUGGESTIONS)) all = undoSplit(all, date);
    expect(sort(all)).toEqual(sort(data));
    expect(undoSplit(data, '2026-11-13')).toBe(data);
  });
  test('the open week can be split and stays out of the averages', () => {
    const next = splitWeek(seed(), '2026-11-27', 38000) as AppData;
    expect(loungeWeeks(next).at(-1)).toMatchObject({ open: true, totalCents: 70000, split: { checkCents: 38000, tipsCents: 32000 } });
    expect(splitAverages(next)).toBeNull();
  });
});

test('a version 1 backup gets its combined weeks flagged', () => {
  const parsed = parseBackup(readFileSync('tests/fixtures/v1-export.json', 'utf8'), seed());
  if (!parsed.ok) throw new Error(parsed.error);
  const weeks = loungeWeeks(parsed.file.data);
  expect(weeks.map((w) => w.totalCents)).toEqual([25000, 40000, 52000, 90000, 64000, 56000, 70000]);
  expect(weeks.at(-1)!.open).toBe(true);
  expect(loungeStreams(parsed.file.data).tips?.label).toBe('Alex club cash tips');
});

describe('entering a week in one step', () => {
  const WEEK = '2026-12-04';
  const landed = (d: AppData, role: 'check' | 'tips') => {
    const stream = loungeStreams(d)[role]!;
    // occurrences are found by the day they land, which can be after the payday
    return payOccurrences(stream, d.payOverrides, WEEK, '2026-12-10').find((p) => p.datedDate === WEEK)!;
  };

  test('check and tips are saved split, each on its own stream', () => {
    const base = seed();
    const next = enterLoungeWeek(base, WEEK, { checkCents: 32000, tipsCents: 21000 }, '2026-12-05') as AppData;
    expect(landed(next, 'check')).toMatchObject({ status: 'landed', actualCents: 32000, landDate: '2026-12-05' });
    expect(landed(next, 'tips')).toMatchObject({ status: 'landed', actualCents: 21000, landDate: '2026-12-05' });
    expect(loungeWeeks(next).find((w) => w.datedDate === WEEK)).toMatchObject({ totalCents: 53000, split: { checkCents: 32000, tipsCents: 21000 } });
    // nothing else moved
    expect(next.payOverrides.length).toBe(base.payOverrides.length + 2);
    expect(next.streams).toBe(base.streams);
  });

  test('a total alone is one combined week, and the tips are not expected a second time', () => {
    const base = seed();
    const next = enterLoungeWeek(base, WEEK, { totalCents: 53000 }, '2026-12-04') as AppData;
    expect(landed(next, 'check')).toMatchObject({ status: 'landed', actualCents: 53000 });
    expect(landed(next, 'tips').status).toBe('skipped');
    expect(loungeWeeks(next).find((w) => w.datedDate === WEEK)).toMatchObject({ totalCents: 53000, split: null });
    // the month's income is the planned figure for that week swapped for what was entered, once
    const planned = loungeStreams(base).check!.plannedCents + loungeStreams(base).tips!.plannedCents;
    expect(income(next, '2026-12') - income(base, '2026-12')).toBe(53000 - planned);
  });

  test('a combined week can be split later, undone, and never counts twice', () => {
    const base = seed();
    const combined = enterLoungeWeek(base, WEEK, { totalCents: 53000 }, '2026-12-04') as AppData;
    const split = splitWeek(combined, WEEK, 30000) as AppData;
    expect(landed(split, 'tips')).toMatchObject({ status: 'landed', actualCents: 23000 });
    expect(income(split, '2026-12')).toBe(income(combined, '2026-12'));
    const undone = undoSplit(split, WEEK);
    expect(landed(undone, 'tips').status).toBe('skipped');
    expect(income(undone, '2026-12')).toBe(income(combined, '2026-12'));
  });

  test('entering a week again replaces it', () => {
    const once = enterLoungeWeek(seed(), WEEK, { totalCents: 53000 }, '2026-12-04') as AppData;
    const twice = enterLoungeWeek(once, WEEK, { checkCents: 30000, tipsCents: 0 }, '2026-12-04') as AppData;
    expect(landed(twice, 'check').actualCents).toBe(30000);
    expect(landed(twice, 'tips')).toMatchObject({ status: 'landed', actualCents: 0 });
    expect(twice.payOverrides.length).toBe(once.payOverrides.length);
  });

  test('zero and negative amounts are refused in words', () => {
    expect(enterLoungeWeek(seed(), WEEK, { totalCents: 0 }, WEEK)).toBe('Enter more than zero.');
    expect(enterLoungeWeek(seed(), WEEK, { checkCents: -100, tipsCents: 500 }, WEEK)).toBe('Amounts cannot be negative.');
  });

  test('planning amounts stay estimates: entering a week never confirms them', () => {
    const base = seed();
    const next = enterLoungeWeek(base, WEEK, { checkCents: 32000, tipsCents: 21000 }, WEEK) as AppData;
    expect(loungeStreams(next).check!.amountStatus).toBe(loungeStreams(base).check!.amountStatus);
    expect(loungeStreams(next).tips!.amountStatus).toBe(loungeStreams(base).tips!.amountStatus);
  });
});
