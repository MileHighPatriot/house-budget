// A short count of what a set of data holds, for the "are you sure" step
// before it is imported or uploaded.

import type { AppData } from './types';

export interface DataSummary {
  accounts: string[];
  bills: number;
  paychecks: number;
  goals: number;
  categories: number;
  entries: number;
  /** Amounts still marked "estimate" or "confirm". They stay marked. */
  flagged: number;
}

export function summarize(data: Pick<AppData, 'accounts' | 'obligations' | 'streams' | 'goals' | 'categories' | 'transactions' | 'occurrenceOverrides' | 'settings'>): DataSummary {
  const flagged =
    data.obligations.filter((o) => o.amountStatus !== 'confirmed' || o.confirmNote).length +
    data.streams.filter((s) => s.amountStatus !== 'confirmed').length +
    data.goals.filter((g) => g.amountStatus !== 'confirmed' || g.confirmNote).length +
    data.occurrenceOverrides.filter((o) => (o.amountStatus && o.amountStatus !== 'confirmed') || o.confirmNote).length +
    (data.settings.everydayStatus === 'estimate' && data.settings.everydayDailyCents > 0 ? 1 : 0);
  return {
    accounts: data.accounts.map((a) => a.nickname),
    bills: data.obligations.length,
    paychecks: data.streams.length,
    goals: data.goals.length,
    categories: data.categories.filter((c) => !c.kind).length,
    entries: data.transactions.length,
    flagged,
  };
}
