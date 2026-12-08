import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus, upsert } from '../src/lib/actions';
import { forecast } from '../src/lib/forecast';
import { daysText, noteDates, otherDebts, payoff, payoffGoals, payoffs } from '../src/lib/payoff';
import type { AppData } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-12-08';
/** The made-up payoff goal, with three one-time extensions named after it. */
const withExtensions = (): AppData => {
  let data = seed();
  const goal = data.goals.find((g) => g.name === 'Pawn loan payoff')!;
  data = upsert(data, 'goals', { ...goal, targetDate: '2027-01-16', altDate: '2027-01-30', note: 'Pushed from Dec 31; grace ends Jan 30.' });
  const model = bill(data, 'Phone plan');
  ['2026-12-16', '2027-01-29', '2027-02-26'].forEach((date, i) => {
    data = upsert(data, 'obligations', {
      ...model, id: `ext-${i}`, name: 'Pawn extension (bike)', kind: 'bill', amountCents: 6000, amountStatus: 'confirm', amountChanges: [],
      schedule: { type: 'once', date }, notes: i === 0 ? 'True deadline is Dec 30.' : '', confirmNote: 'Assumed monthly; confirm the date.',
    });
  });
  return data;
};
const goalOf = (data: AppData) => payoffGoals(data)[0];

describe('payoff tracker', () => {
  test('the balance is the target less what is saved, and extensions are a separate cost', () => {
    const data = withExtensions();
    const p = payoff(data, goalOf(data), TODAY);
    expect(p.balanceCents).toBe(p.targetCents - p.savedCents);
    expect(p.scheduled.map((e) => e.dueDate)).toEqual(['2026-12-16', '2027-01-29', '2027-02-26']);
    expect(p.scheduledCents).toBe(18000);
    expect(p.oneMoreCents).toBe(6000);
    const saved = upsert(data, 'goals', { ...goalOf(data), savedCents: 25000 });
    expect(payoff(saved, goalOf(saved), TODAY).balanceCents).toBe(p.targetCents - 25000);
  });

  test('every date is listed with where it comes from, none is picked', () => {
    const data = withExtensions();
    const p = payoff(data, goalOf(data), TODAY);
    expect(p.timeline.map((t) => [t.date, t.source])).toEqual([
      ['2026-12-16', 'bill'], ['2026-12-30', 'note'], ['2027-01-16', 'goal'], ['2027-01-29', 'bill'],
      ['2027-01-30', 'goal'], ['2027-01-30', 'note'], ['2027-02-26', 'bill'],
    ]);
    expect(p.timeline.find((t) => t.source === 'note')!.label).toMatch(/deadline is Dec 30/);
    expect(p.next).toMatchObject({ date: '2026-12-16', source: 'bill' });
  });

  test('a paid extension moves from scheduled to paid and the balance does not change', () => {
    const data = withExtensions();
    const before = payoff(data, goalOf(data), TODAY);
    const paid = setOccurrenceStatus(data, 'ext-0', '2026-12-16', 'paid', { cents: 6000, date: '2026-12-15' });
    const p = payoff(paid, goalOf(paid), TODAY);
    expect(p.scheduled.map((e) => e.dueDate)).toEqual(['2027-01-29', '2027-02-26']);
    expect(p.paid).toMatchObject([{ dueDate: '2026-12-16', cents: 6000, paid: true, paidDate: '2026-12-15' }]);
    expect([p.scheduledCents, p.paidCents]).toEqual([12000, 6000]);
    expect(p.balanceCents).toBe(before.balanceCents);
    expect(p.timeline.find((t) => t.date === '2026-12-16')).toMatchObject({ label: 'Extension paid', paid: true });
    expect(p.next!.date).toBe('2026-12-30');
  });

  test('days left count across a month end and a year end', () => {
    const data = withExtensions();
    const days = (today: string) => Object.fromEntries(payoff(data, goalOf(data), today).timeline.map((t) => [`${t.date}${t.source}`, t.daysLeft]));
    expect(days('2026-11-29')['2026-12-16bill']).toBe(17);
    expect(days('2026-12-20')['2027-01-16goal']).toBe(27);
    expect(days('2026-12-31')['2027-01-30goal']).toBe(30);
    expect(days('2027-01-17')['2027-01-16goal']).toBe(-1);
    expect([daysText(0), daysText(1), daysText(9), daysText(-1), daysText(-4)]).toEqual(['today', 'tomorrow', 'in 9 days', 'yesterday', '4 days ago']);
  });

  test('amounts to confirm or estimated keep their label', () => {
    const data = withExtensions();
    const p = payoff(data, goalOf(data), TODAY);
    expect(p.amountStatus).toBe('confirm');
    expect(p.scheduled.every((e) => e.amountStatus === 'confirm')).toBe(true);
    expect(p.oneMoreStatus).toBe('confirm');
    expect(p.timeline.filter((t) => t.source === 'bill').every((t) => t.amountStatus === 'confirm')).toBe(true);
  });

  test('with no payoff goal there is nothing to show', () => {
    const start = seed();
    const data: AppData = { ...start, goals: start.goals.filter((g) => !/pawn|payoff/i.test(g.name)) };
    expect(payoffs(data, TODAY)).toEqual([]);
    expect(payoffs({ ...start, goals: [] }, TODAY)).toEqual([]);
    // a goal with no bills of its own still shows its dates
    const lone = payoff(start, goalOf(start), TODAY);
    expect(lone.scheduled).toEqual([]);
    expect(lone.oneMoreCents).toBeNull();
    expect(lone.timeline.every((t) => t.source !== 'bill')).toBe(true);
  });

  test('a date in a note counts only after a deadline word, in the year nearest the target', () => {
    expect(noteDates('From the Nov 6 notice. Pushed from Dec 31 per Sam Dec 7.', '2027-01-16')).toEqual([]);
    expect(noteDates('Grace ends January 30, due by Feb. 3', '2027-01-16').map((n) => n.date)).toEqual(['2027-01-30', '2027-02-03']);
    expect(noteDates('True deadline is Dec 30.', '2027-01-16')[0].date).toBe('2026-12-30');
  });

  test('loans and cards show a monthly amount and no balance', () => {
    const data = seed();
    const debts = otherDebts(data, TODAY);
    expect(debts.length).toBeGreaterThan(0);
    expect(debts.every((d) => d.kind === 'loan' || d.kind === 'card')).toBe(true);
    expect(debts.every((d) => !('balanceCents' in d))).toBe(true);
  });

  test('reading a payoff changes nothing in the forecast', () => {
    const data = withExtensions();
    const before = JSON.stringify(forecast(data, TODAY));
    payoffs(data, TODAY);
    expect(JSON.stringify(forecast(data, TODAY))).toBe(before);
  });
});
