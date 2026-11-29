import { randomId, seedIds } from '../src/lib/actions';
import { memoryStorage } from '../src/lib/storage';
import { Store } from '../src/lib/store';
import { buildSeed } from './fixtures/household';
import type { AppData } from '../src/lib/types';

/** The made-up starting data, with the ids every device shares, on a device called "devtest". */
export function seed(deviceId = 'devtest'): AppData {
  return buildSeed(seedIds(), deviceId);
}
export const bill = (data: AppData, name: string) => data.obligations.find((o) => o.name.startsWith(name))!;
export const stream = (data: AppData, label: string) => data.streams.find((s) => s.label.includes(label))!;
export const cents = (dollars: number) => Math.round(dollars * 100);

/**
 * A device that already holds the starting data (as after the starter import),
 * with its own random device id. Two of them share every record id.
 */
export async function seededStore(now?: () => string) {
  const stamp = now ? now() : new Date().toISOString();
  const start = seed(randomId());
  const storage = memoryStorage({ ...start, sync: { ...start.sync, lastBackupAt: stamp } });
  const store = new Store(storage, now);
  await store.init();
  return { store, storage };
}
