// Every color lives in src/tokens.css. Nothing else under src may name one,
// and the pairs the app puts text on must be readable.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const TOKENS = 'src/tokens.css';
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
const sources = walk('src').filter((f) => /\.(tsx?|css|js)$/.test(f) && f !== TOKENS);
const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g;

const css = readFileSync(TOKENS, 'utf8');
const token = (name: string): string => {
  const m = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\b`));
  if (!m) throw new Error(`no hex token --${name}`);
  return m[1];
};
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe('design tokens', () => {
  test('no file outside tokens.css names a color', () => {
    expect(sources.length).toBeGreaterThan(50);
    const hits = sources.flatMap((file) =>
      readFileSync(file, 'utf8').split('\n').flatMap((line, i) => (line.match(COLOR) ? [`${file}:${i + 1}: ${line.trim().slice(0, 80)}`] : [])),
    );
    expect(hits).toEqual([]);
  });

  test('the five Mile High colors are the ones asked for', () => {
    expect([token('mh-navy'), token('mh-night'), token('mh-orange'), token('mh-snow'), token('mh-granite')].map((c) => c.toUpperCase()))
      .toEqual(['#002244', '#0B1A2E', '#FB4F14', '#F4F6F8', '#7A8CA5']);
  });

  test('orange is not one of the category colors', () => {
    const slots = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 'neutral'].map(token);
    expect(new Set(slots).size).toBe(slots.length);
    for (const c of slots) expect(c.toUpperCase()).not.toBe(token('mh-orange').toUpperCase());
  });

  // WCAG AA: 4.5 to 1 for text, 3 to 1 for big text, icons and chart marks
  const AA = 4.5;
  const BIG = 3;
  const text: [string, string, number][] = [
    ['mh-snow', 'mh-navy', AA], ['mh-snow', 'mh-night', AA], ['mh-snow', 'mh-navy-raised', AA], ['mh-snow', 'mh-ridge-far', AA],
    ['mh-granite-light', 'mh-navy', AA], ['mh-granite-light', 'mh-night', AA], ['mh-granite-light', 'mh-navy-raised', AA], ['mh-granite-light', 'mh-ridge-far', AA],
    ['mh-orange', 'mh-navy', AA], ['mh-orange', 'mh-night', AA], ['mh-orange', 'mh-navy-raised', BIG], ['mh-orange', 'mh-orange-wash', AA],
    ['mh-night', 'mh-orange', AA], ['mh-night', 'mh-snow', AA], ['mh-night', 'mh-gold', AA], ['mh-night', 'mh-pine', AA],
    ['mh-pine', 'mh-navy', AA], ['mh-pine', 'mh-navy-raised', AA], ['mh-gold', 'mh-navy', AA], ['mh-sky', 'mh-navy', AA],
    ['mh-granite', 'mh-navy', BIG], ['mh-granite', 'mh-night', BIG],
    ...['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 'neutral'].map((s): [string, string, number] => [s, 'mh-navy', BIG]),
  ];
  test.each(text)('%s on %s is readable', (fg, bg, min) => {
    expect(contrast(token(fg), token(bg))).toBeGreaterThanOrEqual(min);
  });

  test('snow on an orange fill is too faint for small text, so orange fills carry night text', () => {
    expect(contrast(token('mh-snow'), token('mh-orange'))).toBeLessThan(AA);
    const styles = readFileSync('src/styles.css', 'utf8');
    expect(styles).toMatch(/\.btn\.primary \{ background: var\(--mh-orange\); color: var\(--mh-night\);/);
  });
});
