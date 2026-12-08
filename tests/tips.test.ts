import { describe, expect, test } from 'vitest';
import { makeBackup, parseBackup, serializeBackup } from '../src/lib/backup';
import { forecast, monthSummary } from '../src/lib/forecast';
import { migrate } from '../src/lib/migrate';
import { averageIncome, averageIncomeByOwner } from '../src/lib/spending';
import {
  addTip, editTip, removeTip, tipLevel, tipSummary, tipWeeks, SHIFT_DAYS, SHIFTS_PER_WEEK, WEEK_BUDGET_HIGH_CENTS, WEEK_BUDGET_LOW_CENTS,
} from '../src/lib/tips';
import { COLLECTIONS, SCHEMA_VERSION, SYNC_TABLES, type AppData } from '../src/lib/types';
import { TABLES } from '../src/lib/remote/rows';
import { seed, seededStore } from './helpers';

// 2026-12-18 is a Friday
const TODAY = '2026-12-18';
const log = (rows: [string, number][], data: AppData = seed()): AppData =>
  rows.reduce((d, [workDate, cents], i) => addTip(d, { workDate, cents }, `tip-${i}`), data);

describe('tips log', () => {
  test('weeks run Friday to Thursday', () => {
    const data = log([['2026-12-04', 1000], ['2026-12-10', 2000], ['2026-12-11', 400], ['2026-12-17', 600], ['2026-12-18', 50]]);
    const weeks = tipWeeks(data, TODAY);
    expect(weeks.map((w) => [w.start, w.end, w.cents, w.shifts, w.current])).toEqual([
      ['2026-12-18', '2026-12-24', 50, 1, true],
      ['2026-12-11', '2026-12-17', 1000, 2, false],
      ['2026-12-04', '2026-12-10', 3000, 2, false],
    ]);
    // a week with nothing entered still shows, as zero, and the current week is always there
    const gap = tipWeeks(log([['2026-11-27', 500]]), TODAY);
    expect(gap.map((w) => [w.start, w.cents])).toEqual([['2026-12-18', 0], ['2026-12-11', 0], ['2026-12-04', 0], ['2026-11-27', 500]]);
    expect(tipWeeks(seed(), TODAY).map((w) => w.start)).toEqual(['2026-12-18']);
  });

  test('the week budget is five shifts at the per-shift range', () => {
    expect([SHIFTS_PER_WEEK, SHIFT_DAYS.length]).toEqual([5, 5]);
    expect(WEEK_BUDGET_HIGH_CENTS).toBeGreaterThan(WEEK_BUDGET_LOW_CENTS);
    expect(tipLevel(WEEK_BUDGET_LOW_CENTS - 1)).toBe('below');
    expect(tipLevel(WEEK_BUDGET_LOW_CENTS)).toBe('within');
    expect(tipLevel(WEEK_BUDGET_HIGH_CENTS)).toBe('within');
    expect(tipLevel(WEEK_BUDGET_HIGH_CENTS + 1)).toBe('above');
  });

  test('the last four complete weeks are compared with the budget and averaged', () => {
    const low = WEEK_BUDGET_LOW_CENTS;
    const data = log([
      ['2026-11-13', low * 9], // a fifth week back: not counted
      ['2026-11-20', low], ['2026-11-27', low - 1], ['2026-12-04', WEEK_BUDGET_HIGH_CENTS + 500], ['2026-12-11', low + 100],
      ['2026-12-18', 1], // this week is not over
    ]);
    const s = tipSummary(data, TODAY);
    expect(s.recent.map((w) => w.start)).toEqual(['2026-12-11', '2026-12-04', '2026-11-27', '2026-11-20']);
    expect(s.recent.map((w) => w.level)).toEqual(['within', 'above', 'below', 'within']);
    expect(s.coveredWeeks).toBe(3);
    expect(s.line).toBe('Tips covered the cigar budget 3 of the last 4 weeks.');
    expect(s.averageCents).toBe(Math.round((low + low - 1 + WEEK_BUDGET_HIGH_CENTS + 500 + low + 100) / 4));
    // a new log only counts the weeks it has
    const fresh = tipSummary(log([['2026-12-12', low]]), TODAY);
    expect(fresh.line).toBe('Tips covered the cigar budget 1 of the last 1 week.');
    expect(tipSummary(seed(), TODAY)).toMatchObject({ line: 'No full week logged yet.', averageCents: null, coveredWeeks: 0 });
  });

  test('entries can be changed and deleted', () => {
    const data = log([['2026-12-11', 1500]]);
    expect(editTip(data, 'tip-0', { cents: 1800, note: 'Recount' }).tips[0]).toMatchObject({ workDate: '2026-12-11', cents: 1800, note: 'Recount' });
    expect(removeTip(data, 'tip-0').tips).toEqual([]);
    expect(addTip(seed(), { workDate: '2026-12-11', cents: -5 }).tips[0].cents).toBe(0);
  });

  test('tips change nothing in the forecast, the month totals or the average income', () => {
    const before = seed();
    const after = log([['2026-12-04', 5000], ['2026-12-11', 7500], ['2026-12-18', 9900], ['2027-01-02', 12000]]);
    expect(forecast(after, TODAY)).toEqual(forecast(before, TODAY));
    for (const month of ['2026-12', '2027-01']) expect(monthSummary(after, month, TODAY)).toEqual(monthSummary(before, month, TODAY));
    expect(averageIncome(after, TODAY)).toBe(averageIncome(before, TODAY));
    expect(averageIncomeByOwner(after, TODAY)).toEqual(averageIncomeByOwner(before, TODAY));
    expect(after.streams).toEqual(before.streams);
    expect(after.payOverrides).toEqual(before.payOverrides);
  });

  test('the log is a collection like the others: it syncs, and it survives a backup and restore', async () => {
    expect(COLLECTIONS).toContain('tips');
    expect(SYNC_TABLES).toContain('tips');
    expect(TABLES.tips.name).toBe('tips_log');
    const data = log([['2026-12-11', 1500], ['2026-12-12', 2500]]);
    const text = serializeBackup(data, '2026-12-18T20:00:00.000Z');
    const back = parseBackup(text);
    expect(back.ok).toBe(true);
    if (back.ok) expect(back.file.data.tips.map((t) => [t.id, t.workDate, t.cents])).toEqual(data.tips.map((t) => [t.id, t.workDate, t.cents]));
    expect(makeBackup(data, '2026-12-18T20:00:00.000Z').schemaVersion).toBe(SCHEMA_VERSION);
    // a device edit stamps the entry, and a delete leaves a tombstone for the other device
    const { store } = await seededStore(() => '2026-12-18T20:00:00.000Z');
    store.update((d) => addTip(d, { workDate: '2026-12-11', cents: 1500 }, 'tip-s'));
    expect(store.get()!.tips[0]).toMatchObject({ id: 'tip-s', updatedAt: '2026-12-18T20:00:00.000Z' });
    store.update((d) => removeTip(d, 'tip-s'));
    expect(store.get()!.tombstones.some((t) => t.collection === 'tips' && t.id === 'tip-s')).toBe(true);
  });

  test('data saved before the log existed gets an empty one', () => {
    const { tips: _t, ...old } = seed();
    const migrated = migrate({ ...old, schemaVersion: 8 }, { stamp: '' });
    expect(migrated.tips).toEqual([]);
    expect(migrated.schemaVersion).toBe(SCHEMA_VERSION);
  });
});
