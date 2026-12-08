// What can be spent today without sending any day of the forecast short. It
// reads the day-by-day forecast and adds nothing of its own to that math.

import { addDays, maxDate } from './dates';
import { asOfDate, forecast, horizonEnd, type ForecastDay } from './forecast';
import { allPay } from './schedule';
import type { AppData, ISODate } from './types';

export interface SafeToSpend {
  /**
   * The lowest balance of the whole forecast, less the cushion. Never below zero.
   * Money spent today is gone on every later day, so the lowest day ahead sets it.
   */
  cents: number;
  cushionCents: number;
  /** Today through the next paycheck, both included. */
  windowFrom: ISODate;
  windowTo: ISODate;
  /** The lowest day in those days. Shown beside the amount; it no longer sets it alone. */
  limitDate: ISODate;
  limitCents: number;
  /** The next paycheck. Missing when none is expected inside the forecast: the days then run to its end. */
  payday?: { date: ISODate; label: string };
  /** Set when any day of the forecast is below the cushion: the first such day. */
  short?: { date: ISODate; gapCents: number; causes: string[] };
  /** The lowest day from here to the end of the forecast: the one that sets the amount. */
  horizonLow: { date: ISODate; cents: number };
  /** The balance was read on a later day than today, so the days start there. */
  asOfAfterToday: boolean;
}

const lowest = (days: ForecastDay[]): ForecastDay => days.reduce((a, b) => (b.balanceCents < a.balanceCents ? b : a));

export function safeToSpend(data: AppData, today: ISODate): SafeToSpend {
  const asOf = asOfDate(data);
  // the forecast has no days before the balance was read; days before today are behind us
  const from = maxDate(today, asOf);
  const end = horizonEnd(data, today);
  const cushionCents = data.settings.cushionCents;
  const next = allPay(data, addDays(from, 1), end, true).filter((p) => p.status === 'expected')[0];
  const sameDay = next ? allPay(data, next.landDate, next.landDate, true).filter((p) => p.status === 'expected') : [];
  const to = next?.landDate ?? end;
  const ahead = forecast(data, today).filter((d) => d.date >= from);
  const inWindow = ahead.filter((d) => d.date <= to);
  const limit = lowest(inWindow);
  const firstShort = ahead.find((d) => d.balanceCents < cushionCents);
  const low = lowest(ahead);
  return {
    cents: Math.max(0, Math.min(limit.balanceCents, low.balanceCents) - cushionCents),
    cushionCents,
    windowFrom: from,
    windowTo: to,
    limitDate: limit.date,
    limitCents: limit.balanceCents,
    ...(next ? { payday: { date: next.landDate, label: [...new Set(sameDay.map((p) => p.label))].join(' and ') } } : {}),
    ...(firstShort
      ? { short: { date: firstShort.date, gapCents: cushionCents - firstShort.balanceCents, causes: firstShort.outs.map((o) => o.label) } }
      : {}),
    horizonLow: { date: low.date, cents: low.balanceCents },
    asOfAfterToday: asOf > today,
  };
}
