import { describe, expect, test } from 'vitest';
import { markLanded, upsert } from '../src/lib/actions';
import { forecast, monthSummary } from '../src/lib/forecast';
import { goalPlan, moveGoal, nextGoalOrder, sortedGoals } from '../src/lib/goals';
import { allPay, payOccurrences } from '../src/lib/schedule';
import { archiveStream, removeStream, setPaused, streamHasHistory, unarchiveStream } from '../src/lib/streams';
import type { AppData, IncomeStream } from '../src/lib/types';
import { seed, stream } from './helpers';

const TODAY = '2026-11-28';

describe('income streams', () => {
  test('archiving removes future paydays from the forecast and keeps past actuals in monthly totals', () => {
    const data = seed();
    const check = stream(data, 'club check');
    const before = forecast(data, TODAY);
    const archived = archiveStream(data, check.id, TODAY);
    expect(payOccurrences(archived.streams.find((s) => s.id === check.id)!, archived.payOverrides, '2026-11-29', '2027-03-01')).toEqual([]);
    const after = forecast(archived, TODAY);
    // four Friday checks of $310.00 are gone by the end of December
    const dec31 = (days: typeof before) => days.find((d) => d.date === '2026-12-31')!.balanceCents;
    expect(dec31(before) - dec31(after)).toBe(4 * 31000);
    expect(after.flatMap((d) => d.ins).some((i) => i.label === check.label)).toBe(false);
    // what already landed still counts
    const nov = (d: AppData) => monthSummary(d, '2026-11', '2026-12-05').payCents;
    expect(nov(archived)).toBe(nov(data));
    expect(nov(archived)).toBeGreaterThan(0);
    const landed = payOccurrences(archived.streams.find((s) => s.id === check.id)!, archived.payOverrides, '2026-10-01', '2026-11-28');
    expect(landed).toHaveLength(7);
    // unarchive brings the paydays back
    expect(forecast(unarchiveStream(archived, check.id), TODAY)).toEqual(before);
  });

  test('pausing leaves expected pay out but keeps what landed', () => {
    const data = seed();
    const sam = stream(data, 'Sam');
    const landedOne = markLanded(data, sam.id, '2026-12-04', 250000, '2026-12-02');
    const paused = setPaused(landedOne, sam.id, true);
    const ins = allPay(paused, '2026-11-29', '2026-12-31', true).filter((p) => p.streamId === sam.id);
    expect(ins.map((p) => [p.landDate, p.cents, p.status])).toEqual([['2026-12-02', 250000, 'landed']]);
  });

  test('a new weekly stream appears on the right dates', () => {
    const data = seed();
    const side: IncomeStream = {
      id: 'side', owner: 'Sam', label: 'Sam weekend shifts', cadence: 'weekly', anchorDate: '2026-11-30',
      landOffsetDays: 1, plannedCents: 12000, amountStatus: 'estimate', includeInForecast: true, startDate: TODAY, note: '',
    };
    const withSide = upsert(data, 'streams', side);
    const dec = payOccurrences(side, withSide.payOverrides, '2026-11-29', '2026-12-31');
    expect(dec.map((p) => p.datedDate)).toEqual(['2026-11-30', '2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
    expect(dec.map((p) => p.landDate)).toEqual(['2026-11-29', '2026-12-06', '2026-12-13', '2026-12-20', '2026-12-27']);
    const day = forecast(withSide, TODAY).find((d) => d.date === '2026-12-06')!;
    expect(day.ins.map((i) => [i.label, i.cents])).toContainEqual(['Sam weekend shifts', 12000]);
    expect(monthSummary(withSide, '2026-12', TODAY).payCents - monthSummary(data, '2026-12', TODAY).payCents).toBe(4 * 12000);
    // a biweekly one skips every other week
    const biweekly = payOccurrences({ ...side, cadence: 'biweekly' }, [], '2026-11-29', '2026-12-31');
    expect(biweekly.map((p) => p.datedDate)).toEqual(['2026-11-30', '2026-12-14', '2026-12-28']);
  });

  test('a stream with landed history can only be archived; one without can be deleted', () => {
    const data = seed();
    const check = stream(data, 'club check');
    const tips = stream(data, 'tips');
    expect(streamHasHistory(data, check.id)).toBe(true);
    expect(typeof removeStream(data, check.id)).toBe('string');
    expect(streamHasHistory(data, tips.id)).toBe(false);
    const removed = removeStream(data, tips.id) as AppData;
    expect(removed.streams.map((s) => s.label)).toEqual(['Sam paycheck', 'Alex club check']);
  });

  test('goals stop counting paydays from an archived stream', () => {
    const data = seed();
    const pawn = data.goals.find((g) => g.tag === '2')!;
    const noCheck = archiveStream(data, stream(data, 'club check').id, TODAY);
    // tips still land on the same four Fridays
    expect(goalPlan(pawn, noCheck, TODAY).perPaycheckCents).toBe(22500);
    const noLounge = archiveStream(noCheck, stream(data, 'tips').id, TODAY);
    expect(goalPlan(pawn, noLounge, TODAY).neededNowCents).toBe(90000);
  });
});

describe('goals', () => {
  test('reordering keeps saved amounts and follows the new order', () => {
    let data = seed();
    data = { ...data, goals: data.goals.map((g, i) => ({ ...g, savedCents: (i + 1) * 1000 })) };
    const saved = (d: AppData) => Object.fromEntries(d.goals.map((g) => [g.id, g.savedCents]));
    const pawn = data.goals.find((g) => g.tag === '2')!;
    const moved = moveGoal(data, pawn.id, -1);
    expect(sortedGoals(moved).map((g) => g.name)).toEqual([
      'Pawn loan payoff', 'Volt catch-up', 'Rent for January on time', 'Rent for February set aside',
    ]);
    expect(saved(moved)).toEqual(saved(data));
    expect(sortedGoals(moved).map((g) => g.order)).toEqual([1, 2, 3, 4]);
    expect(moveGoal(moved, pawn.id, -1)).toBe(moved);
    expect(goalPlan(sortedGoals(moved)[0], moved, TODAY).perPaycheckCents).toBe(Math.ceil((90000 - 2000) / 4));
    const down = moveGoal(moveGoal(moved, pawn.id, 1), pawn.id, 1);
    expect(sortedGoals(down).map((g) => g.tag)).toEqual(['1', '3a', '2', '3b']);
  });
  test('done, archived and new goals', () => {
    const data = seed();
    const volt = data.goals[0];
    expect(goalPlan({ ...volt, done: true }, data, TODAY)).toMatchObject({ done: true, perPaycheckCents: null, neededNowCents: null });
    const archived = upsert(data, 'goals', { ...volt, archived: true });
    expect(sortedGoals(archived).map((g) => g.tag)).toEqual(['2', '3a', '3b']);
    expect(nextGoalOrder(data)).toBe(5);
  });
});
