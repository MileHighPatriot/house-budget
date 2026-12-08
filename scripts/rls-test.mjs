// Access test for the hosted Supabase project (shared with another app; only
// the house_budget schema and two throwaway sign-ins are touched).
//
//   node --env-file=.env scripts/rls-test.mjs
//
// Needs VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY and SUPABASE_SECRET_KEY
// in a git-ignored .env on this Mac. The secret key is used only here, to make
// and remove a throwaway household and two throwaway users. It never goes in
// the app, the repo or a workflow.
//
// It makes its own test household, so the real household's rows are not touched.
// Checks: a member can read and write their household; a signed-in user who is
// not a member reads 0 rows and fails every insert, update and delete on every
// table, and cannot add itself to a household; a signed-out visitor gets nothing.

import { randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const url = process.env.VITE_SUPABASE_URL;
const publishable = process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const secret = process.env.SUPABASE_SECRET_KEY;
if (!url || !publishable || !secret) {
  console.error('Missing VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY or SUPABASE_SECRET_KEY in .env');
  process.exit(2);
}

// Everything is in the house_budget schema. This script never addresses another schema's tables.
const options = { db: { schema: 'house_budget' }, auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(url, secret, options);
const now = () => new Date().toISOString();
const base = (hid) => ({ id: randomUUID(), household_id: hid, updated_at: now() });

/** A valid row for each data table, and a column to change in the update check. */
const TABLES = {
  accounts: [(h) => ({ ...base(h), nickname: 'Test account', balance_cents: 1000, balance_as_of: '2026-01-01T09:00' }), { note: 'changed' }],
  streams: [(h) => ({ ...base(h), owner: 'Tester', label: 'Test pay', cadence: 'weekly', anchor_date: '2026-01-02', planned_cents: 1000, amount_status: 'estimate', include_in_forecast: true, start_date: '2026-01-01' }), { note: 'changed' }],
  pay_overrides: [(h) => ({ ...base(h), stream_id: randomUUID(), dated_date: '2026-01-02', status: 'expected' }), { note: 'changed' }],
  obligations: [(h) => ({ ...base(h), name: 'Test bill', kind: 'bill', amount_cents: 1000, amount_status: 'estimate', schedule_type: 'monthly', schedule_day: 1, include_in_forecast: true, review: 'done', status: 'active', start_date: '2026-01-01' }), { notes: 'changed' }],
  occurrence_overrides: [(h) => ({ ...base(h), obligation_id: randomUUID(), due_date: '2026-01-01', status: 'unpaid' }), { confirm_note: 'changed' }],
  goals: [(h) => ({ ...base(h), position: 1, tag: '1', name: 'Test goal', target_cents: 1000, target_date: '2026-02-01', funded_by: 'both', amount_status: 'estimate' }), { note: 'changed' }],
  transactions: [(h) => ({ ...base(h), entry_date: '2026-01-01', amount_cents: -500 }), { note: 'changed' }],
  categories: [(h) => ({ ...base(h), name: 'Test category', color: 's1' }), { name: 'changed' }],
  category_rules: [(h) => ({ ...base(h), contains: 'TEST', category_id: randomUUID() }), { contains: 'changed' }],
  import_mappings: [(h) => ({ ...base(h), name: 'Test layout', bank_nickname: 'Test account', columns: { date: 'Date', description: 'Description', amount: 'Amount' } }), { name: 'changed' }],
  matches: [(h) => ({ ...base(h), row_id: randomUUID(), target_type: 'bill', target_id: randomUUID(), target_date: '2026-01-01' }), { keep_manual: true }],
  tips_log: [(h) => ({ ...base(h), work_date: '2026-01-02', cents: 1500 }), { note: 'changed' }],
  snapshots: [(h) => ({ ...base(h) }), { label: 'changed' }],
  settings: [(h) => ({ ...base(h), horizon_days: 90, everyday_status: 'estimate' }), { horizon_days: 30 }],
  devices: [(h) => ({ ...base(h), name: 'Test device' }), { name: 'changed' }],
};

let passed = 0;
const failures = [];
function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? `: ${detail}` : ''}`);
}

async function makeUser(tag) {
  const email = `rls-test-${tag}-${randomBytes(6).toString('hex')}@example.com`;
  const password = randomBytes(24).toString('base64url');
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`could not create the ${tag} test user: ${error.message}`);
  const client = createClient(url, publishable, options);
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) throw new Error(`could not sign in as the ${tag} test user: ${signIn.error.message}`);
  return { id: data.user.id, client };
}

const cleanup = { users: [], households: [] };
try {
  const member = await makeUser('member');
  cleanup.users.push(member.id);
  const outsider = await makeUser('outsider');
  cleanup.users.push(outsider.id);

  const made = await admin.from('households').insert({ name: 'RLS test (safe to delete)' }).select().single();
  if (made.error) throw new Error(`could not create the test household: ${made.error.message}`);
  const hid = made.data.id;
  cleanup.households.push(hid);
  const joined = await admin.from('household_members').insert({ household_id: hid, user_id: member.id });
  if (joined.error) throw new Error(`could not add the test member: ${joined.error.message}`);

  const anon = createClient(url, publishable, options);

  // households and members
  check('member reads their household', (await member.client.from('households').select('id')).data?.length === 1);
  check('member reads the member list', (await member.client.from('household_members').select('user_id').eq('household_id', hid)).data?.length === 1);
  check('outsider reads 0 households', ((await outsider.client.from('households').select('id')).data ?? []).length === 0);
  check('outsider reads 0 members', ((await outsider.client.from('household_members').select('user_id')).data ?? []).length === 0);
  check('outsider cannot add itself to the household', !!(await outsider.client.from('household_members').insert({ household_id: hid, user_id: outsider.id })).error);
  check('outsider cannot make a household', !!(await outsider.client.from('households').insert({ name: 'mine' })).error);
  check('member cannot add the outsider', !!(await member.client.from('household_members').insert({ household_id: hid, user_id: outsider.id })).error);
  check('member cannot remove a member', ((await member.client.from('household_members').delete().eq('household_id', hid).select()).data ?? []).length === 0);
  check('outsider is still not a member', ((await admin.from('household_members').select('user_id').eq('household_id', hid)).data ?? []).length === 1);
  check('signed-out visitor reads 0 households', ((await anon.from('households').select('id')).data ?? []).length === 0);

  for (const [table, [make, change]] of Object.entries(TABLES)) {
    const seedRow = make(hid);
    const seeded = await admin.from(table).insert(seedRow);
    if (seeded.error) { check(`${table}: set up`, false, seeded.error.message); continue; }
    const stored = async () => (await admin.from(table).select('*').eq('id', seedRow.id).maybeSingle()).data;
    const before = JSON.stringify(await stored());
    const single = table === 'snapshots' || table === 'settings'; // one row per household

    // member
    const read = await member.client.from(table).select('id').eq('household_id', hid);
    check(`${table}: member reads the row`, read.data?.length === 1, read.error?.message);
    if (!single) {
      const own = make(hid);
      const ins = await member.client.from(table).insert(own).select('id');
      check(`${table}: member inserts`, ins.data?.length === 1, ins.error?.message);
      const del = await member.client.from(table).delete().eq('id', own.id).select('id');
      check(`${table}: member deletes`, del.data?.length === 1, del.error?.message);
    }
    const upd = await member.client.from(table).update({ ...change, updated_at: now() }).eq('id', seedRow.id).select('id, server_updated_at');
    check(`${table}: member updates`, upd.data?.length === 1, upd.error?.message);
    const stale = await member.client.from(table).update({ updated_at: '2000-01-01T00:00:00Z' }).eq('id', seedRow.id).select('id');
    check(`${table}: an older edit does not overwrite a newer one`, !stale.error && (stale.data ?? []).length === 0, stale.error?.message);
    const moved = await member.client.from(table).update({ household_id: randomUUID(), updated_at: now() }).eq('id', seedRow.id).select('id');
    check(`${table}: a row cannot change household`, !!moved.error || (moved.data ?? []).length === 0);
    const afterMember = JSON.stringify(await stored());

    // outsider: signed in, not a member
    const oRead = await outsider.client.from(table).select('id');
    check(`${table}: outsider reads 0 rows`, !oRead.error && oRead.data.length === 0, oRead.error?.message ?? `${oRead.data?.length} rows`);
    const oIns = await outsider.client.from(table).insert(make(hid));
    check(`${table}: outsider insert fails`, !!oIns.error);
    const oUp = await outsider.client.from(table).upsert({ ...seedRow, ...change, updated_at: now() });
    check(`${table}: outsider upsert fails`, !!oUp.error);
    const oUpd = await outsider.client.from(table).update({ ...change, updated_at: now() }).eq('id', seedRow.id).select('id');
    check(`${table}: outsider update changes 0 rows`, (oUpd.data ?? []).length === 0);
    const oDel = await outsider.client.from(table).delete().eq('id', seedRow.id).select('id');
    check(`${table}: outsider delete removes 0 rows`, (oDel.data ?? []).length === 0);
    check(`${table}: the row is exactly as the member left it`, JSON.stringify(await stored()) === afterMember && afterMember !== before);

    // signed out
    const aRead = await anon.from(table).select('id');
    check(`${table}: signed-out visitor reads nothing`, (aRead.data ?? []).length === 0);
    check(`${table}: signed-out insert fails`, !!(await anon.from(table).insert(make(hid))).error);
  }
} catch (err) {
  failures.push(String(err?.message ?? err));
} finally {
  for (const id of cleanup.households) {
    const { error } = await admin.from('households').delete().eq('id', id);
    if (error) failures.push(`clean-up: could not remove the test household: ${error.message}`);
  }
  for (const id of cleanup.users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) failures.push(`clean-up: could not remove a test user: ${error.message}`);
  }
}

console.log(`RLS test: ${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log(`  FAILED  ${f}`);
process.exit(failures.length ? 1 : 0);
