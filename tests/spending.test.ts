import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus, setPayDate, setPaymentPlan, upsert } from '../src/lib/actions';
import { addExtraPay, expectFirstOfMonth, setPaused } from '../src/lib/streams';
import { monthSummary } from '../src/lib/forecast';
import { evenParts } from '../src/lib/plan';
import { allPay, monthlyCents } from '../src/lib/schedule';
import { averageIncome, averageIncomeByOwner, averageSpending, averageWindow, monthSpending, NO_CATEGORY, spendTotal, uncategorizedBills } from '../src/lib/spending';
import { TRANSFER_ID, type AppData } from '../src/lib/types';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29';
const DEC = '2026-12';
const JAN = '2027-01';
const NAME = 'Phone plan (Sam)';
const DUE = '2026-12-08';
const cat = (data: AppData, name: string) => data.categories.find((c) => c.name === name)!;
const group = (data: AppData, month: string, id: string, today = TODAY) => monthSpending(data, month, today).find((g) => g.id === id);
const noEveryday = (data: AppData): AppData => ({ ...data, settings: { ...data.settings, includeEveryday: false } });
/** The seed with one bill filed under a category. */
const filed = (data: AppData, name: string, category: string): AppData =>
  upsert(data, 'obligations', { ...bill(data, name), categoryId: cat(data, category).id });

describe('going out by category, from the bills', () => {
  test('the month total is exactly what the monthly in-vs-out chart shows going out', () => {
    for (const data of [seed(), noEveryday(seed())]) {
      for (const month of [DEC, JAN]) {
        expect(spendTotal(monthSpending(data, month, TODAY))).toBe(monthSummary(data, month, TODAY).outCents);
      }
    }
  });

  test('a bill with no category is in its own group; filing it moves it', () => {
    const start = noEveryday(seed());
    const ob = bill(start, NAME);
    expect(group(start, DEC, NO_CATEGORY)!.lines.some((l) => l.label === ob.name)).toBe(true);
    const data = filed(start, NAME, 'Housing / bills');
    const housing = group(data, DEC, cat(data, 'Housing / bills').id)!;
    expect(housing.lines.find((l) => l.label === ob.name)).toMatchObject({ cents: ob.amountCents, date: DUE, kind: 'bill' });
    expect(group(data, DEC, NO_CATEGORY)?.lines.some((l) => l.label === ob.name) ?? false).toBe(false);
    expect(spendTotal(monthSpending(data, DEC, TODAY))).toBe(spendTotal(monthSpending(start, DEC, TODAY)));
    expect(uncategorizedBills(data)).toHaveLength(uncategorizedBills(start).length - 1);
  });

  test('putting a bill off into next month moves its money to next month', () => {
    const start = filed(noEveryday(seed()), NAME, 'Housing / bills');
    const ob = bill(start, NAME);
    const id = cat(start, 'Housing / bills').id;
    const moved = setPayDate(start, ob.id, DUE, 'put-off', '2027-01-05');
    expect(group(moved, DEC, id)?.cents ?? 0).toBe((group(start, DEC, id)?.cents ?? 0) - ob.amountCents);
    expect(group(moved, JAN, id)!.cents).toBe(group(start, JAN, id)!.cents + ob.amountCents);
    expect(monthSummary(moved, DEC, TODAY).outCents).toBe(monthSummary(start, DEC, TODAY).outCents - ob.amountCents);
    expect(monthSummary(moved, JAN, TODAY).outCents).toBe(monthSummary(start, JAN, TODAY).outCents + ob.amountCents);
  });

  test('a split bill counts each payment in its own month', () => {
    const start = filed(noEveryday(seed()), NAME, 'Housing / bills');
    const ob = bill(start, NAME);
    const id = cat(start, 'Housing / bills').id;
    const parts = evenParts(ob.amountCents, 2, '2026-12-20', 'month');
    const split = setPaymentPlan(start, ob.id, DUE, parts, '', TODAY);
    const dec = group(split, DEC, id)!.lines.filter((l) => l.label === ob.name);
    expect(dec.map((l) => [l.cents, l.date])).toEqual([[parts[0].amountCents, '2026-12-20']]);
    expect(group(split, JAN, id)!.lines.some((l) => l.label === ob.name && l.cents === parts[1].amountCents && l.date === '2027-01-20')).toBe(true);
  });

  test('a paid bill counts what was paid, when it was paid; a skipped one does not count', () => {
    const start = filed(noEveryday(seed()), NAME, 'Housing / bills');
    const ob = bill(start, NAME);
    const id = cat(start, 'Housing / bills').id;
    const paid = setOccurrenceStatus(start, ob.id, DUE, 'paid', { cents: 17500, date: '2026-12-09' });
    expect(group(paid, DEC, id)!.lines.find((l) => l.label === ob.name)).toMatchObject({ cents: 17500, date: '2026-12-09', kind: 'paid' });
    const skipped = setOccurrenceStatus(start, ob.id, DUE, 'skipped');
    expect(group(skipped, DEC, id)?.lines.some((l) => l.label === ob.name) ?? false).toBe(false);
  });

  test('entered spending counts under its category; transfers never count', () => {
    const start = noEveryday(seed());
    const food = cat(start, 'Food / home');
    const data: AppData = {
      ...start,
      transactions: [
        { id: 'a', date: '2026-12-03', amountCents: -4200, categoryId: food.id, note: 'market' },
        { id: 'b', date: '2026-12-04', amountCents: -30000, categoryId: TRANSFER_ID, note: '' },
        { id: 'c', date: '2026-12-05', amountCents: 9000, note: '' },
      ],
    };
    expect(spendTotal(monthSpending(data, DEC, '2026-12-10'))).toBe(spendTotal(monthSpending(start, DEC, '2026-12-10')) + 4200);
    expect(monthSummary(data, DEC, '2026-12-10').outCents).toBe(spendTotal(monthSpending(data, DEC, '2026-12-10')));
    expect(group(data, DEC, food.id, '2026-12-10')!.lines.find((l) => l.kind === 'entry')).toMatchObject({ cents: 4200, date: '2026-12-03' });
  });

  test('an average month is every bill in the forecast at its monthly cost', () => {
    const data = noEveryday(seed());
    const expected = data.obligations.filter((o) => o.status === 'active' && o.includeInForecast).reduce((s, o) => s + monthlyCents(o, TODAY), 0);
    expect(spendTotal(averageSpending(data, TODAY))).toBe(expected);
    const weekly = upsert(data, 'obligations', { ...bill(data, NAME), schedule: { type: 'weekly', date: '2026-12-04' }, amountCents: 9900 });
    expect(spendTotal(averageSpending(weekly, TODAY))).toBe(expected - monthlyCents(bill(data, NAME), TODAY) + 42900);
    // income: the pay expected over the next 52 weeks, a twelfth of it
    const year = allPay(data, '2026-11-30', '2027-11-28', true).filter((p) => p.status === 'expected');
    expect(averageIncome(data, TODAY)).toBe(averageIncomeByOwner(data, TODAY).reduce((t, o) => t + o.cents, 0));
    expect(Math.abs(averageIncome(data, TODAY) - Math.round(year.reduce((t, p) => t + p.cents, 0) / 12))).toBeLessThanOrEqual(2);
  });

  test('the average income follows the paychecks: set amounts and one-off checks count, a paused stream does not', () => {
    const data = noEveryday(seed());
    const weekly = data.streams.find((x) => x.cadence === 'weekly')!;
    const base = averageIncome(data, TODAY);
    const bigger = expectFirstOfMonth(data, weekly.id, weekly.plannedCents + 12000, 12, TODAY).data;
    expect(averageIncome(bigger, TODAY)).toBe(base + 12000);
    expect(averageIncome(setPaused(data, weekly.id, true), TODAY)).toBeLessThan(base);
    const bonus = addExtraPay(data, data.streams.find((x) => x.cadence === 'biweekly')!.id, '2026-12-11', 100000, 'Bonus') as AppData;
    // every expected check counts, a one-off included: a twelfth of it a month
    expect(averageIncome(bonus, TODAY) - base).toBeGreaterThanOrEqual(8333);
    expect(averageIncome(bonus, TODAY) - base).toBeLessThanOrEqual(8334);
    expect(averageIncomeByOwner(data, TODAY).map((o) => o.owner).sort()).toEqual([...new Set(data.streams.filter((x) => x.includeInForecast).map((x) => x.owner))].sort());
  });

  test('expected checks stored off the stream cadence count in the average; landed and skipped ones do not', () => {
    const data = noEveryday(seed());
    const two = data.streams.find((x) => x.cadence === 'biweekly')!;
    const base = averageIncome(data, TODAY);
    const stored = (datedDate: string, more: Partial<AppData['payOverrides'][number]>) =>
      ({ id: `off-${datedDate}`, streamId: two.id, datedDate, status: 'expected' as const, ...more });
    // pay on the 1st and 16th, kept as one stored check each
    const fixedDays: AppData = {
      ...data,
      payOverrides: [
        ...data.payOverrides,
        stored('2027-03-01', { actualCents: 12000 }),
        stored('2027-03-16', { actualCents: 24000 }),
      ],
    };
    const added = allPay(fixedDays, '2027-02-20', '2027-03-25', true).filter((p) => p.extra);
    expect(added.map((p) => p.cents).sort((a, b) => a - b)).toEqual([12000, 24000]);
    const withFixed = averageIncome(fixedDays, TODAY);
    expect(Math.abs(withFixed - base - 3000)).toBeLessThanOrEqual(1);
    const withOthers: AppData = {
      ...fixedDays,
      payOverrides: [
        ...fixedDays.payOverrides,
        stored('2027-04-01', { status: 'landed', actualCents: 60000, actualLandDate: '2027-04-01' }),
        stored('2027-04-16', { status: 'skipped' }),
      ],
    };
    expect(averageIncome(withOthers, TODAY)).toBe(withFixed);
  });

  test('an amount change dated later does not count in the average month until its day', () => {
    const start = noEveryday(seed());
    const old = bill(start, NAME);
    const data = upsert(start, 'obligations', {
      ...old, schedule: { type: 'weekly', date: '2026-12-04' }, amountCents: 6000, amountChanges: [{ from: '2026-12-18', amountCents: 0, amountStatus: 'confirmed' }],
    });
    // every other bill, at its own amount on that day
    const rest = (day: string) => spendTotal(averageSpending(start, day)) - monthlyCents(old, day);
    expect(spendTotal(averageSpending(data, '2026-12-17'))).toBe(rest('2026-12-17') + 26000);
    expect(spendTotal(averageSpending(data, '2026-12-18'))).toBe(rest('2026-12-18'));
    expect(spendTotal(averageSpending(data, '2027-02-01'))).toBe(rest('2027-02-01'));
    // with no date, the bill's own amount, as before
    expect(monthlyCents(bill(data, NAME))).toBe(26000);
    expect(monthlyCents(bill(data, NAME), '2026-12-18')).toBe(0);
  });

  test('a bill stops counting when it is cancelled or its amount goes to zero; pay stops at the stream end date', () => {
    const data = noEveryday(seed());
    const old = bill(data, NAME);
    const base = spendTotal(averageSpending(data, TODAY));
    // there is no end date on a bill: it ends by being cancelled, or by a dated change to nothing
    const cancelled = upsert(data, 'obligations', { ...old, status: 'cancelled' });
    expect(spendTotal(averageSpending(cancelled, TODAY))).toBe(base - monthlyCents(old, TODAY));
    const zeroed = upsert(data, 'obligations', { ...old, amountChanges: [{ from: TODAY, amountCents: 0, amountStatus: 'confirmed' }] });
    expect(spendTotal(averageSpending(zeroed, TODAY))).toBe(base - monthlyCents(old, TODAY));
    expect(averageSpending(zeroed, TODAY).flatMap((g) => g.lines).some((l) => l.label === old.name)).toBe(false);
    // a stream with an end date pays nothing after it
    const weekly = data.streams.find((x) => x.cadence === 'weekly')!;
    const ended = upsert(data, 'streams', { ...weekly, endDate: '2027-01-31' });
    const { from, to } = averageWindow(TODAY);
    const after = allPay(ended, from, to, true).filter((p) => p.streamId === weekly.id && p.status === 'expected' && p.landDate > '2027-01-31');
    expect(after).toEqual([]);
    expect(averageIncome(ended, TODAY)).toBeLessThan(averageIncome(data, TODAY));
  });

  test('the income window is tomorrow through 52 weeks out, and the average uses exactly those days', () => {
    expect(averageWindow('2026-11-29')).toEqual({ from: '2026-11-30', to: '2027-11-28' });
    const data = noEveryday(seed());
    const two = data.streams.find((x) => x.cadence === 'biweekly')!;
    const base = averageIncome(data, TODAY);
    const at = (datedDate: string): AppData => ({
      ...data, payOverrides: [...data.payOverrides, { id: `w-${datedDate}`, streamId: two.id, datedDate, status: 'expected', actualCents: 120000 }],
    });
    const { to } = averageWindow(TODAY);
    // one stored check that lands a year and more out is past the window
    const far = allPay(at('2028-03-01'), '2028-01-01', '2028-12-31', true).find((p) => p.extra)!;
    expect(far.landDate > to).toBe(true);
    expect(averageIncome(at('2028-03-01'), TODAY)).toBe(base);
    expect(averageIncome(at('2027-06-01'), TODAY)).toBeGreaterThan(base);
  });
});
