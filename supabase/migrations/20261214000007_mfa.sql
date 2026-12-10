-- Two-step sign-in (MFA) enforced by the database itself, not just the app.
-- Once a login has a verified second factor (an authenticator app), every table refuses a session that
-- hasn't completed the 6-digit code step (JWT "aal" claim must be "aal2"). A stolen password alone gets nothing.
-- Logins without a second factor are unaffected (the app asks the owner to set one up straight away).
-- Additive and re-runnable: a checker function + one extra *restrictive* policy per table. No data changes.

create or replace function public.mm_mfa_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((auth.jwt() ->> 'aal'), '') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status::text = 'verified'
      )
$$;
revoke all on function public.mm_mfa_ok() from public;
revoke all on function public.mm_mfa_ok() from anon;
grant execute on function public.mm_mfa_ok() to authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['accounts','categories','schedules','transactions','budgets','goals','loans','rules','settings','push_subscriptions'] loop
    if to_regclass('public.' || t) is not null and not exists (
      select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = 'mfa_required'
    ) then
      execute format(
        'create policy mfa_required on public.%I as restrictive for all to authenticated using ((select public.mm_mfa_ok())) with check ((select public.mm_mfa_ok()))',
        t);
    end if;
  end loop;
end $$;
