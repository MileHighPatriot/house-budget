-- House Budget: weekly bills that are spent a little at a time (running tabs).
--
-- Two new columns on the bills table. Both are empty for every existing
-- row, so nothing that is stored changes and every bill behaves as before.
--   tab_from      the bill is a running tab from the week holding this date
--   tab_rollover  true: what is left at week end is added to next week
--
-- The charges themselves need no new table: each one is an entry in
-- transactions, linked to its week through matches, as a part payment is.
--
-- Like the other scripts, this touches only the house_budget schema.
-- Apply it as one explicit script. It is one transaction: all or nothing.

begin;

alter table house_budget.obligations
  add column if not exists tab_from date,
  add column if not exists tab_rollover boolean;

commit;
