// Sync with the database. The data on the device is the working copy and the
// offline cache; the database is what both of us share.
//
//  - Every edit made here goes into the outbox, and is sent when online.
//  - Changes made elsewhere are pulled in ("changed since the last pull").
//  - If the database copy of a record changed since this device last saw it:
//      different fields changed -> both changes are kept;
//      the same fields changed  -> a conflict, held until I choose.
//  - If this device never agreed with the database about a record (a backup
//    or starter import), the newer edit wins.
//
// Everything here is plain data in, plain data out, so it can be tested
// without a network.

import { collapseMatches, contentKey, describe as describeRecord, nowInstant, sameContent, type Conflict } from '../sync';
import {
  COLLECTIONS, SEED_STAMP, SYNC_TABLES,
  type AppData, type Collection, type OutboxEntry, type RemoteState, type SyncTable, type Tombstone,
} from '../types';
import { namedUuid } from '../uuid';
import { fromRow, toInstant, toRow, type Rec, type Remote, type Row } from './rows';

export const emptyRemote = (): RemoteState => ({ cursors: {}, versions: {}, outbox: [], devices: {} });
export const versionKey = (table: SyncTable, id: string): string => `${table}/${id}`;
const isCollection = (table: SyncTable): table is Collection => (COLLECTIONS as readonly string[]).includes(table);

/** The one-per-household rows get an id made from the household's. */
export const singletonId = (householdId: string, table: 'snapshot' | 'settings'): string => namedUuid(`${householdId}/${table}`);

/** A time strictly after "previous". */
const after = (now: string, previous?: string): string =>
  previous && previous >= now ? new Date(Date.parse(previous) + 1).toISOString() : now;

/** Every record of a table, as the outbox and the database see it. */
export function tableRecords(data: AppData, table: SyncTable): Rec[] {
  if (isCollection(table)) return data[table] as unknown as Rec[];
  const hid = data.remote.householdId;
  if (table === 'devices') return [{ id: data.device.id, name: data.device.name, updatedAt: data.device.updatedAt ?? SEED_STAMP, updatedBy: data.device.id }];
  if (!hid) return [];
  if (table === 'snapshot') return [{ ...data.snapshot, id: singletonId(hid, 'snapshot') }];
  const { reminder: _mine, ...shared } = data.settings;
  return [{ ...shared, id: singletonId(hid, 'settings') }];
}

export const findRecord = (data: AppData, table: SyncTable, id: string): Rec | null =>
  tableRecords(data, table).find((r) => r.id === id) ?? null;

const tombstoneOf = (data: AppData, table: SyncTable, id: string): Tombstone | undefined =>
  data.tombstones.find((t) => t.collection === table && t.id === id);

/** Puts the database's version of a record into the cache (null = deleted there). */
export function putRecord(data: AppData, table: SyncTable, id: string, record: Rec | null, meta: { at: string; by: string }): AppData {
  if (table === 'devices') {
    if (id === data.device.id) return data; // this device names itself
    const devices = { ...data.remote.devices };
    if (record) devices[id] = String(record.name ?? '');
    else delete devices[id];
    return { ...data, remote: { ...data.remote, devices } };
  }
  if (table === 'snapshot' || table === 'settings') {
    if (!record) return data;
    const { id: _id, ...rest } = record;
    return table === 'snapshot'
      ? ({ ...data, snapshot: rest } as unknown as AppData)
      : ({ ...data, settings: { ...rest, reminder: data.settings.reminder } } as unknown as AppData);
  }
  const list = data[table] as unknown as Rec[];
  const others = data.tombstones.filter((t) => !(t.collection === table && t.id === id));
  if (!record) {
    return {
      ...data,
      [table]: list.filter((r) => r.id !== id),
      tombstones: [...others, { collection: table, id, deletedAt: meta.at, deletedBy: meta.by }],
    } as AppData;
  }
  const exists = list.some((r) => r.id === id);
  return { ...data, [table]: exists ? list.map((r) => (r.id === id ? record : r)) : [...list, record], tombstones: others } as AppData;
}

const stamp = (rec: Rec | null): string => (rec ? `${rec.updatedAt ?? ''}|${rec.updatedBy ?? ''}` : 'gone');
const sameRecord = (a: Rec | null, b: Rec | null): boolean => a === b || (stamp(a) === stamp(b) && (a === null || b === null ? a === b : sameContent(a, b)));

/**
 * After an edit on this device: every record that was added, changed or
 * removed gets an outbox entry, remembering what it looked like before.
 */
export function enqueueChanges(prev: AppData, next: AppData): AppData {
  if (!next.remote.householdId) return next;
  const queued = new Set(next.remote.outbox.map((e) => versionKey(e.table, e.id)));
  const added: OutboxEntry[] = [];
  for (const table of SYNC_TABLES) {
    if (isCollection(table) && prev[table] === next[table]) continue;
    const before = new Map(tableRecords(prev, table).map((r) => [r.id, r]));
    const now = new Map(tableRecords(next, table).map((r) => [r.id, r]));
    for (const id of new Set([...before.keys(), ...now.keys()])) {
      const a = before.get(id) ?? null;
      const b = now.get(id) ?? null;
      if (sameRecord(a, b) || queued.has(versionKey(table, id))) continue;
      added.push({ table, id, base: a });
    }
  }
  return added.length ? { ...next, remote: { ...next.remote, outbox: [...next.remote.outbox, ...added] } } : next;
}

/** Joins a household: nothing is known about the database yet. */
export const linkHousehold = (data: AppData, householdId: string): AppData =>
  data.remote.householdId === householdId
    ? data
    : { ...data, remote: { ...emptyRemote(), householdId, outbox: [{ table: 'devices', id: data.device.id, base: null }] } };

/** Queues everything on this device for sending (first upload of a device's data). */
export function enqueueAll(data: AppData): AppData {
  const queued = new Set(data.remote.outbox.map((e) => versionKey(e.table, e.id)));
  const added: OutboxEntry[] = [];
  for (const table of SYNC_TABLES) {
    for (const rec of tableRecords(data, table)) {
      if (!queued.has(versionKey(table, rec.id))) added.push({ table, id: rec.id, base: null });
    }
  }
  return { ...data, remote: { ...data.remote, outbox: [...data.remote.outbox, ...added] } };
}

/** How many edits are waiting to be sent, and how many wait for a choice. */
export const waitingCount = (data: AppData): number => data.remote.outbox.filter((e) => !e.conflict).length;
export const conflictCount = (data: AppData): number => data.remote.outbox.filter((e) => e.conflict).length;

const FIELD_SKIP = new Set(['id', 'updatedAt', 'updatedBy']);
/** Top-level fields that differ between two versions of a record. */
export function changedKeys(a: Rec, b: Rec): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !FIELD_SKIP.has(k)));
  return [...keys].filter((k) => contentKey(a[k] ?? null, false) !== contentKey(b[k] ?? null, false));
}

const later = (a: string, b: string): boolean => Date.parse(a) > Date.parse(b) || (Date.parse(a) === Date.parse(b) && a > b);

type Decision =
  | { kind: 'push'; entry: OutboxEntry; seen: Rec | null; record: Rec | null; deleteAt?: string; theirs?: Rec | null; theirFields?: string[]; serverHadRow: boolean }
  | { kind: 'adopt'; entry: OutboxEntry; seen: Rec | null; theirs: Rec | null; at: string; by: string; serverAt: string }
  | { kind: 'conflict'; entry: OutboxEntry; seen: Rec | null; theirs: Rec | null; at: string; by: string; serverAt: string }
  | { kind: 'drop'; entry: OutboxEntry; seen: Rec | null };

/** What to do with one waiting edit, given the database's current copy of the record. */
export function decide(data: AppData, entry: OutboxEntry, row: Row | undefined, now: string): Decision {
  const { table, id } = entry;
  const mine = findRecord(data, table, id);
  const deletedAt = tombstoneOf(data, table, id)?.deletedAt ?? now;
  if (!row) return mine ? { kind: 'push', entry, seen: mine, record: mine, serverHadRow: false } : { kind: 'drop', entry, seen: mine };

  const server = fromRow(table, row);
  const hold = { entry, seen: mine, theirs: server.record, at: server.at, by: server.by, serverAt: server.serverAt };
  if ((mine === null && server.record === null) || (mine && server.record && sameContent(mine, server.record))) return { kind: 'adopt', ...hold };

  const known = data.remote.versions[versionKey(table, id)];
  const push = (record: Rec | null, extra: Partial<Extract<Decision, { kind: 'push' }>> = {}): Decision => ({
    kind: 'push', entry, seen: mine, serverHadRow: true,
    record: record && { ...record, updatedAt: after(record.updatedAt ?? now, server.at) },
    ...(record ? {} : { deleteAt: after(deletedAt, server.at) }),
    ...extra,
  });
  // the database still has the version this edit was based on
  if (known === row.server_updated_at) return push(mine);
  // never compared before: the newer edit wins
  if (known === undefined) return later(mine?.updatedAt ?? deletedAt, server.at) ? push(mine) : { kind: 'adopt', ...hold };

  // the database copy changed since this edit was made
  const base = entry.base as Rec | null;
  if (!mine || !server.record || !base) return { kind: 'conflict', ...hold };
  const myFields = changedKeys(base, mine);
  const theirFields = changedKeys(base, server.record);
  const clash = myFields.filter((k) => theirFields.includes(k) && contentKey(mine[k] ?? null, false) !== contentKey(server.record![k] ?? null, false));
  if (clash.length) return { kind: 'conflict', ...hold };
  // different fields: keep both changes
  const merged: Rec = { ...server.record };
  for (const k of myFields) {
    if (mine[k] === undefined) delete merged[k];
    else merged[k] = mine[k];
  }
  merged.updatedAt = after(now, server.at);
  merged.updatedBy = data.device.id;
  return push(merged, { theirs: server.record, theirFields });
}

const withEntry = (data: AppData, entry: OutboxEntry, change: ((e: OutboxEntry) => OutboxEntry) | null): AppData => ({
  ...data,
  remote: {
    ...data.remote,
    outbox: change
      ? data.remote.outbox.map((e) => (e.table === entry.table && e.id === entry.id ? change(e) : e))
      : data.remote.outbox.filter((e) => !(e.table === entry.table && e.id === entry.id)),
  },
});
const withVersion = (data: AppData, table: SyncTable, id: string, serverAt: string): AppData => ({
  ...data, remote: { ...data.remote, versions: { ...data.remote.versions, [versionKey(table, id)]: serverAt } },
});

/**
 * Records the outcome of a round of sending. The data may have been edited
 * again while the request was in flight: such a record keeps its outbox
 * entry, now based on what was just sent.
 */
export function applyDecisions(data: AppData, table: SyncTable, decisions: Decision[], written: Map<string, Row>): { data: AppData; retry: boolean } {
  let out = data;
  let retry = false;
  for (const d of decisions) {
    const { id } = d.entry;
    if (!out.remote.outbox.some((e) => e.table === table && e.id === id)) continue;
    const current = findRecord(out, table, id);
    const untouched = sameRecord(current, d.seen);
    if (d.kind === 'drop') {
      if (untouched) out = withEntry(out, d.entry, null);
    } else if (d.kind === 'conflict') {
      out = withEntry(out, d.entry, (e) => ({ ...e, conflict: { theirs: d.theirs, at: d.at, by: d.by, serverAt: d.serverAt } }));
    } else if (d.kind === 'adopt') {
      out = withVersion(out, table, id, d.serverAt);
      if (untouched) out = withEntry(putRecord(out, table, id, d.theirs, { at: d.at, by: d.by }), d.entry, null);
      else out = withEntry(out, d.entry, (e) => ({ ...e, base: d.theirs }));
    } else {
      const row = written.get(id);
      if (!row) {
        if (!d.record && !d.serverHadRow) { if (untouched) out = withEntry(out, d.entry, null); }
        else retry = true; // someone wrote in between: look again next round
        continue;
      }
      out = withVersion(out, table, id, row.server_updated_at);
      if (untouched) {
        if (d.record) out = putRecord(out, table, id, d.record, { at: d.record.updatedAt!, by: d.record.updatedBy ?? '' });
        out = withEntry(out, d.entry, null);
      } else {
        // edited again meanwhile: bring in what the other side changed, and send again from here
        if (current && d.theirs && d.theirFields?.length) {
          const next: Rec = { ...current };
          for (const k of d.theirFields) {
            if (d.theirs[k] === undefined) delete next[k];
            else next[k] = d.theirs[k];
          }
          out = putRecord(out, table, id, next, { at: next.updatedAt ?? '', by: next.updatedBy ?? '' });
        }
        out = withEntry(out, d.entry, (e) => ({ ...e, base: d.record }));
      }
    }
  }
  return { data: out, retry };
}

/** The device's data, as the engine reads and changes it. */
export interface DataIO {
  get(): AppData;
  /** A change that came from the database: saved, but not stamped and not queued. */
  apply(change: (data: AppData) => AppData): void;
}

/** Sends the waiting edits, oldest table first. Returns true when another round is needed. */
export async function flushOutbox(io: DataIO, remote: Remote, now: () => string): Promise<boolean> {
  let again = false;
  for (const table of SYNC_TABLES) {
    const snap = io.get();
    const hid = snap.remote.householdId;
    if (!hid) return false;
    const entries = snap.remote.outbox.filter((e) => e.table === table && !e.conflict);
    if (entries.length === 0) continue;
    const rows = new Map((await remote.byIds(table, entries.map((e) => e.id))).map((r) => [r.id, r]));
    const decisions = entries.map((e) => decide(snap, e, rows.get(e.id), now()));
    const written = new Map<string, Row>();
    const pushes = decisions.filter((d): d is Extract<Decision, { kind: 'push' }> => d.kind === 'push');
    const upserts = pushes.filter((d) => d.record).map((d) => toRow(table, d.record!, hid));
    const deletes = pushes.filter((d) => !d.record && d.serverHadRow).map((d) => ({ id: d.entry.id, at: d.deleteAt!, by: snap.device.id }));
    if (upserts.length) for (const r of await remote.upsert(table, upserts)) written.set(r.id, r);
    if (deletes.length) for (const r of await remote.markDeleted(table, deletes)) written.set(r.id, r);
    io.apply((d) => {
      const result = applyDecisions(d, table, decisions, written);
      again ||= result.retry;
      return result.data;
    });
  }
  return again;
}

/** Brings rows from the database into the cache. Records with a waiting edit are left for the outbox to settle. */
export function applyPulled(data: AppData, table: SyncTable, rows: Row[]): AppData {
  let out = data;
  let cursor = out.remote.cursors[table];
  const waiting = new Set(out.remote.outbox.filter((e) => e.table === table).map((e) => e.id));
  for (const row of rows) {
    if (!cursor || later(row.server_updated_at, cursor)) cursor = row.server_updated_at;
    if (waiting.has(row.id) || out.remote.versions[versionKey(table, row.id)] === row.server_updated_at) continue;
    const server = fromRow(table, row);
    out = withVersion(putRecord(out, table, row.id, server.record, { at: server.at, by: server.by }), table, row.id, row.server_updated_at);
  }
  // Wait for the whole batch, including deletes, before choosing a winner.
  // Queue only the surplus match IDs. The transaction and winner stay intact.
  if (table === 'matches') out = enqueueChanges(out, collapseMatches(out, nowInstant()));
  return cursor === out.remote.cursors[table] ? out : { ...out, remote: { ...out.remote, cursors: { ...out.remote.cursors, [table]: cursor } } };
}

/**
 * Goes up whenever a table gains columns. A device that pulled a row with an
 * older copy of the app read it without the new columns and marked it as
 * seen, so the new fields would never arrive. Each step names the tables to
 * read again from the start.
 */
export const ROW_LEVEL = 4;
const REREAD: SyncTable[][] = [
  ['occurrenceOverrides'], // 1: how a bill is being paid (another day, put off, payment plan)
  ['obligations', 'occurrenceOverrides'], // 2: running tabs on a bill; a late fee accepted for one due date
  ['transactions'], // 3: when a card purchase was made
  ['tips', 'settings'], // 4: tips that go into a spending tab, and which tab
];

/** Forgets what this device has seen of the tables that gained columns, so the next pull reads them in full. */
export function rereadAfterUpgrade(data: AppData): AppData {
  const level = data.remote.level ?? 0;
  if (level >= ROW_LEVEL) return data;
  const tables = new Set(REREAD.slice(level).flat());
  const waiting = new Set(data.remote.outbox.map((e) => versionKey(e.table, e.id)));
  const cursors = { ...data.remote.cursors };
  for (const table of tables) delete cursors[table];
  // a record with a waiting edit keeps its version: the outbox settles it against the database
  const versions = Object.fromEntries(
    Object.entries(data.remote.versions).filter(([key]) => waiting.has(key) || !tables.has(key.split('/')[0] as SyncTable)),
  );
  return { ...data, remote: { ...data.remote, cursors, versions, level: ROW_LEVEL } };
}

/** Pulls what changed in the database since the last pull. Returns how many rows came back. */
export async function pullChanges(io: DataIO, remote: Remote): Promise<number> {
  let count = 0;
  if ((io.get().remote.level ?? 0) < ROW_LEVEL) io.apply(rereadAfterUpgrade);
  for (const table of SYNC_TABLES) {
    if (!io.get().remote.householdId) return count;
    const rows = await remote.changedSince(table, io.get().remote.cursors[table]);
    count += rows.length;
    if (rows.length || table === 'matches') io.apply((d) => applyPulled(d, table, rows));
  }
  return count;
}

const TABLE_LABEL: Partial<Record<SyncTable, string>> = { snapshot: 'Typical month figures', settings: 'Forecast settings', devices: 'Device name' };

/** The held conflicts, in the shape the compare view shows. Nothing is chosen. */
export function heldConflicts(data: AppData): Conflict[] {
  return data.remote.outbox.filter((e) => e.conflict).map((e): Conflict => {
    const mine = findRecord(data, e.table, e.id);
    const theirs = e.conflict!.theirs as Rec | null;
    return {
      collection: e.table, id: e.id,
      label: isCollection(e.table) ? describeRecord(data, e.table, (mine ?? theirs) as Rec | null, e.id) : TABLE_LABEL[e.table]!,
      kept: 'mine', other: theirs, otherDevice: data.remote.devices[e.conflict!.by] || 'another device',
      mine, theirs,
      mineAt: mine?.updatedAt ?? tombstoneOf(data, e.table, e.id)?.deletedAt ?? SEED_STAMP,
      theirsAt: e.conflict!.at,
      mineDevice: data.device.name || 'This device',
      theirsDevice: data.remote.devices[e.conflict!.by] || 'Another device',
    };
  });
}

/**
 * Settles held conflicts the way I chose. "mine" sends this device's version
 * as a fresh edit; "theirs" takes the database's version. A conflict with no
 * choice stays held.
 */
export function resolveConflicts(data: AppData, choices: Record<string, 'mine' | 'theirs'>, now: string): AppData {
  let out = data;
  for (const entry of data.remote.outbox) {
    const held = entry.conflict;
    const choice = choices[`${entry.table}/${entry.id}`];
    if (!held || !choice) continue;
    out = withVersion(out, entry.table, entry.id, held.serverAt);
    if (choice === 'theirs') {
      out = withEntry(putRecord(out, entry.table, entry.id, held.theirs as Rec | null, { at: held.at, by: held.by }), entry, null);
      continue;
    }
    const mine = findRecord(out, entry.table, entry.id);
    if (mine) {
      const fresh = { ...mine, updatedAt: after(now, held.at), updatedBy: out.device.id };
      out = putRecord(out, entry.table, entry.id, fresh, { at: fresh.updatedAt, by: fresh.updatedBy });
    } else if (isCollection(entry.table)) {
      out = { ...out, tombstones: out.tombstones.map((t) => (t.collection === entry.table && t.id === entry.id ? { ...t, deletedAt: after(now, held.at) } : t)) };
    }
    out = withEntry(out, entry, (e) => ({ table: e.table, id: e.id, base: held.theirs }));
  }
  return out;
}

/** True when the database has nothing for this household yet. */
export async function householdIsEmpty(remote: Remote): Promise<boolean> {
  for (const table of ['accounts', 'obligations', 'streams', 'transactions'] as const) {
    if ((await remote.changedSince(table)).some((r) => !r.deleted_at)) return false;
  }
  return true;
}

export { toInstant };
