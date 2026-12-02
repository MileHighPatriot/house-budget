import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus, setPayDate, setPaymentPlan, upsert } from '../src/lib/actions';
import { addExtraPay, expectFirstOfMonth, setPaused } from '../src/lib/streams';
import { monthSummary } from '../src/lib/forecast';
import { evenParts } from '../src/lib/plan';
import { allPay, monthlyCents } from '../src/lib/schedule';
import { averageIncome, averageIncomeByOwner, averageSpending, monthSpending, NO_CATEGORY, spendTotal, uncategorizedBills } from '../src/lib/spending';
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
    const expected = data.obligations.filter((o) => o.status === 'active' && o.includeInForecast).reduce((s, o) => s + monthlyCents(o), 0);
    expect(spendTotal(averageSpending(data))).toBe(expected);
    const weekly = upsert(data, 'obligations', { ...bill(data, NAME), schedule: { type: 'weekly', date: '2026-12-04' }, amountCents: 9900 });
    expect(spendTotal(averageSpending(weekly))).toBe(expected - bill(data, NAME).amountCents + 42900);
    // income: the pay expected over the next 52 weeks, a twelfth of it
    const year = allPay(data, '2026-11-30', '2027-11-28', true).filter((p) => p.status === 'expected' && !p.extra);
    expect(averageIncome(data, TODAY)).toBe(averageIncomeByOwner(data, TODAY).reduce((t, o) => t + o.cents, 0));
    expect(Math.abs(averageIncome(data, TODAY) - Math.round(year.reduce((t, p) => t + p.cents, 0) / 12))).toBeLessThanOrEqual(2);
  });

  test('the average income follows the paychecks: set amounts count, a paused stream and a one-off bonus do not', () => {
    const data = noEveryday(seed());
    const weekly = data.streams.find((x) => x.cadence === 'weekly')!;
    const base = averageIncome(data, TODAY);
    const bigger = expectFirstOfMonth(data, weekly.id, weekly.plannedCents + 12000, 12, TODAY).data;
    expect(averageIncome(bigger, TODAY)).toBe(base + 12000);
    expect(averageIncome(setPaused(data, weekly.id, true), TODAY)).toBeLessThan(base);
    const bonus = addExtraPay(data, data.streams.find((x) => x.cadence === 'biweekly')!.id, '2026-12-11', 100000, 'Bonus') as AppData;
    expect(averageIncome(bonus, TODAY)).toBe(base);
    expect(averageIncomeByOwner(data, TODAY).map((o) => o.owner).sort()).toEqual([...new Set(data.streams.filter((x) => x.includeInForecast).map((x) => x.owner))].sort());
  });
});
