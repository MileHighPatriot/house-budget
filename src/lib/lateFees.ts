// Late fees and grace days: for each unpaid bill, the last day before a fee
// applies, how long that leaves, and whether the planned pay day is in time.

import { addDays, diffDays } from './dates';
import { horizonEnd } from './forecast';
import { countsInForecast, occurrences } from './schedule';
import type { AppData, ISODate } from './types';

export type LateLevel = 'red' | 'amber' | 'accepted' | 'ok';

export interface LateRow {
  obligationId: string;
  name: string;
  dueDate: ISODate;
  /** Still owed on this due date. */
  owedCents: number;
  /** The day of the month after which the fee applies. */
  lateAfterDay: number;
  /** The fee, when one is set. */
  lateFeeCents?: number;
  /** The last day to pay without the fee. */
  lateDate: ISODate;
  /** Days from today to the late date: 0 on the day itself, negative once it has passed. */
  daysLeft: number;
  /** The day the next payment is planned. */
  payDate: ISODate;
  /** The day the last payment is planned: the bill is not fully paid before this. */
  paidInFullDate: ISODate;
  /**
   * red: planned after the late date, or the late date has passed. amber: seven days or fewer left.
   * accepted: the fee for this one due date is accepted and already in the amount, so it never warns.
   */
  level: LateLevel;
  feeAccepted: boolean;
  plannedLate: boolean;
}

export interface LateView {
  rows: LateRow[];
  /** Unpaid bills with no late-after day set: nothing is known about a fee. */
  none: { obligationId: string; name: string; dueDate: ISODate }[];
  redCount: number;
}

/** Days before the late date at which a row turns amber. */
export const LATE_SOON_DAYS = 7;
export const FEE_ACCEPTED_TEXT = 'Fee accepted, included in amount';

export function lateView(data: AppData, today: ISODate): LateView {
  const end = horizonEnd(data, today);
  const rows: LateRow[] = [];
  const none = new Map<string, { obligationId: string; name: string; dueDate: ISODate }>();
  for (const occ of occurrences(data, addDays(today, -800), addDays(end, 62), today)) {
    if (!countsInForecast(occ) || (occ.dueDate > end && occ.payDate > end)) continue;
    if (!occ.lateDate || !occ.obligation.lateAfterDay) {
      if (!none.has(occ.obligationId)) none.set(occ.obligationId, { obligationId: occ.obligationId, name: occ.name, dueDate: occ.dueDate });
      continue;
    }
    const paidInFullDate = occ.payments[occ.payments.length - 1]?.date ?? occ.payDate;
    const plannedLate = paidInFullDate > occ.lateDate;
    const daysLeft = diffDays(occ.lateDate, today);
    rows.push({
      obligationId: occ.obligationId,
      name: occ.name,
      dueDate: occ.dueDate,
      owedCents: occ.remainingCents,
      lateAfterDay: occ.obligation.lateAfterDay,
      ...(occ.lateFeeCents ? { lateFeeCents: occ.lateFeeCents } : {}),
      lateDate: occ.lateDate,
      daysLeft,
      payDate: occ.payDate,
      paidInFullDate,
      plannedLate,
      feeAccepted: occ.feeAccepted,
      level: occ.feeAccepted ? 'accepted' : plannedLate || daysLeft < 0 ? 'red' : daysLeft <= LATE_SOON_DAYS ? 'amber' : 'ok',
    });
  }
  const rank: Record<LateLevel, number> = { red: 0, amber: 1, accepted: 2, ok: 3 };
  rows.sort((a, b) => rank[a.level] - rank[b.level] || a.lateDate.localeCompare(b.lateDate) || a.name.localeCompare(b.name));
  return {
    rows,
    none: [...none.values()].sort((a, b) => a.name.localeCompare(b.name)),
    redCount: rows.filter((r) => r.level === 'red').length,
  };
}
