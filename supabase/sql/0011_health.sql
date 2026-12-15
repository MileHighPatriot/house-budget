alter table house_budget.settings
  add column if not exists health jsonb check (jsonb_typeof(health) = 'object');
alter table house_budget.streams
  add column if not exists semi jsonb check (jsonb_typeof(semi) = 'object');
