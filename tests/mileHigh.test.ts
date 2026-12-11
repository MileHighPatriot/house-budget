// The Mile High look changes how things are drawn and what one label says.
// These prove it changes no figure and hides no warning.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { upsert } from '../src/lib/actions';
import { firstShortfall, forecast } from '../src/lib/forecast';
import { fmt } from '../src/lib/money';
import { safeToSpend } from '../src/lib/safeToSpend';
import { warnings } from '../src/lib/warnings';
import type { AppData } from '../src/lib/types';
import { byUrgency, Home } from '../src/screens/Home';
import { AppCtx, type Ctx } from '../src/ui/ctx';
import { Hero, HERO_LABEL } from '../src/ui/Hero';
import { bill, seed } from './helpers';

const TODAY = '2026-11-29';
const NAME = 'Phone plan (Sam)';
const text = (html: string): string => html.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const withBalance = (data: AppData, cents: number): AppData => ({ ...data, accounts: [{ ...data.accounts[0], balanceCents: cents }, ...data.accounts.slice(1)] });
/** Two look-alike bills and one due date set higher than its bill: warnings of two weights. */
const troubled = (): AppData => {
  const start = seed();
  const twin = upsert(start, 'obligations', { ...bill(start, NAME), id: 'twin-phone', name: 'Phone plan [Sam]' });
  return twin;
};
const home = (data: AppData): string => {
  const noop = () => undefined;
  const ctx = { data, today: TODAY, update: noop, go: noop, openForm: noop, openSheet: noop, openQuick: noop, close: noop, toast: noop, signedIn: false, session: null, syncNow: noop } as unknown as Ctx;
  return text(renderToStaticMarkup(createElement(AppCtx.Provider, { value: ctx }, createElement(Home))));
};

describe('the hero number', () => {
  test.each([['the starting data', seed()], ['plenty in the account', withBalance(seed(), 5000000)], ['nothing in the account', withBalance(seed(), 0)]])(
    'is the safe-to-spend figure, to the cent: %s',
    (_name, data) => {
      const html = renderToStaticMarkup(createElement(Hero, { data, today: TODAY }));
      const cents = safeToSpend(data, TODAY).cents;
      expect(html).toContain(`data-cents="${cents}"`);
      expect(html).toContain(`<div class="hero-num" data-testid="safe">${fmt(cents)}</div>`);
      expect(html).toContain(HERO_LABEL);
    },
  );
  test('is labelled Unallocated Funds', () => {
    expect(HERO_LABEL).toBe('Unallocated Funds');
  });
});

describe('warnings on Home', () => {
  test('every warning is shown, with the same words, and none is folded away', () => {
    const data = troubled();
    const list = warnings(data, TODAY);
    expect(list.length).toBeGreaterThan(0);
    const html = home(data);
    expect(html).toContain(`data-testid="warnings-card" data-count="${list.length}"`);
    expect(html.match(/class="card tight alert warn-item"/g)).toHaveLength(list.length);
    for (const w of list) {
      expect(html).toContain(`<div class="item-name">${w.title}</div><div class="sub">${w.detail}</div>`);
      expect(html).toContain(`data-id="${w.id}"`);
    }
    expect(html).not.toContain('Show all');
  });

  test('a long list is still shown whole', () => {
    // nothing has been checked for a year: every estimate is listed
    const late = '2027-11-29';
    const data = seed();
    const list = warnings(data, late);
    expect(list.length).toBeGreaterThan(5);
    const noop = () => undefined;
    const ctx = { data, today: late, update: noop, go: noop, openForm: noop, openSheet: noop, openQuick: noop, close: noop, toast: noop, signedIn: false, session: null, syncNow: noop } as unknown as Ctx;
    const html = renderToStaticMarkup(createElement(AppCtx.Provider, { value: ctx }, createElement(Home)));
    expect(html.match(/warn-item/g)).toHaveLength(list.length);
  });

  test('the most urgent come first, and the rest keep their order', () => {
    const list = warnings(troubled(), TODAY);
    const sorted = byUrgency(list);
    expect(sorted).toHaveLength(list.length);
    expect(new Set(sorted)).toEqual(new Set(list));
    const weight = { high: 0, medium: 1, low: 2 };
    sorted.forEach((w, i) => { if (i > 0) expect(weight[w.severity]).toBeGreaterThanOrEqual(weight[sorted[i - 1].severity]); });
    const lows = list.filter((w) => w.severity === 'low');
    expect(sorted.filter((w) => w.severity === 'low')).toEqual(lows);
  });

  test('the shortfall card says what the forecast says', () => {
    const data = withBalance(seed(), 0);
    const short = firstShortfall(forecast(data, TODAY), data.settings.cushionCents);
    expect(short).toBeTruthy();
    const html = home(data);
    expect(html).toContain(`data-testid="shortfall-card" data-date="${short!.date}" data-gap="${short!.gapCents}"`);
    expect(html).toContain(`Short by ${fmt(short!.gapCents)}`);
  });

  test('a clean plan with money in the account shows clear skies', () => {
    const data = withBalance(seed(), 5000000);
    expect(warnings(data, TODAY)).toEqual([]);
    const html = home(data);
    expect(html).not.toContain('warn-item');
    expect(html).toContain('Clear skies.');
  });
});
