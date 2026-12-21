import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { randomId, remove, setOccurrenceStatus, setPayDate, upsert } from '../src/lib/actions';
import { parseBackup } from '../src/lib/backup';
import { unmatch } from '../src/lib/match';
import { emptyData } from '../src/lib/empty';
import {
  conflictCount, enqueueAll, heldConflicts, linkHousehold, resolveConflicts, tableRecords, waitingCount,
} from '../src/lib/remote/engine';
import { fromRow, TABLES, toRow, type Rec, type Row } from '../src/lib/remote/rows';
import { isRoutineWait, statusLine, Syncer } from '../src/lib/remote/syncer';
import { memoryStorage } from '../src/lib/storage';
import { Store } from '../src/lib/store';
import { contentKey, sameContent, shared, sharedSettings } from '../src/lib/sync';
import { SEED_STAMP, SYNC_TABLES, type AppData, type Transaction } from '../src/lib/types';
import { tabPeriod } from '../src/lib/tabs';
import { addTip, releaseTips, setTipsTarget, undoRelease } from '../src/lib/tips';
import { isUuid } from '../src/lib/uuid';
import { FakeRemote } from './fakeRemote';
import { bill, seed } from './helpers';

const START = Date.parse('2026-12-01T16:00:00.000Z');
interface Clock { t: number }

/** A signed-in device: its own storage and clock, linked to the household. */
async function device(name: string, remote: FakeRemote, clock: Clock, initial: AppData | null = null, link = true) {
  const now = () => new Date(START + clock.t++ * 1000).toISOString();
  const id = randomId();
  const start = initial ? { ...structuredClone(initial), device: { id, name } } : { ...emptyData(id, now()), device: { id, name } };
  const store = new Store(memoryStorage(start), now);
  await store.init();
  if (link) store.applyRemote((d) => linkHousehold(d, remote.householdId));
  const io = { get: () => store.get()!, apply: (fn: (d: AppData) => AppData) => store.applyRemote(fn) };
  const syncer = new Syncer(io, remote, now);
  return { store, syncer, sync: () => syncer.sync(), data: () => store.get()!, update: (fn: (d: AppData) => AppData) => store.update(fn) };
}
type Device = Awaited<ReturnType<typeof device>>;

/** The household as it stands after the first device uploaded the starting data and a second one joined. */
async function household() {
  const remote = new FakeRemote();
  const clock = { t: 0 };
  const a = await device('Phone A', remote, clock, seed());
  a.store.applyRemote(enqueueAll);
  await a.sync();
  const b = await device('Phone B', remote, clock);
  await b.sync();
  await a.sync();
  return { remote, clock, a, b };
}
const tx = (id: string, amountCents: number, note: string): Transaction => ({ id, date: '2026-12-02', amountCents, note });
const both = (d: AppData) => ({ shared: shared(d), settings: contentKey(sharedSettings(d.settings)) });
const settle = async (...devices: Device[]) => { for (const d of [...devices, ...devices]) await d.sync(); };

describe('rows', () => {
  test('every record survives the trip to a database row and back, flags and all', () => {
    let data: AppData = { ...seed(), remote: { ...seed().remote, householdId: 'household-test' } };
    const rent = bill(data, 'Rent');
    data = upsert(data, 'transactions', {
      id: randomId(), date: '2026-12-02', amountCents: -4321, note: 'n', description: 'CARD #### SHOP', source: 'import',
      accountNickname: data.accounts[0].nickname, dedupeKey: 'k', batch: 'b', noMatch: true, categoryId: data.categories[0].id,
    });
    data = {
      ...data,
      matches: [{ id: randomId(), rowId: data.transactions[0].id, target: { type: 'bill', obligationId: rent.id, dueDate: '2026-12-01' }, keepManual: true },
        { id: randomId(), rowId: randomId(), target: { type: 'pay', streamId: data.streams[0].id, datedDate: '2026-12-04' } }],
      tips: [{ id: randomId(), workDate: '2026-12-05', cents: 2350, note: 'Busy night' }, { id: randomId(), workDate: '2026-12-06', cents: 0, note: '' }],
      categoryRules: [{ id: randomId(), contains: 'SHOP', categoryId: data.categories[0].id, order: 0 }],
      importMappings: [{ id: randomId(), name: 'Layout', bankNickname: 'Bank', columns: { date: 'Date', description: 'Memo', debit: 'Out', credit: 'In', flipSign: true }, headers: ['Date', 'Memo', 'Out', 'In'], dateFormat: 'M/D/YYYY', lastUsed: '2026-12-02', uses: 3 }],
    };
    let checked = 0;
    for (const table of SYNC_TABLES) {
      for (const rec of tableRecords(data, table)) {
        const row = { ...toRow(table, rec, 'household-test'), server_updated_at: '2027-01-01T00:00:00+00:00' } as Row;
        // the database hands a wall time back with seconds
        if (typeof row.balance_as_of === 'string') row.balance_as_of = `${row.balance_as_of}:00`;
        const back = fromRow(table, row).record!;
        expect(sameContent(back, rec), `${table} ${rec.id}`).toBe(true);
        expect(back.updatedAt).toBe(rec.updatedAt ?? SEED_STAMP);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(80);
    // estimate and confirm flags are plain columns
    const estimate = data.obligations.find((o) => o.amountStatus === 'estimate')!;
    expect(toRow('obligations', estimate as unknown as Rec, 'h')).toMatchObject({ amount_status: 'estimate' });
    const confirm = data.obligations.find((o) => o.confirmNote)!;
    expect(toRow('obligations', confirm as unknown as Rec, 'h').confirm_note).toBe(confirm.confirmNote);
  });

  test('every column the app writes exists in the database schema, and no identifier column does', () => {
    // the first script, plus the later ones that add a whole table
    const sql = ['0001_house_budget.sql', '0005_tips_log.sql', '0009_tips_into_tab.sql'].map((f) => readFileSync(`supabase/sql/${f}`, 'utf8')).join('\n');
    for (const table of SYNC_TABLES) {
      const spec = TABLES[table];
      const body = new RegExp(`create table (?:if not exists )?house_budget\\.${spec.name} \\(([\\s\\S]*?)\\n\\);`).exec(sql)?.[1];
      expect(body, spec.name).toBeTruthy();
      const columns = new Set(body!.split('\n').map((line) => line.trim().split(' ')[0]));
      // columns added by later scripts
      for (const later of ['supabase/sql/0003_bill_plans.sql', 'supabase/sql/0006_fee_accepted.sql', 'supabase/sql/0007_running_tab.sql', 'supabase/sql/0008_bought_at.sql', 'supabase/sql/0009_tips_into_tab.sql', 'supabase/sql/0011_health.sql']) {
        const added = new RegExp(`alter table house_budget\\.${spec.name}\\n([\\s\\S]*?);`).exec(readFileSync(later, 'utf8'))?.[1] ?? '';
        for (const m of added.matchAll(/add column (?:if not exists )?([a-z_]+)/g)) columns.add(m[1]);
      }
      const sample = toRow(table, { id: 'x' } as Rec, 'h');
      for (const column of Object.keys(sample)) expect(columns.has(column), `${spec.name}.${column}`).toBe(true);
      for (const column of ['id', 'household_id', 'updated_at', 'updated_by', 'server_updated_at', 'deleted_at']) expect(columns.has(column), `${spec.name}.${column}`).toBe(true);
      for (const column of columns) expect(column).not.toMatch(/account_?(number|id)|routing|card|last_?4|ticket|connection|iban/i);
    }
    expect(sql).toMatch(/enable row level security/);
    expect(sql).not.toMatch(/\bto anon\b/);
    // the project is shared: nothing may be created, changed or dropped outside our two schemas
    expect(sql).not.toMatch(/\bpublic\./);
    const code = sql.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\b(drop|truncate|delete from|update [a-z_.]+ set|alter (function|policy|role|database|default|schema)|alter table (?!house_budget\.))\b/i);
    for (const m of code.matchAll(/\b(?:on|table|function|schema|from|into|join) ([a-z_]+)\.[a-z_%I]+/g)) expect(['house_budget', 'house_budget_private', 'auth', 'old', 'new', 'm']).toContain(m[1]); // old, new and m are row aliases
    expect([...sql.matchAll(/auth\.[a-z_]+/g)].map((m) => m[0]).sort()).toEqual(['auth.uid', 'auth.users']); // read only: a foreign key and the signed-in id
    expect(sql.trim().startsWith('--')).toBe(true);
    // the paste-in access test covers every data table and always undoes itself
    const rls = readFileSync('supabase/sql/rls-test.sql', 'utf8');
    for (const table of SYNC_TABLES) expect(rls, TABLES[table].name).toContain(`"${TABLES[table].name}":`);
    expect(rls.trim().endsWith('$$;')).toBe(true);
    expect(rls).toMatch(/raise exception 'RLS TEST: % passed/);
    expect(rls.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')).not.toMatch(/\bpublic\.|\bcommit\b|insert into auth|update auth|delete from auth/);
    expect(sql).toMatch(/\nbegin;\n[\s\S]*\ncommit;\s*$/);
    // later scripts keep to the same rules
    const later = readFileSync('supabase/sql/0003_bill_plans.sql', 'utf8');
    const laterCode = later.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
    expect(laterCode).not.toMatch(/\bpublic\.|\b(drop|truncate|delete from|update [a-z_.]+ set)\b/i);
    expect(laterCode).not.toMatch(/alter table (?!house_budget\.)/);
    expect(later).toMatch(/\nbegin;\n[\s\S]*\ncommit;\s*$/);
  });
});

describe('first upload and a second device', () => {
  test('one device uploads, the other gets the same data, estimate and confirm flags included', async () => {
    const { remote, a, b } = await household();
    expect(waitingCount(a.data())).toBe(0);
    expect(both(b.data())).toEqual(both(a.data()));
    expect(b.data().obligations.filter((o) => o.amountStatus !== 'confirmed').map((o) => [o.name, o.amountStatus, o.confirmNote]))
      .toEqual(a.data().obligations.filter((o) => o.amountStatus !== 'confirmed').map((o) => [o.name, o.amountStatus, o.confirmNote]));
    expect(b.data().streams.every((s) => s.amountStatus === 'estimate')).toBe(true);
    expect(remote.live('obligations')).toHaveLength(a.data().obligations.length);
    expect(remote.live('snapshot')).toHaveLength(1);
    expect(remote.live('settings')).toHaveLength(1);
    // each learns the other's name
    expect(Object.values(b.data().remote.devices)).toEqual(['Phone A']);
    expect(Object.values(a.data().remote.devices)).toEqual(['Phone B']);
    for (const row of remote.rows.values()) expect(row.household_id).toBe('household-test');
  });

  test('syncing again changes nothing and writes nothing', async () => {
    const { remote, a, b } = await household();
    const before = JSON.stringify([...remote.rows.entries()]);
    remote.calls = [];
    await settle(a, b);
    expect(JSON.stringify([...remote.rows.entries()])).toBe(before);
    expect(remote.calls.filter((c) => /upsert|markDeleted/.test(c))).toEqual([]);
  });
});

describe('edits travel', () => {
  test('an edit, an add and a delete on one device show up on the other', async () => {
    const { remote, a, b } = await household();
    const rent = bill(a.data(), 'Rent');
    a.update((d) => upsert(d, 'obligations', { ...rent, notes: 'changed on A' }));
    a.update((d) => upsert(d, 'transactions', tx(randomId(), -1500, 'coffee')));
    const gone = a.data().goals[0];
    a.update((d) => remove(d, 'goals', gone.id));
    await a.sync();
    await b.sync();
    expect(bill(b.data(), 'Rent').notes).toBe('changed on A');
    expect(b.data().transactions.map((t) => t.note)).toEqual(['coffee']);
    expect(b.data().goals.some((g) => g.id === gone.id)).toBe(false);
    // the delete is a mark in the database and a tombstone on both devices
    expect([...remote.rows.values()].find((r) => r.id === gone.id)?.deleted_at).toBeTruthy();
    expect(b.data().tombstones.map((t) => t.id)).toContain(gone.id);
    expect(both(b.data())).toEqual(both(a.data()));
  });

  test('the shared forecast settings and the typical month travel; the reminder does not', async () => {
    const { a, b } = await household();
    a.update((d) => ({ ...d, settings: { ...d.settings, cushionCents: 25000 }, snapshot: { ...d.snapshot, altNote: 'edited' } }));
    a.store.updateDevice((d) => ({ ...d, settings: { ...d.settings, reminder: { on: false, days: 2, changes: 5 } } }));
    expect(waitingCount(a.data())).toBe(2);
    await settle(a, b);
    expect(b.data().settings.cushionCents).toBe(25000);
    expect(b.data().snapshot.altNote).toBe('edited');
    expect(b.data().settings.reminder).toEqual({ on: true, days: 7, changes: 25 });
  });

  test('a deleted record that is added back comes back everywhere', async () => {
    const { a, b } = await household();
    const goal = a.data().goals[0];
    a.update((d) => remove(d, 'goals', goal.id));
    await settle(a, b);
    b.update((d) => upsert(d, 'goals', { ...goal, name: 'Back again' }));
    await settle(b, a);
    expect(a.data().goals.find((g) => g.id === goal.id)?.name).toBe('Back again');
    expect(a.data().tombstones.some((t) => t.id === goal.id)).toBe(false);
  });
});

describe('tips into a spending tab travel like everything else', () => {
  test('a tip, a release, its undo and the picked tab reach the other phone', async () => {
    const { remote, a, b } = await household();
    const tab = { ...bill(a.data(), 'Rent'), id: randomId(), name: 'Snacks', kind: 'expense' as const, schedule: { type: 'weekly' as const, date: '2026-12-04' }, startDate: '2026-12-04', tabFrom: '2026-12-04' };
    const tipId = randomId();
    a.update((d) => setTipsTarget(upsert(d, 'obligations', tab), tab.id));
    a.update((d) => addTip(d, { workDate: '2026-11-20', cents: 2000, fromPaycheck: true, tabId: tab.id }, tipId));
    const today = '2026-12-05';
    a.update((d) => {
      const next = releaseTips(d, tab.id, { cents: 800, note: 'Lunch' }, today);
      if (typeof next === 'string') throw new Error(next);
      return next;
    });
    await settle(a, b);
    expect(b.data().settings.tipsTabId).toBe(tab.id);
    expect(b.data().tips.find((t) => t.id === tipId)).toMatchObject({ cents: 2000, fromPaycheck: true, tabId: tab.id });
    expect(b.data().tipReleases).toHaveLength(1);
    expect(b.data().tipReleases[0]).toMatchObject({ tabId: tab.id, date: today, cents: 800, note: 'Lunch' });
    // both phones work out the same tab
    expect(tabPeriod(b.data(), tab.id, today)).toEqual(tabPeriod(a.data(), tab.id, today));
    expect(tabPeriod(b.data(), tab.id, today)).toMatchObject({ tipsLandedCents: 2000, tipsReleasedCents: 800, tipsLeftCents: 1200 });
    const row = [...remote.rows.entries()].find(([k]) => k.startsWith('tip_releases/'))![1];
    expect(row).toMatchObject({ tab_id: tab.id, release_date: today, cents: 800, deleted_at: null });
    // the other phone undoes it: the row is marked deleted, not removed, and the first phone follows
    b.update((d) => undoRelease(d, d.tipReleases[0].id));
    await settle(b, a);
    expect(a.data().tipReleases).toEqual([]);
    expect([...remote.rows.entries()].find(([k]) => k.startsWith('tip_releases/'))![1].deleted_at).toBeTruthy();
    expect(tabPeriod(a.data(), tab.id, today)).toMatchObject({ tipsReleasedCents: 0, tipsLeftCents: 2000 });
    // picking no tab clears it for both
    a.update((d) => setTipsTarget(d, undefined));
    await settle(a, b);
    expect(b.data().settings.tipsTabId).toBeUndefined();
  });
});

describe('a device that read a row with an older copy of the app', () => {
  const DUE = '2026-12-01';
  const plan = (d: AppData, rentId: string) => d.occurrenceOverrides.find((o) => o.obligationId === rentId && o.dueDate === DUE);
  test('reads the table again after the app is updated, so the new fields arrive', async () => {
    const { a, b } = await household();
    const rent = bill(a.data(), 'Rent');
    a.update((d) => setPayDate(d, rent.id, '2026-12-01', 'put-off', '2026-12-15'));
    await a.sync();
    await b.sync();
    // what the older app left behind: the row marked as seen, the new fields dropped
    b.store.applyRemote((d) => {
      const { level: _level, ...remote } = d.remote;
      return {
        ...d, remote,
        occurrenceOverrides: d.occurrenceOverrides.map(({ planKind: _k, payDate: _p, ...rest }) => rest),
      } as AppData;
    });
    expect(plan(b.data(), rent.id)?.payDate).toBeUndefined();
    await b.sync();
    expect(plan(b.data(), rent.id)).toMatchObject({ planKind: 'put-off', payDate: '2026-12-15' });
    expect(waitingCount(b.data())).toBe(0);
    // and it stays put on the first device
    await a.sync();
    expect(plan(a.data(), rent.id)).toMatchObject({ planKind: 'put-off', payDate: '2026-12-15' });
  });

  test('a record with an edit waiting is left for the outbox', async () => {
    const { a, b } = await household();
    const rent = bill(a.data(), 'Rent');
    a.update((d) => setPayDate(d, rent.id, '2026-12-01', 'put-off', '2026-12-15'));
    await settle(a, b);
    b.store.applyRemote((d) => { const { level: _level, ...remote } = d.remote; return { ...d, remote } as AppData; });
    b.update((d) => setPayDate(d, rent.id, '2026-12-01', 'put-off', '2026-12-20'));
    await settle(b, a);
    expect(plan(a.data(), rent.id)?.payDate).toBe('2026-12-20');
    expect(conflictCount(b.data())).toBe(0);
  });
});

describe('the outbox', () => {
  test('offline edits queue in order, say how many are waiting, and send on reconnect', async () => {
    const { remote, a, b } = await household();
    remote.online = false;
    const rent = bill(a.data(), 'Rent');
    a.update((d) => upsert(d, 'transactions', tx(randomId(), -700, 'first')));
    a.update((d) => upsert(d, 'obligations', { ...rent, notes: 'second' }));
    a.update((d) => upsert(d, 'accounts', { ...d.accounts[0], balanceCents: 4242 }));
    a.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'second, again' })); // same record: still one entry
    expect(a.data().remote.outbox.map((e) => e.table)).toEqual(['transactions', 'obligations', 'accounts']);
    await a.sync();
    expect(a.syncer.getStatus().phase).toBe('offline');
    expect(waitingCount(a.data())).toBe(3);
    expect(statusLine(a.data(), a.syncer.getStatus())).toBe('Offline · 3 changes waiting to sync');
    // offline is said straight away, never held back as a routine wait
    expect(isRoutineWait(a.data(), a.syncer.getStatus())).toBe(false);
    expect(isRoutineWait(a.data(), { phase: 'syncing' })).toBe(true);
    expect(isRoutineWait(a.data(), { phase: 'idle' })).toBe(true);
    expect(isRoutineWait(a.data(), { phase: 'error', error: 'x' })).toBe(false);
    // the edits are already in the cache
    expect(bill(a.data(), 'Rent').notes).toBe('second, again');

    // a retry while still offline changes nothing
    await a.sync();
    expect(waitingCount(a.data())).toBe(3);

    remote.online = true;
    remote.calls = [];
    await a.sync();
    expect(a.syncer.getStatus().phase).toBe('idle');
    expect(waitingCount(a.data())).toBe(0);
    expect(statusLine(a.data(), a.syncer.getStatus())).toBe('');
    expect(isRoutineWait(a.data(), a.syncer.getStatus())).toBe(false);
    // sent in table order, one write per table
    expect(remote.calls.filter((c) => c.startsWith('upsert'))).toEqual(['upsert accounts 1', 'upsert obligations 1', 'upsert transactions 1']);
    await b.sync();
    expect(both(b.data())).toEqual(both(a.data()));
  });

  test('the queue survives closing the app', async () => {
    const remote = new FakeRemote();
    const clock = { t: 0 };
    const storage = memoryStorage({ ...seed(), device: { id: randomId(), name: 'Phone A' } });
    const first = new Store(storage, () => new Date(START + clock.t++ * 1000).toISOString());
    await first.init();
    first.applyRemote((d) => linkHousehold(d, remote.householdId));
    first.update((d) => upsert(d, 'transactions', tx(randomId(), -900, 'kept')));
    await first.flush();
    const second = new Store(storage);
    await second.init();
    expect(second.get()!.remote.outbox.map((e) => e.table)).toEqual(['devices', 'transactions']);
  });

  test('sending twice is harmless: a write that landed but whose reply was lost is not duplicated', async () => {
    const { remote, a, b } = await household();
    a.update((d) => upsert(d, 'transactions', tx(randomId(), -1100, 'once')));
    const real = remote.upsert.bind(remote);
    let failed = false;
    remote.upsert = async (table, rows) => {
      const result = await real(table, rows);
      if (!failed && table === 'transactions') { failed = true; throw new TypeError('Failed to fetch'); }
      return result;
    };
    await a.sync();
    expect(a.syncer.getStatus().phase).toBe('offline');
    expect(waitingCount(a.data())).toBe(1);
    expect(remote.live('transactions')).toHaveLength(1); // it did land
    await a.sync();
    expect(waitingCount(a.data())).toBe(0);
    expect(remote.live('transactions')).toHaveLength(1);
    await b.sync();
    expect(b.data().transactions.map((t) => t.note)).toEqual(['once']);
  });

  test('an edit made while a send is in flight is not lost', async () => {
    const { remote, a, b } = await household();
    const id = randomId();
    a.update((d) => upsert(d, 'transactions', tx(id, -100, 'v1')));
    remote.beforeWrite = () => a.update((d) => upsert(d, 'transactions', tx(id, -200, 'v2')));
    await a.sync();
    await a.sync();
    expect(waitingCount(a.data())).toBe(0);
    await b.sync();
    expect(b.data().transactions.map((t) => [t.amountCents, t.note])).toEqual([[-200, 'v2']]);
  });

  test('a device whose clock is behind can still save its edit', async () => {
    const { remote, a, b } = await household();
    const rent = bill(a.data(), 'Rent');
    a.update((d) => upsert(d, 'obligations', { ...rent, notes: 'from A' }));
    await settle(a, b);
    // B's clock is a day behind
    const slow = new Store(memoryStorage(b.data()), () => new Date(START - 24 * 3600 * 1000).toISOString());
    await slow.init();
    slow.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'from slow B' }));
    const syncer = new Syncer({ get: () => slow.get()!, apply: (fn) => slow.applyRemote(fn) }, remote, () => new Date(START - 24 * 3600 * 1000).toISOString());
    await syncer.sync();
    expect(waitingCount(slow.get()!)).toBe(0);
    await a.sync();
    expect(bill(a.data(), 'Rent').notes).toBe('from slow B');
  });
});

describe('two devices change the same record', () => {
  test('different fields: both changes are kept, no question asked', async () => {
    const { a, b } = await household();
    a.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'note from A' }));
    b.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), lateFeeCents: 7500 }));
    await a.sync();
    await b.sync();
    expect(conflictCount(b.data())).toBe(0);
    await a.sync();
    for (const d of [a, b]) expect(bill(d.data(), 'Rent')).toMatchObject({ notes: 'note from A', lateFeeCents: 7500 });
  });

  test('the same field: a real conflict, held for my choice, with nothing chosen for me', async () => {
    const { remote, a, b } = await household();
    const rentId = bill(a.data(), 'Rent').id;
    a.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), amountCents: 111100 }));
    b.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), amountCents: 222200 }));
    await a.sync();
    await b.sync();
    expect(conflictCount(b.data())).toBe(1);
    expect(waitingCount(b.data())).toBe(0);
    expect(statusLine(b.data(), b.syncer.getStatus())).toBe('1 change needs your choice');
    // a choice to make is shown at once
    expect(isRoutineWait(b.data(), b.syncer.getStatus())).toBe(false);
    // nothing was chosen: B still shows its own, the database still has A's
    expect(bill(b.data(), 'Rent').amountCents).toBe(222200);
    expect(remote.rows.get(`obligations/${rentId}`)?.amount_cents).toBe(111100);
    const [conflict] = heldConflicts(b.data());
    expect(conflict).toMatchObject({ collection: 'obligations', id: rentId, mineDevice: 'Phone B', theirsDevice: 'Phone A' });
    const amount = (r: unknown) => (r as { amountCents: number }).amountCents;
    expect([amount(conflict.mine), amount(conflict.theirs)]).toEqual([222200, 111100]);
    // syncing again does not settle it either
    await settle(a, b);
    expect(conflictCount(b.data())).toBe(1);
    expect(bill(a.data(), 'Rent').amountCents).toBe(111100);
  });

  test('choosing theirs takes the database version; choosing mine sends this device’s', async () => {
    for (const choice of ['theirs', 'mine'] as const) {
      const { a, b } = await household();
      const rentId = bill(a.data(), 'Rent').id;
      a.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), amountCents: 111100 }));
      b.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), amountCents: 222200 }));
      await a.sync();
      await b.sync();
      b.store.applyRemote((d) => resolveConflicts(d, { [`obligations/${rentId}`]: choice }, new Date(START + 999000).toISOString()));
      expect(conflictCount(b.data())).toBe(0);
      await settle(b, a);
      const want = choice === 'mine' ? 222200 : 111100;
      expect(bill(a.data(), 'Rent').amountCents).toBe(want);
      expect(bill(b.data(), 'Rent').amountCents).toBe(want);
      expect(waitingCount(b.data())).toBe(0);
    }
  });

  test('the same field set to the same value is not a conflict', async () => {
    const { a, b } = await household();
    a.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), amountCents: 150000 }));
    b.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), amountCents: 150000 }));
    await settle(a, b);
    expect(conflictCount(b.data()) + conflictCount(a.data())).toBe(0);
    expect(waitingCount(b.data())).toBe(0);
  });

  test('deleted on one device, edited on the other: held, and either choice works', async () => {
    for (const choice of ['theirs', 'mine'] as const) {
      const { a, b } = await household();
      const goal = a.data().goals[0];
      a.update((d) => remove(d, 'goals', goal.id));
      b.update((d) => upsert(d, 'goals', { ...goal, savedCents: 5000 }));
      await a.sync();
      await b.sync();
      expect(conflictCount(b.data())).toBe(1);
      expect(heldConflicts(b.data())[0].theirs).toBeNull();
      b.store.applyRemote((d) => resolveConflicts(d, { [`goals/${goal.id}`]: choice }, new Date(START + 999000).toISOString()));
      await settle(b, a);
      expect(a.data().goals.some((g) => g.id === goal.id)).toBe(choice === 'mine');
      expect(b.data().goals.some((g) => g.id === goal.id)).toBe(choice === 'mine');
    }
  });

  test('a write that slips in between the check and the send is caught on the next round', async () => {
    const { remote, a, b } = await household();
    const rentId = bill(a.data(), 'Rent').id;
    b.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), amountCents: 222200 }));
    remote.beforeWrite = () => {
      const key = `obligations/${rentId}`;
      const row = remote.rows.get(key)!;
      remote.rows.set(key, { ...row, amount_cents: 111100, updated_at: new Date(START + 5000000).toISOString(), updated_by: a.data().device.id, server_updated_at: '2027-01-02T00:00:00.000000+00:00' });
    };
    await b.sync();
    expect(conflictCount(b.data())).toBe(1);
    expect(remote.rows.get(`obligations/${rentId}`)?.amount_cents).toBe(111100);
  });

  test('marking the same due date on both phones gives one record, not two', async () => {
    const { remote, a, b } = await household();
    const rent = bill(a.data(), 'Rent');
    const pay = (d: AppData) => setOccurrenceStatus(d, rent.id, '2026-12-01', 'paid', { cents: rent.amountCents, date: '2026-12-01' });
    a.update(pay);
    b.update(pay);
    await settle(a, b);
    expect(remote.live('occurrenceOverrides').filter((r) => r.due_date === '2026-12-01' && r.obligation_id === rent.id)).toHaveLength(1);
    expect(conflictCount(a.data()) + conflictCount(b.data())).toBe(0);
  });
});

describe('never compared before: the newer edit wins, in both directions', () => {
  test('a device that brings its own copy of the data', async () => {
    const { remote, clock, a } = await household();
    // C starts from an old copy of A's data, not yet linked, and edits two bills
    const c = await device('Laptop C', remote, clock, a.data(), false);
    c.store.applyRemote((d) => ({ ...d, remote: { cursors: {}, versions: {}, outbox: [], devices: {} } }));
    c.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'older, from C' }));
    // A edits Rent later, so A's is newer; C's edit to Studio Pro is the only one
    a.update((d) => upsert(d, 'obligations', { ...bill(d, 'Rent'), notes: 'newer, from A' }));
    c.update((d) => upsert(d, 'obligations', { ...bill(d, 'Studio Pro'), notes: 'only C changed this' }));
    await a.sync();
    c.store.applyRemote((d) => enqueueAll(linkHousehold(d, remote.householdId)));
    await settle(c, a);
    for (const d of [a, c]) {
      expect(bill(d.data(), 'Rent').notes).toBe('newer, from A');
      expect(bill(d.data(), 'Studio Pro').notes).toBe('only C changed this');
    }
    expect(conflictCount(c.data())).toBe(0);
    expect(waitingCount(c.data())).toBe(0);
    expect(remote.live('obligations')).toHaveLength(a.data().obligations.length);
  });
});

describe('backups still work as a safety net', () => {
  test('a backup made on a synced device restores into a new household, flags kept', async () => {
    const { a } = await household();
    a.update((d) => upsert(d, 'transactions', tx(randomId(), -3300, 'in the backup')));
    await a.sync();
    const backup = a.store.makeBackup();
    expect(backup.text).not.toMatch(/"remote"|outbox|household-test/);
    const parsed = parseBackup(backup.text);
    if (!parsed.ok) throw new Error(parsed.error);

    const other = new FakeRemote('household-two');
    const c = await device('New phone', other, { t: 5000 });
    c.store.replace(parsed.file);
    expect(c.data().remote.householdId).toBe('household-two');
    await c.sync();
    expect(waitingCount(c.data())).toBe(0);
    expect(shared(c.data())).toEqual(shared(a.data()));
    expect(other.live('obligations')).toHaveLength(a.data().obligations.length);
    expect(other.live('obligations').filter((r) => r.amount_status === 'estimate')).toHaveLength(a.data().obligations.filter((o) => o.amountStatus === 'estimate').length);
    expect(other.live('obligations').filter((r) => r.confirm_note).length).toBe(a.data().obligations.filter((o) => o.confirmNote).length);
    expect(other.live('transactions').map((r) => r.note)).toEqual(['in the backup']);
    for (const row of other.rows.values()) expect(row.household_id).toBe('household-two');
  });

  test('merging a received backup on a synced device sends what it changed', async () => {
    const { remote, clock, a, b } = await household();
    const lone = await device('Offline tablet', new FakeRemote('elsewhere'), clock, a.data(), false);
    lone.update((d) => upsert(d, 'transactions', tx(randomId(), -800, 'from the tablet')));
    const preview = b.store.preview(lone.store.makeBackup().text);
    if (!preview.ok) throw new Error(preview.error);
    b.store.merge(preview.file);
    expect(waitingCount(b.data())).toBe(1);
    await settle(b, a);
    expect(a.data().transactions.map((t) => t.note)).toEqual(['from the tablet']);
    expect(remote.live('transactions')).toHaveLength(1);
  });

  for (const name of ['v1-export.json', 'v3-export.json']) {
    test(`an old backup (${name}) imports and syncs with UUID ids and no duplicates`, async () => {
      const { remote, a, b } = await household();
      const preview = a.store.preview(readFileSync(`tests/fixtures/${name}`, 'utf8'));
      if (!preview.ok) throw new Error(preview.error);
      const before = a.data().obligations.length;
      a.store.merge(preview.file);
      await settle(a, b);
      expect(a.data().obligations).toHaveLength(before);
      expect(remote.live('obligations')).toHaveLength(before);
      expect(waitingCount(a.data())).toBe(0);
      for (const row of remote.rows.values()) expect(isUuid(row.id), row.id).toBe(true);
      expect(both(b.data())).toEqual(both(a.data()));
    });
  }
});

describe('duplicate match IDs for a single transaction', () => {
  test('both phones converge, retire only the older match and keep an unmatch permanent', async () => {
    const { a, b, remote } = await household();
    const row = tx(randomId(), -750, 'Market');
    const target = { type: 'bill' as const, obligationId: bill(a.data(), 'Rent').id, dueDate: row.date };
    const newer = { id: randomId(), rowId: row.id, target, updatedAt: '2026-12-04T10:00:00.000Z' };
    const older = { ...newer, id: randomId(), updatedAt: '2026-12-03T10:00:00.000Z' };
    a.update((d) => upsert(d, 'transactions', row));
    await a.sync();
    await remote.upsert('matches', [toRow('matches', newer, remote.householdId)]);
    await a.sync();
    // A stale copy arrives later on A, while B receives both in a single pull.
    await remote.upsert('matches', [toRow('matches', older, remote.householdId)]);
    await settle(b, a);
    for (const phone of [a, b]) {
      expect(phone.data().matches).toEqual([newer]);
      expect(phone.data().remote.outbox).toEqual([]);
    }
    expect(remote.live('matches').map((r) => r.id)).toEqual([newer.id]);
    expect(remote.live('transactions').map((r) => r.id)).toEqual([row.id]);
    a.update((d) => unmatch(d, row.id));
    await settle(a, b);
    expect(b.data().matches).toEqual([]);
    expect(remote.live('matches')).toEqual([]);
  });

  test('an empty incremental pull also repairs duplicates already cached', async () => {
    const { a, remote } = await household();
    const rowId = randomId();
    const target = { type: 'pay' as const, streamId: a.data().streams[0].id, datedDate: '2026-12-04' };
    const matches = [randomId(), randomId()].sort().map((id) => ({ id, rowId, target, updatedAt: SEED_STAMP }));
    await remote.upsert('matches', matches.map((m) => toRow('matches', m, remote.householdId)));
    const cursor = remote.live('matches').at(-1)!.server_updated_at;
    a.store.applyRemote((d) => ({ ...d, matches: [...matches].reverse(), remote: { ...d.remote, cursors: { ...d.remote.cursors, matches: cursor } } }));
    await a.sync();
    expect(a.data().matches).toEqual([matches[1]]);
    expect(remote.live('matches').map((m) => m.id)).toEqual([matches[1].id]);
  });
});
