// Adding, pausing, archiving and removing income streams.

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
