import { describe, expect, test } from 'vitest';
import { setOccurrenceStatus } from '../src/lib/actions';
import { typicalCategories } from '../src/lib/categories';
import { forecast, monthSummary } from '../src/lib/forecast';
import { lastMonth, monthBeforeStart, monthReview } from '../src/lib/monthReview';
import { occurrences } from '../src/lib/schedule';
import { NO_CATEGORY } from '../src/lib/spending';
import type { AppData, Transaction } from '../src/lib/types';
import { seed } from './helpers';

const TODAY = '2027-01-05';
const MONTH = '2026-12';
/** December with every bill paid on its day, plus some entered spending. */
const december = (): AppData => {
  let data = seed();
  for (const o of occurrences(data, '2026-12-01', '2026-12-31')) {
    if (o.included && o.status === 'unpaid') data = setOccurrenceStatus(data, o.obligationId, o.dueDate, 'paid', { cents: o.amountCents, date: o.dueDate });
  }
  return data;
};
const spend = (data: AppData, id: string, cents: number, categoryId?: string, date = '2026-12-10'): AppData => ({
  ...data,
  transactions: [...data.transactions, { id, date, amountCents: -cents, note: 'Made up', ...(categoryId ? { categoryId } : {}) } as Transaction],
});

describe('last month, planned against actual', () => {
  test('last month is the calendar month before today, and January rolls back to December', () => {
    expect(lastMonth('2027-01-05')).toBe('2026-12');
    expect(lastMonth('2027-01-31')).toBe('2026-12');
    expect(lastMonth('2026-12-08')).toBe('2026-11');
    expect(lastMonth('2027-03-01')).toBe('2027-02');
  });

  test('the actuals add up to the month total used everywhere else', () => {
    for (const data of [december(), spend(december(), 't1', 4321), seed()]) {
      for (const [month, today] of [[MONTH, TODAY], ['2026-11', '2026-12-08'], ['2026-12', '2026-12-08']]) {
        const r = monthReview(data, month, today);
        expect(r.actualCents).toBe(monthSummary(data, month, today).outCents);
        expect(r.rows.reduce((s, x) => s + x.actualCents, 0)).toBe(r.actualCents);
      }
    }
  });

  test('over, under and no-plan categories', () => {
    const base = december();
    const cats = typicalCategories(base).filter((c) => c.plannedCents > 0);
    const before = monthReview(base, MONTH, TODAY);
    const [a, b] = cats;
    const actualOf = (id: string) => before.rows.find((r) => r.id === id)?.actualCents ?? 0;
    // push one category over its plan and leave another under
    const data: AppData = {
      ...spend(base, 't-over', a.plannedCents + 100, a.id),
      categories: base.categories.map((c) => (c.id === b.id ? { ...c, plannedCents: actualOf(b.id) + 5000 } : c)),
    };
    const r = monthReview(data, MONTH, TODAY);
    const over = r.rows.find((x) => x.id === a.id)!;
    expect(over.over).toBe(true);
    expect(over.diffCents).toBe(over.actualCents - a.plannedCents);
    expect(over.diffCents).toBeGreaterThan(0);
    const under = r.rows.find((x) => x.id === b.id)!;
    expect(under).toMatchObject({ over: false, diffCents: -5000 });
    // a category with no planned amount shows actual only
    const bare: AppData = { ...data, categories: data.categories.map((c) => (c.id === a.id ? { ...c, plannedCents: 0 } : c)) };
    expect(monthReview(bare, MONTH, TODAY).rows.find((x) => x.id === a.id)).toMatchObject({ plannedCents: null, diffCents: null, over: false });
    expect(monthReview(bare, MONTH, TODAY).plannedCents).toBe(r.plannedCents - a.plannedCents);
  });

  test('spending with no category is its own row and total', () => {
    const base = monthReview(december(), MONTH, TODAY);
    const r = monthReview(spend(december(), 't-none', 2500), MONTH, TODAY);
    expect(r.uncategorizedCents).toBe(base.uncategorizedCents + 2500);
    expect(r.rows.find((x) => x.id === NO_CATEGORY)).toMatchObject({ plannedCents: null, actualCents: r.uncategorizedCents });
    expect(r.actualCents).toBe(base.actualCents + 2500);
  });

  test('a month the budget only partly covers is flagged', () => {
    const data = seed();
    const start = [...data.streams.map((s) => s.startDate)].sort()[0];
    const nov = monthReview(data, start.slice(0, 7), '2026-12-08');
    expect(nov.startedOn).toBe(start > `${start.slice(0, 7)}-01` ? start : null);
    expect(monthReview(data, MONTH, TODAY).startedOn).toBeNull();
    expect(monthBeforeStart(monthReview(data, '2026-01', TODAY))).toBe(true);
    expect(monthBeforeStart(monthReview(data, MONTH, TODAY))).toBe(false);
  });

  test('reading it changes nothing in the forecast', () => {
    const data = december();
    const before = JSON.stringify(forecast(data, TODAY));
    monthReview(data, MONTH, TODAY);
    expect(JSON.stringify(forecast(data, TODAY))).toBe(before);
  });
});
