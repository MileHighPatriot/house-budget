// Adding, pausing, archiving and removing income streams.

import { patchPay } from './actions';
import { addDays } from './dates';
import { payFor } from './schedule';
import type { AppData, IncomeStream, ISODate } from './types';

/** A stream has history once any of its paydays was marked landed. */
export const streamHasHistory = (data: AppData, id: string): boolean =>
  data.payOverrides.some((o) => o.streamId === id && o.status === 'landed');

export const activeStreams = (data: AppData): IncomeStream[] => data.streams.filter((s) => !s.archived);

const patch = (data: AppData, id: string, change: (s: IncomeStream) => IncomeStream): AppData => ({
  ...data,
  streams: data.streams.map((s) => (s.id === id ? change(s) : s)),
});

/** Archive: no more paydays after today; history and charts keep what landed. */
export const archiveStream = (data: AppData, id: string, todayDate: ISODate): AppData =>
  patch(data, id, (s) => ({ ...s, archived: true, endDate: todayDate }));

export const unarchiveStream = (data: AppData, id: string): AppData =>
  patch(data, id, ({ archived: _a, endDate: _e, ...rest }) => rest);

/** Pause or resume: paused streams stay listed but are left out of the forecast. */
export const setPaused = (data: AppData, id: string, paused: boolean): AppData =>
  patch(data, id, (s) => ({ ...s, includeInForecast: !paused }));

/** Delete is only allowed with no landed history. Returns a message when refused. */
export function removeStream(data: AppData, id: string): AppData | string {
  if (streamHasHistory(data, id)) return 'This stream has landed pay. Archive it instead, so the history stays.';
  return {
    ...data,
    streams: data.streams.filter((s) => s.id !== id),
    payOverrides: data.payOverrides.filter((o) => o.streamId !== id),
  };
}

/**
 * Expect one payday at its own amount, or (null) go back to the stream's
 * planning amount. Only for a payday that has not landed.
 */
export function expectPay(data: AppData, streamId: string, datedDate: ISODate, cents: number | null): AppData {
  const existing = data.payOverrides.find((o) => o.streamId === streamId && o.datedDate === datedDate);
  if (existing && existing.status !== 'expected') return data;
  if (cents === null) {
    if (!existing) return data;
    return existing.note ? patchPay(data, streamId, datedDate, { actualCents: undefined }) : patchPay(data, streamId, datedDate, null);
  }
  return patchPay(data, streamId, datedDate, { status: 'expected', actualCents: cents });
}

/** Expect the next `count` paydays that have not landed at this amount. Returns the data and the paydays it set. */
export function expectNext(
  data: AppData, streamId: string, cents: number, count: number, todayDate: ISODate,
): { data: AppData; dates: ISODate[] } {
  const stream = data.streams.find((s) => s.id === streamId);
  if (!stream) return { data, dates: [] };
  const dates = payFor(data, stream, todayDate, addDays(todayDate, 400))
    .filter((p) => p.status === 'expected')
    .slice(0, Math.max(0, Math.floor(count)))
    .map((p) => p.datedDate);
  return { data: dates.reduce((d, dated) => expectPay(d, streamId, dated, cents), data), dates };
}

/**
 * An extra check that has not landed yet (a bonus), expected on landDate. It
 * belongs to the stream but sits outside its regular paydays. Returns a
 * message when the stream already has a payday landing that day.
 */
export function addExtraPay(data: AppData, streamId: string, landDate: ISODate, cents: number, note: string): AppData | string {
  const stream = data.streams.find((s) => s.id === streamId);
  if (!stream) return 'Pick whose check it is.';
  const dated = addDays(landDate, stream.landOffsetDays);
  if (payFor(data, stream, addDays(landDate, -30), addDays(landDate, 30)).some((p) => p.datedDate === dated)) {
    return `${stream.label} already has a payday landing that day. Change that one instead.`;
  }
  return patchPay(data, streamId, dated, { status: 'expected', actualCents: cents, note: note.trim() || 'Extra check' });
}

/**
 * Expect the first payday of each month at its own amount, for the next
 * `months` calendar months after this one (a first check that carries the
 * month's card tips). Only paydays still expected are touched. Returns the
 * data and the paydays it set.
 */
export function expectFirstOfMonth(
  data: AppData, streamId: string, cents: number, months: number, todayDate: ISODate,
): { data: AppData; dates: ISODate[] } {
  const stream = data.streams.find((s) => s.id === streamId);
  if (!stream) return { data, dates: [] };
  const thisMonth = todayDate.slice(0, 7);
  const firsts = new Map<string, ISODate>();
  // paydays come back in land-date order, so the first seen in a month is that month's first
  for (const p of payFor(data, stream, todayDate, addDays(todayDate, 31 * (Math.floor(months) + 1)))) {
    const month = p.landDate.slice(0, 7);
    if (month <= thisMonth || firsts.has(month) || firsts.size >= Math.floor(months)) continue;
    firsts.set(month, p.status === 'expected' && !p.extra ? p.datedDate : '');
  }
  const dates = [...firsts.values()].filter(Boolean);
  return { data: dates.reduce((d, dated) => expectPay(d, streamId, dated, cents), data), dates };
}
