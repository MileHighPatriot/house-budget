// Backup file: plain JSON with a schema version, the sending device and the
// time it was made. Older files (no device name) still load.

import { isDate, nowLocal } from './dates';
import { migrate } from './migrate';
import { localToInstant, type IncomingFile } from './sync';
import type { AppData } from './types';
import { toUuid } from './uuid';

export const BACKUP_APP = 'house-budget';

export interface BackupFile {
  app: typeof BACKUP_APP;
  schemaVersion: number;
  /** UTC instant. (Version 1 files had Denver wall time here.) */
  exportedAt: string;
  deviceId: string;
  deviceName: string;
  data: Omit<AppData, 'remote'>;
}

/** A backup holds the data, not where this device stands with the database. */
export function makeBackup(data: AppData, exportedAt: string): BackupFile {
  const { remote: _remote, ...rest } = data;
  return { app: BACKUP_APP, schemaVersion: data.schemaVersion, exportedAt, deviceId: data.device.id, deviceName: data.device.name, data: rest };
}

const slug = (name: string): string =>
  name.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'device';

/** house-budget-<device>-<YYYY-MM-DD-HHmm>.json, in Mountain time. */
export function backupFileName(deviceName: string, exportedAt: string): string {
  const local = nowLocal(new Date(exportedAt));
  return `house-budget-${slug(deviceName)}-${local.slice(0, 10)}-${local.slice(11).replace(':', '')}.json`;
}

export const serializeBackup = (data: AppData, exportedAt: string): string =>
  JSON.stringify(makeBackup(data, exportedAt), null, 2);

export type ParseResult = { ok: true; file: IncomingFile } | { ok: false; error: string };

const LISTS = [
  'accounts', 'streams', 'payOverrides', 'obligations', 'occurrenceOverrides',
  'goals', 'transactions', 'categories',
] as const;

/**
 * Reads and checks a backup, bringing older files up to date. Nothing is
 * saved here. "current" is this device's data: a file from before ids were
 * shared is lined up with it by name, so the same bill is not added twice.
 */
export function parseBackup(text: string, current?: AppData): ParseResult {
  let raw: Partial<BackupFile>;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'That file is not valid JSON.' };
  }
  if (!raw || typeof raw !== 'object' || raw.app !== BACKUP_APP || !raw.data) {
    return { ok: false, error: 'That is not a House Budget backup file.' };
  }
  if (typeof raw.schemaVersion !== 'number') return { ok: false, error: 'That is not a House Budget backup file.' };
  for (const key of LISTS) {
    if (!Array.isArray((raw.data as unknown as Record<string, unknown>)[key])) return { ok: false, error: `The backup is missing "${key}".` };
  }
  const stamp = String(raw.exportedAt ?? '');
  const exportedAt = /Z$/.test(stamp) ? stamp : isDate(stamp.slice(0, 10)) ? localToInstant(stamp) : new Date(0).toISOString();
  let data: AppData;
  try {
    data = migrate(raw.data, { stamp: exportedAt, canon: current });
    // whatever the file says about a database belongs to the device that made it
    data = { ...data, remote: { cursors: {}, versions: {}, outbox: [], devices: {} } };
  } catch (err) {
    return { ok: false, error: /newer/.test(String(err)) ? 'This backup is from a newer version of the app.' : 'The backup is incomplete.' };
  }
  const account = data.accounts[0];
  if (
    !account || !Number.isInteger(account.balanceCents) || !isDate(String(account.balanceAsOf).slice(0, 10)) ||
    !data.settings || !Number.isInteger(data.settings.horizonDays) || !data.snapshot
  ) {
    return { ok: false, error: 'The backup is incomplete.' };
  }
  return {
    ok: true,
    file: {
      // an old file has no sender: its own data's device id stands in
      deviceId: raw.deviceId ? toUuid(raw.deviceId) : data.device.id,
      deviceName: raw.deviceName ?? '',
      exportedAt,
      data,
    },
  };
}
