// Last month, planned against actual, by top-level category. It adds nothing
// of its own: planned comes from the categories and actual from monthSpending,
// whose total is the month's "out" everywhere else in the app.

import { typicalCategories } from './categories';
import { addMonths, monthEnd, monthKey, monthStart } from './dates';
import { budgetStart } from './goals';
import { monthSpending, NO_CATEGORY, spendTotal } from './spending';
import type { AppData, ISODate } from './types';

export interface ReviewRow {
  id: string;
  name: string;
  color: string;
  /** The category's monthly figure. Null when it has none: then only actual is shown. */
  plannedCents: number | null;
  actualCents: number;
  /** Actual less planned: above zero is over. Null with no plan. */
  diffCents: number | null;
  over: boolean;
}

export interface MonthReview {
  month: string;
  rows: ReviewRow[];
  plannedCents: number;
  /** Every row, with or without a plan. Equals the month's "out". */
  actualCents: number;
  /** Actual in the categories that have a plan, to set against planned. */
  actualPlannedCents: number;
  /** Spending with no category. */
  uncategorizedCents: number;
  /** Set when the budget began part way through the month, or after it. */
  startedOn: ISODate | null;
}

/** The calendar month before today's. */
export const lastMonth = (today: ISODate): string => addMonths(monthKey(today), -1);

export function monthReview(data: AppData, month: string, today: ISODate): MonthReview {
  const groups = monthSpending(data, month, today);
  const actual = new Map(groups.map((g) => [g.id, g]));
  const rows: ReviewRow[] = [];
  const row = (id: string, name: string, color: string, planned: number | null, cents: number) =>
    rows.push({ id, name, color, plannedCents: planned, actualCents: cents, diffCents: planned === null ? null : cents - planned, over: planned !== null && cents > planned });
  const planned = typicalCategories(data);
  const seen = new Set<string>();
  for (const c of planned) {
    const cents = actual.get(c.id)?.cents ?? 0;
    seen.add(c.id);
    if (c.archived && cents === 0) continue;
    if (c.plannedCents <= 0 && cents === 0) continue;
    row(c.id, c.name, c.color, c.plannedCents > 0 ? c.plannedCents : null, cents);
  }
  // anything monthSpending reports that is not a planned category: no category, everyday, a built-in bucket
  for (const g of groups) if (!seen.has(g.id) && g.id !== NO_CATEGORY) row(g.id, g.name, g.color, null, g.cents);
  const none = actual.get(NO_CATEGORY)?.cents ?? 0;
  if (none > 0) row(NO_CATEGORY, 'No category yet', 'neutral', null, none);
  const start = budgetStart(data);
  return {
    month,
    rows,
    plannedCents: rows.reduce((s, r) => s + (r.plannedCents ?? 0), 0),
    actualCents: spendTotal(groups),
    actualPlannedCents: rows.reduce((s, r) => s + (r.plannedCents === null ? 0 : r.actualCents), 0),
    uncategorizedCents: none,
    startedOn: start && start > monthStart(month) ? start : null,
  };
}

/** True when the budget began after the month was over: nothing in it means anything. */
export const monthBeforeStart = (review: MonthReview): boolean => !!review.startedOn && review.startedOn > monthEnd(review.month);
