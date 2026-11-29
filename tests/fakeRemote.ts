import type { Remote, Row } from '../src/lib/remote/rows';
import { TABLES } from '../src/lib/remote/rows';
import type { SyncTable } from '../src/lib/types';

/**
 * A stand-in for the database, with the same rules as the real one: rows are
 * written by id, an older edit never overwrites a newer one, every write gets
 * a new server time, and deletes are marks. It can be switched offline.
 */
export class FakeRemote implements Remote {
  rows = new Map<string, Row>();
  online = true;
  calls: string[] = [];
  /** Runs once, just before the next write lands (to stage a race). */
  beforeWrite: (() => void) | null = null;
  private tick = 0;

  constructor(readonly householdId = 'household-test') {}

  private key = (table: SyncTable, id: string) => `${TABLES[table].name}/${id}`;
  private stamp = () => `2027-01-01T00:00:${String(Math.floor(this.tick / 1000)).padStart(2, '0')}.${String(this.tick++ % 1000).padStart(3, '0')}000+00:00`;
  private check(call: string) {
    this.calls.push(call);
    if (!this.online) throw new TypeError('Failed to fetch');
  }
  private of(table: SyncTable): Row[] {
    const prefix = `${TABLES[table].name}/`;
    return [...this.rows.entries()].filter(([k]) => k.startsWith(prefix)).map(([, r]) => r);
  }

  async changedSince(table: SyncTable, since?: string): Promise<Row[]> {
    this.check(`changedSince ${table}`);
    return structuredClone(this.of(table).filter((r) => !since || r.server_updated_at > since).sort((a, b) => a.server_updated_at.localeCompare(b.server_updated_at)));
  }
  async byIds(table: SyncTable, ids: string[]): Promise<Row[]> {
    this.check(`byIds ${table}`);
    return structuredClone(this.of(table).filter((r) => ids.includes(r.id)));
  }
  private write(table: SyncTable, row: Row): Row | null {
    const old = this.rows.get(this.key(table, row.id));
    if (old && Date.parse(row.updated_at) < Date.parse(old.updated_at)) return null;
    const stored = { ...row, server_updated_at: this.stamp() };
    this.rows.set(this.key(table, row.id), stored);
    return stored;
  }
  private race() {
    const run = this.beforeWrite;
    this.beforeWrite = null;
    run?.();
  }
  async upsert(table: SyncTable, rows: Record<string, unknown>[]): Promise<Row[]> {
    this.check(`upsert ${table} ${rows.length}`);
    this.race();
    return structuredClone(rows.map((r) => this.write(table, r as Row)).filter((r): r is Row => r !== null));
  }
  async markDeleted(table: SyncTable, items: { id: string; at: string; by: string }[]): Promise<Row[]> {
    this.check(`markDeleted ${table} ${items.length}`);
    this.race();
    const out: Row[] = [];
    for (const item of items) {
      const old = this.rows.get(this.key(table, item.id));
      if (!old) continue;
      const stored = this.write(table, { ...old, deleted_at: item.at, updated_at: item.at, updated_by: item.by });
      if (stored) out.push(stored);
    }
    return structuredClone(out);
  }
  /** Rows that are not deleted. */
  live(table: SyncTable): Row[] {
    return this.of(table).filter((r) => !r.deleted_at);
  }
}
