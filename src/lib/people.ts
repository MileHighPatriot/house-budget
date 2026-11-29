// Who the household's people are. Nobody is named in the code: the names
// come from the data (whose pay a stream is, who funds a goal).

import type { AppData } from './types';

/** First names found in the data, in the order they first appear. */
export function peopleOf(data: Pick<AppData, 'streams' | 'snapshot' | 'goals'>): string[] {
  const names = [
    ...data.streams.filter((s) => !s.archived).map((s) => s.owner),
    ...data.streams.map((s) => s.owner),
    ...data.snapshot.incomeByOwner.map((o) => o.owner),
    ...data.goals.map((g) => g.fundedBy).filter((n) => n !== 'both'),
  ];
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
}

/** People with a paycheck that is still active. */
export const earnersOf = (data: Pick<AppData, 'streams'>): string[] =>
  [...new Set(data.streams.filter((s) => !s.archived).map((s) => s.owner.trim()).filter(Boolean))];
