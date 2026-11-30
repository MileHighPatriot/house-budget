-- House Budget: paying one due date some other way than on the day.
--
-- Four new columns on the per-due-date table. All are empty for every
-- existing row, so nothing that is stored changes.
--   plan_kind   moved (a different day), put-off (deliberately late) or plan (several payments)
--   pay_date    moved and put-off: the day it will be paid
--   plan_parts  plan: the payments, each with a date, an amount and whether it is paid
--   plan_note   a few words about why
--
-- Like the other scripts, this touches only the house_budget schema.
-- Apply it as one explicit script. It is one transaction: all or nothing.

begin;

alter table house_budget.occurrence_overrides
  add column plan_kind text check (plan_kind in ('moved', 'put-off', 'plan')),
  add column pay_date date,
  add column plan_parts jsonb,
  add column plan_note text;

commit;
