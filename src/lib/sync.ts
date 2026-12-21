// Phone-to-phone sync by backup file. No server: one device sends a file, the
// other merges it. Per record the newer change wins; deletes travel as
// tombstones; settings and the device's own identity are never merged.

import { fmtDay, ZONE } from './dates';
import { uniqueMatches } from './matchRows';
import { fmt } from './money';
import type { AppData, Collection, Settings, Stamped, SyncTable, Tombstone } from './types';
import { COLLECTIONS, SEED_STAMP } from './types';

type Rec = Stamped & { id: string };
const TOMBSTONE_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export const nowInstant = (now: Date = new Date()): string => now.toISOString();

/** Denver wall time ("YYYY-MM-DDTHH:mm") to a UTC instant. */
export function localToInstant(local: string): string {
  const [date, time = '00:00'] = local.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, hour: '2-digit', hourCycle: 'h23' });
  for (const offset of [7, 6]) {
    const guess = new Date(Date.UTC(y, m - 1, d, h + offset, min));
    if (Number(f.format(guess)) === h % 24) return guess.toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d, h + 7, min)).toISOString();
}

/** "Sun Nov 29, 8:15 PM" in Mountain time. */
export function fmtInstant(instant: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday')} ${get('month')} ${get('day')}, ${get('hour')}:${get('minute')} ${get('dayPeriod')}`;
}

/** A record as text, without its stamps, with keys in a fixed order and unset values left out. */
export function contentKey(value: unknown, top = true): string {
  if (Array.isArray(value)) return `[${value.map((v) => contentKey(v, false)).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([k, v]) => v !== undefined && !(top && (k === 'updatedAt' || k === 'updatedBy')))
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${contentKey(v, false)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
/** Same content, ignoring the stamps and the order of fields. */
export const sameContent = (a: unknown, b: unknown): boolean => contentKey(a) === contentKey(b);

const list = (data: AppData, key: Collection): Rec[] => data[key] as Rec[];
/** A time strictly after "previous", so a later edit always sorts later even if a clock is behind. */
const after = (now: string, previous?: string): string =>
  previous && previous >= now ? new Date(Date.parse(previous) + 1).toISOString() : now;

/**
 * Compares the data before and after an edit: every new or changed record is
 * stamped with the time and this device, and every removed record leaves a
 * tombstone. Returns how many records changed.
 */
export function stampChanges(prev: AppData, next: AppData, now: string): { data: AppData; changes: number } {
  const by = next.device.id;
  let changes = 0;
  const out = { ...next } as AppData;
  let tombstones = next.tombstones;
  for (const key of COLLECTIONS) {
    if (prev[key] === next[key]) continue;
    const before = new Map(list(prev, key).map((r) => [r.id, r]));
    const seen = new Set<string>();
    const stamped = list(next, key).map((rec) => {
      seen.add(rec.id);
      const old = before.get(rec.id);
      if (old && (old === rec || sameContent(old, rec))) return old === rec ? rec : { ...rec, updatedAt: old.updatedAt, updatedBy: old.updatedBy };
      changes += 1;
      const dead = tombstones.find((t) => t.collection === key && t.id === rec.id);
      if (dead) tombstones = tombstones.filter((t) => t !== dead);
      return { ...rec, updatedAt: after(now, old?.updatedAt ?? dead?.deletedAt), updatedBy: by };
    });
    for (const old of before.values()) {
      if (seen.has(old.id)) continue;
      changes += 1;
      tombstones = [
        ...tombstones.filter((t) => !(t.collection === key && t.id === old.id)),
        { collection: key, id: old.id, deletedAt: after(now, old.updatedAt), deletedBy: by },
      ];
    }
    (out as unknown as Record<string, unknown>)[key] = stamped;
  }
  if (prev.snapshot !== next.snapshot && !sameContent(prev.snapshot, next.snapshot)) {
    changes += 1;
    out.snapshot = { ...next.snapshot, updatedAt: after(now, prev.snapshot.updatedAt), updatedBy: by };
  }
  if (prev.settings !== next.settings && !sameContent(sharedSettings(prev.settings), sharedSettings(next.settings))) {
    changes += 1;
    out.settings = { ...next.settings, updatedAt: after(now, prev.settings.updatedAt), updatedBy: by };
  }
  out.tombstones = tombstones;
  return { data: out, changes };
}

/** Retire duplicate IDs through the same soft-delete path as an explicit unmatch. */
export function collapseMatches(data: AppData, now: string): AppData {
  const matches = uniqueMatches(data.matches);
  if (matches === data.matches) return data;
  return stampChanges(data, { ...data, matches }, now).data;
}

/** The forecast settings the household shares. The backup reminder is each device's own. */
export function sharedSettings(settings: Settings): Omit<Settings, 'reminder'> {
  const { reminder: _mine, ...rest } = settings;
  return rest;
}

/** What a backup file carries besides the data. */
export interface IncomingFile {
  deviceId: string;
  deviceName: string;
  /** UTC instant the file was made. */
  exportedAt: string;
  data: AppData;
}

type Side =
  | { kind: 'record'; time: string; by: string; record: Rec }
  | { kind: 'deleted'; time: string; by: string; tombstone: Tombstone }
  | null;

export interface Conflict {
  /** A record list, or (for live sync only) one of the one-of-a-kind rows. */
  collection: SyncTable;
  id: string;
  label: string;
  /** Which version the merge kept (the newer one). */
  kept: 'mine' | 'theirs';
  /** The version that lost: a record, or null if that side had deleted it. */
  other: Rec | null;
  otherDevice: string;
  /** Both versions, for the compare view. Null means that side had deleted it. */
  mine: Rec | null;
  theirs: Rec | null;
  mineAt: string;
  theirsAt: string;
  mineDevice: string;
  theirsDevice: string;
}

export interface MergeCounts { added: number; changed: number; deleted: number; conflicts: number }
export interface MergeResult { data: AppData; counts: MergeCounts; conflicts: Conflict[] }

const sideOf = (data: AppData, key: Collection, id: string, records: Map<string, Rec>): Side => {
  const record = records.get(id);
  if (record) return { kind: 'record', time: record.updatedAt ?? SEED_STAMP, by: record.updatedBy ?? '', record };
  const tombstone = data.tombstones.find((t) => t.collection === key && t.id === id);
  return tombstone ? { kind: 'deleted', time: tombstone.deletedAt, by: tombstone.deletedBy, tombstone } : null;
};

/** Newer wins. For the account, the newer balance as-of time wins first. */
function theirsWins(key: Collection, mine: NonNullable<Side>, theirs: NonNullable<Side>): boolean {
  if (key === 'accounts' && mine.kind === 'record' && theirs.kind === 'record') {
    const a = (mine.record as Rec & { balanceAsOf: string }).balanceAsOf;
    const b = (theirs.record as Rec & { balanceAsOf: string }).balanceAsOf;
    if (a !== b) return b > a;
  }
  if (mine.time !== theirs.time) return theirs.time > mine.time;
  return theirs.by > mine.by;
}

/** A short name for a record, for the conflict list. */
export function describe(data: AppData, key: Collection, rec: Rec | null, id: string): string {
  const r = (rec ?? {}) as Record<string, unknown>;
  const bill = (billId: unknown) => data.obligations.find((o) => o.id === billId)?.name ?? 'a bill';
  const stream = (streamId: unknown) => data.streams.find((s) => s.id === streamId)?.label ?? 'a paycheck';
  switch (key) {
    case 'accounts': return `${r.nickname ?? 'Account'} balance`;
    case 'streams': return `Income stream: ${r.label ?? id}`;
    case 'payOverrides': return `${stream(r.streamId ?? id.split('.')[0])}, payday ${r.datedDate ?? id.split('.')[1] ?? ''}`;
    case 'obligations': return `Bill: ${r.name ?? id}`;
    case 'occurrenceOverrides': return `${bill(r.obligationId ?? id.split('.')[0])}, due ${r.dueDate ?? id.split('.')[1] ?? ''}`;
    case 'goals': return `Goal: ${r.name ?? id}`;
    case 'transactions': return `Entry: ${r.date ?? ''} ${typeof r.amountCents === 'number' ? fmt(r.amountCents) : ''}`.trim();
    case 'categories': return `Category: ${r.name ?? id}`;
    case 'categoryRules': return `Import rule: ${r.contains ?? id}`;
    case 'matches': {
      const row = data.transactions.find((t) => t.id === (r.rowId ?? id.replace(/^m\./, '')));
      return row ? `Match: ${row.description ?? row.note ?? 'imported row'}, ${fmtDay(row.date)}` : 'Match for an imported row';
    }
    case 'tipReleases': return `Tips released: ${r.date ?? ''} ${typeof r.cents === 'number' ? fmt(r.cents) : ''}`.trim();
    case 'tips': return `Tips: ${r.workDate ?? ''} ${typeof r.cents === 'number' ? fmt(r.cents) : ''}`.trim();
    default: return `Import layout: ${r.bankNickname ?? id}`;
  }
}

/** Since when each side may have changed things the other has not seen. */
function baseline(local: AppData, file: IncomingFile): string {
  const mine = local.sync.peers[file.deviceId]?.fileAt ?? '';
  const theirs = file.data.sync?.peers?.[local.device.id]?.fileAt ?? '';
  return [mine, theirs, SEED_STAMP].sort().pop()!;
}

/**
 * Merges a received file into this device's data.
 * - Per record, the newer updatedAt wins. A newer delete removes the record.
 * - Records only on one side are kept.
 * - A conflict is a record both devices changed since they last synced with
 *   each other. The newer version still wins; conflicts are listed.
 * - Settings and this device's identity are left alone.
 */
export function merge(local: AppData, file: IncomingFile, now: string): MergeResult {
  const since = baseline(local, file);
  const counts: MergeCounts = { added: 0, changed: 0, deleted: 0, conflicts: 0 };
  const conflicts: Conflict[] = [];
  const out = { ...local } as AppData;
  let tombstones: Tombstone[] = [];

  for (const key of COLLECTIONS) {
    const mineById = new Map(list(local, key).map((r) => [r.id, r]));
    const theirsById = new Map(list(file.data, key).map((r) => [r.id, r]));
    const ids = new Set<string>([...mineById.keys(), ...theirsById.keys()]);
    for (const t of [...local.tombstones, ...(file.data.tombstones ?? [])]) if (t.collection === key) ids.add(t.id);

    const kept = new Map<string, Rec>();
    for (const id of ids) {
      const mine = sideOf(local, key, id, mineById);
      const theirs = sideOf(file.data, key, id, theirsById);
      let winner = mine ?? theirs!;
      if (mine && theirs) {
        const same = mine.kind === theirs.kind && (mine.kind === 'deleted' || sameContent(mine.record, (theirs as typeof mine).record));
        const take = !same && theirsWins(key, mine, theirs);
        // same content with different stamps: both devices settle on the later stamp
        const later = same && (theirs.time > mine.time || (theirs.time === mine.time && theirs.by > mine.by));
        winner = take || later ? theirs : mine;
        if (!same) {
          if (take) counts[theirs.kind === 'deleted' ? 'deleted' : 'changed'] += 1;
          if (mine.time > since && theirs.time > since && mine.by !== theirs.by) {
            counts.conflicts += 1;
            const loser = take ? mine : theirs;
            const shown = mine.kind === 'record' ? mine.record : theirs.kind === 'record' ? theirs.record : null;
            conflicts.push({
              collection: key, id, label: describe(local, key, shown, id), kept: take ? 'theirs' : 'mine',
              other: loser.kind === 'record' ? loser.record : null,
              otherDevice: take ? local.device.name || 'this device' : file.deviceName || 'the other device',
              mine: mine.kind === 'record' ? mine.record : null,
              theirs: theirs.kind === 'record' ? theirs.record : null,
              mineAt: mine.time,
              theirsAt: theirs.time,
              mineDevice: local.device.name || 'This device',
              theirsDevice: file.deviceName || 'The other device',
            });
          }
        }
      } else if (!mine && theirs) {
        if (theirs.kind === 'record') counts.added += 1;
      }
      if (winner.kind === 'record') kept.set(id, winner.record);
      else tombstones.push(winner.tombstone);
    }
    // keep this device's order, then anything new from the file
    const ordered = [
      ...list(local, key).filter((r) => kept.has(r.id)).map((r) => kept.get(r.id)!),
      ...list(file.data, key).filter((r) => kept.has(r.id) && !mineById.has(r.id)),
    ];
    (out as unknown as Record<string, unknown>)[key] = ordered;
  }

  const theirSnap = file.data.snapshot;
  if (!sameContent(local.snapshot, theirSnap) && (theirSnap.updatedAt ?? SEED_STAMP) > (local.snapshot.updatedAt ?? SEED_STAMP)) {
    out.snapshot = theirSnap;
    counts.changed += 1;
  }
  // the shared forecast settings: the newer edit wins; this device's reminder stays
  const theirSettings = file.data.settings;
  if (theirSettings && (theirSettings.updatedAt ?? SEED_STAMP) > (local.settings.updatedAt ?? SEED_STAMP) && !sameContent(sharedSettings(local.settings), sharedSettings(theirSettings))) {
    out.settings = { ...theirSettings, reminder: local.settings.reminder };
    counts.changed += 1;
  }
  const cutoff = new Date(Date.parse(now) - TOMBSTONE_DAYS * DAY_MS).toISOString();
  tombstones = tombstones.filter((t) => t.deletedAt >= cutoff);
  out.tombstones = tombstones.sort((a, b) => (a.collection + a.id).localeCompare(b.collection + b.id));
  out.sync = {
    ...local.sync,
    peers: { ...local.sync.peers, [file.deviceId]: { name: file.deviceName, at: now, fileAt: file.exportedAt } },
  };
  return { data: collapseMatches(out, now), counts, conflicts };
}

/** Replace: this device becomes a copy of the file. Its own identity and sync log stay. */
export function replaceWith(local: AppData, file: IncomingFile, now: string): AppData {
  return {
    ...collapseMatches(file.data, now),
    settings: { ...file.data.settings, reminder: local.settings.reminder },
    device: local.device,
    remote: local.remote,
    sync: {
      ...local.sync,
      peers: { ...local.sync.peers, [file.deviceId]: { name: file.deviceName, at: now, fileAt: file.exportedAt } },
    },
  };
}

/** After a merge, switch one conflict to the version that lost. It counts as a fresh edit here. */
export function keepOther(data: AppData, conflict: Conflict): AppData {
  const records = list(data, conflict.collection as Collection);
  const next = conflict.other
    ? records.some((r) => r.id === conflict.id)
      ? records.map((r) => (r.id === conflict.id ? conflict.other! : r))
      : [...records, conflict.other]
    : records.filter((r) => r.id !== conflict.id);
  return { ...data, [conflict.collection]: next } as AppData;
}

export type Choice = 'mine' | 'theirs';
export const conflictKey = (c: Conflict): string => `${c.collection}/${c.id}`;

/**
 * Applies the choices made in the compare view, after a merge. Choosing the
 * version the merge already kept changes nothing. Choosing the other one
 * writes it back as a fresh edit on this device, so it wins from now on and
 * the same conflict is not raised again.
 */
export function applyChoices(data: AppData, conflicts: Conflict[], choices: Record<string, Choice>): AppData {
  let next = data;
  for (const c of conflicts) {
    const choice = choices[conflictKey(c)] ?? c.kept;
    if (choice !== c.kept) next = keepOther(next, c);
  }
  return next;
}

/** The part of the data two devices should agree on after syncing both ways. */
export function shared(data: AppData): unknown {
  const out: Record<string, unknown> = { snapshot: data.snapshot };
  for (const key of COLLECTIONS) out[key] = [...list(data, key)].sort((a, b) => a.id.localeCompare(b.id));
  out.tombstones = [...data.tombstones].sort((a, b) => (a.collection + a.id).localeCompare(b.collection + b.id));
  return JSON.parse(JSON.stringify(out));
}
