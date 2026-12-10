-- Mathai Money v2 — schedule the background job (free pg_cron extension on Supabase).
-- Runs every hour at :07. Hourly (rather than once a night) means a missed run is
-- caught up within the hour, and the job is idempotent so extra runs are harmless.
create extension if not exists pg_cron;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'mm-generate-due') then
    perform cron.unschedule('mm-generate-due');
  end if;
  perform cron.schedule('mm-generate-due', '7 * * * *', 'select public.mm_generate_due()');
end $$;
