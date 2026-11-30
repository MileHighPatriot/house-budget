// Weekly check-and-tips pay arrives as one combined amount (check and tips
// together). A split puts the check on the check stream and the rest on the
// tips stream. The two always add up to the week total.

import { overrideId, patchPay } from './actions';
import { payFor } from './schedule';
import type { AppData, IncomeStream, ISODate, PayOverride } from './types';

export const loungeStreams = (data: AppData): { check?: IncomeStream; tips?: IncomeStream } => ({
  check: data.streams.find((s) => s.role === 'lounge-check'),
  tips: data.streams.find((s) => s.role === 'lounge-tips'),
});

export interface LoungeWeek {
  datedDate: ISODate;
  totalCents: number;
  /** Null while the week is still one combined amount. */
  split: { checkCents: number; tipsCents: number } | null;
  open: boolean;
  note?: string;
  /** A suggested split that came with the data. Never applied until chosen. */
  suggestion?: { checkCents: number; tipsCents: number; note?: string };
  /** What is known so far, for a week with no full suggestion. */
  hint?: string;
}

const suggestionOf = (o: PayOverride): Pick<LoungeWeek, 'suggestion' | 'hint'> => ({
  ...(o.suggestCheckCents !== undefined && o.suggestTipsCents !== undefined
    ? { suggestion: { checkCents: o.suggestCheckCents, tipsCents: o.suggestTipsCents, ...(o.suggestNote ? { note: o.suggestNote } : {}) } }
    : {}),
  ...(o.splitHint ? { hint: o.splitHint } : {}),
});

const find = (data: AppData, streamId: string, dated: ISODate): PayOverride | undefined =>
  data.payOverrides.find((o) => o.streamId === streamId && o.datedDate === dated);

/** Every lounge week that is combined or has been split, oldest first. */
export function loungeWeeks(data: AppData): LoungeWeek[] {
  const { check, tips } = loungeStreams(data);
  if (!check) return [];
  return data.payOverrides
    .filter((o) => o.streamId === check.id && o.status === 'landed' && (o.combined || o.splitTotalCents !== undefined))
    .map((o): LoungeWeek => {
      const other = tips ? find(data, tips.id, o.datedDate) : undefined;
      return o.combined
        ? { datedDate: o.datedDate, totalCents: o.actualCents ?? 0, split: null, open: !!o.openWeek, note: o.note, ...suggestionOf(o) }
        : {
            datedDate: o.datedDate, totalCents: o.splitTotalCents!, open: !!o.openWeek, note: o.combinedNote, ...suggestionOf(o),
            split: { checkCents: o.actualCents ?? 0, tipsCents: other?.actualCents ?? 0 },
          };
    })
    .sort((a, b) => a.datedDate.localeCompare(b.datedDate));
}

/**
 * Splits (or re-splits) a week: checkCents to the check stream, the rest to
 * tips. Returns a message instead when the amounts cannot add up.
 */
export function splitWeek(data: AppData, datedDate: ISODate, checkCents: number): AppData | string {
  const { check, tips } = loungeStreams(data);
  if (!check || !tips) return 'Both the lounge check and the tips stream are needed to split a week.';
  const mine = find(data, check.id, datedDate);
  if (!mine || (!mine.combined && mine.splitTotalCents === undefined)) return 'That week is not a combined week.';
  const total = mine.combined ? (mine.actualCents ?? 0) : mine.splitTotalCents!;
  if (!Number.isInteger(checkCents) || checkCents < 0) return 'The check cannot be negative.';
  if (checkCents > total) return 'The check cannot be more than the week total.';
  const { combined: _c, ...rest } = mine;
  const checkNext: PayOverride = {
    ...rest, actualCents: checkCents, splitTotalCents: total,
    combinedNote: mine.combined ? mine.note : mine.combinedNote,
    note: 'Check part of a split week.',
  };
  const withCheck = { ...data, payOverrides: data.payOverrides.map((o) => (o === mine ? checkNext : o)) };
  return patchPay(withCheck, tips.id, datedDate, {
    status: 'landed', actualCents: total - checkCents, actualLandDate: mine.actualLandDate ?? datedDate,
    splitTotalCents: total, note: 'Tips part of a split week.', ...(mine.openWeek ? { openWeek: true } : {}),
  });
}

/** Puts a split week back to one combined amount on the check stream. */
export function undoSplit(data: AppData, datedDate: ISODate): AppData {
  const { check, tips } = loungeStreams(data);
  const mine = check && find(data, check.id, datedDate);
  if (!check || !mine || mine.splitTotalCents === undefined) return data;
  const { splitTotalCents, combinedNote, note: _n, ...rest } = mine;
  const back: PayOverride = { ...rest, actualCents: splitTotalCents, ...(combinedNote !== undefined ? { note: combinedNote } : {}), combined: true };
  const next = {
    ...data,
    payOverrides: data.payOverrides
      .filter((o) => !(tips && o.streamId === tips.id && o.datedDate === datedDate && o.splitTotalCents !== undefined))
      .map((o) => (o === mine ? back : o)),
  };
  return tips ? coveredByCombined(next, tips, datedDate) : next;
}

const COVERED_NOTE = 'Counted in the combined week.';

/**
 * A combined week holds the tips too, so the tips stream must not also expect
 * its own payday that week: that would count the tips twice in the forecast.
 */
function coveredByCombined(data: AppData, tips: IncomeStream, datedDate: ISODate): AppData {
  const rest = data.payOverrides.filter((o) => !(o.streamId === tips.id && o.datedDate === datedDate));
  if (payFor({ ...data, payOverrides: rest }, tips, datedDate, datedDate).length === 0) return { ...data, payOverrides: rest };
  return { ...data, payOverrides: [...rest, { id: overrideId(tips.id, datedDate), streamId: tips.id, datedDate, status: 'skipped', note: COVERED_NOTE }] };
}

export type LoungeEntry = { checkCents: number; tipsCents: number } | { totalCents: number };

/**
 * Enters a week in one go. With the check and the tips it is saved already
 * split, each on its own stream. With only a total it is saved as one
 * combined week, to split later. Entering a week again replaces what was there.
 */
export function enterLoungeWeek(data: AppData, datedDate: ISODate, entry: LoungeEntry, landDate: ISODate): AppData | string {
  const { check, tips } = loungeStreams(data);
  if (!check || !tips) return 'Both the check and the tips stream are needed.';
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  const total = 'totalCents' in entry ? entry.totalCents : entry.checkCents + entry.tipsCents;
  if ('totalCents' in entry ? !whole(entry.totalCents) : !whole(entry.checkCents) || !whole(entry.tipsCents)) return 'Amounts cannot be negative.';
  if (total === 0) return 'Enter more than zero.';
  const rest = data.payOverrides.filter((o) => !(o.datedDate === datedDate && (o.streamId === check.id || o.streamId === tips.id)));
  const row = (stream: IncomeStream, more: Partial<PayOverride>): PayOverride => ({
    id: overrideId(stream.id, datedDate), streamId: stream.id, datedDate, status: 'landed', actualLandDate: landDate, ...more,
  });
  if ('totalCents' in entry) {
    const combined = row(check, { actualCents: total, combined: true, note: 'Check and tips entered as one amount.' });
    return coveredByCombined({ ...data, payOverrides: [...rest, combined] }, tips, datedDate);
  }
  return {
    ...data,
    payOverrides: [
      ...rest,
      row(check, { actualCents: entry.checkCents, splitTotalCents: total, note: 'Check part of a split week.' }),
      row(tips, { actualCents: entry.tipsCents, splitTotalCents: total, note: 'Tips part of a split week.' }),
    ],
  };
}

export interface SplitAverages { weeks: number; checkCents: number; tipsCents: number }

/** Average check and tips over the complete weeks that have been split. */
export function splitAverages(data: AppData): SplitAverages | null {
  const done = loungeWeeks(data).filter((w) => w.split && !w.open);
  if (done.length === 0) return null;
  const sum = (pick: (w: LoungeWeek) => number) => done.reduce((s, w) => s + pick(w), 0);
  return {
    weeks: done.length,
    checkCents: Math.round(sum((w) => w.split!.checkCents) / done.length),
    tipsCents: Math.round(sum((w) => w.split!.tipsCents) / done.length),
  };
}
