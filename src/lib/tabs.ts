// Running tabs: a weekly bill that is spent a little at a time. Each charge is
// an ordinary entry (typed in, or a bank row) linked to its week, the same way
// a part payment is. tabWeeks() is the only place the tab math lives: the Due
// line, the forecast, the month totals and the Home alert all read it.

import { addDays, diffDays, fmtDay, nowLocal } from './dates';
import { fmt } from './money';
import { amountOn, linkKey, links, type Link } from './schedule';
import type { Account, AppData, ISODate, Obligation, Transaction } from './types';
import { BANK_BATCH, PENDING_BATCH } from '../../supabase/functions/_shared/purchases';

export { BANK_BATCH, PENDING_BATCH };

export interface TabCharge {
  /** The entry's id. */
  id: string;
  date: ISODate;
  cents: number;
  note: string;
  /** It came in with a bank import, not typed in. */
  fromBank: boolean;
  /** Already part of the balance the forecast starts from. */
  inBalance: boolean;
  /** Bank rows only: the bank's description, digits masked. */
  description?: string;
  /** A card purchase the bank has not finished posting. Its amount can still change. */
  pending?: boolean;
}

export interface TabWeek {
  obligationId: string;
  /** The week runs from the bill's due day through the six days after it. */
  start: ISODate;
  end: ISODate;
  /** The week's own amount, before anything carried. */
  baseCents: number;
  /** Carried from the week before: above zero is left over, below zero is an overspend still to pay down. */
  carriedInCents: number;
  /** What there is to spend this week: the amount plus what was carried, never below zero. */
  allowanceCents: number;
  spentCents: number;
  leftCents: number;
  overCents: number;
  /** What goes on to next week. Always zero when leftover goes back. */
  carriedOutCents: number;
  /** The week's last day has passed: nothing more is expected to come out for it. */
  ended: boolean;
  charges: TabCharge[];
}

/** A running tab is a weekly bill with the switch on. */
export const isTab = (ob: Obligation): boolean => !!ob.tabFrom && ob.schedule.type === 'weekly' && ob.status === 'active';

/** The start of the bill's own week that holds a date. */
export function tabWeekStart(ob: Obligation, date: ISODate): ISODate {
  const anchor = (ob.schedule as { date: ISODate }).date;
  return addDays(anchor, Math.floor(diffDays(date, anchor) / 7) * 7);
}

/** The first week that is a tab: the one holding the switch-on date, and never before the bill starts. */
export function firstTabWeek(ob: Obligation): ISODate {
  const anchor = (ob.schedule as { date: ISODate }).date;
  const firstDue = addDays(anchor, Math.ceil(diffDays(ob.startDate, anchor) / 7) * 7);
  const from = tabWeekStart(ob, ob.tabFrom ?? ob.startDate);
  return from > firstDue ? from : firstDue;
}

/** A time the bank gave with no real clock time in it (midnight UTC) says nothing about when. */
const realTime = (instant: string | undefined): instant is string =>
  !!instant && !Number.isNaN(Date.parse(instant)) && !/T00:00(:00(\.0+)?)?(Z|[+-]00:?00)$/.test(instant);

/**
 * Whether a charge is already in the balance the forecast starts from.
 * A charge dated before the day the balance was read is; one dated after is
 * not. On the same day it goes by the time the bank gave for the purchase,
 * when there is one: bought at or before the balance was read, it is in it.
 * With no time, it counts as in the balance: the bank holds a card purchase
 * as soon as it is made, so the balance read that day usually has it.
 */
export function chargeInBalance(row: Transaction, account: Account | undefined): boolean {
  if (!account) return false;
  const asOf = account.balanceAsOf;
  const day = asOf.slice(0, 10);
  if (row.date !== day) return row.date < day;
  if (!realTime(row.boughtAt) || asOf.length < 16) return true;
  return nowLocal(new Date(row.boughtAt)) <= asOf.slice(0, 16);
}

const toCharge = (row: Transaction, account: Account | undefined): TabCharge => ({
  id: row.id, date: row.date, cents: Math.abs(row.amountCents), note: row.note,
  fromBank: row.source === 'import', inBalance: chargeInBalance(row, account),
  ...(row.batch === PENDING_BATCH ? { pending: true } : {}),
  ...(row.description ? { description: row.description } : {}),
});

/**
 * Every tab week of one bill, from its first tab week through the week
 * holding upTo, by week start. A week settled by hand (paid, skipped, paid
 * elsewhere, open) is not a tab week: it is left out and what was carried
 * passes over it.
 *
 * Leftover goes back: nothing is carried. Leftover rolls over: once a week
 * has ended, what is left is added to the next week; going over is taken off
 * the next week as soon as it happens. An overspend bigger than a week's
 * amount keeps coming off the weeks after it until it is paid down.
 */
export function tabWeeks(
  data: AppData, ob: Obligation, today: ISODate, upTo: ISODate, matched: Map<string, Link> = links(data).bills,
): Map<ISODate, TabWeek> {
  const out = new Map<ISODate, TabWeek>();
  if (!isTab(ob)) return out;
  const stored = new Map(data.occurrenceOverrides.filter((o) => o.obligationId === ob.id).map((o) => [o.dueDate, o]));
  const account = data.accounts[0];
  let carry = 0;
  for (let start = firstTabWeek(ob); start <= upTo; start = addDays(start, 7)) {
    const o = stored.get(start);
    if (o && o.status !== 'unpaid') continue;
    const end = addDays(start, 6);
    const link = matched.get(linkKey(ob.id, start));
    const baseCents = o?.amountCents ?? amountOn(ob, start).amountCents;
    const allowanceCents = Math.max(0, baseCents + carry);
    const spentCents = link?.cents ?? 0;
    const leftCents = Math.max(0, allowanceCents - spentCents);
    const overCents = Math.max(0, spentCents - allowanceCents);
    const ended = today > end;
    // what the week is up or down by, with all of an earlier overspend still in it
    const netCents = baseCents + carry - spentCents;
    const carriedOutCents = !ob.tabRollover ? 0 : ended || netCents < 0 ? netCents : 0;
    out.set(start, {
      obligationId: ob.id, start, end, baseCents, carriedInCents: carry, allowanceCents, spentCents, leftCents, overCents,
      carriedOutCents, ended,
      charges: (link?.rows ?? []).map((row) => toCharge(row, account)).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)),
    });
    carry = carriedOutCents;
  }
  return out;
}

/** One week of one tab: what there is to spend, what is spent, what is left or over, and what carries. */
export function tabWeek(data: AppData, billId: string, weekStart: ISODate, today: ISODate): TabWeek | undefined {
  const ob = data.obligations.find((o) => o.id === billId);
  return ob ? tabWeeks(data, ob, today, weekStart).get(weekStart) : undefined;
}

/** The tab week a date falls in, when that week is a tab. */
export function tabWeekOn(data: AppData, billId: string, date: ISODate, today: ISODate): TabWeek | undefined {
  const ob = data.obligations.find((o) => o.id === billId);
  return ob && isTab(ob) ? tabWeek(data, billId, tabWeekStart(ob, date), today) : undefined;
}

/** "$20.00 of $57.50 spent, $37.50 left", or "... $5.00 over". */
export function tabLine(tab: TabWeek): string {
  const spent = `${fmt(tab.spentCents)} of ${fmt(tab.allowanceCents)} spent`;
  if (tab.overCents > 0) return `${spent}, ${fmt(tab.overCents)} over`;
  return tab.ended ? `${spent}, week ended` : `${spent}, ${fmt(tab.leftCents)} left`;
}

/** "$57.50 + $12.00 carried" when something was carried in, else nothing. */
export function carriedLine(tab: TabWeek): string {
  if (tab.carriedInCents === 0) return '';
  return tab.carriedInCents > 0
    ? `${fmt(tab.baseCents)} + ${fmt(tab.carriedInCents)} carried`
    : `${fmt(tab.baseCents)} less ${fmt(-tab.carriedInCents)} over from before`;
}

export interface TabOver { obligationId: string; name: string; weekStart: ISODate; overCents: number }

/** Tabs in the forecast that are over in the week holding today. Gone once that week ends. */
export function tabsOver(data: AppData, today: ISODate): TabOver[] {
  const matched = links(data).bills;
  const out: TabOver[] = [];
  for (const ob of data.obligations) {
    if (!isTab(ob) || !ob.includeInForecast) continue;
    const start = tabWeekStart(ob, today);
    const week = tabWeeks(data, ob, today, start, matched).get(start);
    if (week && week.overCents > 0) out.push({ obligationId: ob.id, name: ob.name, weekStart: start, overCents: week.overCents });
  }
  return out.sort((a, b) => b.overCents - a.overCents || a.name.localeCompare(b.name));
}

/**
 * Charges on tabs in the forecast that have left the account since the
 * balance was read: real spending the starting balance does not hold yet.
 */
export function pendingCharges(data: AppData, today: ISODate): { obligationId: string; name: string; weekStart: ISODate; charge: TabCharge }[] {
  const matched = links(data).bills;
  return data.obligations
    .filter((ob) => isTab(ob) && ob.includeInForecast)
    .flatMap((ob) => [...tabWeeks(data, ob, today, today, matched).values()].flatMap((w) =>
      w.charges.filter((c) => !c.inBalance).map((charge) => ({ obligationId: ob.id, name: ob.name, weekStart: w.start, charge }))));
}

/**
 * The tab period a date falls in: start and end, allowance, carried in,
 * spent, left, over, carried out, and the charges (each one's id is its
 * transaction). The same thing as tabWeekOn, under the name the screens use.
 */
export const tabPeriod = (data: AppData, obligationId: string, date: ISODate, today: ISODate = date): TabWeek | undefined =>
  tabWeekOn(data, obligationId, date, today);

export interface TabNow { obligation: Obligation; week: TabWeek }

/** Every tab in the forecast with the period holding today, in the bills' order. */
export function tabsNow(data: AppData, today: ISODate): TabNow[] {
  const matched = links(data).bills;
  return data.obligations.flatMap((ob) => {
    if (!isTab(ob) || !ob.includeInForecast) return [];
    const start = tabWeekStart(ob, today);
    const week = tabWeeks(data, ob, today, start, matched).get(start);
    return week ? [{ obligation: ob, week }] : [];
  });
}

/** "8:27 AM", or "Dec 8, 8:27 AM" when it was not today. */
function fmtCheck(asOf: string, today: ISODate): string {
  const [h, m] = asOf.slice(11, 16).split(':').map(Number);
  const time = `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  return asOf.slice(0, 10) === today ? time : `${fmtDay(asOf.slice(0, 10))}, ${time}`;
}

/**
 * "Bank checked 8:27 AM, newest purchase seen Dec 8".
 * Bank checked: when the server last fetched from the bank, which it sends
 * with every answer. Before this device has heard that, the balance's "as of"
 * time, but only when the bank wrote it (a typed balance says nothing about the bank).
 * Newest purchase seen: the latest day among the entries read from the bank.
 * A half that is not known is left out; with neither, the line is empty.
 */
export function freshLine(data: AppData, today: ISODate, checkedAt?: string | null): string {
  const account = data.accounts[0];
  // the server's own "last fetched" time when this device has heard it, else the balance's "as of"
  const heard = checkedAt && !Number.isNaN(Date.parse(checkedAt)) ? nowLocal(new Date(checkedAt)) : '';
  const asOf = heard || (account && !account.updatedBy && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(account.balanceAsOf) ? account.balanceAsOf : '');
  const checked = asOf ? `Bank checked ${fmtCheck(asOf, today)}` : '';
  const newest = data.transactions.filter((t) => t.batch === BANK_BATCH || t.batch === PENDING_BATCH).map((t) => t.date).sort().at(-1);
  const seen = newest ? `newest purchase seen ${fmtDay(newest)}` : '';
  const line = [checked, seen].filter(Boolean).join(', ');
  return line ? line[0].toUpperCase() + line.slice(1) : '';
}
