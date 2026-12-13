// House Budget's bank function. The only code that ever talks to the bank link
// service (Plaid) or reads the bank_* tables. What it does is in serve.ts; this
// file only supplies the real database, the real service and the real clock.
//
// Keys: PLAID_CLIENT_ID and PLAID_SECRET are function secrets, set in the
// Supabase dashboard. They are not in this repo and never reach a browser.
// PLAID_WEBHOOK_URL is optional: without it, webhooks are sent to this
// function's own address.
//
// It is deployed with no sign-in check at the door, because the bank link
// service's webhook has no sign-in. Every other request is checked in
// serve.ts: a valid sign-in, and membership of a household.
//
// The project is shared with another app: this function reads and writes the
// house_budget schema only.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { isManualKey, MANUAL_KEY, maskDigits, purchaseIdOf, weekKey, type TabRule } from './logic.ts';
import { handle, Refused, type Deps, type KeptRow, type Store } from './serve.ts';

function keyFrom(dictionary: string | undefined, legacy: string | undefined): string {
  try {
    const found = dictionary ? JSON.parse(dictionary).default : undefined;
    if (typeof found === 'string' && found) return found;
  } catch { /* fall through to the older variable */ }
  if (!legacy) throw new Refused(500, 'The function is missing its project keys.');
  return legacy;
}

const projectUrl = Deno.env.get('SUPABASE_URL')!;
const publicKey = () => keyFrom(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS'), Deno.env.get('SUPABASE_ANON_KEY'));
const serverKey = () => keyFrom(Deno.env.get('SUPABASE_SECRET_KEYS'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'));
const options = { db: { schema: 'house_budget' }, auth: { persistSession: false, autoRefreshToken: false } };

// deno-lint-ignore no-explicit-any
type Db = any;

async function plaid(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const client_id = Deno.env.get('PLAID_CLIENT_ID');
  const secret = Deno.env.get('PLAID_SECRET');
  if (!client_id || !secret) throw new Refused(500, 'The bank link keys are not set on the server yet.');
  const host = `https://${Deno.env.get('PLAID_ENV') ?? 'production'}.plaid.com`;
  const res = await fetch(host + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id, secret, ...body }),
  });
  const json = await res.json();
  if (!res.ok) throw new Refused(502, maskDigits(json.error_message ?? 'The bank link service said no.'), String(json.error_code ?? ''));
  return json;
}

const check = (error: { message: string } | null) => { if (error) throw new Refused(500, error.message); };

function store(db: Db): Store {
  const ITEM = 'id, access_token, needs_sign_in, bank_name, created_at';
  return {
    async householdOf(userId) {
      const found = await db.from('household_members').select('household_id').eq('user_id', userId).limit(1);
      check(found.error);
      return found.data?.[0]?.household_id ?? null;
    },
    async householdOfItem(linkItem) {
      const found = await db.from('bank_items').select('household_id').eq('link_item', linkItem).limit(1);
      check(found.error);
      return found.data?.[0]?.household_id ?? null;
    },
    async items(householdId) {
      const got = await db.from('bank_items').select(ITEM).eq('household_id', householdId).order('created_at');
      check(got.error);
      return got.data ?? [];
    },
    async item(householdId, id) {
      if (typeof id !== 'string') return null;
      const got = await db.from('bank_items').select(ITEM).eq('id', id).eq('household_id', householdId).maybeSingle();
      check(got.error);
      return got.data ?? null;
    },
    async addItem(row) {
      const saved = await db.from('bank_items').insert(row).select(ITEM).single();
      check(saved.error);
      return saved.data;
    },
    async removeItem(id) { check((await db.from('bank_items').delete().eq('id', id)).error); },
    async setNeedsSignIn(id, needs) { check((await db.from('bank_items').update({ needs_sign_in: needs }).eq('id', id)).error); },
    async accounts(householdId) {
      const got = await db.from('bank_accounts').select('id, item_id, link_account, label, kind, counts, sync_charges, last_cents, last_at').eq('household_id', householdId);
      check(got.error);
      return got.data ?? [];
    },
    // "counts" is left out, so a ticked account stays ticked
    async saveAccount(row) { check((await db.from('bank_accounts').upsert(row, { onConflict: 'item_id,link_account' })).error); },
    async setCounts(householdId, accountId, counts) {
      check((await db.from('bank_accounts').update({ counts }).eq('id', accountId).eq('household_id', householdId)).error);
    },
    async setSyncCharges(householdId, accountId, sync) {
      check((await db.from('bank_accounts').update({ sync_charges: sync }).eq('id', accountId).eq('household_id', householdId)).error);
    },
    async state(householdId) {
      const got = await db.from('bank_state').select('refreshed_at, last_error').eq('household_id', householdId).maybeSingle();
      check(got.error);
      return got.data ?? null;
    },
    async saveState(householdId, refreshedAt, lastError) {
      check((await db.from('bank_state').upsert({ household_id: householdId, refreshed_at: refreshedAt, last_error: lastError })).error);
    },
    async claimAsk(householdId, nowIso, olderThanIso) {
      // the row has to exist for the update below to have something to win
      check((await db.from('bank_state').upsert({ household_id: householdId }, { onConflict: 'household_id', ignoreDuplicates: true })).error);
      // one statement: of several requests at once, the database lets exactly one change the row
      const won = await db.from('bank_state').update({ refreshed_at: nowIso }).eq('household_id', householdId)
        .or(`refreshed_at.is.null,refreshed_at.lt."${olderThanIso}"`).select('household_id');
      check(won.error);
      return (won.data ?? []).length > 0;
    },
    async appAccount(householdId, id) {
      const got = await db.from('accounts').select('id, balance_cents, balance_as_of, updated_at')
        .eq('id', id).eq('household_id', householdId).is('deleted_at', null).maybeSingle();
      check(got.error);
      return got.data ?? null;
    },
    async appAccountIds(householdId) {
      const got = await db.from('accounts').select('id').eq('household_id', householdId).is('deleted_at', null);
      check(got.error);
      return (got.data ?? []).map((a: Db) => a.id);
    },
    async saveBalance(householdId, id, cents, asOf, stamp) {
      check((await db.from('accounts')
        .update({ balance_cents: cents, balance_as_of: asOf, updated_at: stamp, updated_by: null })
        .eq('id', id).eq('household_id', householdId)).error);
    },
    async tabRules(householdId) {
      const got = await db.from('obligations').select('id, category_id, match_words, schedule_date, start_date, tab_from')
        .eq('household_id', householdId).is('deleted_at', null).eq('status', 'active').eq('schedule_type', 'weekly')
        .not('tab_from', 'is', null).not('schedule_date', 'is', null);
      check(got.error);
      return (got.data ?? []).map((o: Db): TabRule => ({
        id: o.id, categoryId: o.category_id, words: o.match_words ?? [], anchor: o.schedule_date, startDate: o.start_date, tabFrom: o.tab_from,
      }));
    },
    async settledWeeks(householdId, billIds) {
      if (!billIds.length) return [];
      const got = await db.from('occurrence_overrides').select('obligation_id, due_date')
        .eq('household_id', householdId).is('deleted_at', null).in('obligation_id', billIds).neq('status', 'unpaid');
      check(got.error);
      return (got.data ?? []).map((o: Db) => weekKey(o.obligation_id, o.due_date));
    },
    async keptRows(householdId, ids, since) {
      const columns = 'id, entry_date, amount_cents, batch, bought_at, dedupe_key, deleted_at, updated_at, description, account_nickname';
      const none = Promise.resolve({ data: [], error: null });
      const [byId, byKey, pending] = await Promise.all([
        ids.length ? db.from('transactions').select(columns).eq('household_id', householdId).in('id', ids) : none,
        // a hand-entered entry the bank later reported keeps its own id: it is found by its key
        ids.length ? db.from('transactions').select(columns).eq('household_id', householdId).in('dedupe_key', ids.map((id) => `bank:${id}`)) : none,
        db.from('transactions').select(columns).eq('household_id', householdId).is('deleted_at', null).eq('batch', 'Bank, pending').gte('entry_date', since),
      ]);
      check(byId.error); check(byKey.error); check(pending.error);
      const found = [...(byId.data ?? []), ...(byKey.data ?? []), ...(pending.data ?? [])];
      const linked = found.length
        ? await db.from('matches').select('row_id').eq('household_id', householdId).is('deleted_at', null).in('row_id', found.map((r: Db) => r.id))
        : { data: [], error: null };
      check(linked.error);
      const matched = new Set((linked.data ?? []).map((x: Db) => x.row_id));
      const rows = new Map<string, KeptRow>();
      for (const r of found) {
        const id = purchaseIdOf({ id: r.id, dedupeKey: r.dedupe_key });
        const had = rows.get(id);
        // one that is not deleted wins over a deleted one for the same purchase
        if (had && !had.deleted) continue;
        rows.set(id, {
          id, ...(id !== r.id ? { rowId: r.id } : {}), date: r.entry_date, amountCents: Number(r.amount_cents), batch: r.batch, boughtAt: r.bought_at,
          deleted: !!r.deleted_at, updatedAt: r.updated_at, matched: matched.has(r.id), account: r.account_nickname, text: r.description,
        });
      }
      return [...rows.values()];
    },
    async manualRows(householdId) {
      const got = await db.from('transactions').select('id, entry_date, amount_cents, description, note, dedupe_key')
        .eq('household_id', householdId).is('deleted_at', null).like('dedupe_key', `${MANUAL_KEY}%`);
      check(got.error);
      return (got.data ?? []).filter((r: Db) => isManualKey(r.dedupe_key))
        .map((r: Db) => ({ id: r.id, date: r.entry_date, amountCents: Number(r.amount_cents), text: r.description || r.note || '' }));
    },
    async adoptRow(householdId, row, stamp) {
      // only while it is still a hand-entered entry: a phone may have done this a moment ago
      check((await db.from('transactions').update({
        entry_date: row.date, description: row.description, dedupe_key: row.dedupeKey, batch: row.batch,
        ...(row.boughtAt ? { bought_at: row.boughtAt } : {}), updated_at: stamp, updated_by: null,
      }).eq('id', row.rowId).eq('household_id', householdId).is('deleted_at', null).like('dedupe_key', `${MANUAL_KEY}%`)).error);
    },
    async addRows(householdId, rows, stamp) {
      const made = rows.map((r) => ({
        id: r.id, household_id: householdId, entry_date: r.date, amount_cents: r.amountCents, category_id: r.categoryId ?? null, note: r.note,
        description: r.description, source: r.source, account_nickname: r.accountNickname, dedupe_key: r.dedupeKey, batch: r.batch,
        bought_at: r.boughtAt ?? null, updated_at: stamp, updated_by: null, deleted_at: null,
      }));
      // a phone may have saved the same purchase a moment ago: its row stays
      check((await db.from('transactions').upsert(made, { onConflict: 'id', ignoreDuplicates: true })).error);
    },
    async changeRow(householdId, id, patch, stamp) {
      check((await db.from('transactions').update({
        entry_date: patch.date, amount_cents: patch.amountCents, description: patch.description, batch: patch.batch,
        ...(patch.boughtAt ? { bought_at: patch.boughtAt } : {}), ...(patch.dedupeKey ? { dedupe_key: patch.dedupeKey } : {}),
        updated_at: stamp, updated_by: null,
      }).eq('id', id).eq('household_id', householdId).is('deleted_at', null)).error);
    },
    async removeRow(householdId, id, stamp) {
      check((await db.from('transactions').update({ deleted_at: stamp, updated_at: stamp, updated_by: null })
        .eq('id', id).eq('household_id', householdId).is('deleted_at', null)).error);
    },
    async dropMatch(householdId, rowId, stamp, billIds) {
      if (!billIds.length) return;
      check((await db.from('matches').update({ deleted_at: stamp, updated_at: stamp, updated_by: null })
        .eq('row_id', rowId).eq('household_id', householdId).eq('target_type', 'bill').in('target_id', billIds).is('deleted_at', null)).error);
    },
  };
}

const deps: Deps = {
  store: store(createClient(projectUrl, serverKey(), options)),
  plaid,
  async userOf(token) {
    const { data, error } = await createClient(projectUrl, publicKey(), options).auth.getUser(token);
    return error || !data.user ? null : data.user.id;
  },
  now: () => new Date(),
  webhookUrl: Deno.env.get('PLAID_WEBHOOK_URL') || `${projectUrl}/functions/v1/house-budget-bank?action=webhook`,
  background(work) {
    // deno-lint-ignore no-explicit-any
    const runtime = (globalThis as any).EdgeRuntime;
    if (runtime?.waitUntil) runtime.waitUntil(work); else void work;
  },
  log: (line) => console.log(line),
};

Deno.serve((req) => handle(req, deps));
