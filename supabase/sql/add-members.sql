-- One time, in the Supabase SQL editor: make the household and add its members.
-- Replace the two placeholders with the sign-in emails, then Run.
-- Do not save the filled-in copy anywhere in the repo.
--
-- Safe to run again: it reuses the household and skips members already added.

do $$
declare
  emails text[] := array['FIRST_EMAIL_HERE', 'SECOND_EMAIL_HERE'];
  hid uuid;
  e text;
  uid uuid;
begin
  select id into hid from house_budget.households order by created_at limit 1;
  if hid is null then
    insert into house_budget.households (name) values ('Household') returning id into hid;
  end if;
  foreach e in array emails loop
    select id into uid from auth.users where lower(email) = lower(e);
    if uid is null then
      raise exception 'No user with the email %. Create the user first (Authentication > Users).', e;
    end if;
    insert into house_budget.household_members (household_id, user_id, role)
    values (hid, uid, 'owner')
    on conflict do nothing;
  end loop;
end;
$$;

select h.name as household, count(m.user_id) as members
from house_budget.households h
left join house_budget.household_members m on m.household_id = h.id
group by h.id, h.name;
