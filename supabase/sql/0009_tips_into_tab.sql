-- House Budget: logged tips can go into a spending tab, and unspent tip money
-- can be released for other things.
--
-- This is already live. The file is here so the repo matches the database,
-- and it is written so that running it again changes nothing: every step
-- checks first. Nothing is ever dropped.
--
-- Nothing that was stored changes: every new column is empty for every
-- existing row. Tips are still never income in the forecast before they arrive.
--
-- settings
--   tips_tab_id     the spending tab that logged tips go into (a bill's id), or empty for none
-- tips_log, per entry
--   from_paycheck   true: these tips came on a paycheck, not as cash
--   pay_stream_id   the paycheck they came on (an income stream's id), when linked
--   pay_date        which payday of that stream
--   tab_id          the spending tab this entry goes into, or empty: log only
-- tip_releases, one row per "use tips elsewhere"
--   tab_id          the spending tab the tip money is released from
--   release_date    the day it was released
--   cents           how much, in whole cents
--   note            optional words
--
-- The new table has the same index, touch trigger, grants, member-only
-- policies and live-update line that 0001 gives every data table. No existing
-- policy is touched. Like the other scripts, this touches only the
-- house_budget schema. It is one transaction: all or nothing.

begin;

alter table house_budget.settings
  add column if not exists tips_tab_id uuid;

alter table house_budget.tips_log
  add column if not exists from_paycheck boolean,
  add column if not exists pay_stream_id uuid,
  add column if not exists pay_date date,
  add column if not exists tab_id uuid;

create table if not exists house_budget.tip_releases (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  tab_id uuid not null,
  release_date date not null,
  cents bigint not null check (cents > 0),
  note text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create index if not exists tip_releases_household_changed on house_budget.tip_releases (household_id, server_updated_at);

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'house_budget.tip_releases'::regclass and tgname = 'touch_row' and not tgisinternal
  ) then
    create trigger touch_row before insert or update on house_budget.tip_releases
      for each row execute function house_budget_private.touch_row();
  end if;
end
$$;

alter table house_budget.tip_releases enable row level security;
revoke all on table house_budget.tip_releases from anon, authenticated;
grant select, insert, update, delete on table house_budget.tip_releases to authenticated;
grant select, insert, update, delete on table house_budget.tip_releases to service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'house_budget' and tablename = 'tip_releases' and policyname = 'members read') then
    create policy "members read" on house_budget.tip_releases for select to authenticated
      using ((select house_budget_private.is_household_member(household_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'house_budget' and tablename = 'tip_releases' and policyname = 'members add') then
    create policy "members add" on house_budget.tip_releases for insert to authenticated
      with check ((select house_budget_private.is_household_member(household_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'house_budget' and tablename = 'tip_releases' and policyname = 'members change') then
    create policy "members change" on house_budget.tip_releases for update to authenticated
      using ((select house_budget_private.is_household_member(household_id)))
      with check ((select house_budget_private.is_household_member(household_id)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'house_budget' and tablename = 'tip_releases' and policyname = 'members remove') then
    create policy "members remove" on house_budget.tip_releases for delete to authenticated
      using ((select house_budget_private.is_household_member(household_id)));
  end if;
end
$$;

-- live updates between devices (Realtime checks the read policy per subscriber)
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'house_budget' and tablename = 'tip_releases'
  ) then
    alter publication supabase_realtime add table house_budget.tip_releases;
  end if;
end
$$;

commit;
