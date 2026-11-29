// Calendar-date math on plain YYYY-MM-DD strings. Nothing here depends on the
// device time zone except today(), which always asks for America/Denver.

import type { ISODate, LocalDateTime } from './types';

export const ZONE = 'America/Denver';
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const toMs = (d: ISODate): number => {
  const [y, m, day] = d.split('-').map(Number);
  return Date.UTC(y, m - 1, day);
};
const fromMs = (ms: number): ISODate => new Date(ms).toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, '0');

export const isDate = (s: unknown): s is ISODate =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromMs(toMs(s)) === s;

export const addDays = (d: ISODate, n: number): ISODate => fromMs(toMs(d) + n * DAY_MS);
export const diffDays = (a: ISODate, b: ISODate): number => Math.round((toMs(a) - toMs(b)) / DAY_MS);
export const weekday = (d: ISODate): number => new Date(toMs(d)).getUTCDay();
export const parts = (d: ISODate) => {
  const [y, m, day] = d.split('-').map(Number);
  return { y, m, day };
};
export const makeDate = (y: number, m: number, day: number): ISODate => `${y}-${pad(m)}-${pad(day)}`;
export const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** A day of month, clamped to the last day (the 30th in Feb is the 28th or 29th). */
export const clampedDate = (y: number, m: number, day: number): ISODate =>
  makeDate(y, m, Math.min(Math.max(day, 1), daysInMonth(y, m)));
export const monthKey = (d: ISODate): string => d.slice(0, 7);
export const monthStart = (key: string): ISODate => `${key}-01`;
export const monthEnd = (key: string): ISODate => {
  const [y, m] = key.split('-').map(Number);
  return makeDate(y, m, daysInMonth(y, m));
};
export const addMonths = (key: string, n: number): string => {
  const [y, m] = key.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${pad((total % 12) + 1)}`;
};
export const maxDate = (a: ISODate, b: ISODate): ISODate => (a >= b ? a : b);
/** The Sunday on or before a date. */
export const weekStart = (d: ISODate): ISODate => addDays(d, -weekday(d));

/** "Dec 1" */
export const fmtDay = (d: ISODate): string => {
  const { m, day } = parts(d);
  return `${MONTHS[m - 1]} ${day}`;
};
/** "Tue, Dec 1" */
export const fmtWeekday = (d: ISODate): string => `${WEEKDAYS[weekday(d)]}, ${fmtDay(d)}`;
/** "Dec 1, 2026" */
export const fmtFull = (d: ISODate): string => `${fmtDay(d)}, ${parts(d).y}`;
/** "December 2026" */
export const fmtMonth = (key: string): string => {
  const [y, m] = key.split('-').map(Number);
  return `${MONTHS_LONG[m - 1]} ${y}`;
};
/** "Dec 2026" */
export const fmtMonthShort = (key: string): string => {
  const [y, m] = key.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};

const zoneParts = (now: Date) => {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const out: Record<string, string> = {};
  for (const p of f.formatToParts(now)) out[p.type] = p.value;
  return out;
};
/** Today's calendar date in Denver. */
export const today = (now: Date = new Date()): ISODate => {
  const p = zoneParts(now);
  return `${p.year}-${p.month}-${p.day}`;
};
/** Denver wall time, "YYYY-MM-DDTHH:mm". */
export const nowLocal = (now: Date = new Date()): LocalDateTime => {
  const p = zoneParts(now);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
/** MST or MDT for a calendar date. */
export const zoneLabel = (d: ISODate): string => {
  const noon = new Date(toMs(d) + 19 * 3600000);
  const part = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'short' })
    .formatToParts(noon)
    .find((p) => p.type === 'timeZoneName');
  return part?.value ?? 'MT';
};
/** "Nov 28, 2026, 10:47 PM MST" */
export const fmtAsOf = (t: LocalDateTime): string => {
  const d = t.slice(0, 10);
  const [h, min] = (t.slice(11, 16) || '00:00').split(':').map(Number);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${fmtFull(d)}, ${h12}:${pad(min)} ${h < 12 ? 'AM' : 'PM'} ${zoneLabel(d)}`;
};
