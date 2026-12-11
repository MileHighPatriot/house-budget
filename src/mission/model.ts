// Everything the six-months-ahead section shows, worked out once. It only reads: the balance,
// the day-by-day forecast, the month totals and safe-to-spend all come from
// the app's own functions, unchanged. The one thing set here is how far ahead
// to look (to the end of the sixth month, where the app's Home looks 90 days).

import { addDays, addMonths, diffDays, maxDate, monthEnd, monthKey } from '../lib/dates';
import { asOfDate, forecast, monthSummary, type ForecastDay } from '../lib/forecast';
import { goalStatus, sortedGoals, type GoalState } from '../lib/goals';
import { safeToSpend, type SafeToSpend } from '../lib/safeToSpend';
import { allPay } from '../lib/schedule';
import type { AppData, Goal, ISODate } from '../lib/types';

export type Light = 'green' | 'amber' | 'red';
/** 0 = below the cushion; 5 = a full comfort margin above it. */
export type Heat = 0 | 1 | 2 | 3 | 4 | 5;

export interface MonthCell {
  key: string;
  inCents: number;
  outCents: number;
  netCents: number;
  light: Light;
  /** The lowest forecast day in the month (from today on). */
  low?: { date: ISODate; cents: number };
}

export interface Move {
  date: ISODate;
  dir: 'in' | 'out';
  label: string;
  cents: number;
  /** Days from today. */
  away: number;
  /** A bill from before the balance was read that is still owed. */
  carried: boolean;
}

export interface Model {
  today: ISODate;
  /** The first forecast day: today, or the balance's own date if that is later. */
  from: ISODate;
  end: ISODate;
  account: { nickname: string; balanceCents: number; balanceAsOf: string };
  cushionCents: number;
  /** Headroom above the cushion that counts as fully comfortable (the heatmap's greenest square). */
  comfortCents: number;
  everyday: { on: boolean; dailyCents: number };
  days: ForecastDay[];
  byDate: Map<ISODate, ForecastDay>;
  low: ForecastDay;
  nextPay?: { date: ISODate; label: string; cents: number; away: number };
  /** The app's own figure, on its own 90-day look-ahead. */
  safe: SafeToSpend;
  months: MonthCell[];
  moves: Move[];
  goals: { goal: Goal; state: GoalState }[];
}

const FALLBACK_COMFORT = 100000;

export function heatOf(day: ForecastDay, model: Pick<Model, 'cushionCents' | 'comfortCents'>): Heat {
  const room = day.balanceCents - model.cushionCents;
  if (room < 0) return 0;
  return Math.min(5, 1 + Math.floor((room / model.comfortCents) * 4)) as Heat;
}

export function build(data: AppData, today: ISODate): Model {
  const from = maxDate(today, asOfDate(data));
  const keys = Array.from({ length: 6 }, (_, i) => addMonths(monthKey(today), i));
  const end = monthEnd(keys[5]);
  // the same forecast, asked to run to the end of the sixth month
  const wide: AppData = { ...data, settings: { ...data.settings, horizonDays: diffDays(end, from) } };
  const days = forecast(wide, today).filter((d) => d.date >= from);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const lowest = (list: ForecastDay[]) => list.reduce((a, b) => (b.balanceCents < a.balanceCents ? b : a));
  const cushionCents = data.settings.cushionCents;
  const comfortCents = cushionCents > 0 ? cushionCents : FALLBACK_COMFORT;

  const expected = allPay(data, addDays(from, 1), end, true).filter((p) => p.status === 'expected');
  const sameDay = expected.filter((p) => p.landDate === expected[0]?.landDate);

  const months = keys.map((key): MonthCell => {
    const sum = monthSummary(data, key, today);
    const inMonth = days.filter((d) => monthKey(d.date) === key);
    const low = inMonth.length ? lowest(inMonth) : undefined;
    const room = low ? low.balanceCents - cushionCents : Infinity;
    return {
      key, inCents: sum.inCents, outCents: sum.outCents, netCents: sum.inCents - sum.outCents,
      light: room < 0 ? 'red' : room < comfortCents / 2 ? 'amber' : 'green',
      low: low && { date: low.date, cents: low.balanceCents },
    };
  });

  const moves: Move[] = days.flatMap((d) => [
    ...d.outs.map((o): Move => ({ date: d.date, dir: 'out', label: o.label, cents: o.cents, away: diffDays(d.date, today), carried: o.carried })),
    ...d.ins.map((i): Move => ({ date: d.date, dir: 'in', label: i.label, cents: i.cents, away: diffDays(d.date, today), carried: false })),
  ]);

  const account = data.accounts[0];
  return {
    today, from, end,
    account: { nickname: account.nickname, balanceCents: account.balanceCents, balanceAsOf: account.balanceAsOf },
    cushionCents, comfortCents,
    everyday: { on: data.settings.includeEveryday, dailyCents: data.settings.everydayDailyCents },
    days, byDate,
    low: lowest(days),
    nextPay: expected[0] && {
      date: expected[0].landDate,
      label: [...new Set(sameDay.map((p) => p.label))].join(' + '),
      cents: sameDay.reduce((s, p) => s + p.cents, 0),
      away: diffDays(expected[0].landDate, today),
    },
    safe: safeToSpend(data, today),
    months, moves,
    goals: sortedGoals(data).map((goal) => ({ goal, state: goalStatus(goal, data, today).state })),
  };
}

/** A what-if: money that is not in the household's data, shown only while its switch is on. */
export interface WhatIf { date: ISODate; cents: number; label: string }

/** The expected tax refund what-if: $5,000 on the next March 15, if the board reaches that far. */
export function refundWhatIf(model: Pick<Model, 'from' | 'end'>): WhatIf | undefined {
  const year = Number(model.from.slice(0, 4));
  const date = [`${year}-03-15`, `${year + 1}-03-15`].find((d) => d >= model.from);
  return date && date <= model.end ? { date, cents: 500000, label: 'Expected tax refund (what-if)' } : undefined;
}

/**
 * The same board with the what-if money added on its day. It works on the
 * finished model only: the forecast itself and the stored data are not touched,
 * and the safe-to-spend figure and next paycheck stay as the app computes them.
 */
export function withWhatIf(model: Model, extra: WhatIf): Model {
  const days = model.days.map((d): ForecastDay => {
    if (d.date < extra.date) return d;
    const balanceCents = d.balanceCents + extra.cents;
    const shortfall = balanceCents < model.cushionCents;
    return {
      ...d, balanceCents, shortfall, gapCents: shortfall ? model.cushionCents - balanceCents : 0,
      ins: d.date === extra.date ? [...d.ins, { label: extra.label, cents: extra.cents, planned: true }] : d.ins,
    };
  });
  const lowest = (list: ForecastDay[]) => list.reduce((a, b) => (b.balanceCents < a.balanceCents ? b : a));
  const months = model.months.map((m): MonthCell => {
    const inMonth = days.filter((d) => monthKey(d.date) === m.key);
    const low = inMonth.length ? lowest(inMonth) : undefined;
    const room = low ? low.balanceCents - model.cushionCents : Infinity;
    const add = monthKey(extra.date) === m.key ? extra.cents : 0;
    return {
      ...m, inCents: m.inCents + add, netCents: m.netCents + add,
      light: room < 0 ? 'red' : room < model.comfortCents / 2 ? 'amber' : 'green',
      low: low && { date: low.date, cents: low.balanceCents },
    };
  });
  const move: Move = { date: extra.date, dir: 'in', label: extra.label, cents: extra.cents, away: diffDays(extra.date, model.today), carried: false };
  const at = model.moves.findIndex((m) => m.date > extra.date);
  const moves = at < 0 ? [...model.moves, move] : [...model.moves.slice(0, at), move, ...model.moves.slice(at)];
  return { ...model, days, byDate: new Map(days.map((d) => [d.date, d])), low: lowest(days), months, moves };
}
