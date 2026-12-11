// The weekly check-and-tips section on In goes away once that check is archived.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { forecast } from '../src/lib/forecast';
import { archiveStream } from '../src/lib/streams';
import { loungeStreams } from '../src/lib/split';
import type { AppData } from '../src/lib/types';
import { ComingIn } from '../src/screens/ComingIn';
import { AppCtx, type Ctx } from '../src/ui/ctx';
import { seed } from './helpers';

const TODAY = '2026-11-29';
const page = (data: AppData): string => {
  const noop = () => undefined;
  const ctx = { data, today: TODAY, update: noop, go: noop, openForm: noop, openSheet: noop, openQuick: noop, close: noop, toast: noop, signedIn: false, session: null, syncNow: noop } as unknown as Ctx;
  return renderToStaticMarkup(createElement(AppCtx.Provider, { value: ctx }, createElement(ComingIn)));
};

describe('the weekly check section on In', () => {
  test('shows while the weekly check is active', () => {
    const html = page(seed());
    expect(html).toContain('data-testid="lounge-weeks"');
    expect(html).toContain('data-testid="enter-lounge"');
  });

  test('is gone once the check and its tips are archived, and the history stays', () => {
    const start = seed();
    const { check, tips } = loungeStreams(start);
    const done = archiveStream(archiveStream(start, check!.id, TODAY), tips!.id, TODAY);
    const html = page(done);
    expect(html).not.toContain('data-testid="lounge-weeks"');
    expect(html).not.toContain('data-testid="enter-lounge"');
    expect(html).toContain('data-testid="archived-streams"');
    expect(html).toContain('data-testid="pay-history"');
    // archiving is what takes the future checks out of the forecast: this screen change adds nothing to that
    expect(forecast(done, TODAY)).not.toEqual(forecast(start, TODAY));
  });
});
