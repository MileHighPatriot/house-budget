// Brings older saved data and older backup files up to the current shape.
// Each step moves the data forward by exactly one schema version.

import { builtInCategories } from './empty';
import { overrideId, randomId } from './actions';
import { matchId } from './match';
import { toUuid } from './uuid';
import { contentKey } from './sync';
import { COLLECTIONS, SEED_STAMP } from './types';
import type { AppData } from './types';
import { SCHEMA_VERSION } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Loose = any;
export interface MigrateContext {
  /** When the data was last known good (now, or a backup's export time). */
  stamp: string;
  /**
   * Current data to line an old file up with: records with the same name
   * take its ids, and hints that old files never carried are copied from it.
   */
  canon?: AppData;
}

/**
 * The current data, written the way version 5 to 7 files wrote it (overrides
 * named "parent.date"), so an old file's records can be lined up with it.
 */
function asOld(canon: Loose): Loose {
  return {
    ...canon,
    payOverrides: canon.payOverrides.map((o: Loose) => ({ ...o, id: `${o.streamId}.${o.datedDate}` })),
    occurrenceOverrides: canon.occurrenceOverrides.map((o: Loose) => ({ ...o, id: `${o.obligationId}.${o.dueDate}` })),
  };
}
const NO_CANON: Loose = { accounts: [], streams: [], obligations: [], goals: [], categories: [], payOverrides: [], occurrenceOverrides: [], snapshot: null };
const oldOverrideId = (parentId: string, date: string): string => `${parentId}.${date}`;
const OLD_SEED_DEVICE = 'seed';

const steps: Record<number, (data: Loose, ctx: MigrateContext) => Loose> = {
  // 1 -> 2: categories get an order, their original value and the two
  // built-ins; the snapshot points at categories by id instead of by name.
  1: (data) => {
    const siblings = new Map<string, number>();
    const categories = data.categories.map((cat: Loose) => {
      const key = cat.parentId ?? '';
      const order = siblings.get(key) ?? 0;
      siblings.set(key, order + 1);
      return { ...cat, order, originalCents: cat.plannedCents };
    });
    const tops = categories.filter((cat: Loose) => !cat.parentId);
    const snapshotCategories = (data.snapshot.categories as Loose[])
      .map((entry) => {
        const match = tops.find((cat: Loose) => cat.name === entry.name);
        return match ? { categoryId: match.id, cents: entry.cents } : null;
      })
      .filter(Boolean);
    return {
      ...data,
      categories: [...categories, ...builtInCategories(tops.length)],
      snapshot: { ...data.snapshot, categories: snapshotCategories },
    };
  },
  // 2 -> 3: weekly check-and-tips streams get a role; combined and open pay
  // weeks are flagged (they were only recognisable by their note before).
  2: (data) => {
    // one person with a weekly "tips" stream and one other weekly stream
    const weekly = (owner: string) => data.streams.filter((s: Loose) => s.owner === owner && s.cadence === 'weekly' && !s.role);
    const paired = new Set<string>(
      data.streams
        .map((s: Loose) => s.owner as string)
        .filter((owner: string) => weekly(owner).length === 2 && weekly(owner).filter((s: Loose) => /tips/i.test(s.label)).length === 1),
    );
    const streams = data.streams.map((s: Loose) =>
      paired.has(s.owner) && s.cadence === 'weekly' && !s.role
        ? { ...s, role: /tips/i.test(s.label) ? 'lounge-tips' : 'lounge-check' }
        : s,
    );
    const checkIds = new Set(streams.filter((s: Loose) => s.role === 'lounge-check').map((s: Loose) => s.id));
    const payOverrides = data.payOverrides.map((o: Loose) => {
      if (!checkIds.has(o.streamId) || !/combined/i.test(o.note ?? '')) return o;
      return { ...o, combined: true, ...(/still open/i.test(o.note) ? { openWeek: true } : {}) };
    });
    return { ...data, streams, payOverrides };
  },
  // 3 -> 4: room for imported rows: category rules and saved column mappings.
  3: (data) => ({ ...data, categoryRules: data.categoryRules ?? [], importMappings: data.importMappings ?? [] }),
  // 4 -> 5: sync by file. Seed records take the ids every device shares, pay
  // and due-date overrides take their natural ids, every record is stamped,
  // and the device gets an identity, a sync log and a list of deletes.
  4: (data, ctx) => {
    const canon = ctx.canon ? asOld(ctx.canon) : NO_CANON;
    const rename = new Map<string, string>();
    const match = (key: string, natural: (r: Loose) => string) => {
      const free = new Map<string, string>(canon[key].map((r: Loose) => [natural(r), r.id]));
      for (const r of data[key]) {
        const id = free.get(natural(r));
        if (id) { rename.set(r.id, id); free.delete(natural(r)); }
      }
    };
    match('accounts', (r) => r.nickname);
    match('streams', (r) => r.label);
    match('obligations', (r) => r.name);
    match('goals', (r) => r.name);
    const parentName = (list: Loose[]) => (r: Loose) => `${list.find((p: Loose) => p.id === r.parentId)?.name ?? ''}/${r.name}`;
    {
      const free = new Map<string, string>(canon.categories.map((r: Loose) => [parentName(canon.categories)(r), r.id]));
      for (const r of data.categories) {
        const id = free.get(parentName(data.categories)(r));
        if (id) { rename.set(r.id, id); free.delete(parentName(data.categories)(r)); }
      }
    }
    const to = (id: Loose) => (typeof id === 'string' ? (rename.get(id) ?? id) : id);
    const next: Loose = {
      ...data,
      accounts: data.accounts.map((r: Loose) => ({ ...r, id: to(r.id) })),
      streams: data.streams.map((r: Loose) => ({ ...r, id: to(r.id) })),
      obligations: data.obligations.map((r: Loose) => ({ ...r, id: to(r.id), ...(r.categoryId ? { categoryId: to(r.categoryId) } : {}) })),
      goals: data.goals.map((r: Loose) => ({ ...r, id: to(r.id) })),
      categories: data.categories.map((r: Loose) => ({ ...r, id: to(r.id), ...(r.parentId ? { parentId: to(r.parentId) } : {}) })),
      payOverrides: data.payOverrides.map((r: Loose) => ({ ...r, streamId: to(r.streamId), id: oldOverrideId(to(r.streamId), r.datedDate) })),
      occurrenceOverrides: data.occurrenceOverrides.map((r: Loose) => ({ ...r, obligationId: to(r.obligationId), id: oldOverrideId(to(r.obligationId), r.dueDate) })),
      transactions: data.transactions.map((r: Loose) => (r.categoryId ? { ...r, categoryId: to(r.categoryId) } : r)),
      categoryRules: data.categoryRules.map((r: Loose) => ({ ...r, categoryId: to(r.categoryId) })),
      snapshot: { ...data.snapshot, categories: data.snapshot.categories.map((c: Loose) => ({ ...c, categoryId: to(c.categoryId) })) },
      tombstones: [],
      device: { id: randomId(), name: '' },
      sync: { peers: {} },
    };
    // What still equals the current data keeps its stamp; anything else was changed in the file.
    // fields that later versions added do not make an old record "changed"
    const plain = (r: Loose) => {
      const { matchWords: _w, matchDaysAfter: _d, suggestCheckCents: _c, suggestTipsCents: _t, suggestNote: _n, splitHint: _h, source: _s, ...rest } = r;
      return contentKey(rest);
    };
    const stamp = (r: Loose, known: Loose) =>
      known && plain(known) === plain(r)
        ? { ...r, updatedAt: known.updatedAt ?? SEED_STAMP, updatedBy: known.updatedBy ?? OLD_SEED_DEVICE }
        : { ...r, updatedAt: ctx.stamp > SEED_STAMP ? ctx.stamp : SEED_STAMP, updatedBy: next.device.id };
    for (const key of COLLECTIONS) {
      if (!Array.isArray(next[key])) continue; // lists that a later version adds
      const seedById = new Map<string, Loose>((canon[key] ?? []).map((r: Loose) => [r.id, r]));
      next[key] = next[key].map((r: Loose) => stamp(r, seedById.get(r.id)));
    }
    next.snapshot = stamp(next.snapshot, canon.snapshot);
    return next;
  },
  // 5 -> 6: backup reminder. The count starts from now.
  5: (data, ctx) => ({
    ...data,
    settings: { ...data.settings, reminder: data.settings.reminder ?? { on: true, days: 7, changes: 25 } },
    sync: { ...data.sync, lastBackupAt: data.sync.lastBackupAt ?? (ctx.stamp > SEED_STAMP ? ctx.stamp : SEED_STAMP), changesSinceBackup: data.sync.changesSinceBackup ?? 0 },
  }),
  // 6 -> 7: matching imported rows to bills and paychecks, and fuller saved
  // layouts. Match words and windows that old files never carried are copied
  // from the current data's bill of the same id.
  6: (data, ctx) => {
    const known = new Map<string, Loose>((ctx.canon?.obligations ?? []).map((o: Loose) => [o.id, o]));
    return {
    ...data,
    matches: data.matches ?? [],
    obligations: data.obligations.map((o: Loose) => ({
      ...o,
      ...(known.get(toUuid(o.id))?.matchWords && !o.matchWords ? { matchWords: known.get(toUuid(o.id)).matchWords } : {}),
      ...(known.get(toUuid(o.id))?.matchDaysAfter !== undefined && o.matchDaysAfter === undefined ? { matchDaysAfter: known.get(toUuid(o.id)).matchDaysAfter } : {}),
    })),
    importMappings: data.importMappings.map((m: Loose) => ({
      ...m,
      name: m.name ?? m.bankNickname,
      headers: m.headers ?? [m.columns.date, m.columns.description, m.columns.amount, m.columns.debit, m.columns.credit, m.columns.status].filter(Boolean),
      uses: m.uses ?? 0,
    })),
    };
  },
  // 7 -> 8: the database. Every id becomes a UUID (the same one on every
  // device, worked out from the old id), the forecast settings become a
  // shared record, and the device gets its sync state.
  7: (data, ctx) => {
    const canon = (ctx.canon ?? NO_CANON) as Loose;
    const hints = new Map<string, Loose>(canon.payOverrides.map((o: Loose) => [o.id, o]));
    const hinted = (o: Loose): Loose => {
      const c = hints.get(o.id);
      if (!c) return o;
      const add: Loose = {};
      for (const key of ['suggestCheckCents', 'suggestTipsCents', 'suggestNote', 'splitHint']) {
        if (o[key] === undefined && c[key] !== undefined) add[key] = c[key];
      }
      return { ...o, ...add };
    };
    const to = (id: Loose) => (typeof id === 'string' && id ? toUuid(id) : id);
    const by = (r: Loose): Loose => (r.updatedBy ? { ...r, updatedBy: to(r.updatedBy) } : r);
    const ref = (r: Loose, key: string) => (r[key] ? { [key]: to(r[key]) } : {});
    const plain = (key: string) => data[key].map((r: Loose) => by({ ...r, id: to(r.id), ...ref(r, 'categoryId'), ...ref(r, 'parentId') }));
    const target = (t: Loose) => (t.type === 'pay' ? { ...t, streamId: to(t.streamId) } : { ...t, obligationId: to(t.obligationId) });
    const tombId = (t: Loose): string => {
      const dated = /^(.+)\.(\d{4}-\d{2}-\d{2})$/.exec(t.id);
      if ((t.collection === 'payOverrides' || t.collection === 'occurrenceOverrides') && dated) return overrideId(to(dated[1]), dated[2]);
      if (t.collection === 'matches' && t.id.startsWith('m.')) return matchId(to(t.id.slice(2)));
      return to(t.id);
    };
    const { seedLabel: _label, ...rest } = data;
    return {
      ...rest,
      accounts: plain('accounts'),
      streams: plain('streams'),
      obligations: plain('obligations'),
      goals: plain('goals'),
      transactions: plain('transactions'),
      categories: plain('categories'),
      categoryRules: plain('categoryRules'),
      importMappings: plain('importMappings'),
      payOverrides: data.payOverrides.map((r: Loose) => hinted(by({ ...r, streamId: to(r.streamId), id: overrideId(to(r.streamId), r.datedDate) }))),
      occurrenceOverrides: data.occurrenceOverrides.map((r: Loose) => by({ ...r, obligationId: to(r.obligationId), id: overrideId(to(r.obligationId), r.dueDate) })),
      matches: data.matches.map((r: Loose) => by({ ...r, rowId: to(r.rowId), id: matchId(to(r.rowId)), target: target(r.target) })),
      snapshot: by({ ...data.snapshot, ...(data.snapshot.source === undefined && canon.snapshot?.source && canon.snapshot.label === data.snapshot.label ? { source: canon.snapshot.source } : {}), categories: data.snapshot.categories.map((c: Loose) => ({ ...c, categoryId: to(c.categoryId) })) }),
      tombstones: data.tombstones.map((t: Loose) => ({ ...t, id: tombId(t), deletedBy: to(t.deletedBy) })),
      device: { ...data.device, id: to(data.device.id) },
      sync: { ...data.sync, peers: Object.fromEntries(Object.entries(data.sync.peers ?? {}).map(([id, p]) => [to(id), p])) },
      remote: { cursors: {}, versions: {}, outbox: [], devices: {} },
    };
  },
};
// 8 -> 9: the tips log arrives, empty.
steps[8] = (data) => ({ ...data, tips: data.tips ?? [] });
// 9 -> 10: tips can go into a spending tab, and be released from it. The list of releases arrives, empty.
steps[9] = (data) => ({ ...data, tipReleases: data.tipReleases ?? [] });

export function migrate(input: unknown, ctx: MigrateContext): AppData {
  let data = input as Loose;
  let version: number = data.schemaVersion ?? 1;
  if (version > SCHEMA_VERSION) throw new Error('This data is from a newer version of the app.');
  while (version < SCHEMA_VERSION) {
    data = { ...steps[version](data, ctx), schemaVersion: version + 1 };
    version += 1;
  }
  return data as AppData;
}
