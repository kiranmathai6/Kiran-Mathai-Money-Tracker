-- Live updates between devices (phone ↔ computer).
-- Adds the app's tables to Supabase's realtime publication so an open app hears about a change
-- made on another device within a second or two and pulls it. Row Level Security still applies:
-- a signed-in user is only ever told about their own rows. Additive and re-runnable; no data changes.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice 'supabase_realtime publication not found — skipping (not a Supabase database)';
    return;
  end if;
  foreach t in array array['accounts','categories','schedules','transactions','budgets','goals','loans','rules','settings'] loop
    if to_regclass('public.' || t) is not null and not exists (
      select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
