alter table house_budget.settings add column if not exists health jsonb check (jsonb_typeof(health) = 'object');
