// Manual charges only. Bank imports must never create or move a match.

import { randomId, remove, upsert } from './actions';
import { fmtDay } from './dates';
import { confirmMatch, setNoMatch, unmatch } from './match';
import { firstTabWeek, isTab, tabWeekOn, tabWeekStart } from './tabs';
import type { AppData, ISODate, Obligation, Transaction } from './types';

export interface ChargeInput { date: ISODate; cents: number; note: string }

const tabBill = (data: AppData, billId: string): Obligation | undefined => {
  const ob = data.obligations.find((o) => o.id === billId);
  return ob && isTab(ob) ? ob : undefined;
};

/** Why a charge cannot be logged on a day, or nothing when it can. */
export function chargeProblem(data: AppData, billId: string, input: ChargeInput, today: ISODate): string | null {
  const ob = tabBill(data, billId);
  if (!ob) return 'This bill is not a spending tab.';
  if (input.cents <= 0) return 'Amount: enter more than zero.';
  if (input.date > today) return 'Day: a charge cannot be in the future.';
  if (input.date < firstTabWeek(ob)) return `Day: the tab starts ${fmtDay(firstTabWeek(ob))}. Pick that day or later.`;
  if (!tabWeekOn(data, billId, input.date, today)) return 'Day: that week was settled by hand, so it is not a tab. Set it back to unpaid first.';
  return null;
}

/** Logs a charge typed in by hand. Returns a message when it cannot be logged. */
export function addCharge(data: AppData, billId: string, input: ChargeInput, today: ISODate, makeId: () => string = randomId): AppData | string {
  const problem = chargeProblem(data, billId, input, today);
  if (problem) return problem;
  const ob = tabBill(data, billId)!;
  const row: Transaction = {
    id: makeId(), date: input.date, amountCents: -input.cents,
    ...(ob.categoryId ? { categoryId: ob.categoryId } : {}), note: input.note.trim() || ob.name,
  };
  return confirmMatch(upsert(data, 'transactions', row), row.id, { type: 'bill', obligationId: ob.id, dueDate: tabWeekStart(ob, input.date) });
}

/** The bill a charge is on, when the entry is a charge. */
export function chargeBill(data: AppData, rowId: string): Obligation | undefined {
  const m = data.matches.find((x) => x.rowId === rowId);
  return m && m.target.type === 'bill' ? tabBill(data, m.target.obligationId) : undefined;
}

/** Changes a typed charge. A new day moves it to that day's week. Bank rows are never edited. */
export function editCharge(data: AppData, rowId: string, input: ChargeInput, today: ISODate): AppData | string {
  const row = data.transactions.find((t) => t.id === rowId);
  const ob = chargeBill(data, rowId);
  if (!row || !ob) return 'This charge is no longer on a tab.';
  if (row.source === 'import') return 'A charge from the bank cannot be changed. Use Undo to take it off the tab.';
  const problem = chargeProblem(data, ob.id, input, today);
  if (problem) return problem;
  const next = upsert(data, 'transactions', { ...row, date: input.date, amountCents: -input.cents, note: input.note.trim() || ob.name });
  return confirmMatch(next, rowId, { type: 'bill', obligationId: ob.id, dueDate: tabWeekStart(ob, input.date) });
}

/**
 * Takes a charge off its tab. A typed charge is deleted. A bank row stays in
 * the list of entries, unlinked and marked so it is not logged again.
 */
export function removeCharge(data: AppData, rowId: string): AppData {
  const row = data.transactions.find((t) => t.id === rowId);
  if (!row) return data;
  return row.source === 'import' ? setNoMatch(unmatch(data, rowId), rowId, true) : remove(data, 'transactions', rowId);
}
