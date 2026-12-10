-- Mathai Money v2 — tighten Supabase's default permissions (additive, safe to re-run).
-- Supabase grants every new table/function to its standard roles. The app only ever needs
-- select/insert/update on its own rows, so take everything else away.
do $$
declare t text;
begin
  foreach t in array array['accounts','categories','schedules','transactions','budgets','goals','loans','rules','settings','push_subscriptions'] loop
    execute format('revoke delete, truncate, references, trigger on public.%I from authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- Internal job log: server functions only.
revoke all on public.mm_job_runs from anon, authenticated;

-- Helper functions: nothing the app or the public calls directly.
revoke all on function public.mm_occurrences(public.schedules, date, date) from public, anon, authenticated;
revoke all on function public.mm_ymd(int, int, int) from public, anon, authenticated;
revoke all on function public.mm_touch() from public, anon, authenticated;
