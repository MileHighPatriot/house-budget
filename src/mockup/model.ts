// Everything the mockup shows, worked out once. It only reads: the balance,
// the day-by-day forecast, the month totals and safe-to-spend all come from
// the app's own functions, unchanged. The one thing set here is how far ahead
// to look (to the end of the sixth month, where the app's Home looks 90 days).

import { addDays, addMonths, diffDays, maxDate, monthEnd, monthKey, today as todayNow } from '../lib/dates';
import { emptyData } from '../lib/empty';
import { asOfDate, forecast, monthSummary, type ForecastDay } from '../lib/forecast';
import { goalStatus, sortedGoals, type GoalState } from '../lib/goals';
import { fromRow, type Row } from '../lib/remote/rows';
import { safeToSpend, type SafeToSpend } from '../lib/safeToSpend';
import { allPay } from '../lib/schedule';
import { COLLECTIONS, type AppData, type Goal, type ISODate } from '../lib/types';
import { SAMPLE_TODAY, sampleData } from './sample';

/** Rows as the database returns them, one list per table. Set at build time, only for a private preview. */
declare const __MOCKUP_ROWS__: Record<string, Row[]> | undefined;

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
  source: 'sample' | 'household';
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

/** Turns database rows into the app's data, with the app's own row reader. Deleted rows are dropped. */
function fromRows(rows: Record<string, Row[]>): AppData {
  const data = emptyData('mockup', new Date().toISOString());
  const read = (table: Parameters<typeof fromRow>[0]) =>
    (rows[table] ?? []).map((row) => fromRow(table, row).record).filter((rec) => rec !== null);
  const lists = data as unknown as Record<string, unknown>;
  for (const table of COLLECTIONS) lists[table] = read(table);
  const [snapshot] = read('snapshot');
  if (snapshot) data.snapshot = { ...data.snapshot, ...snapshot };
  const [settings] = read('settings');
  if (settings) data.settings = { ...data.settings, ...settings };
  return data;
}

export function load(): { data: AppData; today: ISODate; source: Model['source'] } {
  if (typeof __MOCKUP_ROWS__ !== 'undefined' && __MOCKUP_ROWS__) {
    return { data: fromRows(__MOCKUP_ROWS__), today: todayNow(), source: 'household' };
  }
  return { data: sampleData(), today: SAMPLE_TODAY, source: 'sample' };
}

const FALLBACK_COMFORT = 100000;

export function heatOf(day: ForecastDay, model: Pick<Model, 'cushionCents' | 'comfortCents'>): Heat {
  const room = day.balanceCents - model.cushionCents;
  if (room < 0) return 0;
  return Math.min(5, 1 + Math.floor((room / model.comfortCents) * 4)) as Heat;
}

export function build(data: AppData, today: ISODate, source: Model['source']): Model {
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
    source, today, from, end,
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
