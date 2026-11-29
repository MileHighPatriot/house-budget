-- House Budget, inside a Supabase project it SHARES with another app.
--
-- Everything here lives in two schemas of its own:
--   house_budget          the tables (added to the Data API's exposed schemas)
--   house_budget_private  helper functions (never exposed)
-- The only statements that reach outside them are "alter publication
-- supabase_realtime add table house_budget.<table>", which add these tables
-- to live updates and leave the publication's other tables alone.
-- Nothing in the public schema, in auth, in storage or in any other app's
-- objects is created, changed or dropped. Keep it that way.
--
-- Run it once, as one transaction, in the SQL editor. If any statement
-- fails, nothing is kept. Never run it through "supabase db push".
--
-- One household's data, shared by its members and nobody else.
--
-- Money is integer cents (bigint). Calendar dates are date (America/Denver).
-- Accounts are nicknames only: there is no column anywhere for a bank, card,
-- loan or ticket identifier, and there must never be.
--
-- Every data table carries:
--   id                uuid, made on the device
--   household_id      whose row it is
--   updated_at        when it was edited, by the device's clock (newer wins)
--   updated_by        the device that edited it
--   server_updated_at set here on every write; devices pull "changed since"
--   deleted_at        set instead of deleting the row, so deletes reach every device

begin;

create schema house_budget;
create schema house_budget_private;

create table house_budget.households (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Household',
  created_at timestamptz not null default now()
);

create table house_budget.household_members (
  household_id uuid not null references house_budget.households (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
create index household_members_user on house_budget.household_members (user_id);

-- Membership check for the policies. It reads the members table as its owner,
-- so the policies on that table do not have to read themselves.
create function house_budget_private.is_household_member(hid uuid)
returns boolean
language sql
security definer
set search_path = ''
stable
as $$
  select exists (
    select 1 from house_budget.household_members m
    where m.household_id = hid and m.user_id = (select auth.uid())
  );
$$;
revoke execute on function house_budget_private.is_household_member(uuid) from public;
grant usage on schema house_budget_private to authenticated;
grant execute on function house_budget_private.is_household_member(uuid) to authenticated;

-- Runs on every write to a data table.
-- An older edit never overwrites a newer one, and a row never changes household.
create function house_budget_private.touch_row()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.household_id is distinct from old.household_id then
      raise exception 'a row cannot move to another household';
    end if;
    if new.updated_at < old.updated_at then
      return null; -- the stored row is newer: keep it
    end if;
  end if;
  new.server_updated_at := clock_timestamp();
  return new;
end;
$$;
revoke execute on function house_budget_private.touch_row() from public;

create table house_budget.accounts (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  nickname text not null,
  balance_cents bigint not null,
  balance_as_of timestamp not null, -- Denver wall time
  note text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.streams (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  owner text not null,
  label text not null,
  cadence text not null check (cadence in ('weekly', 'biweekly')),
  anchor_date date not null,
  land_offset_days integer not null default 0,
  planned_cents bigint not null,
  amount_status text not null check (amount_status in ('confirmed', 'estimate')),
  include_in_forecast boolean not null,
  start_date date not null,
  end_date date,
  archived boolean,
  role text,
  match_words text[],
  note text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.pay_overrides (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  stream_id uuid not null,
  dated_date date not null,
  status text not null check (status in ('expected', 'landed', 'skipped')),
  actual_cents bigint,
  actual_land_date date,
  note text,
  combined boolean,
  open_week boolean,
  split_total_cents bigint,
  combined_note text,
  suggest_check_cents bigint,
  suggest_tips_cents bigint,
  suggest_note text,
  split_hint text,
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.obligations (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('bill', 'card', 'loan', 'subscription', 'one-time')),
  amount_cents bigint not null,
  amount_status text not null check (amount_status in ('confirmed', 'estimate', 'confirm')),
  amount_unknown boolean,
  confirm_note text,
  schedule_type text not null check (schedule_type in ('monthly', 'twice-monthly', 'once')),
  schedule_day integer,
  schedule_days integer[],
  schedule_date date,
  amount_changes jsonb,
  late_after_day integer,
  late_fee_cents bigint,
  include_in_forecast boolean not null,
  review text not null check (review in ('pending', 'done')),
  status text not null check (status in ('active', 'cancelled')),
  start_date date not null,
  category_id uuid,
  match_words text[],
  match_tolerance_cents bigint,
  match_tolerance_pct numeric,
  match_days_before integer,
  match_days_after integer,
  notes text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.occurrence_overrides (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  obligation_id uuid not null,
  due_date date not null,
  status text not null check (status in ('unpaid', 'paid', 'paid-elsewhere', 'skipped', 'open')),
  paid_cents bigint,
  paid_date date,
  amount_cents bigint,
  amount_status text check (amount_status in ('confirmed', 'estimate', 'confirm')),
  amount_unknown boolean,
  confirm_note text,
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.goals (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  position integer not null,
  tag text not null,
  name text not null,
  target_cents bigint not null,
  target_date date not null,
  stretch_date date,
  alt_target_cents bigint,
  alt_date date,
  alt_note text,
  saved_cents bigint not null default 0,
  funded_by text not null,
  amount_status text not null check (amount_status in ('confirmed', 'estimate', 'confirm')),
  confirm_note text,
  done boolean,
  archived boolean,
  note text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.transactions (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  entry_date date not null,
  amount_cents bigint not null,
  category_id uuid,
  note text not null default '',
  description text, -- imported rows: the bank's text with every run of 4+ digits masked
  source text check (source in ('import')),
  account_nickname text,
  dedupe_key text,
  batch text,
  no_match boolean,
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.categories (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  name text not null,
  color text not null,
  parent_id uuid,
  planned_cents bigint not null default 0,
  everyday boolean not null default false,
  position integer not null default 0,
  archived boolean,
  original_cents bigint,
  kind text check (kind in ('uncategorized', 'transfer')),
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.category_rules (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  contains text not null,
  category_id uuid not null,
  position integer not null default 0,
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.import_mappings (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  name text not null,
  bank_nickname text not null,
  columns jsonb not null, -- header names only, never data rows
  headers text[] not null default '{}',
  date_format text,
  last_used date,
  uses integer not null default 0,
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create table house_budget.matches (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  row_id uuid not null,
  target_type text not null check (target_type in ('bill', 'pay')),
  target_id uuid not null,
  target_date date not null,
  keep_manual boolean,
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

-- One row per household: the "typical month" reference figures.
create table house_budget.snapshots (
  id uuid primary key,
  household_id uuid not null unique references house_budget.households (id) on delete cascade,
  label text not null default '',
  source text,
  income_cents bigint not null default 0,
  income_by_owner jsonb not null default '[]',
  outgo_cents bigint not null default 0,
  categories jsonb not null default '[]',
  net_cents bigint not null default 0,
  alt_net_cents bigint not null default 0,
  alt_note text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

-- One row per household: the forecast settings both of us share.
create table house_budget.settings (
  id uuid primary key,
  household_id uuid not null unique references house_budget.households (id) on delete cascade,
  horizon_days integer not null,
  cushion_cents bigint not null default 0,
  include_everyday boolean not null default false,
  everyday_daily_cents bigint not null default 0,
  everyday_status text not null check (everyday_status in ('confirmed', 'estimate')),
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

-- The phones and computers that have signed in, so a change can say where it came from.
create table house_budget.devices (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  name text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

-- Access. The schema itself: signed-in users and the server-side secret key
-- may look inside; signed-out visitors (anon) may not.
revoke all on schema house_budget from public, anon;
grant usage on schema house_budget to authenticated, service_role;
revoke all on schema house_budget_private from public, anon;

-- Nothing for signed-out visitors. Signed-in users get only what the
-- policies below allow, and the policies allow only their own household.
alter table house_budget.households enable row level security;
alter table house_budget.household_members enable row level security;
revoke all on table house_budget.households, house_budget.household_members from anon, authenticated;
grant select on table house_budget.households, house_budget.household_members to authenticated;
-- the secret key (server side only, never in the app) is used by the access test
grant select, insert, update, delete on table house_budget.households, house_budget.household_members to service_role;

create policy "members read their household" on house_budget.households
  for select to authenticated
  using ((select house_budget_private.is_household_member(id)));

create policy "members read their household's members" on house_budget.household_members
  for select to authenticated
  using ((select house_budget_private.is_household_member(household_id)));
-- No insert, update or delete policy on these two tables: nobody can add
-- themselves to a household through the API. Members are added in the SQL
-- editor (see supabase/sql/add-members.sql).

do $$
declare
  t text;
begin
  foreach t in array array[
    'accounts', 'streams', 'pay_overrides', 'obligations', 'occurrence_overrides', 'goals',
    'transactions', 'categories', 'category_rules', 'import_mappings', 'matches',
    'snapshots', 'settings', 'devices'
  ] loop
    execute format('create index %I on house_budget.%I (household_id, server_updated_at)', t || '_household_changed', t);
    execute format('create trigger touch_row before insert or update on house_budget.%I for each row execute function house_budget_private.touch_row()', t);
    execute format('alter table house_budget.%I enable row level security', t);
    execute format('revoke all on table house_budget.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on table house_budget.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table house_budget.%I to service_role', t);
    execute format('create policy "members read" on house_budget.%I for select to authenticated using ((select house_budget_private.is_household_member(household_id)))', t);
    execute format('create policy "members add" on house_budget.%I for insert to authenticated with check ((select house_budget_private.is_household_member(household_id)))', t);
    execute format('create policy "members change" on house_budget.%I for update to authenticated using ((select house_budget_private.is_household_member(household_id))) with check ((select house_budget_private.is_household_member(household_id)))', t);
    execute format('create policy "members remove" on house_budget.%I for delete to authenticated using ((select house_budget_private.is_household_member(household_id)))', t);
    -- live updates between devices (Realtime checks the read policy per subscriber)
    execute format('alter publication supabase_realtime add table house_budget.%I', t);
  end loop;
end;
$$;

commit;
