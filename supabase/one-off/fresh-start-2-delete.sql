-- FRESH START — STEP 2: PERMANENTLY DELETE the old app's financial records.
-- ⚠️  Irreversible. The owner asked for this with NO backup. Run ONLY after the owner has
--     reviewed step 1 and given final confirmation.
-- Keeps: every table and column (structure), logins/authentication, the new app's tables,
--        security settings and all functions. Deletes: the ROWS of the old (v1) tables.
-- Also locks the old tables so nothing can read or write them through the public app key
-- (the old app had no login, so these tables may have been readable by anyone with the key).
-- Not a migration: never applied automatically.

begin;

do $$
declare
  t text;
  n bigint;
begin
  foreach t in array array['expenses','income','recurring_expenses','banks','expense_categories','income_categories'] loop
    if to_regclass('public.' || t) is not null then
      execute format('delete from public.%I', t);
      get diagnostics n = row_count;
      raise notice 'cleared %: % rows', t, n;
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on public.%I from anon, authenticated', t);
    end if;
  end loop;
end $$;

-- the one-time import helper for old records is no longer needed
revoke all on function public.mm_legacy_export() from authenticated;

commit;

-- Check: every old table now has 0 rows and is not readable with the public key
select t.table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint as rows,
       has_table_privilege('anon', format('public.%I', t.table_name), 'select') as readable_by_public_key
from information_schema.tables t
where t.table_schema = 'public' and t.table_name in ('banks','expenses','income','expense_categories','income_categories','recurring_expenses');
