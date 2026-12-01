-- House Budget: more ways a bill can repeat, and spending that repeats.
--
-- Two rules on the bills table get longer lists. No column is added and no
-- stored row changes.
--   schedule_type  adds daily, weekly, two-weeks and two-months
--                  (weekly, two-weeks and two-months count from schedule_date)
--   kind           adds expense (spending that repeats, such as food each week)
--
-- The old rules are found by what they check, not by name, so this works
-- whatever they were called. Like the other scripts, this touches only the
-- house_budget schema. It is one transaction: all or nothing.

begin;

do $$
declare rule record;
begin
  for rule in
    select conname from pg_constraint
    where conrelid = 'house_budget.obligations'::regclass and contype = 'c'
      and (pg_get_constraintdef(oid) like '%schedule_type%' or pg_get_constraintdef(oid) like '%kind%')
  loop
    execute format('alter table house_budget.obligations drop constraint %I', rule.conname);
  end loop;
end $$;

alter table house_budget.obligations
  add constraint obligations_schedule_type_check
    check (schedule_type in ('monthly', 'twice-monthly', 'once', 'daily', 'weekly', 'two-weeks', 'two-months')),
  add constraint obligations_kind_check
    check (kind in ('bill', 'card', 'loan', 'subscription', 'one-time', 'expense'));

commit;
