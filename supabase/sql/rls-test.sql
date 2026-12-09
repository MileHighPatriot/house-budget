-- Access test for the house_budget schema. Paste into the SQL editor and Run.
--
-- It ALWAYS ends with an error on purpose. That error is the report:
--   "RLS TEST: 120 passed, 0 failed ..."
-- Ending with an error makes the database undo everything the test did, so
-- nothing is kept: no household, no rows. It creates no users and changes no
-- setting. It needs at least one user to exist (Authentication > Users); it
-- only reads that user's id.
--
-- What it proves, on every house_budget table:
--   a household member can read, add, change and remove their rows;
--   a signed-in user who is NOT a member reads 0 rows, and cannot add, change
--   or remove anything, and cannot add itself to a household;
--   a signed-out visitor cannot even look.

do $$
declare
  member uuid;
  outsider uuid := gen_random_uuid(); -- an id that is in no household
  hid uuid;
  t text;
  spec jsonb;
  row_id uuid;
  n integer;
  passed integer := 0;
  failed text := '';
  -- a valid row for each table (the common columns are added below)
  samples jsonb := '{
    "accounts": {"nickname": "Test", "balance_cents": 1000, "balance_as_of": "2026-01-01T09:00:00"},
    "streams": {"owner": "Tester", "label": "Test pay", "cadence": "weekly", "anchor_date": "2026-01-02", "planned_cents": 1000, "amount_status": "estimate", "include_in_forecast": true, "start_date": "2026-01-01"},
    "pay_overrides": {"stream_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "dated_date": "2026-01-02", "status": "expected"},
    "obligations": {"name": "Test bill", "kind": "bill", "amount_cents": 1000, "amount_status": "estimate", "schedule_type": "monthly", "schedule_day": 1, "include_in_forecast": true, "review": "done", "status": "active", "start_date": "2026-01-01"},
    "occurrence_overrides": {"obligation_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "due_date": "2026-01-01", "status": "unpaid"},
    "goals": {"position": 1, "tag": "1", "name": "Test goal", "target_cents": 1000, "target_date": "2026-02-01", "funded_by": "both", "amount_status": "estimate"},
    "transactions": {"entry_date": "2026-01-01", "amount_cents": -500},
    "categories": {"name": "Test category", "color": "s1"},
    "category_rules": {"contains": "TEST", "category_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},
    "import_mappings": {"name": "Test layout", "bank_nickname": "Test", "columns": {"date": "Date"}},
    "matches": {"row_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "target_type": "bill", "target_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "target_date": "2026-01-01"},
    "tips_log": {"work_date": "2026-01-02", "cents": 1500},
    "tip_releases": {"tab_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "release_date": "2026-01-02", "cents": 500},
    "snapshots": {},
    "settings": {"horizon_days": 90, "everyday_status": "estimate"},
    "devices": {"name": "Test device"}
  }';
  procedure_note text;
  cols text;
begin
  select id into member from auth.users order by created_at limit 1;
  if member is null then
    raise exception 'RLS TEST could not run: create at least one user first (Authentication > Users > Add user).';
  end if;
  insert into house_budget.households (name) values ('RLS test (never kept)') returning id into hid;
  insert into house_budget.household_members (household_id, user_id) values (hid, member);

  for t in select jsonb_object_keys(samples) order by 1 loop
    row_id := gen_random_uuid();
    spec := (samples -> t) || jsonb_build_object('id', row_id, 'household_id', hid, 'updated_at', now());
    -- only the columns named here are written, so every other column takes its default
    select string_agg(quote_ident(k), ', ' order by k) into cols from jsonb_object_keys(spec) as k;
    execute format('insert into house_budget.%I (%s) select %s from jsonb_populate_record(null::house_budget.%I, $1)', t, cols, cols, t) using spec;

    -- a signed-in member
    perform set_config('request.jwt.claims', json_build_object('sub', member, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      execute format('select count(*) from house_budget.%I where household_id = $1', t) into n using hid;
      if n = 1 then passed := passed + 1; else failed := failed || format(' [%s: member reads %s rows, wanted 1]', t, n); end if;
      execute format('update house_budget.%I set updated_at = now() where id = $1', t) using row_id;
      get diagnostics n = row_count;
      if n = 1 then passed := passed + 1; else failed := failed || format(' [%s: member update changed %s rows]', t, n); end if;
      execute format('update house_budget.%I set updated_at = $2 where id = $1', t) using row_id, timestamptz '2000-01-01';
      get diagnostics n = row_count;
      if n = 0 then passed := passed + 1; else failed := failed || format(' [%s: an older edit overwrote a newer one]', t); end if;
      execute format('delete from house_budget.%I where id = $1', t) using row_id;
      get diagnostics n = row_count;
      if n = 1 then passed := passed + 1; else failed := failed || format(' [%s: member delete removed %s rows]', t, n); end if;
      execute format('insert into house_budget.%I (%s) select %s from jsonb_populate_record(null::house_budget.%I, $1)', t, cols, cols, t) using spec;
      passed := passed + 1;
    exception when others then
      failed := failed || format(' [%s: member was refused: %s]', t, sqlerrm);
    end;
    reset role;

    -- a signed-in user who is not a member
    perform set_config('request.jwt.claims', json_build_object('sub', outsider, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin
      execute format('select count(*) from house_budget.%I', t) into n;
      if n = 0 then passed := passed + 1; else failed := failed || format(' [%s: OUTSIDER READ %s ROWS]', t, n); end if;
    exception when others then failed := failed || format(' [%s: outsider read errored: %s]', t, sqlerrm);
    end;
    begin
      execute format('insert into house_budget.%I (%s) select %s from jsonb_populate_record(null::house_budget.%I, $1)', t, cols, cols, t)
        using spec || jsonb_build_object('id', gen_random_uuid());
      failed := failed || format(' [%s: OUTSIDER INSERT WORKED]', t);
    exception when others then passed := passed + 1;
    end;
    begin
      execute format('update house_budget.%I set updated_at = now() where id = $1', t) using row_id;
      get diagnostics n = row_count;
      if n = 0 then passed := passed + 1; else failed := failed || format(' [%s: OUTSIDER UPDATE CHANGED %s ROWS]', t, n); end if;
    exception when others then passed := passed + 1;
    end;
    begin
      execute format('delete from house_budget.%I where id = $1', t) using row_id;
      get diagnostics n = row_count;
      if n = 0 then passed := passed + 1; else failed := failed || format(' [%s: OUTSIDER DELETE REMOVED %s ROWS]', t, n); end if;
    exception when others then passed := passed + 1;
    end;
    reset role;

    -- a signed-out visitor
    perform set_config('request.jwt.claims', '{"role": "anon"}', true);
    set local role anon;
    begin
      execute format('select count(*) from house_budget.%I', t) into n;
      if n = 0 then passed := passed + 1; else failed := failed || format(' [%s: SIGNED-OUT VISITOR READ %s ROWS]', t, n); end if;
    exception when others then passed := passed + 1; -- not even allowed to look
    end;
    reset role;

    -- the row is still there after the outsider's attempts
    execute format('select count(*) from house_budget.%I where id = $1', t) into n using row_id;
    if n = 1 then passed := passed + 1; else failed := failed || format(' [%s: the row is gone]', t); end if;
  end loop;

  -- households and membership
  perform set_config('request.jwt.claims', json_build_object('sub', outsider, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from house_budget.households;
  if n = 0 then passed := passed + 1; else failed := failed || format(' [OUTSIDER SEES %s HOUSEHOLDS]', n); end if;
  select count(*) into n from house_budget.household_members;
  if n = 0 then passed := passed + 1; else failed := failed || format(' [OUTSIDER SEES %s MEMBERS]', n); end if;
  begin
    insert into house_budget.household_members (household_id, user_id) values (hid, outsider);
    failed := failed || ' [OUTSIDER ADDED ITSELF TO THE HOUSEHOLD]';
  exception when others then passed := passed + 1;
  end;
  begin
    insert into house_budget.households (name) values ('mine');
    failed := failed || ' [OUTSIDER MADE A HOUSEHOLD]';
  exception when others then passed := passed + 1;
  end;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', member, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from house_budget.households where id = hid;
  if n = 1 then passed := passed + 1; else failed := failed || ' [member cannot see their household]'; end if;
  begin
    delete from house_budget.household_members where household_id = hid;
    get diagnostics n = row_count;
    if n = 0 then passed := passed + 1; else failed := failed || ' [a member removed a member through the API]'; end if;
  exception when others then passed := passed + 1;
  end;
  reset role;

  procedure_note := case when failed = '' then 'ALL PASSED.' else 'FAILED:' || failed end;
  raise exception 'RLS TEST: % passed, % failed. % (This error is the report. Everything the test did has been undone.)',
    passed, (length(failed) - length(replace(failed, '[', ''))), procedure_note;
end;
$$;
