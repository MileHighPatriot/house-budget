// What goes out, by category, worked out from the bills themselves (and what
// has been entered or imported), not from a fixed snapshot. A bill counts in
// the month it is paid: moving, putting off or splitting it moves the money.

import { addDays, monthEnd, monthStart } from './dates';
import { allPay, monthlyCents, occurrences } from './schedule';
import type { AppData, Category, ISODate } from './types';

export interface SpendLine {
  label: string;
  cents: number;
  date?: ISODate;
  /** bill = still to pay; paid = a bill already paid; entry = entered or imported spending; plan = an average month's share. */
  kind: 'bill' | 'paid' | 'entry' | 'plan' | 'allowance';
  note?: string;
}

export interface SpendGroup {
  /** A top-level category id, 'none' for bills with no category, 'everyday' for the daily allowance. */
  id: string;
  name: string;
  color: string;
  cents: number;
  lines: SpendLine[];
}

export const NO_CATEGORY = 'none';
export const EVERYDAY = 'everyday';

class Groups {
  private byId = new Map<string, SpendGroup>();
  private top = new Map<string, Category>();
  constructor(data: AppData) {
    const cats = new Map(data.categories.map((c) => [c.id, c]));
    for (const c of data.categories) this.top.set(c.id, (c.parentId && cats.get(c.parentId)) || c);
  }
  add(categoryId: string | undefined, line: SpendLine): void {
    const cat = categoryId ? this.top.get(categoryId) : undefined;
    // the built-in "uncategorized" bucket and no category at all are the same thing here
    const plain = cat && cat.kind !== 'uncategorized' ? cat : undefined;
    const id = plain?.id ?? NO_CATEGORY;
    const group = this.byId.get(id) ?? { id, name: plain?.name ?? 'No category yet', color: plain?.color ?? 'neutral', cents: 0, lines: [] };
    group.cents += line.cents;
    group.lines.push(line);
    this.byId.set(id, group);
  }
  addGroup(group: SpendGroup): void { this.byId.set(group.id, group); }
  list(): SpendGroup[] {
    for (const g of this.byId.values()) g.lines.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || b.cents - a.cents);
    return [...this.byId.values()].filter((g) => g.cents > 0).sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name));
  }
}

/**
 * One calendar month, by category.
 * - A bill still to pay counts on the day it will be paid (each payment of a plan on its own day).
 * - A paid bill counts what was paid, on the day it was paid. Bank rows matched to a bill count
 *   under the bill's category on their own dates, and not again as entries.
 * - A running tab counts each charge on its own day, and what is left of an open week on the due day.
 * - Entered and imported spending counts under its own category. Transfers do not count.
 * - With everyday spending switched on, the allowance for the days after today is its own group.
 * Bills left out of the forecast, open items, and skipped or paid-elsewhere due dates do not count.
 */
export function monthSpending(data: AppData, month: string, today: ISODate): SpendGroup[] {
  const from = monthStart(month);
  const to = monthEnd(month);
  const inMonth = (d: ISODate) => d >= from && d <= to;
  const groups = new Groups(data);
  const rows = new Map(data.transactions.map((t) => [t.id, t]));
  const matchedToBill = new Set(data.matches.filter((m) => m.target.type === 'bill').map((m) => m.rowId));

  for (const occ of occurrences(data, addDays(from, -800), addDays(to, 400), today)) {
    if (!occ.included) continue;
    const cat = occ.obligation.categoryId;
    for (const id of occ.matchedRowIds) {
      const row = rows.get(id);
      if (row && inMonth(row.date)) groups.add(cat, { label: occ.name, cents: Math.abs(row.amountCents), date: row.date, kind: 'paid', note: row.source === 'import' ? 'from the bank' : 'logged on the tab' });
    }
    if (occ.status === 'paid' && occ.matchedRowIds.length === 0) {
      const day = occ.paidDate ?? occ.dueDate;
      // a tab week that ended with nothing spent has nothing to count
      if (inMonth(day) && (occ.paidCents ?? occ.amountCents) > 0) groups.add(cat, { label: occ.name, cents: occ.paidCents ?? occ.amountCents, date: day, kind: 'paid' });
    }
    if (occ.status !== 'unpaid') continue;
    for (const p of occ.payments) {
      if (!inMonth(p.date)) continue;
      groups.add(cat, {
        label: occ.name, cents: p.cents, date: p.date, kind: 'bill',
        note: p.part ? `payment ${p.part.index} of ${p.part.of}` : p.date !== occ.dueDate ? `due ${occ.dueDate.slice(5).replace('-', '/')}` : undefined,
      });
    }
  }

  const transfers = new Set(data.categories.filter((c) => c.kind === 'transfer').map((c) => c.id));
  const parentOf = new Map(data.categories.map((c) => [c.id, c.parentId]));
  for (const t of data.transactions) {
    // spending dated after today is not counted yet, the same as the monthly in-vs-out chart
    if (t.amountCents >= 0 || !inMonth(t.date) || t.date > today || matchedToBill.has(t.id)) continue;
    if (t.categoryId && (transfers.has(t.categoryId) || transfers.has(parentOf.get(t.categoryId) ?? ''))) continue;
    groups.add(t.categoryId, { label: t.description ?? (t.note || 'Entered spending'), cents: -t.amountCents, date: t.date, kind: 'entry' });
  }

  if (data.settings.includeEveryday && data.settings.everydayDailyCents > 0) {
    const first = today >= to ? null : today < from ? from : addDays(today, 1);
    if (first) {
      let days = 0;
      for (let d = first; d <= to; d = addDays(d, 1)) days += 1;
      const cents = days * data.settings.everydayDailyCents;
      groups.addGroup({
        id: EVERYDAY, name: 'Everyday spending (estimate)', color: 'neutral', cents,
        lines: [{ label: `${days} days left this month`, cents, kind: 'allowance' }],
      });
    }
  }
  return groups.list();
}

/**
 * An average month, by category: every active bill in the forecast at what it
 * costs a month, at the amount in effect today. An amount change dated later
 * does not count until its day comes.
 */
export function averageSpending(data: AppData, today: ISODate): SpendGroup[] {
  const groups = new Groups(data);
  for (const ob of data.obligations) {
    if (ob.status !== 'active' || !ob.includeInForecast) continue;
    const cents = monthlyCents(ob, today);
    if (cents > 0) groups.add(ob.categoryId, { label: ob.name, cents, kind: 'plan' });
  }
  if (data.settings.includeEveryday && data.settings.everydayDailyCents > 0) {
    const cents = Math.round((data.settings.everydayDailyCents * 365) / 12);
    groups.addGroup({ id: EVERYDAY, name: 'Everyday spending (estimate)', color: 'neutral', cents, lines: [{ label: 'An average month', cents, kind: 'allowance' }] });
  }
  return groups.list();
}

export const spendTotal = (groups: SpendGroup[]): number => groups.reduce((s, g) => s + g.cents, 0);

/** The days the income average looks at: tomorrow through 52 weeks from today. The caption on Home shows the same days. */
export const averageWindow = (today: ISODate): { from: ISODate; to: ISODate } => ({ from: addDays(today, 1), to: addDays(today, 364) });

/**
 * What an average month brings in, per person: the pay expected over the next
 * 52 weeks from the streams that are in the forecast, divided by twelve. It
 * uses each payday's own amount where one is set (a bigger first check of the
 * month, a short stretch). Every expected check counts, on the stream's usual
 * cadence or not: some pay lands on fixed days of the month, stored one check
 * at a time. Landed and skipped pay is left out.
 */
export function averageIncomeByOwner(data: AppData, today: ISODate): { owner: string; cents: number }[] {
  const totals = new Map<string, number>();
  for (const s of data.streams) if (s.includeInForecast && !s.archived) totals.set(s.owner, totals.get(s.owner) ?? 0);
  const { from, to } = averageWindow(today);
  for (const pay of allPay(data, from, to, true)) {
    if (pay.status !== 'expected') continue;
    totals.set(pay.owner, (totals.get(pay.owner) ?? 0) + pay.cents);
  }
  return [...totals].map(([owner, cents]) => ({ owner, cents: Math.round(cents / 12) }));
}

export const averageIncome = (data: AppData, today: ISODate): number =>
  averageIncomeByOwner(data, today).reduce((sum, o) => sum + o.cents, 0);

/** Active bills that have no category yet. */
export const uncategorizedBills = (data: AppData) => {
  const plain = new Set(data.categories.filter((c) => c.kind !== 'uncategorized').map((c) => c.id));
  return data.obligations.filter((o) => o.status === 'active' && !(o.categoryId && plain.has(o.categoryId)));
};
