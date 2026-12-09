// The tips log: tips per shift, added up by pay week and set against a
// per-shift budget. Nothing here is income: the forecast, the month totals
// and the average month never read it as money coming in. An entry can be
// sent to a spending tab; what that does to the tab is worked out in tabs.ts.

import { randomId } from './actions';
import { addDays, fmtDay } from './dates';
import { payWeekStart } from './estimate';
import { amountOn, payFor } from './schedule';
import { isTab, tabPeriod, tipLanding } from './tabs';
import type { AppData, ISODate, Obligation, TipEntry, TipRelease } from './types';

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

/** Where an entry's tips came from and where they go. Left out, the entry is a log line only. */
export interface TipPlace {
  fromPaycheck?: boolean;
  /** The paycheck: an income stream and one of its dated paydays. Kept only with fromPaycheck. */
  payStreamId?: string;
  payDate?: ISODate;
  /** The spending tab the tips go into. */
  tabId?: string;
}

/** Only what is set is kept, and a paycheck link only on tips that came on a paycheck. */
const place = (p: TipPlace): TipPlace => ({
  ...(p.fromPaycheck ? { fromPaycheck: true } : {}),
  ...(p.fromPaycheck && p.payStreamId && p.payDate ? { payStreamId: p.payStreamId, payDate: p.payDate } : {}),
  ...(p.tabId ? { tabId: p.tabId } : {}),
});

export const addTip = (
  data: AppData, entry: { workDate: ISODate; cents: number; note?: string } & TipPlace, id: string = randomId(),
): AppData => ({
  ...data,
  tips: [...data.tips, { id, workDate: entry.workDate, cents: Math.max(0, Math.round(entry.cents)), note: entry.note?.trim() ?? '', ...place(entry) }],
});

/** Changes an entry. Giving any of the "place" fields replaces all four. */
export const editTip = (data: AppData, id: string, change: Partial<Pick<TipEntry, 'workDate' | 'cents' | 'note'>> & TipPlace): AppData => ({
  ...data,
  tips: data.tips.map((t) => {
    if (t.id !== id) return t;
    const placed = 'fromPaycheck' in change || 'payStreamId' in change || 'payDate' in change || 'tabId' in change;
    if (!placed) return { ...t, ...change };
    const { fromPaycheck: _f, payStreamId: _s, payDate: _d, tabId: _t, ...kept } = t;
    const { fromPaycheck, payStreamId, payDate, tabId, ...rest } = change;
    return { ...kept, ...rest, ...place({ fromPaycheck, payStreamId, payDate, tabId }) };
  }),
});

// --- tips into a spending tab ---

/** The spending tabs tips can go into: every running tab, in the bills' order. */
export const tipTabs = (data: AppData): Obligation[] => data.obligations.filter(isTab);

/** The tab new tip entries go into: the one picked in Settings, while it is still a spending tab. */
export function tipsTarget(data: AppData): Obligation | undefined {
  const id = data.settings.tipsTabId;
  return id ? tipTabs(data).find((o) => o.id === id) : undefined;
}

/** Picks the tab for new entries, or none. Entries already logged keep where they go. */
export const setTipsTarget = (data: AppData, tabId: string | undefined): AppData => {
  const { tipsTabId: _old, ...rest } = data.settings;
  return { ...data, settings: { ...rest, ...(tabId ? { tipsTabId: tabId } : {}) } };
};

export interface PaydayChoice { streamId: string; datedDate: ISODate; landDate: ISODate; label: string; landed: boolean }
export const paydayKey = (c: { streamId: string; datedDate: ISODate }): string => `${c.streamId}|${c.datedDate}`;

/** The paydays a shift's tips could have come on: every paycheck landing from two weeks before the shift to five weeks after. A tips stream is not a paycheck. */
export function paydayChoices(data: AppData, workDate: ISODate): PaydayChoice[] {
  return data.streams
    .filter((s) => !s.archived && s.role !== 'lounge-tips')
    .flatMap((s) => payFor(data, s, addDays(workDate, -14), addDays(workDate, 35)).map((p) => ({
      streamId: s.id, datedDate: p.datedDate, landDate: p.landDate, landed: p.status === 'landed',
      label: `${p.label}, ${fmtDay(p.landDate)}${p.status === 'landed' ? ' (arrived)' : ''}`,
    })))
    .sort((a, b) => a.landDate.localeCompare(b.landDate) || a.label.localeCompare(b.label));
}

/**
 * The payday a shift's tips most likely come on: the weekly paycheck whose
 * pay period (the seven days before its dated payday) holds the shift. The
 * check of a check-and-tips pair comes first. None when no weekly paycheck fits.
 */
export function defaultPayday(data: AppData, workDate: ISODate): PaydayChoice | undefined {
  const weekly = data.streams
    .filter((s) => !s.archived && s.cadence === 'weekly' && s.role !== 'lounge-tips')
    .sort((a, b) => Number(b.role === 'lounge-check') - Number(a.role === 'lounge-check'));
  for (const s of weekly) {
    const pay = payFor(data, s, addDays(workDate, -14), addDays(workDate, 35))
      .find((p) => p.periodStart !== undefined && p.periodStart <= workDate && workDate <= p.periodEnd!);
    if (pay) return paydayChoices(data, workDate).find((c) => c.streamId === s.id && c.datedDate === pay.datedDate);
  }
  return undefined;
}

export interface TipState {
  /** The spending tab the entry goes into, when that bill is still a tab. */
  tab?: Obligation;
  /** The money has arrived. Until then the entry is expected, and in no number. */
  landed: boolean;
  date: ISODate;
}

/** Where one entry stands: which tab it goes into, and whether its money has arrived. */
export function tipState(data: AppData, tip: TipEntry): TipState {
  const tab = tip.tabId ? tipTabs(data).find((o) => o.id === tip.tabId) : undefined;
  return { ...(tab ? { tab } : {}), ...tipLanding(data, tip) };
}

/** Unspent tips in a tab right now: what "Use tips elsewhere" can release. */
export const tipsLeft = (data: AppData, tabId: string, today: ISODate): number => tabPeriod(data, tabId, today)?.tipsLeftCents ?? 0;

/**
 * "Use tips elsewhere": takes unspent tip money back out of a tab, dated
 * today. Never more than the unspent tips, so the week's own allowance is not
 * touched. Returns a message instead when there is nothing to release.
 */
export function releaseTips(
  data: AppData, tabId: string, input: { cents: number; note?: string }, today: ISODate, id: string = randomId(),
): AppData | string {
  const left = tipsLeft(data, tabId, today);
  const cents = Math.min(left, Math.round(input.cents));
  if (left <= 0) return 'There are no unspent tips in this tab.';
  if (!(cents > 0)) return 'Amount: enter more than zero.';
  const release: TipRelease = { id, tabId, date: today, cents, note: input.note?.trim() ?? '' };
  return { ...data, tipReleases: [...data.tipReleases, release] };
}

/** Undoes a release: the money goes back into the tab's tips, exactly as it was. */
export const undoRelease = (data: AppData, id: string): AppData => ({ ...data, tipReleases: data.tipReleases.filter((r) => r.id !== id) });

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
