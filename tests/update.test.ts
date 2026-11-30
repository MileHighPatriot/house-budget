import { describe, expect, test } from 'vitest';
import { watchForUpdate } from '../src/lib/update';

function setup(hadWorker = true) {
  const state = { busy: false, reloads: 0, checks: 0, newVersion: () => {}, visible: () => {} };
  watchForUpdate({
    hadWorker,
    check: () => { state.checks++; },
    onNewVersion: (cb) => { state.newVersion = cb; },
    onVisible: (cb) => { state.visible = cb; },
    busy: () => state.busy,
    reload: () => { state.reloads++; },
  });
  return state;
}

describe('picking up a new version', () => {
  test('coming to the front looks for a new version', () => {
    const s = setup();
    s.visible();
    s.visible();
    expect(s.checks).toBe(2);
    expect(s.reloads).toBe(0);
  });

  test('a new version is loaded straight away when nothing is open, and only once', () => {
    const s = setup();
    s.newVersion();
    expect(s.reloads).toBe(1);
    s.newVersion();
    s.visible();
    expect(s.reloads).toBe(1);
  });

  test('a form that is open is never interrupted: the reload waits', () => {
    const s = setup();
    s.busy = true;
    s.newVersion();
    s.visible();
    expect(s.reloads).toBe(0);
    s.busy = false;
    s.visible();
    expect(s.reloads).toBe(1);
  });

  test('the very first install does not reload the page', () => {
    const s = setup(false);
    s.newVersion();
    s.visible();
    expect(s.reloads).toBe(0);
  });
});
