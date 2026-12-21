import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { overrideId, randomId, remove, seedIds, setOccurrenceStatus, upsert } from '../src/lib/actions';
import { backupFileName, parseBackup, serializeBackup } from '../src/lib/backup';
import { typicalTotal } from '../src/lib/categories';
import { forecast } from '../src/lib/forecast';
import { memoryStorage } from '../src/lib/storage';
import { Store } from '../src/lib/store';
import { fmtInstant, keepOther, localToInstant, shared, sharedSettings, stampChanges } from '../src/lib/sync';
import { SCHEMA_VERSION, SEED_DEVICE, SEED_STAMP, type AppData, type Transaction } from '../src/lib/types';
import { buildSeed } from './fixtures/household';
import { isUuid, namedUuid } from '../src/lib/uuid';
import { bill, cents, seed, seededStore } from './helpers';

/** A phone: its own storage, its own name, and a clock the test moves forward. */
async function phone(name: string, clock: { t: number }) {
  const { store } = await seededStore(() => new Date(clock.t++ * 1000 + Date.parse('2026-11-29T16:00:00.000Z')).toISOString());
  store.updateDevice((d) => ({ ...d, device: { ...d.device, name } }));
  const send = (to: { store: Store }) => {
    const preview = to.store.preview(store.makeBackup().text);
    if (!preview.ok) throw new Error(preview.error);
    return { preview, result: to.store.merge(preview.file) };
  };
  return { store, send, data: () => store.get()! };
}
const tx = (id: string, amountCents: number, note: string): Transaction => ({ id, date: '2026-11-29', amountCents, note });
const two = async () => {
  const clock = { t: 0 };
  return { clock, a: await phone('Alex’s iPhone', clock), b: await phone('Sam’s iPhone', clock) };
};

describe('stamps and tombstones', () => {
  test('every seed record carries the shared seed stamp, and two fresh devices have the same ids', () => {
    const a = buildSeed(seedIds(), randomId());
    const b = buildSeed(seedIds(), randomId());
    expect(shared(a)).toEqual(shared(b));
    for (const r of [...a.obligations, ...a.payOverrides, ...a.categories, ...a.goals, ...a.streams, ...a.accounts]) {
      expect([r.updatedAt, r.updatedBy]).toEqual([SEED_STAMP, SEED_DEVICE]);
    }
    expect(a.device.id).not.toBe(b.device.id);
    // locked in: these ids must never change, or old devices stop matching new ones
    expect(bill(a, 'Rent').id).toBe(namedUuid('seedaaaa'));
    expect(bill(a, 'Rent').id).toBe('b79657b0-4184-5913-9a92-9014f45d7918');
    expect(a.accounts[0].id).toBe(namedUuid('seedaacv'));
    expect(a.occurrenceOverrides[0].id).toBe(overrideId(bill(a, 'Volt Payment').id, '2026-11-25'));
  });
  test('an edit stamps only what changed; a delete leaves a tombstone', () => {
    const data = seed('devone');
    const rent = bill(data, 'Rent');
    const edited = upsert({ ...data, transactions: [tx('ta', -500, 'x')] }, 'obligations', { ...rent, amountCents: 220000 });
    const { data: stamped, changes } = stampChanges(data, edited, '2026-11-30T00:00:00.000Z');
    expect(changes).toBe(2);
    expect(bill(stamped, 'Rent')).toMatchObject({ updatedAt: '2026-11-30T00:00:00.000Z', updatedBy: 'devone' });
    expect(stamped.transactions[0].updatedBy).toBe('devone');
    expect(bill(stamped, 'Studio Pro').updatedAt).toBe(SEED_STAMP);
    const gone = stampChanges(stamped, remove(stamped, 'transactions', 'ta'), '2026-11-30T00:01:00.000Z');
    expect(gone.data.tombstones).toEqual([{ collection: 'transactions', id: 'ta', deletedAt: '2026-11-30T00:01:00.000Z', deletedBy: 'devone' }]);
    // nothing changed: nothing stamped
    expect(stampChanges(stamped, { ...stamped }, '2026-12-01T00:00:00.000Z')).toEqual({ data: stamped, changes: 0 });
  });
  test('a later edit always sorts later, even when the clock is behind', () => {
    const data = seed('devone');
    const rent = bill(data, 'Rent');
    const first = stampChanges(data, upsert(data, 'obligations', { ...rent, notes: 'a' }), '2026-11-30T00:00:00.000Z').data;
    const second = stampChanges(first, upsert(first, 'obligations', { ...bill(first, 'Rent'), notes: 'b' }), '2026-11-29T00:00:00.000Z').data;
    expect(bill(second, 'Rent').updatedAt! > bill(first, 'Rent').updatedAt!).toBe(true);
  });
  test('times: Denver wall time to an instant and back', () => {
    expect(localToInstant('2026-11-28T22:47')).toBe('2026-11-29T05:47:00.000Z'); // MST
    expect(localToInstant('2026-07-04T09:30')).toBe('2026-07-04T15:30:00.000Z'); // MDT
    expect(fmtInstant('2026-11-30T03:15:00.000Z')).toBe('Sun Nov 29, 8:15 PM');
  });
});

describe('merge', () => {
  test('newer wins, in both directions', async () => {
    const { a, b } = await two();
    const rent = bill(a.data(), 'Rent');
    a.store.update((d) => upsert(d, 'obligations', { ...rent, notes: 'from A, older' }));
    b.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Studio Pro'), notes: 'from B, older' }));
    b.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'from B, newer' }));
    a.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Studio Pro'), notes: 'from A, newer' }));
    a.send(b);
    expect(bill(b.data(), 'Rent').notes).toBe('from B, newer'); // B's own newer edit stays
    expect(bill(b.data(), 'Studio Pro').notes).toBe('from A, newer'); // A's newer edit arrives
    b.send(a);
    expect(bill(a.data(), 'Rent').notes).toBe('from B, newer');
    expect(bill(a.data(), 'Studio Pro').notes).toBe('from A, newer');
    expect(shared(a.data())).toEqual(shared(b.data()));
  });

  test('records only on one side are kept on both', async () => {
    const { a, b } = await two();
    a.store.update((d) => upsert(d, 'transactions', tx('fromA', -1000, 'a')));
    b.store.update((d) => upsert(d, 'transactions', tx('fromB', -2000, 'b')));
    const { preview } = a.send(b);
    expect(preview.result.counts).toEqual({ added: 1, changed: 0, deleted: 0, conflicts: 0 });
    b.send(a);
    for (const p of [a, b]) expect(p.data().transactions.map((t) => t.id).sort()).toEqual(['fromA', 'fromB']);
  });

  test('a delete travels as a tombstone', async () => {
    const { a, b } = await two();
    a.store.update((d) => upsert(d, 'transactions', tx('shared', -1000, 'a')));
    a.send(b);
    expect(b.data().transactions).toHaveLength(1);
    a.store.update((d) => remove(d, 'transactions', 'shared'));
    const { preview } = a.send(b);
    expect(preview.result.counts.deleted).toBe(1);
    expect(b.data().transactions).toHaveLength(0);
    expect(b.data().tombstones.map((t) => t.id)).toEqual(['shared']);
    // an edit made after the delete brings the record back
    b.store.update((d) => upsert(d, 'transactions', tx('shared', -1500, 'kept after all')));
    b.send(a);
    expect(a.data().transactions.map((t) => t.note)).toEqual(['kept after all']);
    expect(a.data().tombstones).toEqual([]);
  });

  test('tombstones are dropped after 90 days', async () => {
    const { a, b, clock } = await two();
    a.store.update((d) => upsert(d, 'transactions', tx('old', -1000, 'a')));
    a.store.update((d) => remove(d, 'transactions', 'old'));
    a.send(b);
    expect(b.data().tombstones).toHaveLength(1);
    clock.t += 91 * 24 * 3600;
    a.send(b);
    expect(b.data().tombstones).toHaveLength(0);
  });

  test('a conflict is only a record both changed since they last synced', async () => {
    const { a, b } = await two();
    const rentId = bill(a.data(), 'Rent').id;
    // both mark the same due date differently, before ever syncing
    a.store.update((d) => setOccurrenceStatus(d, rentId, '2026-12-01', 'paid', { cents: 150000, date: '2026-12-01' }));
    b.store.update((d) => setOccurrenceStatus(d, rentId, '2026-12-01', 'paid-elsewhere'));
    // and each changes something the other did not touch
    a.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Studio Pro'), notes: 'only A' }));
    b.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Tune'), notes: 'only B' }));

    const first = a.send(b);
    expect(first.preview.result.counts).toEqual({ added: 0, changed: 1, deleted: 0, conflicts: 1 });
    expect(first.result.conflicts).toHaveLength(1);
    const conflict = first.result.conflicts[0];
    expect(conflict).toMatchObject({ collection: 'occurrenceOverrides', id: overrideId(rentId, '2026-12-01'), kept: 'mine' });
    expect(conflict.label).toBe('Rent, Maple Court, due 2026-12-01');
    expect((conflict.other as unknown as { status: string }).status).toBe('paid'); // A's version lost: B's is newer
    expect(b.data().occurrenceOverrides.find((o) => o.id === conflict.id)!.status).toBe('paid-elsewhere');

    const back = b.send(a);
    // A takes B's newer version; it is not a second conflict, B already saw A's
    expect(back.result.conflicts).toEqual([]);
    expect(a.data().occurrenceOverrides.find((o) => o.id === conflict.id)!.status).toBe('paid-elsewhere');
    expect(shared(a.data())).toEqual(shared(b.data()));

    // after syncing, a change on one side only is not a conflict
    a.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'A after sync' }));
    expect(a.send(b).result.conflicts).toEqual([]);
    // but a change on both sides after the sync is
    a.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'A again' }));
    b.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'B again' }));
    const third = a.send(b);
    expect(third.result.conflicts.map((c) => c.label)).toEqual(['Bill: Rent, Maple Court']);
    expect(bill(b.data(), 'Rent').notes).toBe('B again');
  });

  test('"keep the other version" switches one conflict and travels back', async () => {
    const { a, b } = await two();
    a.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'A says' }));
    b.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'B says' }));
    const { result } = a.send(b);
    expect(bill(b.data(), 'Rent').notes).toBe('B says');
    b.store.update((d) => keepOther(d, result.conflicts[0]));
    expect(bill(b.data(), 'Rent')).toMatchObject({ notes: 'A says', updatedBy: b.data().device.id });
    b.send(a);
    expect(bill(a.data(), 'Rent').notes).toBe('A says');
    expect(shared(a.data())).toEqual(shared(b.data()));
  });

  test('merging the same file twice changes nothing', async () => {
    const { a, b } = await two();
    a.store.update((d) => upsert(d, 'transactions', tx('one', -1000, 'a')));
    a.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'edited' }));
    const text = a.store.makeBackup().text;
    const first = b.store.preview(text);
    if (!first.ok) throw new Error(first.error);
    b.store.merge(first.file);
    const after = shared(b.data());
    const second = b.store.preview(text);
    if (!second.ok) throw new Error(second.error);
    expect(second.result.counts).toEqual({ added: 0, changed: 0, deleted: 0, conflicts: 0 });
    b.store.merge(second.file);
    expect(shared(b.data())).toEqual(after);
  });

  test('A to B to A converges to identical data', async () => {
    const { a, b } = await two();
    const rentId = bill(a.data(), 'Rent').id;
    a.store.update((d) => upsert(d, 'transactions', tx('a1', -1000, 'a')));
    a.store.update((d) => upsert(d, 'goals', { ...d.goals[0], savedCents: 5000 }));
    a.store.update((d) => setOccurrenceStatus(d, rentId, '2026-12-01', 'paid', { cents: 150000, date: '2026-12-01' }));
    b.store.update((d) => upsert(d, 'transactions', tx('b1', -2000, 'b')));
    b.store.update((d) => remove(d, 'goals', d.goals[3].id));
    b.store.update((d) => setOccurrenceStatus(d, rentId, '2026-12-01', 'skipped'));
    b.store.update((d) => upsert(d, 'accounts', { ...d.accounts[0], balanceCents: 99900, balanceAsOf: '2026-11-29T12:00' }));
    a.send(b);
    b.send(a);
    expect(shared(a.data())).toEqual(shared(b.data()));
    expect(a.data().goals).toHaveLength(3);
    expect(a.data().transactions.map((t) => t.id).sort()).toEqual(['a1', 'b1']);
    expect(forecast(a.data(), '2026-11-29')).toEqual(forecast(b.data(), '2026-11-29'));
    // settings and identity stay per device
    expect(a.data().device.name).toBe('Alex’s iPhone');
    expect(b.data().device.name).toBe('Sam’s iPhone');
    expect(Object.values(a.data().sync.peers).map((p) => p.name)).toEqual(['Sam’s iPhone']);
    expect(Object.values(b.data().sync.peers).map((p) => p.name)).toEqual(['Alex’s iPhone']);
  });

  test('the Home Account balance keeps the newer as-of time, whichever was typed last', async () => {
    const { a, b } = await two();
    // A types an older statement later; B has the fresher balance
    b.store.update((d) => upsert(d, 'accounts', { ...d.accounts[0], balanceCents: 50000, balanceAsOf: '2026-11-29T18:00' }));
    a.store.update((d) => upsert(d, 'accounts', { ...d.accounts[0], balanceCents: 40000, balanceAsOf: '2026-11-29T09:00' }));
    a.send(b);
    expect(b.data().accounts[0]).toMatchObject({ balanceCents: 50000, balanceAsOf: '2026-11-29T18:00' });
    b.send(a);
    expect(a.data().accounts[0]).toMatchObject({ balanceCents: 50000, balanceAsOf: '2026-11-29T18:00' });
  });

  test('the shared forecast settings merge (newer wins); each device keeps its own reminder', async () => {
    const { a, b } = await two();
    b.store.updateDevice((d) => ({ ...d, settings: { ...d.settings, reminder: { on: false, days: 3, changes: 9 } } }));
    a.store.update((d) => ({ ...d, settings: { ...d.settings, cushionCents: 30000, includeEveryday: false } }));
    a.send(b);
    expect(b.data().settings).toMatchObject({ cushionCents: 30000, includeEveryday: false, reminder: { on: false, days: 3, changes: 9 } });
    // an older edit does not win
    b.store.update((d) => ({ ...d, settings: { ...d.settings, cushionCents: 5000 } }));
    a.send(b);
    expect(b.data().settings.cushionCents).toBe(5000);
    b.send(a);
    expect(a.data().settings.cushionCents).toBe(5000);
    expect(a.data().settings.reminder).toEqual({ on: true, days: 7, changes: 25 });
  });
});

describe('replace', () => {
  test('this device becomes an exact copy of the file, and gets a backup to undo with', async () => {
    const { a, b } = await two();
    a.store.update((d) => upsert(d, 'transactions', tx('a1', -1000, 'a')));
    b.store.update((d) => upsert(d, 'transactions', tx('b1', -2000, 'b')));
    b.store.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'B only' }));
    const before = shared(b.data());
    const parsed = parseBackup(a.store.makeBackup().text);
    if (!parsed.ok) throw new Error(parsed.error);
    const undo = b.store.replace(parsed.file);
    expect(shared(b.data())).toEqual(shared(parsed.file.data));
    expect(shared(b.data())).toEqual(shared(a.data()));
    expect(b.data().settings).toEqual(a.data().settings);
    expect(b.data().device.name).toBe('Sam’s iPhone');
    // undo: replace with the automatic backup
    const back = parseBackup(undo.text);
    if (!back.ok) throw new Error(back.error);
    b.store.replace(back.file);
    expect(shared(b.data())).toEqual(before);
  });
});

describe('backup files', () => {
  test('export, then import (replace) on an empty device, round-trips to identical data', async () => {
    const { a } = await two();
    a.store.update((d) => upsert(d, 'transactions', tx('keep', -1234, 'milk')));
    a.store.update((d) => setOccurrenceStatus(d, bill(d, 'Rent').id, '2026-12-01', 'paid', { cents: 150000, date: '2026-12-01' }));
    const before = structuredClone(a.data());
    const { text, fileName } = a.store.makeBackup();
    expect(fileName).toMatch(/^house-budget-alexs-iphone-2026-11-29-\d{4}\.json$/);
    // a brand-new device holds nothing until the file is received
    const empty = new Store(memoryStorage());
    expect(await empty.init()).toEqual({ fresh: true });
    expect(empty.get()!.transactions).toEqual([]);
    const preview = empty.preview(text);
    if (!preview.ok) throw new Error(preview.error);
    empty.replace(preview.file);
    const mine = { device: null, sync: null, remote: null };
    expect({ ...empty.get()!, ...mine, settings: sharedSettings(empty.get()!.settings) }).toEqual({ ...before, ...mine, settings: sharedSettings(before.settings) });
    // and back onto the device it came from
    const parsed = parseBackup(text);
    if (!parsed.ok) throw new Error(parsed.error);
    a.store.update((d) => ({ ...d, transactions: [] }));
    a.store.replace(parsed.file);
    expect({ ...a.data(), sync: null }).toEqual({ ...before, sync: null });
  });
  test('the file carries the schema version, the device and the time', () => {
    const data = { ...seed(), device: { id: 'devx', name: 'Sam’s iPhone' } };
    const file = JSON.parse(serializeBackup(data, '2026-11-30T03:15:00.000Z'));
    expect([file.app, file.schemaVersion, file.deviceId, file.deviceName, file.exportedAt]).toEqual([
      'house-budget', SCHEMA_VERSION, 'devx', 'Sam’s iPhone', '2026-11-30T03:15:00.000Z',
    ]);
    expect(backupFileName('Sam’s iPhone', '2026-11-30T03:15:00.000Z')).toBe('house-budget-sams-iphone-2026-11-29-2015.json');
    expect(backupFileName('', '2026-11-30T03:15:00.000Z')).toBe('house-budget-device-2026-11-29-2015.json');
  });
  test('bad files are refused', async () => {
    const { a } = await two();
    for (const text of [
      'not json', '{"app":"something-else","data":{}}',
      JSON.stringify({ app: 'house-budget', schemaVersion: SCHEMA_VERSION + 1, data: { ...seed(), schemaVersion: SCHEMA_VERSION + 1 } }),
      JSON.stringify({ app: 'house-budget', schemaVersion: 1, data: { accounts: [] } }),
    ]) {
      expect(a.store.preview(text).ok).toBe(false);
    }
  });
});

describe('older backups (version 1, no device name) still import', () => {
  const text = readFileSync('tests/fixtures/v1-export.json', 'utf8');
  test('it parses, with ids aligned to the current data’s ids and everything stamped', () => {
    const parsed = parseBackup(text, seed());
    if (!parsed.ok) throw new Error(parsed.error);
    const { data, deviceName, exportedAt } = parsed.file;
    expect(deviceName).toBe('');
    expect(exportedAt).toBe('2026-11-29T05:47:00.000Z');
    expect(data.schemaVersion).toBe(SCHEMA_VERSION);
    const fresh = seed();
    expect(data.obligations.map((o) => o.id)).toEqual(fresh.obligations.map((o) => o.id));
    expect(data.streams.map((s) => s.id)).toEqual(fresh.streams.map((s) => s.id));
    expect(data.categories.map((c) => c.id)).toEqual(fresh.categories.map((c) => c.id));
    expect(data.payOverrides.map((o) => o.id).sort()).toEqual(fresh.payOverrides.map((o) => o.id).sort());
    expect(data.occurrenceOverrides.map((o) => o.id).sort()).toEqual(fresh.occurrenceOverrides.map((o) => o.id).sort());
    for (const key of ['obligations', 'streams', 'categories', 'goals', 'payOverrides'] as const) {
      for (const r of data[key]) expect(r.updatedAt).toBe(SEED_STAMP);
    }
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0].updatedBy).toBe(data.device.id);
    expect(typicalTotal(data)).toBe(cents(6346));
    expect(data.tombstones).toEqual([]);
  });
  test('with no current data to line up with, it still imports: UUID ids, everything stamped', () => {
    const parsed = parseBackup(text);
    if (!parsed.ok) throw new Error(parsed.error);
    const { data } = parsed.file;
    expect(data.schemaVersion).toBe(SCHEMA_VERSION);
    const fresh = seed();
    for (const key of ['accounts', 'streams', 'obligations', 'goals', 'categories', 'payOverrides', 'occurrenceOverrides', 'transactions'] as const) {
      // the two built-in categories are added by the migration
      expect(data[key]).toHaveLength(key === 'transactions' ? 1 : fresh[key].length);
      for (const r of data[key]) {
        expect(isUuid(r.id), `${key} ${r.id}`).toBe(true);
        expect(r.updatedAt).toBe('2026-11-29T05:47:00.000Z');
        expect(r.updatedBy).toBe(data.device.id);
      }
    }
    expect(new Set(data.obligations.map((o) => o.id)).size).toBe(data.obligations.length);
    expect(isUuid(data.device.id)).toBe(true);
    // every link still points at a record in the file
    for (const o of data.occurrenceOverrides) expect(data.obligations.some((b) => b.id === o.obligationId)).toBe(true);
    for (const o of data.payOverrides) expect(data.streams.some((x) => x.id === o.streamId)).toBe(true);
    expect(data.categories.some((c) => c.id === data.transactions[0].categoryId)).toBe(true);
    expect(data.obligations.map((o) => o.name)).toEqual(fresh.obligations.map((o) => o.name));
    expect(data.obligations.map((o) => o.amountStatus)).toEqual(fresh.obligations.map((o) => o.amountStatus));
    expect(typicalTotal(data)).toBe(cents(6346));
    expect(data.tombstones).toEqual([]);
  });
  test('it merges into a fresh device without duplicating anything', async () => {
    const { a } = await two();
    const preview = a.store.preview(text);
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.result.counts).toEqual({ added: 1, changed: 0, deleted: 0, conflicts: 0 });
    a.store.merge(preview.file);
    const d: AppData = a.data();
    expect(d.obligations).toHaveLength(seed().obligations.length);
    expect(d.categories).toHaveLength(seed().categories.length);
    expect(d.transactions.map((t) => [t.amountCents, t.note])).toEqual([[-1234, 'backup test']]);
  });
  test('it can also replace', async () => {
    const { a } = await two();
    const parsed = parseBackup(text, a.data());
    if (!parsed.ok) throw new Error(parsed.error);
    a.store.replace(parsed.file);
    expect(a.data().transactions).toHaveLength(1);
    expect(a.data().accounts[0].balanceCents).toBe(41235);
  });
});

test('merging backup files keeps one match per row even if two devices used different IDs', async () => {
  const { a, b } = await two();
  const row = tx(randomId(), -875, 'Market');
  const target = { type: 'bill' as const, obligationId: bill(a.data(), 'Rent').id, dueDate: row.date };
  const first = { id: randomId(), rowId: row.id, target };
  const last = { ...first, id: randomId(), target: { ...target, dueDate: '2026-12-01' } };
  for (const [phone, match] of [[a, first], [b, last]] as const) {
    phone.store.update((d) => ({ ...d, transactions: [row], matches: [match] }));
  }
  a.send(b);
  b.send(a);
  for (const phone of [a, b]) {
    expect(phone.data().matches.map((m) => m.id)).toEqual([last.id]);
    expect(phone.data().tombstones.some((t) => t.collection === 'matches' && t.id === first.id)).toBe(true);
  }
});
