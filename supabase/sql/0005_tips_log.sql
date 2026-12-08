-- House Budget: a tips log, one row per shift worked.
--
-- One new table, house_budget.tips_log. Nothing else changes: no existing
-- table, column, rule or policy is touched. Tips kept here are never income
-- in the forecast; the app only adds them up by week.
--   work_date  the day of the shift
--   cents      tips for that shift, in whole cents
--   note       optional words about the shift
--
-- The new table gets the same index, touch trigger, grants, member-only
-- policies and live-update line that 0001 gives every data table. Like the
-- other scripts, this touches only the house_budget schema. It is one
-- transaction: all or nothing. Run it once, in the SQL editor.

begin;

create table house_budget.tips_log (
  id uuid primary key,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  work_date date not null,
  cents bigint not null check (cents >= 0),
  note text not null default '',
  updated_at timestamptz not null,
  updated_by uuid,
  server_updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz
);

create index tips_log_household_changed on house_budget.tips_log (household_id, server_updated_at);
create trigger touch_row before insert or update on house_budget.tips_log
  for each row execute function house_budget_private.touch_row();

alter table house_budget.tips_log enable row level security;
revoke all on table house_budget.tips_log from anon, authenticated;
grant select, insert, update, delete on table house_budget.tips_log to authenticated;
grant select, insert, update, delete on table house_budget.tips_log to service_role;

create policy "members read" on house_budget.tips_log for select to authenticated
  using ((select house_budget_private.is_household_member(household_id)));
create policy "members add" on house_budget.tips_log for insert to authenticated
  with check ((select house_budget_private.is_household_member(household_id)));
create policy "members change" on house_budget.tips_log for update to authenticated
  using ((select house_budget_private.is_household_member(household_id)))
  with check ((select house_budget_private.is_household_member(household_id)));
create policy "members remove" on house_budget.tips_log for delete to authenticated
  using ((select house_budget_private.is_household_member(household_id)));

-- live updates between devices (Realtime checks the read policy per subscriber)
alter publication supabase_realtime add table house_budget.tips_log;

commit;
