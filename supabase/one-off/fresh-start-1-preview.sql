-- FRESH START — STEP 1: PREVIEW (read-only, changes nothing)
-- Lists every table in the app's database with how many rows it holds, the date range of
-- the old records, and who can currently read the old tables. Run this first and review it.
-- Not a migration: never applied automatically.

select t.table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', t.table_name), false, true, '')))[1]::text::bigint as rows,
       case when t.table_name in ('banks','expenses','income','expense_categories','income_categories','recurring_expenses')
            then 'old app (v1)' else 'new app (v2)' end as belongs_to,
       c.relrowsecurity as row_level_security_on,
       has_table_privilege('anon', format('public.%I', t.table_name), 'select') as readable_by_public_key
from information_schema.tables t
join pg_class c on c.relname = t.table_name and c.relnamespace = 'public'::regnamespace
where t.table_schema = 'public' and t.table_type = 'BASE TABLE'
order by belongs_to, t.table_name;

-- Date range of the old transactions (no amounts shown)
select 'expenses' as table_name, min(date)::text as earliest, max(date)::text as latest from public.expenses
union all
select 'income', min(date)::text, max(date)::text from public.income;
