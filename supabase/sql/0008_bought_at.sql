-- House Budget: the moment a card purchase was made, when the bank gives it.
--
-- One new column on the entries table. It is empty for every existing row,
-- so nothing that is stored changes. Only purchases read from the connected
-- bank ever fill it in. The forecast uses it for one thing: a purchase made on
-- the same day the balance was read is counted as already in that balance
-- only when it was made before the balance was read.
--
-- Like the other scripts, this touches only the house_budget schema.
-- Apply it as one explicit script. It is safe to run twice.

begin;

alter table house_budget.transactions
  add column if not exists bought_at timestamptz;

commit;
