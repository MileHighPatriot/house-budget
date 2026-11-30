import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { RELOAD_GAP_MS, watchForUpdate } from '../src/lib/update';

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

  test('it never reloads twice in a row: a second new version waits a minute', () => {
    const state = { reloads: 0, last: 0, clock: 1_000_000, newVersion: () => {}, visible: () => {} };
    const start = () => watchForUpdate({
      hadWorker: true, check: () => {}, busy: () => false,
      onNewVersion: (cb) => { state.newVersion = cb; }, onVisible: (cb) => { state.visible = cb; },
      reload: () => { state.reloads++; },
      lastReload: () => state.last, noteReload: (at) => { state.last = at; }, now: () => state.clock,
    });
    start();
    state.newVersion();
    expect(state.reloads).toBe(1);
    // the page comes back, and straight away another new version appears
    start();
    state.clock += 5000;
    state.newVersion();
    state.visible();
    expect(state.reloads).toBe(1);
    state.clock += RELOAD_GAP_MS;
    state.visible();
    expect(state.reloads).toBe(2);
  });

  test('the offline copy is always filled from the server, never from the browser\'s short-term copy', () => {
    const worker = readFileSync('src/sw-template.js', 'utf8');
    expect(worker).toMatch(/new Request\(file, \{ cache: 'reload' \}\)/);
    expect(worker).not.toMatch(/cache\.addAll\(FILES\)/);
  });
});
