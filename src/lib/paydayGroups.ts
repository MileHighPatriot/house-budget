// The plan cut up by paycheck: each bill payment sits under the last check
// that lands on or before the day it is paid. The running balance is read
// from the forecast, never worked out again here.

import { addDays } from './dates';
import { asOfDate, forecast, horizonEnd } from './forecast';
import { expandSplitParts } from './plan';
import { allPay, countsInForecast, occurrences, type Payment } from './schedule';
import type { AppData, ISODate, Owner, PayStatus } from './types';

export interface GroupCheck {
  owner: Owner;
  label: string;
  cents: number;
  status: PayStatus;
  estimate: boolean;
}
export interface GroupBill {
  obligationId: string;
  name: string;
  dueDate: ISODate;
  /** The day this payment leaves the account. */
  date: ISODate;
  cents: number;
  /** "2 of 3" for one payment of a plan. */
  part?: string;
}
export interface PaydayGroup {
  /** 'before' for what is paid ahead of the next check, otherwise the day the checks land. */
  key: 'before' | ISODate;
  landDate?: ISODate;
  /** Checks landing that day. Empty for the 'before' group. */
  checks: GroupCheck[];
  /** The checks added up. For the 'before' group, the account balance it starts from. */
  inCents: number;
  bills: GroupBill[];
  billsCents: number;
  /** What the checks leave after these bills. For the 'before' group, what the balance leaves. */
  leftCents: number;
  /** The last day of the group: the day before the next check lands, or the end of the forecast. */
  endDate: ISODate;
  /** The forecast balance at the end of that day. */
  endBalanceCents: number;
}

/**
 * Checks are the ones the forecast adds: landing after the day the balance
 * was read, through the end of the forecast. A check that landed on or
 * before that day is already in the balance.
 */
export function paydayGroups(data: AppData, today: ISODate): PaydayGroup[] {
  const asOf = asOfDate(data);
  const end = horizonEnd(data, today);
  const days = forecast(data, today);
  const balanceOn = new Map(days.map((d) => [d.date, d.balanceCents]));

  const byLand = new Map<ISODate, GroupCheck[]>();
  for (const pay of allPay(data, addDays(asOf, 1), end, true)) {
    if (pay.status === 'skipped') continue;
    const list = byLand.get(pay.landDate) ?? [];
    list.push({ owner: pay.owner, label: pay.label, cents: pay.cents, status: pay.status, estimate: pay.status === 'expected' && pay.amountStatus === 'estimate' && !pay.ownAmount });
    byLand.set(pay.landDate, list);
  }
  const lands = [...byLand.keys()].sort();
  const groups: PaydayGroup[] = [
    { key: 'before', checks: [], inCents: data.accounts[0].balanceCents, bills: [], billsCents: 0, leftCents: 0, endDate: asOf, endBalanceCents: 0 },
    ...lands.map((landDate): PaydayGroup => {
      const checks = byLand.get(landDate)!;
      return { key: landDate, landDate, checks, inCents: checks.reduce((s, c) => s + c.cents, 0), bills: [], billsCents: 0, leftCents: 0, endDate: landDate, endBalanceCents: 0 };
    }),
  ];

  for (const occ of occurrences(data, addDays(asOf, -800), addDays(end, 62), today)) {
    if (!countsInForecast(occ)) continue;
    // a split bill goes in as its payments, cut up in one place for every list
    const parts = expandSplitParts(occ);
    const pays: Payment[] = parts.length
      ? parts.filter((p) => !p.done).map((p) => ({ date: p.date, cents: p.owedCents, part: { index: p.index, of: p.of } }))
      : occ.payments;
    for (const p of pays) {
      if (p.date > end) continue;
      // an unpaid bill from before the balance was read comes out on that first day, as in the forecast
      const day = p.date < asOf ? asOf : p.date;
      let at = 0;
      for (let i = 1; i < groups.length; i++) if (groups[i].landDate! <= day) at = i;
      groups[at].bills.push({
        obligationId: occ.obligationId, name: occ.name, dueDate: occ.dueDate, date: p.date, cents: p.cents,
        ...(p.part ? { part: `${p.part.index} of ${p.part.of}` } : {}),
      });
    }
  }

  return groups.map((g, i) => {
    const next = groups[i + 1]?.landDate;
    const endDate = next ? addDays(next, -1) : end;
    const billsCents = g.bills.reduce((s, b) => s + b.cents, 0);
    return {
      ...g,
      bills: [...g.bills].sort((a, b) => a.date.localeCompare(b.date) || b.cents - a.cents || a.name.localeCompare(b.name)),
      billsCents,
      leftCents: g.inCents - billsCents,
      endDate: endDate < asOf ? asOf : endDate,
      endBalanceCents: balanceOn.get(endDate < asOf ? asOf : endDate) ?? data.accounts[0].balanceCents,
    };
  });
}
