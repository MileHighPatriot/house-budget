-- House Budget: a late fee accepted for one due date.
--
-- One new column on the per-due-date table. It is false for every existing
-- row, so nothing that is stored changes.
--   fee_accepted  true when the late fee for this one due date is accepted
--                 and already part of the amount, so the app stops warning
--                 about it. Other due dates of the same bill are not touched.
--
-- No rule or policy changes. Like the other scripts, this touches only the
-- house_budget schema. Apply it as one explicit script. It is one
-- transaction: all or nothing.

begin;

alter table house_budget.occurrence_overrides
  add column fee_accepted boolean not null default false;

commit;
