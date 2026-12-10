// The Due page's Timeline: bills in Friday-to-Thursday weeks, with a split
// bill listed as its payments, each on its own day.

import { payWeekStart } from './estimate';
import { expandSplitParts, type SplitPart } from './plan';
import { showDate, type Occurrence } from './schedule';
import type { ISODate } from './types';

export interface TimelineRow {
  /** Unique on the page: the due date, plus the payment number for one payment of a split. */
  key: string;
  /** The day the row is listed on. */
  date: ISODate;
  occ: Occurrence;
  /** Set when the row is one payment of a split bill. */
  part?: SplitPart;
  /** What the row adds to its group's unpaid total. */
  unpaidCents: number;
}
export interface TimelineGroup {
  key: 'overdue' | ISODate;
  rows: TimelineRow[];
  unpaidCents: number;
}

/** Which due dates the Timeline lists: up to the end of the forecast, from this pay week on, plus anything still unpaid. */
export const timelineList = (shown: Occurrence[], end: ISODate, today: ISODate): Occurrence[] =>
  // a tab week stays listed until its last day has passed, whatever day of the week it starts on
  shown.filter((o) => showDate(o) <= end && (showDate(o) >= payWeekStart(today) || o.status === 'unpaid' || (!!o.tab && !o.tab.ended)));

/** A split bill still being paid is listed by payment. Paid, skipped or unsplit, it is one row. */
export const splitRows = (occ: Occurrence): SplitPart[] => (occ.status === 'unpaid' && !occ.tab ? expandSplitParts(occ) : []);

/**
 * The rows in their groups: Overdue first, then each week. With openOnly, the
 * settled payments of a split are left out (the Unpaid and Overdue filters).
 */
export function timelineGroups(list: Occurrence[], today: ISODate, openOnly = false): TimelineGroup[] {
  const thisWeek = payWeekStart(today);
  const groups = new Map<string, TimelineRow[]>();
  const add = (key: string, row: TimelineRow) => groups.set(key, [...(groups.get(key) ?? []), row]);
  for (const occ of list) {
    const id = occ.obligationId + occ.dueDate;
    const parts = splitRows(occ);
    if (parts.length === 0) {
      // a bill with a plan is listed under the day it will be paid
      const date = showDate(occ);
      // a running tab counts what is left to spend, not the whole week
      const unpaidCents = occ.status === 'unpaid' && occ.included ? (occ.tab ? occ.remainingCents : occ.amountCents) : 0;
      add(occ.status === 'unpaid' && !occ.tab && date < today ? 'overdue' : payWeekStart(date), { key: id, date, occ, unpaidCents });
      continue;
    }
    for (const part of parts) {
      // a settled payment from before this week has left the list, as a paid bill does
      if (part.done && (openOnly || part.date < thisWeek)) continue;
      add(!part.done && part.date < today ? 'overdue' : payWeekStart(part.date), {
        key: `${id}#${part.index}`, date: part.date, occ, part, unpaidCents: occ.included ? part.owedCents : 0,
      });
    }
  }
  return [...groups.keys()]
    .sort((a, b) => (a === 'overdue' ? -1 : b === 'overdue' ? 1 : a.localeCompare(b)))
    .map((key) => {
      const rows = [...groups.get(key)!].sort((a, b) => a.date.localeCompare(b.date));
      return { key, rows, unpaidCents: rows.reduce((s, r) => s + r.unpaidCents, 0) };
    });
}
