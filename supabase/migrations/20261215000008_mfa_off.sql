-- The owner chose not to use an authenticator app (two-step sign-in), so the database no longer asks for one.
-- Undoes 20261214000007_mfa.sql: removes the extra "mfa_required" policies and their checker function.
-- Every table keeps its normal security (only your own rows, signed in; no deletes). No data changes.
-- Re-runnable.
do $$
declare
  t text;
begin
  foreach t in array array['accounts','categories','schedules','transactions','budgets','goals','loans','rules','settings','push_subscriptions'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop policy if exists mfa_required on public.%I', t);
    end if;
  end loop;
end $$;
drop function if exists public.mm_mfa_ok();
