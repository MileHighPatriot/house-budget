// The real database: a Supabase project. Only the project URL and the
// publishable key are used here. Both are public by design: what a signed-in
// person can reach is decided by the row level security rules in
// supabase/sql, never by this code.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SYNC_TABLES, type SyncTable } from '../types';
import { TABLES, type Remote, type Row } from './rows';

const url = import.meta.env?.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;

/** False for a build with no project set: the app then keeps everything on the device, with no sign-in. */
export const configured = Boolean(url && key);

/**
 * The project is shared with another app. Everything of ours is in this one
 * schema, and this client can only ever address this schema: the other
 * app's tables are never read or written from here.
 */
export const SCHEMA = 'house_budget';

type Client = SupabaseClient<any, typeof SCHEMA>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const supabase: Client | null = configured
  ? createClient(url!, key!, {
      db: { schema: SCHEMA },
      // its own storage key, so this sign-in never collides with another app on the same site
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'house-budget-auth' },
    })
  : null;

const PAGE = 1000;
/** Pulls reach back a little, so a row saved at the same moment as the last pull is never missed. */
const OVERLAP_MS = 5000;

function fail(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}
const chunks = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export function supabaseRemote(client: Client, householdId: string): Remote {
  const from = (table: SyncTable) => client.from(TABLES[table].name);
  return {
    async changedSince(table, since) {
      const out: Row[] = [];
      const after = since ? new Date(Date.parse(since) - OVERLAP_MS).toISOString() : null;
      for (let start = 0; ; start += PAGE) {
        let query = from(table).select('*').eq('household_id', householdId);
        if (after) query = query.gt('server_updated_at', after);
        const { data, error } = await query.order('server_updated_at').order('id').range(start, start + PAGE - 1);
        fail(error);
        out.push(...((data ?? []) as Row[]));
        if (!data || data.length < PAGE) return out;
      }
    },
    async byIds(table, ids) {
      const out: Row[] = [];
      for (const part of chunks(ids, 100)) {
        const { data, error } = await from(table).select('*').eq('household_id', householdId).in('id', part);
        fail(error);
        out.push(...((data ?? []) as Row[]));
      }
      return out;
    },
    async upsert(table, rows) {
      const out: Row[] = [];
      for (const part of chunks(rows, 200)) {
        const { data, error } = await from(table).upsert(part, { onConflict: 'id' }).select('*');
        fail(error);
        out.push(...((data ?? []) as Row[]));
      }
      return out;
    },
    async markDeleted(table, items) {
      const out: Row[] = [];
      for (const item of items) {
        const { data, error } = await from(table)
          .update({ deleted_at: item.at, updated_at: item.at, updated_by: item.by })
          .eq('household_id', householdId).eq('id', item.id).select('*');
        fail(error);
        out.push(...((data ?? []) as Row[]));
      }
      return out;
    },
  };
}

/** The household the signed-in person belongs to, or null if they are in none. */
export async function findHousehold(client: Client, userId: string): Promise<string | null> {
  const { data, error } = await client.from('household_members').select('household_id').eq('user_id', userId).limit(1);
  fail(error);
  return (data?.[0]?.household_id as string | undefined) ?? null;
}

/** Calls onChange whenever another device changes the household's rows, and when the live connection (re)opens. */
export type { Client as BudgetClient };

export function watchHousehold(client: Client, householdId: string, onChange: () => void): () => void {
  let channel = client.channel(`household-${householdId}`);
  for (const table of SYNC_TABLES) {
    channel = channel.on('postgres_changes', { event: '*', schema: SCHEMA, table: TABLES[table].name, filter: `household_id=eq.${householdId}` }, onChange);
  }
  channel.subscribe((status) => { if (status === 'SUBSCRIBED') onChange(); });
  return () => { void client.removeChannel(channel); };
}
