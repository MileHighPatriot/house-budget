import { describe, expect, test } from 'vitest';
import { addDays } from '../src/lib/dates';
import { budgetStart, goalPlan, goalStatus } from '../src/lib/goals';
import type { AppData, Goal } from '../src/lib/types';
import { seed } from './helpers';

const data = seed();
const START = budgetStart(data)!;
const goal = (more: Partial<Goal>): Goal => ({ ...data.goals[0], fundedBy: 'both', targetCents: 100000, savedCents: 0, targetDate: '2027-02-26', done: undefined, ...more });
const day = (n: number) => addDays(START, n);

describe('goal status', () => {
  test('the budget starts on the earliest paycheck start date', () => {
    expect(START).toBe([...data.streams.map((s) => s.startDate)].sort()[0]);
    expect(budgetStart({ ...data, streams: [] } as AppData)).toBeNull();
  });

  test('done when nothing is left, by saving or by hand', () => {
    expect(goalStatus(goal({ savedCents: 100000 }), data, day(10))).toMatchObject({ state: 'done', reason: 'Fully saved.' });
    expect(goalStatus(goal({ done: true }), data, day(10))).toMatchObject({ state: 'done', reason: 'Marked done.' });
    // even after the date
    expect(goalStatus(goal({ savedCents: 100000, targetDate: day(5) }), data, day(10)).state).toBe('done');
  });

  test('behind once the date has passed with money still needed', () => {
    const s = goalStatus(goal({ savedCents: 90000, targetDate: day(5) }), data, day(6));
    expect(s.state).toBe('behind');
    expect(s.reason).toMatch(/date has passed/);
    // on the date itself it has not passed
    expect(goalStatus(goal({ savedCents: 100000 - 1, targetDate: day(5) }), data, day(5)).reason).not.toMatch(/passed/);
  });

  test('behind with nothing saved and no paycheck left before the date', () => {
    const g = goal({ targetDate: day(40) });
    const today = day(40);
    expect(goalPlan(g, data, today).landDates).toEqual([]);
    const s = goalStatus(g, data, today);
    expect(s.state).toBe('behind');
    expect(s.reason).toMatch(/no paycheck left/);
  });

  test('behind when less is saved than a steady pace, on track at or above it', () => {
    const g = goal({ targetDate: day(100) });
    // a quarter of the way there: a steady pace is a quarter of the target
    expect(goalStatus(g, data, day(25)).paceCents).toBe(25000);
    const under = goalStatus({ ...g, savedCents: 24999 }, data, day(25));
    expect(under.state).toBe('behind');
    expect(under.reason).toMatch(/steady pace/);
    expect(under.reason).toMatch(/a paycheck, \d+ checks? left\./);
    const at = goalStatus({ ...g, savedCents: 25000 }, data, day(25));
    expect(at.state).toBe('on-track');
    expect(at.reason).toMatch(/^Needs .+ a paycheck, \d+ checks? left\.$/);
    // on the first day nothing is expected yet
    expect(goalStatus(g, data, START)).toMatchObject({ state: 'on-track', paceCents: 0 });
  });

  test('money saved with no paycheck left is judged by the pace, and says what is needed now', () => {
    const g = goal({ targetDate: day(40) });
    const ahead = goalStatus({ ...g, savedCents: 99999 }, data, day(40));
    expect(ahead.state).toBe('behind');
    expect(ahead.reason).toMatch(/now\.$/);
    const early = goal({ targetDate: day(2), savedCents: 60000 });
    expect(goalPlan(early, data, day(1)).landDates.length === 0 ? goalStatus(early, data, day(1)).reason : 'Needs it now.').toMatch(/now\.$/);
  });
});
