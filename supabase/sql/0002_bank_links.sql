-- House Budget: bank links, so a bank can report the balance.
--
-- Three tables that only the server function "house-budget-bank" can reach.
-- They hold what the bank link service hands back when a bank is connected.
-- Signed-in people get no access at all: row level security is on, there are
-- no policies, and nothing is granted to anon or authenticated. The apps never
-- see these rows. They are not part of sync, realtime, backups or exports.
--
-- Like the first script, this touches only the house_budget schema.
-- Apply it as one explicit script. It is one transaction: all or nothing.

begin;

-- One row per connected bank sign-in.
create table house_budget.bank_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references house_budget.households (id) on delete cascade,
  access_token text not null,
  link_item text not null unique,
  bank_name text not null default '',
  needs_sign_in boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index bank_items_household on house_budget.bank_items (household_id);

-- The accounts inside a connected bank. "counts" means: part of the app's balance.
create table house_budget.bank_accounts (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references house_budget.bank_items (id) on delete cascade,
  household_id uuid not null references house_budget.households (id) on delete cascade,
  link_account text not null,
  label text not null default '', -- digits masked before it is stored
  kind text not null default '',
  counts boolean not null default false,
  last_cents bigint,
  last_at timestamptz,
  unique (item_id, link_account)
);
create index bank_accounts_household on house_budget.bank_accounts (household_id);

-- When the household's balances were last fetched, and how it went.
create table house_budget.bank_state (
  household_id uuid primary key references house_budget.households (id) on delete cascade,
  refreshed_at timestamptz,
  last_error text not null default ''
);

alter table house_budget.bank_items enable row level security;
alter table house_budget.bank_accounts enable row level security;
alter table house_budget.bank_state enable row level security;

revoke all on table house_budget.bank_items from anon, authenticated;
revoke all on table house_budget.bank_accounts from anon, authenticated;
revoke all on table house_budget.bank_state from anon, authenticated;

grant select, insert, update, delete on table house_budget.bank_items to service_role;
grant select, insert, update, delete on table house_budget.bank_accounts to service_role;
grant select, insert, update, delete on table house_budget.bank_state to service_role;

commit;
