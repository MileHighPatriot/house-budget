// Logging charges against a running tab, by hand or from bank rows. A charge
// is an entry (a transaction) linked to its week by a match, so it counts
// once, as spending, and the week's allowance shrinks by the same amount.

import { randomId, remove, upsert } from './actions';
import { transferIds } from './categories';
import { diffDays, fmtDay } from './dates';
import { confirmMatch, setNoMatch, unmatch } from './match';
import { firstTabWeek, isTab, tabWeekOn, tabWeekStart, tabWeeks } from './tabs';
import type { AppData, ISODate, Obligation, Transaction } from './types';

export interface ChargeInput { date: ISODate; cents: number; note: string }

/** A typed charge and a bank row this many days apart, for the same amount, are the same purchase. */
export const SAME_CHARGE_DAYS = 3;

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

export interface AutoLogged {
  rowId: string;
  obligationId: string;
  name: string;
  weekStart: ISODate;
  cents: number;
  /** It took the place of a charge typed in earlier for the same purchase. */
  joined: boolean;
}

const keywordHit = (ob: Obligation, text: string): number =>
  Math.max(0, ...(ob.matchWords ?? []).map((w) => w.trim().toLowerCase()).filter((w) => w !== '' && text.includes(w)).map((w) => w.length));

/** Tabs that count card purchases: the switch is on and there is at least one match word. */
export const wordTabs = (data: AppData): Obligation[] =>
  data.obligations.filter((o) => isTab(o) && (o.matchWords ?? []).some((w) => w.trim() !== ''));

/** The tab a bank description belongs to: the one with the longest match word in it. */
export function tabForText(tabs: Obligation[], description: string): Obligation | undefined {
  const text = description.toLowerCase();
  return tabs.map((o) => ({ o, hit: keywordHit(o, text) })).filter((x) => x.hit > 0).sort((a, b) => b.hit - a.hit)[0]?.o;
}

/**
 * Bank rows that are purchases at a tab's merchant become charges on that tab.
 * A row counts when it is money out, not a transfer, not matched to anything,
 * not set aside, and its description holds one of the tab's keywords. It goes
 * on the week its date falls in. When a typed charge for the same amount within
 * three days is already there, the row takes its place, so the purchase is
 * not counted twice. Rows dated outside any tab week are left alone.
 */
export function autoLog(data: AppData, today: ISODate): { data: AppData; logged: AutoLogged[] } {
  const tabs = wordTabs(data);
  const logged: AutoLogged[] = [];
  if (tabs.length === 0) return { data, logged };
  const transfers = transferIds(data);
  const taken = new Set(data.matches.map((m) => m.rowId));
  const rows = data.transactions
    .filter((t) => t.source === 'import' && t.amountCents < 0 && !t.noMatch && !taken.has(t.id) && t.date <= today && !(t.categoryId && transfers.has(t.categoryId)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  let next = data;
  for (const row of rows) {
    const ob = tabForText(tabs, row.description ?? '');
    if (!ob) continue;
    const cents = Math.abs(row.amountCents);
    const twin = [...tabWeeks(next, ob, today, today).values()]
      .flatMap((w) => w.charges.map((c) => ({ c, weekStart: w.start })))
      .filter(({ c }) => !c.fromBank && c.cents === cents && Math.abs(diffDays(c.date, row.date)) <= SAME_CHARGE_DAYS)
      .sort((a, b) => Math.abs(diffDays(a.c.date, row.date)) - Math.abs(diffDays(b.c.date, row.date)))[0];
    const weekStart = twin?.weekStart ?? tabWeekOn(next, ob.id, row.date, today)?.start;
    if (!weekStart) continue;
    if (twin) {
      // the typed charge and this row are one purchase: the row stays, with the note that was typed
      const typed = next.transactions.find((t) => t.id === twin.c.id);
      next = remove(next, 'transactions', twin.c.id);
      if (typed && typed.note && typed.note !== ob.name && !row.note) next = upsert(next, 'transactions', { ...row, note: typed.note });
    }
    next = confirmMatch(next, row.id, { type: 'bill', obligationId: ob.id, dueDate: weekStart });
    logged.push({ rowId: row.id, obligationId: ob.id, name: ob.name, weekStart, cents, joined: !!twin });
  }
  return { data: next, logged };
}

/** "3 purchases logged on Cigars and Tesla charging." Empty when nothing was logged. */
export function autoLogText(logged: AutoLogged[]): string {
  if (logged.length === 0) return '';
  const names = [...new Set(logged.map((l) => l.name))];
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${logged.length} ${logged.length === 1 ? 'purchase' : 'purchases'} logged on ${list}.`;
}
