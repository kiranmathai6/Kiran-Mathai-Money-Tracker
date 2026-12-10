-- Mathai Money v2 — background automation
-- Creates due scheduled transactions in the database itself, so salary, rent and bills
-- appear even when the app has not been opened.
--
-- KEEP IN SYNC with src/lib/schedule.ts (tests/sql/compare.test compares the two).

-- Date for (year, zero-based month, day) clamped to the month length; day -1 = last day.
create or replace function public.mm_ymd(p_year int, p_month0 int, p_day int)
returns date language plpgsql immutable as $$
declare
  y int := p_year + floor(p_month0 / 12.0)::int;
  m int := ((p_month0 % 12) + 12) % 12;
  last int;
begin
  last := extract(day from (make_date(y, m + 1, 1) + interval '1 month' - interval '1 day'))::int;
  return make_date(y, m + 1, case when p_day = -1 then last else least(p_day, last) end);
end $$;

-- All occurrence dates of a schedule within [p_from, p_to], excluding paused dates.
create or replace function public.mm_occurrences(s public.schedules, p_from date, p_to date)
returns setof date language plpgsql stable as $$
declare
  k int := 0;
  counted int := 0;
  d date;
  v_end date;
  step int;
  gap int;
  i int := greatest(1, s."interval");
  a_y int := extract(year from s.anchor_date)::int;
  a_m int := extract(month from s.anchor_date)::int - 1;
  a_d int := extract(day from s.anchor_date)::int;
begin
  if p_to < s.anchor_date then return; end if;
  v_end := case when s.end_date is not null and s.end_date < p_to then s.end_date else p_to end;
  if s.freq in ('daily', 'weekly') then
    step := i * case when s.freq = 'weekly' then 7 else 1 end;
    gap := p_from - s.anchor_date;
    if gap > 0 then
      k := gap / step;
      counted := k;
    end if;
  end if;
  for iter in 1..5000 loop
    d := case s.freq
      when 'daily' then s.anchor_date + k * i
      when 'weekly' then s.anchor_date + k * i * 7
      when 'monthly' then public.mm_ymd(a_y, a_m + k * i, coalesce(s.month_day, a_d))
      else public.mm_ymd(a_y + k * i, a_m, a_d)
    end;
    exit when d > v_end;
    if d >= s.anchor_date then
      counted := counted + 1;
      exit when s.max_count is not null and counted > s.max_count;
      if d >= p_from and not (
        s.paused
        and (s.pause_from is null or d >= s.pause_from)
        and (s.pause_until is null or d <= s.pause_until)
      ) then
        return next d;
      end if;
    end if;
    k := k + 1;
  end loop;
end $$;

create table if not exists public.mm_job_runs (
  id bigserial primary key,
  ran_at timestamptz not null default now(),
  run_date date not null,
  created integer not null default 0
);
alter table public.mm_job_runs enable row level security; -- no policies: only server functions use it

-- Creates every due occurrence that doesn't exist yet (catches up missed days, never duplicates:
-- skipped/deleted occurrences stay as rows, and ids are deterministic "<schedule id>_<date>").
create or replace function public.mm_generate_due(p_today date default null)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_today date := coalesce(p_today, (now() at time zone 'Australia/Adelaide')::date);
  s public.schedules%rowtype;
  d date;
  n int := 0;
  c int;
begin
  for s in select * from public.schedules where not deleted loop
    for d in select * from public.mm_occurrences(s, greatest(s.generate_from, s.anchor_date), v_today) loop
      insert into public.transactions (user_id, id, date, kind, amount_cents, account_id, to_account_id, category_id,
                                       payee, note, status, source, schedule_id, import_ref, updated_at, deleted)
      values (s.user_id, s.id || '_' || to_char(d, 'YYYY-MM-DD'), d, s.kind, s.amount_cents, s.account_id,
              case when s.kind = 'transfer' then s.to_account_id end,
              case when s.kind = 'transfer' then null else s.category_id end,
              s.name, '',
              case when s.auto_confirm and not s.amount_varies then 'confirmed' else 'pending' end,
              'schedule', s.id, null, now(), false)
      on conflict (user_id, id) do nothing;
      get diagnostics c = row_count;
      n := n + c;
    end loop;
  end loop;
  insert into public.mm_job_runs (run_date, created) values (v_today, n);
  delete from public.mm_job_runs where ran_at < now() - interval '90 days';
  return n;
end $$;
revoke all on function public.mm_generate_due(date) from public, anon, authenticated;

-- Health check used by the GitHub "health" workflow. Reveals no financial data.
create or replace function public.mm_health()
returns json language sql security definer set search_path = public as $$
  select json_build_object(
    'ok', true,
    'server_time', now(),
    'adelaide_date', (now() at time zone 'Australia/Adelaide')::date,
    'last_job_run', (select max(ran_at) from public.mm_job_runs)
  );
$$;
revoke all on function public.mm_health() from public;
grant execute on function public.mm_health() to anon, authenticated;

-- One-time import helper: lets the signed-in owner read the v1 tables (read-only)
-- even if those tables only allowed the anonymous role. Only the FIRST account
-- created in this project (the owner) may use it.
create or replace function public.mm_legacy_export()
returns json language plpgsql security definer set search_path = public as $$
declare
  owner uuid := (select id from auth.users order by created_at limit 1);
  out json;
begin
  if auth.uid() is null or auth.uid() <> owner then
    raise exception 'not allowed';
  end if;
  select json_build_object(
    'banks', case when to_regclass('public.banks') is not null then (select coalesce(json_agg(t), '[]'::json) from public.banks t) end,
    'expense_categories', case when to_regclass('public.expense_categories') is not null then (select coalesce(json_agg(t), '[]'::json) from public.expense_categories t) end,
    'income_categories', case when to_regclass('public.income_categories') is not null then (select coalesce(json_agg(t), '[]'::json) from public.income_categories t) end,
    'expenses', case when to_regclass('public.expenses') is not null then (select coalesce(json_agg(t), '[]'::json) from public.expenses t) end,
    'income', case when to_regclass('public.income') is not null then (select coalesce(json_agg(t), '[]'::json) from public.income t) end,
    'recurring_expenses', case when to_regclass('public.recurring_expenses') is not null then (select coalesce(json_agg(t), '[]'::json) from public.recurring_expenses t) end
  ) into out;
  return out;
end $$;
revoke all on function public.mm_legacy_export() from public, anon;
grant execute on function public.mm_legacy_export() to authenticated;
