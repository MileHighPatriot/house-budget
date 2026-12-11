// The drawing math for the skyline: the balance line turned into a mountain
// range. It takes points and a size and returns paths and labels. It reads the
// forecast as it is given and changes no figure: every label carries the true
// value, even where the drawing is capped.

import { fmtDay } from './dates';
import type { ForecastDay } from './forecast';
import { fmt } from './money';
import type { ISODate } from './types';

export interface SkyPoint {
  date: ISODate;
  cents: number;
  /** Money landed this day. */
  payday?: boolean;
  /** A bill went out this day. */
  bill?: boolean;
}

export interface SkySize {
  width: number;
  height: number;
  padTop?: number;
  padBottom?: number;
  padLeft?: number;
  padRight?: number;
}

export interface SkyMark { index: number; x: number; y: number; cents: number; date: ISODate }

export interface Skyline {
  /** Fewer than two points: a flat ridge is drawn and nothing is labelled. */
  empty: boolean;
  /** Where each point sits. The same index as the points given. */
  xs: number[];
  ys: number[];
  /** Zero dollars. Always inside the drawing. */
  groundY: number;
  /** The ridge line: the balance where it is above the ground, the ground where it is not. */
  ridge: string;
  /** The filled mountain under the ridge line. */
  mountain: string;
  /** One closed shape for each stretch below zero, hanging under the ground line. */
  cuts: { path: string; from: number; to: number }[];
  /** The deepest a cut is drawn, in pixels. Never more than CUT_CAP of the plot height. */
  cutDepth: number;
  /** The highest day. Two equal days: the earlier one. */
  peak: SkyMark | null;
  /** The lowest day, only when it is below zero. Two equal days: the earlier one. */
  low: SkyMark | null;
  /** How many days are below zero. */
  belowDays: number;
  paydays: SkyMark[];
  bills: SkyMark[];
  /** The first day of each month in view, for ticks along the ground. */
  months: { x: number; date: ISODate }[];
}

/** The most of the plot height a stretch below zero may take. */
export const CUT_CAP = 0.2;

const r = (n: number): number => Math.round(n * 100) / 100;

export const fromForecast = (days: ForecastDay[]): SkyPoint[] =>
  days.map((d) => ({ date: d.date, cents: d.balanceCents, payday: d.ins.length > 0, bill: d.outs.length > 0 }));

export function skyline(points: SkyPoint[], size: SkySize): Skyline {
  const { width, height, padTop = 0, padBottom = 0, padLeft = 0, padRight = 0 } = size;
  const left = padLeft;
  const right = Math.max(left, width - padRight);
  const top = padTop;
  const bottom = Math.max(top, height - padBottom);
  const plot = bottom - top;

  if (points.length < 2) {
    const y = r(top + plot * 0.55);
    return {
      empty: true, xs: [], ys: [], groundY: r(bottom),
      ridge: `M${r(left)} ${y}L${r(right)} ${y}`,
      mountain: `M${r(left)} ${r(bottom)}L${r(left)} ${y}L${r(right)} ${y}L${r(right)} ${r(bottom)}Z`,
      cuts: [], cutDepth: 0, peak: null, low: null, belowDays: 0, paydays: [], bills: [], months: [],
    };
  }

  const max = Math.max(...points.map((p) => p.cents));
  const min = Math.min(...points.map((p) => p.cents));
  const up = Math.max(max, 0);
  const down = Math.max(-min, 0);
  // one scale for both sides when the dip fits under the cap; otherwise the
  // dip is pressed into the cap and the mountain keeps the rest of the height
  let cutDepth = down === 0 ? 0 : up === 0 ? plot * CUT_CAP : Math.min(plot * CUT_CAP, (plot * down) / (up + down));
  cutDepth = r(cutDepth);
  const groundY = bottom - cutDepth;
  const upScale = up > 0 ? (groundY - top) / up : 0;
  const downScale = down > 0 ? cutDepth / down : 0;
  const yOf = (cents: number): number => (cents >= 0 ? groundY - cents * upScale : groundY - cents * downScale);
  const step = (right - left) / (points.length - 1);
  const xs = points.map((_, i) => r(left + i * step));
  const ys = points.map((p) => r(yOf(p.cents)));

  // walk the line once, cutting it where it crosses zero
  const above: string[] = [];
  const cuts: Skyline['cuts'] = [];
  let cut: { d: string[]; from: number } | null = null;
  const g = r(groundY);
  for (let i = 0; i < points.length; i++) {
    const here = points[i].cents;
    if (i > 0) {
      const before = points[i - 1].cents;
      if ((before < 0) !== (here < 0)) {
        // where the line meets the ground between the two days
        const x = r(xs[i - 1] + (xs[i] - xs[i - 1]) * (before / (before - here)));
        above.push(`L${x} ${g}`);
        if (here < 0) cut = { d: [`M${x} ${g}`], from: i };
        else if (cut) { cuts.push({ path: `${cut.d.join('')}L${x} ${g}Z`, from: cut.from, to: i - 1 }); cut = null; }
      }
    }
    if (here < 0) {
      if (!cut) cut = { d: [`M${xs[i]} ${g}`], from: i };
      cut.d.push(`L${xs[i]} ${ys[i]}`);
      above.push(`${i === 0 ? 'M' : 'L'}${xs[i]} ${g}`);
    } else {
      above.push(`${i === 0 ? 'M' : 'L'}${xs[i]} ${ys[i]}`);
    }
  }
  if (cut) cuts.push({ path: `${cut.d.join('')}L${xs[xs.length - 1]} ${g}Z`, from: cut.from, to: points.length - 1 });
  const ridge = above.join('');

  const mark = (index: number): SkyMark => ({ index, x: xs[index], y: ys[index], cents: points[index].cents, date: points[index].date });
  let hi = 0;
  let lo = 0;
  points.forEach((p, i) => {
    if (p.cents > points[hi].cents) hi = i;
    if (p.cents < points[lo].cents) lo = i;
  });
  const marks = (pick: (p: SkyPoint) => boolean | undefined): SkyMark[] =>
    points.flatMap((p, i) => (pick(p) ? [mark(i)] : []));

  return {
    empty: false, xs, ys, groundY: g, ridge,
    mountain: `${ridge}L${xs[xs.length - 1]} ${g}L${xs[0]} ${g}Z`,
    cuts, cutDepth,
    peak: mark(hi),
    low: points[lo].cents < 0 ? mark(lo) : null,
    belowDays: points.filter((p) => p.cents < 0).length,
    paydays: marks((p) => p.payday),
    bills: marks((p) => p.bill),
    months: points.flatMap((p, i) => (i > 0 && p.date.slice(8) === '01' ? [{ x: xs[i], date: p.date }] : [])),
  };
}

/** The point nearest an x position, for a tap or a pointer. */
export function nearestIndex(xs: number[], x: number): number {
  let best = 0;
  for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  return best;
}

/** One point a week, for the table a screen reader gets in place of the drawing. */
export const weekly = (points: SkyPoint[]): SkyPoint[] => points.filter((_, i) => i % 7 === 0);

/** The drawing in words. */
export function skylineSummary(points: SkyPoint[]): string {
  if (points.length < 2) return 'Not enough data yet.';
  const sky = skyline(points, { width: 100, height: 100 });
  const first = points[0];
  const last = points[points.length - 1];
  return [
    `Balance from ${fmtDay(first.date)} to ${fmtDay(last.date)}.`,
    `It starts at ${fmt(first.cents)}.`,
    sky.peak ? `Peak: ${fmt(sky.peak.cents)}, ${fmtDay(sky.peak.date)}.` : '',
    sky.low ? `Low: ${fmt(sky.low.cents)}, ${fmtDay(sky.low.date)}.` : '',
    sky.belowDays > 0 ? `${sky.belowDays} ${sky.belowDays === 1 ? 'day is' : 'days are'} below zero.` : 'No day is below zero.',
  ].filter(Boolean).join(' ');
}
