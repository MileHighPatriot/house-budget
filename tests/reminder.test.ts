import { describe, expect, test } from 'vitest';
import { upsert } from '../src/lib/actions';
import { migrate } from '../src/lib/migrate';
import { countChanges, markBackedUp, reminderState, reminderText, snooze } from '../src/lib/reminder';
import type { AppData } from '../src/lib/types';
import { bill, seed, seededStore } from './helpers';

const START = '2026-11-29T16:00:00.000Z';
const at = (days: number, hours = 0) => new Date(Date.parse(START) + (days * 24 + hours) * 3600 * 1000).toISOString();
const fresh = (): AppData => markBackedUp(seed(), START);

describe('when a backup reminder is due', () => {
  test('after 7 days, even with no changes', () => {
    expect(reminderState(fresh(), at(6, 23)).due).toBe(false);
    expect(reminderState(fresh(), at(7))).toEqual({ due: true, days: 7, changes: 0 });
  });
  test('after 25 changes, even on the same day', () => {
    expect(reminderState(countChanges(fresh(), 24), at(0, 1)).due).toBe(false);
    expect(reminderState(countChanges(fresh(), 25), at(0, 1))).toEqual({ due: true, days: 0, changes: 25 });
  });
  test('the wording counts both', () => {
    expect(reminderText(reminderState(countChanges(fresh(), 31), at(8)))).toBe(
      'It has been 8 days and 31 changes since your last backup. Send backup?',
    );
    expect(reminderText({ due: true, days: 1, changes: 1 })).toBe('It has been 1 day and 1 change since your last backup. Send backup?');
  });
  test('"Later" snoozes it for one day', () => {
    const later = snooze(countChanges(fresh(), 40), at(8));
    expect(reminderState(later, at(8, 23)).due).toBe(false);
    expect(reminderState(later, at(9)).due).toBe(true);
  });
  test('switched off, it never shows', () => {
    const data = countChanges(fresh(), 100);
    const off = { ...data, settings: { ...data.settings, reminder: { ...data.settings.reminder, on: false } } };
    expect(reminderState(off, at(30)).due).toBe(false);
  });
  test('the day and change limits are settings', () => {
    const data = countChanges(fresh(), 5);
    const tight = { ...data, settings: { ...data.settings, reminder: { on: true, days: 2, changes: 5 } } };
    expect(reminderState(tight, at(0, 1)).due).toBe(true);
    expect(reminderState({ ...tight, sync: { ...tight.sync, changesSinceBackup: 4 } }, at(1, 23)).due).toBe(false);
    expect(reminderState({ ...tight, sync: { ...tight.sync, changesSinceBackup: 4 } }, at(2)).due).toBe(true);
  });
  test('sending or exporting a backup resets both counters and the snooze', () => {
    const due = snooze(countChanges(fresh(), 40), at(8));
    const done = markBackedUp(due, at(9));
    expect(done.sync).toMatchObject({ lastBackupAt: at(9), changesSinceBackup: 0 });
    expect(done.sync.snoozeUntil).toBeUndefined();
    expect(reminderState(done, at(9, 1))).toEqual({ due: false, days: 0, changes: 0 });
  });
});

describe('the store keeps count', () => {
  test('edits on this device count; a backup resets; merges do not count', async () => {
    let clock = Date.parse(START);
    const { store } = await seededStore(() => new Date((clock += 1000)).toISOString());
    expect(store.get()!.sync).toMatchObject({ changesSinceBackup: 0 });
    expect(store.get()!.sync.lastBackupAt > START).toBe(true);
    store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'one' }));
    store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'two' }));
    store.update((d) => ({ ...d })); // nothing changed: not counted
    expect(store.get()!.sync.changesSinceBackup).toBe(2);
    const { store: other } = await seededStore(() => new Date((clock += 1000)).toISOString());
    const preview = other.preview(store.makeBackup().text);
    if (!preview.ok) throw new Error(preview.error);
    other.merge(preview.file);
    expect(other.get()!.sync.changesSinceBackup).toBe(0);
    store.snoozeReminder();
    store.backedUp();
    expect(store.get()!.sync.changesSinceBackup).toBe(0);
    expect(store.get()!.sync.snoozeUntil).toBeUndefined();
  });
});

test('version 5 data gains the reminder settings and starts counting from now', () => {
  const data = seed();
  const { reminder: _r, ...settings } = data.settings;
  const { lastBackupAt: _l, changesSinceBackup: _c, ...sync } = data.sync;
  const migrated = migrate({ ...data, settings, sync, schemaVersion: 5 }, { stamp: at(3) });
  expect(migrated.settings.reminder).toEqual({ on: true, days: 7, changes: 25 });
  expect(migrated.sync).toMatchObject({ lastBackupAt: at(3), changesSinceBackup: 0 });
});
