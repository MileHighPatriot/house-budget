import { describe, expect, it } from 'vitest';
import { addDays } from '../src/lib/dates';
import { CUT_CAP, nearestIndex, skyline, skylineSummary, weekly, type SkyPoint } from '../src/lib/skyline';

// made-up series: day i is START plus i days
const START = '2030-01-28';
const series = (cents: number[], flags: Record<number, Partial<SkyPoint>> = {}): SkyPoint[] =>
  cents.map((c, i) => ({ date: addDays(START, i), cents: c, ...flags[i] }));
const SIZE = { width: 400, height: 200, padTop: 20, padBottom: 20, padLeft: 10, padRight: 10 };
const numbers = (path: string): number[] => (path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);

describe('skyline', () => {
  it('draws an all-positive series as one mountain on the ground', () => {
    const sky = skyline(series([100, 300, 200, 400, 150]), SIZE);
    expect(sky.empty).toBe(false);
    expect(sky.groundY).toBe(180);
    expect(sky.cuts).toEqual([]);
    expect(sky.cutDepth).toBe(0);
    expect(sky.low).toBeNull();
    expect(sky.belowDays).toBe(0);
    // the highest day touches the top, and every day is above the ground
    expect(sky.peak).toMatchObject({ index: 3, cents: 400, y: 20 });
    for (const y of sky.ys) expect(y).toBeLessThan(sky.groundY);
    expect(sky.mountain.endsWith('Z')).toBe(true);
  });

  it('caps how deep a dip is drawn and still reports the true low', () => {
    const sky = skyline(series([500, 200, -90000, -40000, 300, 600]), SIZE);
    const plot = SIZE.height - SIZE.padTop - SIZE.padBottom;
    expect(sky.cutDepth).toBe(plot * CUT_CAP);
    expect(sky.groundY).toBe(SIZE.height - SIZE.padBottom - plot * CUT_CAP);
    expect(sky.low).toMatchObject({ index: 2, cents: -90000, date: addDays(START, 2) });
    expect(sky.belowDays).toBe(2);
    expect(sky.cuts).toHaveLength(1);
    expect(sky.cuts[0]).toMatchObject({ from: 2, to: 3 });
    // nothing is drawn past the bottom of the plot
    for (const y of sky.ys) expect(y).toBeLessThanOrEqual(SIZE.height - SIZE.padBottom);
    // the ridge line never goes under the ground: the dip belongs to the cut
    const ridgeYs = numbers(sky.ridge).filter((_, i) => i % 2 === 1);
    for (const y of ridgeYs) expect(y).toBeLessThanOrEqual(sky.groundY);
    // the mountain above the ground keeps the rest of the height
    expect(sky.peak).toMatchObject({ index: 5, y: SIZE.padTop });
  });

  it('keeps one scale when a small dip fits under the cap', () => {
    const sky = skyline(series([900, -100, 900]), SIZE);
    const plot = SIZE.height - SIZE.padTop - SIZE.padBottom;
    expect(sky.cutDepth).toBe(plot * 0.1);
    expect(sky.cuts).toHaveLength(1);
  });

  it('gives each stretch below zero its own cut', () => {
    const sky = skyline(series([100, -50, 100, -50, -60, 100]), SIZE);
    expect(sky.cuts.map((c) => [c.from, c.to])).toEqual([[1, 1], [3, 4]]);
  });

  it('draws a flat line as a level ridge with the peak on the first day', () => {
    const sky = skyline(series([250, 250, 250, 250]), SIZE);
    expect(sky.empty).toBe(false);
    expect(new Set(sky.ys).size).toBe(1);
    expect(sky.peak?.index).toBe(0);
    expect(sky.low).toBeNull();
  });

  it('stays on the ground when every day is zero', () => {
    const sky = skyline(series([0, 0, 0]), SIZE);
    expect(sky.ys).toEqual([180, 180, 180]);
    expect(sky.cuts).toEqual([]);
  });

  it('treats a 1-point or empty series as not enough data', () => {
    for (const points of [series([700]), series([])]) {
      const sky = skyline(points, SIZE);
      expect(sky.empty).toBe(true);
      expect(sky.peak).toBeNull();
      expect(sky.ridge).toMatch(/^M10 \d+(\.\d+)?L390 /);
      expect(skylineSummary(points)).toBe('Not enough data yet.');
    }
  });

  it('picks the earliest day when two days tie, for the peak and for the low', () => {
    const sky = skyline(series([100, 800, 300, 800, -200, -200, 50]), SIZE);
    expect(sky.peak?.index).toBe(1);
    expect(sky.low?.index).toBe(4);
  });

  it('keeps paydays and bill days on their own day', () => {
    const points = series([100, 900, 850, 300, 1200, 1100], { 1: { payday: true }, 3: { bill: true }, 4: { payday: true } });
    const sky = skyline(points, SIZE);
    const step = (SIZE.width - SIZE.padLeft - SIZE.padRight) / (points.length - 1);
    expect(sky.xs).toEqual(points.map((_, i) => SIZE.padLeft + i * step));
    expect(sky.paydays.map((m) => [m.index, m.x, m.date])).toEqual([[1, sky.xs[1], addDays(START, 1)], [4, sky.xs[4], addDays(START, 4)]]);
    expect(sky.bills.map((m) => [m.index, m.x])).toEqual([[3, sky.xs[3]]]);
    // the line is not smoothed: each payday is a local high exactly at its x
    expect(sky.ys[1]).toBeLessThan(sky.ys[0]);
    expect(sky.ys[1]).toBeLessThan(sky.ys[2]);
    expect(sky.ridge).toContain(`L${sky.xs[1]} ${sky.ys[1]}`);
    expect(nearestIndex(sky.xs, sky.xs[4] + step * 0.4)).toBe(4);
  });

  it('ticks the first of each month and thins the table to one day a week', () => {
    const points = series(Array.from({ length: 40 }, (_, i) => 100 + i));
    const sky = skyline(points, SIZE);
    expect(sky.months.map((m) => m.date)).toEqual(['2030-02-01', '2030-03-01']);
    expect(weekly(points).map((p) => p.date)).toEqual([0, 7, 14, 21, 28, 35].map((n) => addDays(START, n)));
  });

  it('says the picture in words with the true figures', () => {
    const text = skylineSummary(series([12345, 50000, -2550, 100]));
    expect(text).toContain('It starts at $123.45.');
    expect(text).toContain('Peak: $500.00, Jan 29.');
    expect(text).toContain('Low: -$25.50, Jan 30.');
    expect(text).toContain('1 day is below zero.');
  });
});
