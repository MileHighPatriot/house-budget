-- House Budget: a per-account choice of whether the bank's charges come in.
--
-- Not live yet. Run this once in the SQL editor before the app is given the
-- "Sync charges" switch. Running it again changes nothing.
--
-- bank_accounts
--   sync_charges   whether this account's charges and deposits are brought in.
--                  Empty (null) means "follow the ticked flag", which is what
--                  happens today. true: bring them in. false: do not.
--
-- The column is empty for every existing row, and nothing reads it until the
-- app is updated, so nothing changes when this runs. There is no default and
-- no backfill. Nothing is dropped. No policy, grant, index or trigger is
-- touched: the column is covered by the ones the table already has. Like the
-- other scripts, this touches only the house_budget schema.

begin;

alter table house_budget.bank_accounts
  add column if not exists sync_charges boolean;

comment on column house_budget.bank_accounts.sync_charges is
  'Whether this account''s charges come in. Null: follow the ticked flag.';

commit;
