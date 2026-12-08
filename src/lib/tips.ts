// The tips log: tips per shift, added up by pay week and set against a
// per-shift budget. A log only. Nothing here is income: the forecast, the
// month totals and the average month never read it.

import { randomId } from './actions';
import { addDays } from './dates';
import { payWeekStart } from './estimate';
import { amountOn } from './schedule';
import type { AppData, ISODate, Obligation, TipEntry } from './types';

/** Shifts worked in a week, and what each is meant to cover. */
export const SHIFTS_PER_WEEK = 5;
export const SHIFT_BUDGET_LOW_CENTS = 2000;
export const SHIFT_BUDGET_HIGH_CENTS = 2500;
export const WEEK_BUDGET_LOW_CENTS = SHIFTS_PER_WEEK * SHIFT_BUDGET_LOW_CENTS;
export const WEEK_BUDGET_HIGH_CENTS = SHIFTS_PER_WEEK * SHIFT_BUDGET_HIGH_CENTS;
/** The shifts: Sunday 10 AM to 6 PM, then 2 PM to 10 PM on the other days. Weekday numbers, Sunday = 0. */
export const SHIFT_DAYS: readonly number[] = [0, 1, 2, 5, 6];
export const SHIFT_TEXT = 'Sunday 10 AM to 6 PM. Monday, Tuesday, Friday and Saturday 2 PM to 10 PM.';
/** Complete weeks looked back over. */
export const WEEKS_BACK = 4;

export type TipLevel = 'below' | 'within' | 'above';

export interface TipWeek {
  /** The Friday the pay week starts. It runs through Thursday. */
  start: ISODate;
  end: ISODate;
  cents: number;
  shifts: number;
  entries: TipEntry[];
  level: TipLevel;
  /** At or above the low end of the week's budget. */
  covered: boolean;
  /** The week today is in: not over yet. */
  current: boolean;
}

export interface TipSummary {
  /** Newest first. The current week is always there, even when empty. */
  weeks: TipWeek[];
  /** The complete weeks compared, newest first: up to four, none from before the first entry. */
  recent: TipWeek[];
  coveredWeeks: number;
  /** Average of the complete weeks compared. Null when there are none yet. */
  averageCents: number | null;
  line: string;
  /** The cigar bill, when there is one, at its amount today. */
  bill: { name: string; cents: number; schedule: Obligation['schedule']['type']; next?: { from: ISODate; cents: number } } | null;
}

export const tipLevel = (cents: number): TipLevel =>
  cents < WEEK_BUDGET_LOW_CENTS ? 'below' : cents > WEEK_BUDGET_HIGH_CENTS ? 'above' : 'within';

export const sortedTips = (data: AppData): TipEntry[] =>
  [...data.tips].sort((a, b) => b.workDate.localeCompare(a.workDate) || a.id.localeCompare(b.id));

export const addTip = (data: AppData, entry: { workDate: ISODate; cents: number; note?: string }, id: string = randomId()): AppData => ({
  ...data,
  tips: [...data.tips, { id, workDate: entry.workDate, cents: Math.max(0, Math.round(entry.cents)), note: entry.note?.trim() ?? '' }],
});

export const editTip = (data: AppData, id: string, change: Partial<Pick<TipEntry, 'workDate' | 'cents' | 'note'>>): AppData => ({
  ...data,
  tips: data.tips.map((t) => (t.id === id ? { ...t, ...change } : t)),
});

export const removeTip = (data: AppData, id: string): AppData => ({ ...data, tips: data.tips.filter((t) => t.id !== id) });

/** Tips by pay week, Friday to Thursday. */
export function tipWeeks(data: AppData, today: ISODate): TipWeek[] {
  const thisWeek = payWeekStart(today);
  const byWeek = new Map<ISODate, TipEntry[]>([[thisWeek, []]]);
  for (const t of sortedTips(data)) {
    const start = payWeekStart(t.workDate);
    byWeek.set(start, [...(byWeek.get(start) ?? []), t]);
  }
  // weeks with nothing entered between the first entry and now still count, as zero
  const first = [...byWeek.keys()].sort()[0];
  for (let w = first; w < thisWeek; w = addDays(w, 7)) if (!byWeek.has(w)) byWeek.set(w, []);
  return [...byWeek.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([start, entries]) => {
      const cents = entries.reduce((s, t) => s + t.cents, 0);
      return { start, end: addDays(start, 6), cents, shifts: entries.length, entries, level: tipLevel(cents), covered: cents >= WEEK_BUDGET_LOW_CENTS, current: start === thisWeek };
    });
}

export function tipSummary(data: AppData, today: ISODate): TipSummary {
  const weeks = tipWeeks(data, today);
  const recent = weeks.filter((w) => !w.current && w.start < payWeekStart(today)).slice(0, WEEKS_BACK);
  const coveredWeeks = recent.filter((w) => w.covered).length;
  const n = recent.length;
  const cigar = data.obligations.find((o) => o.status === 'active' && /cigar/i.test(o.name));
  const now = cigar ? amountOn(cigar, today).amountCents : 0;
  const change = cigar?.amountChanges?.filter((c) => c.from > today).sort((a, b) => a.from.localeCompare(b.from))[0];
  return {
    weeks,
    recent,
    coveredWeeks,
    averageCents: n > 0 ? Math.round(recent.reduce((s, w) => s + w.cents, 0) / n) : null,
    line: n === 0
      ? 'No full week logged yet.'
      : `Tips covered the cigar budget ${coveredWeeks} of the last ${n} ${n === 1 ? 'week' : 'weeks'}.`,
    bill: cigar
      ? { name: cigar.name, cents: now, schedule: cigar.schedule.type, ...(change ? { next: { from: change.from, cents: change.amountCents } } : {}) }
      : null,
  };
}
