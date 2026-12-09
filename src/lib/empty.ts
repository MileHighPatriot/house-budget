// What a device holds before any household data arrives: nothing but the
// two built-in categories and default settings. No names, no amounts.

import { emptyRemote } from './remote/engine';
import { SCHEMA_VERSION, SEED_DEVICE, SEED_STAMP, TRANSFER_ID, UNCATEGORIZED_ID, type AppData, type Category } from './types';

/** The two built-in categories. Their ids are fixed, so every device agrees on them. */
export const builtInCategories = (firstOrder: number): Category[] => [
  { id: UNCATEGORIZED_ID, name: 'Uncategorized', color: 'neutral', plannedCents: 0, everyday: false, order: firstOrder, kind: 'uncategorized' },
  { id: TRANSFER_ID, name: 'Transfer (not spending)', color: 'neutral', plannedCents: 0, everyday: false, order: firstOrder + 1, kind: 'transfer' },
];

export function emptyData(deviceId: string, now: string): AppData {
  return {
    schemaVersion: SCHEMA_VERSION,
    accounts: [], streams: [], payOverrides: [], obligations: [], occurrenceOverrides: [], goals: [], transactions: [],
    categories: builtInCategories(0).map((c) => ({ ...c, updatedAt: SEED_STAMP, updatedBy: SEED_DEVICE })),
    categoryRules: [], importMappings: [], matches: [], tips: [], tipReleases: [],
    snapshot: {
      label: '', incomeCents: 0, incomeByOwner: [], outgoCents: 0, categories: [], netCents: 0, altNetCents: 0, altNote: '',
      updatedAt: SEED_STAMP, updatedBy: SEED_DEVICE,
    },
    settings: {
      horizonDays: 90, cushionCents: 0, includeEveryday: false, everydayDailyCents: 0, everydayStatus: 'estimate',
      reminder: { on: true, days: 7, changes: 25 },
    },
    tombstones: [],
    device: { id: deviceId, name: '' },
    sync: { peers: {}, lastBackupAt: now, changesSinceBackup: 0 },
    remote: emptyRemote(),
  };
}

/** True until the household has an account: the app then shows the set-up screen. */
export const isEmpty = (data: AppData): boolean => data.accounts.length === 0;
