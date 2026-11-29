import { describe, expect, test } from 'vitest';
import { randomId, setOccurrenceStatus, upsert } from '../src/lib/actions';
import { serializeBackup } from '../src/lib/backup';
import { memoryStorage } from '../src/lib/storage';
import { Store } from '../src/lib/store';
import { bill, seed, seededStore } from './helpers';

describe('local data', () => {
  test('a new device starts empty, and what is saved loads on the next run', async () => {
    const storage = memoryStorage();
    const first = new Store(storage);
    expect(await first.init()).toEqual({ fresh: true });
    const start = storage.saved!;
    expect([start.accounts, start.obligations, start.streams, start.goals, start.transactions, start.payOverrides, start.occurrenceOverrides]).toEqual([[], [], [], [], [], [], []]);
    expect(start.categories.map((c) => c.kind)).toEqual(['uncategorized', 'transfer']);
    expect(start.snapshot).toMatchObject({ label: '', incomeCents: 0, outgoCents: 0, netCents: 0, incomeByOwner: [], categories: [] });
    expect(start.settings).toMatchObject({ includeEveryday: false, everydayDailyCents: 0, cushionCents: 0 });
    // no names and no amounts anywhere in it
    expect(JSON.stringify({ ...start, device: null, sync: null })).not.toMatch(/":-?[1-9]\d{2,}/);

    first.update((d) => upsert(d, 'accounts', { id: randomId(), nickname: 'Test account', balanceCents: 12345, balanceAsOf: '2026-12-01T09:00', note: '' }));
    await first.flush();

    const second = new Store(storage);
    expect(await second.init()).toEqual({ fresh: false });
    expect(second.get()!.accounts[0]).toMatchObject({ nickname: 'Test account', balanceCents: 12345 });
  });

  test('a device given the starting data keeps it across runs', async () => {
    const { store: first, storage } = await seededStore();
    first.update((d) => upsert(d, 'accounts', { ...d.accounts[0], balanceCents: 12345 }));
    await first.flush();
    const second = new Store(storage);
    expect(await second.init()).toEqual({ fresh: false });
    expect(second.get()!.accounts[0].balanceCents).toBe(12345);
    expect(second.get()!.obligations).toHaveLength(seed().obligations.length);
  });

  test('changes are saved and listeners hear about them', async () => {
    const { store, storage } = await seededStore();
    let calls = 0;
    const stop = store.subscribe(() => { calls += 1; });
    const rent = bill(store.get()!, 'Rent');
    store.update((d) => setOccurrenceStatus(d, rent.id, '2026-12-01', 'paid', { cents: 150000, date: '2026-12-01' }));
    await store.flush();
    expect(calls).toBe(1);
    expect(storage.saved).toEqual(store.get());
    stop();
  });

  test('record IDs are random UUIDs with no long run of digits', () => {
    const ids = new Set(Array.from({ length: 200 }, randomId));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(id).not.toMatch(/\d{8}/);
    }
    const data = seed();
    const all = [
      ...data.accounts, ...data.streams, ...data.payOverrides, ...data.obligations,
      ...data.occurrenceOverrides, ...data.goals, ...data.categories,
    ].map((x) => x.id);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('privacy', () => {
  // The app has no field for bank, card, loan or ticket identifiers. These
  // patterns exist only here, to prove the seed and backups stay clean.
  const FORBIDDEN_KEYS = /account.?(number|id)|routing|card.?number|last.?4|ticket|connection/i;
  const keysOf = (value: unknown, out = new Set<string>()): Set<string> => {
    if (Array.isArray(value)) value.forEach((v) => keysOf(v, out));
    else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) { out.add(k); keysOf(v, out); }
    }
    return out;
  };
  test('no identifier fields and no long digit runs in the seed or a backup', () => {
    const data = seed();
    for (const key of keysOf(data)) expect(key).not.toMatch(FORBIDDEN_KEYS);
    const text = serializeBackup(data, '2026-11-29T05:50:00.000Z');
    expect(text).not.toMatch(/\d{8,}/);
  });
  test('accounts are a nickname, a balance and a time, nothing else', () => {
    expect(Object.keys(seed().accounts[0]).sort()).toEqual(['balanceAsOf', 'balanceCents', 'id', 'nickname', 'note', 'updatedAt', 'updatedBy']);
  });
});
