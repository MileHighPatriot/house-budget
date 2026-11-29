// Backup reminder: due after N days or N changes since the last backup,
// whichever comes first. "Later" quiets it for a day.

import type { AppData } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReminderState {
  due: boolean;
  /** Whole days since the last backup. */
  days: number;
  changes: number;
}

export function reminderState(data: AppData, now: string): ReminderState {
  const { reminder } = data.settings;
  const { lastBackupAt, changesSinceBackup: changes, snoozeUntil } = data.sync;
  const days = Math.max(0, Math.floor((Date.parse(now) - Date.parse(lastBackupAt)) / DAY_MS));
  const over = days >= reminder.days || changes >= reminder.changes;
  const snoozed = !!snoozeUntil && now < snoozeUntil;
  return { due: reminder.on && over && !snoozed, days, changes };
}

export const reminderText = (s: ReminderState): string =>
  `It has been ${s.days} ${s.days === 1 ? 'day' : 'days'} and ${s.changes} ${s.changes === 1 ? 'change' : 'changes'} since your last backup. Send backup?`;

export const countChanges = (data: AppData, changes: number): AppData => ({
  ...data,
  sync: { ...data.sync, changesSinceBackup: data.sync.changesSinceBackup + changes },
});

/** Sending or exporting a backup resets both counters and any snooze. */
export function markBackedUp(data: AppData, now: string): AppData {
  const { snoozeUntil: _s, ...sync } = data.sync;
  return { ...data, sync: { ...sync, lastBackupAt: now, changesSinceBackup: 0 } };
}

/** Later: no reminder for one day. */
export const snooze = (data: AppData, now: string): AppData => ({
  ...data,
  sync: { ...data.sync, snoozeUntil: new Date(Date.parse(now) + DAY_MS).toISOString() },
});
