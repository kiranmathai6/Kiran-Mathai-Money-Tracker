-- Mathai Money v2.1 — loan tracker, joint savings, money plan, phone reminders.
-- Additive only: new columns have defaults, nothing is dropped. Safe to run more than once.

-- Joint accounts (e.g. savings shared with a partner) -------------------------------------
alter table public.accounts add column if not exists joint boolean not null default false;

-- Goals: personal, joint or emergency fund ---------------------------------------------------
alter table public.goals add column if not exists kind text not null default 'personal';
do $$ begin
  alter table public.goals add constraint goals_kind_check check (kind in ('personal','joint','emergency'));
exception when duplicate_object then null; end $$;

-- Loans: "fixed" = a set total to repay (e.g. a family loan, no interest maths) --------------
alter table public.loans add column if not exists mode text not null default 'interest';
alter table public.loans add column if not exists total_cents bigint not null default 0;
alter table public.loans add column if not exists prior_paid_cents bigint not null default 0;
alter table public.loans add column if not exists prior_paid_date date;
do $$ begin
  alter table public.loans add constraint loans_mode_check check (mode in ('interest','fixed'));
exception when duplicate_object then null; end $$;

-- An extra (one-off) repayment points at its loan ---------------------------------------------
alter table public.transactions add column if not exists loan_id text;

-- Money plan settings --------------------------------------------------------------------------
alter table public.settings add column if not exists savings_target_cents bigint not null default 0;
alter table public.settings add column if not exists emergency_months integer not null default 3;
alter table public.settings add column if not exists remind_pay boolean not null default true;
alter table public.settings add column if not exists remind_bills boolean not null default true;

-- Phone reminders (Web Push). One row per phone/browser that turned reminders on. ------------
create table if not exists public.push_subscriptions (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,               -- hash of the endpoint
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  device text not null default '',
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);
drop trigger if exists mm_touch on public.push_subscriptions;
create trigger mm_touch before insert or update on public.push_subscriptions for each row execute function public.mm_touch();
alter table public.push_subscriptions enable row level security;
drop policy if exists owner_all on public.push_subscriptions;
create policy owner_all on public.push_subscriptions for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.push_subscriptions from anon;
grant select, insert, update on public.push_subscriptions to authenticated;

-- Background generation, now aware of fixed-total loans --------------------------------------
-- KEEP IN SYNC with generateDue() + loanCaps() in src/lib (tests/sql/compare.ts checks both).
-- A repayment schedule linked to a fixed loan never pays more than what is still owed,
-- and stops once the loan is repaid (the last payment is the exact remainder).
create or replace function public.mm_generate_due(p_today date default null)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_today date := coalesce(p_today, (now() at time zone 'Australia/Adelaide')::date);
  s public.schedules%rowtype;
  d date;
  n int := 0;
  c int;
  v_amount bigint;
  v_loan public.loans%rowtype;
  v_has_loan boolean;
  v_left bigint;
begin
  for s in select * from public.schedules where not deleted order by user_id, id loop
    select * into v_loan from public.loans l
      where l.user_id = s.user_id and l.schedule_id = s.id and not l.deleted and l.mode = 'fixed'
      order by l.id limit 1;
    v_has_loan := found;
    for d in select * from public.mm_occurrences(s, greatest(s.generate_from, s.anchor_date), v_today) loop
      if exists (select 1 from public.transactions t where t.user_id = s.user_id and t.id = s.id || '_' || to_char(d, 'YYYY-MM-DD')) then
        continue;
      end if;
      v_amount := s.amount_cents;
      if v_has_loan then
        select v_loan.total_cents - v_loan.prior_paid_cents - coalesce(sum(t.amount_cents), 0) into v_left
          from public.transactions t
          where t.user_id = s.user_id and not t.deleted and t.status <> 'skipped' and t.kind = 'expense'
            and (t.loan_id = v_loan.id or t.schedule_id = s.id);
        if v_left <= 0 then continue; end if;
        v_amount := least(v_amount, v_left);
      end if;
      insert into public.transactions (user_id, id, date, kind, amount_cents, account_id, to_account_id, category_id,
                                       payee, note, status, source, schedule_id, import_ref, updated_at, deleted)
      values (s.user_id, s.id || '_' || to_char(d, 'YYYY-MM-DD'), d, s.kind, v_amount, s.account_id,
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

-- What the reminder job should send today (used only by the GitHub "reminders" workflow,
-- which connects with the database owner's credentials). Not callable by the app or the public.
create or replace function public.mm_reminders(p_today date default null)
returns table (user_id uuid, endpoint text, p256dh text, auth text, title text, body text, url text)
language plpgsql security definer set search_path = public as $$
declare
  v_today date := coalesce(p_today, (now() at time zone 'Australia/Adelaide')::date);
begin
  return query
  with msgs as (
    -- 1. pay day: a varying salary waiting for its amount
    select t.user_id, 'Payday'::text as title,
           'Tap to enter this week''s pay — your plan updates straight away.'::text as body,
           './#/home?pay=1'::text as url
    from public.transactions t
    join public.settings st on st.user_id = t.user_id and st.id = 'settings' and st.remind_pay
    join public.schedules s on s.user_id = t.user_id and s.id = t.schedule_id
    where not t.deleted and t.status = 'pending' and t.kind = 'income' and s.amount_varies and t.date = v_today
    group by t.user_id
    union all
    -- 2. tomorrow's bills (one message per person)
    select s.user_id, 'Due tomorrow',
           string_agg(s.name || ' ' || to_char(s.amount_cents / 100.0, 'FM$999,990.00'), ', ' order by s.amount_cents desc),
           './#/plan?tab=calendar'
    from public.schedules s
    join public.settings st on st.user_id = s.user_id and st.id = 'settings' and st.remind_bills
    where not s.deleted and s.kind <> 'income'
      and exists (select 1 from public.mm_occurrences(s, v_today + 1, v_today + 1))
    group by s.user_id
  )
  select m.user_id, p.endpoint, p.p256dh, p.auth, m.title, m.body, m.url
  from msgs m join public.push_subscriptions p on p.user_id = m.user_id and not p.deleted;
end $$;
revoke all on function public.mm_reminders(date) from public, anon, authenticated;

-- Lets the reminder job switch off a phone whose subscription has expired.
create or replace function public.mm_push_gone(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  update public.push_subscriptions set deleted = true, updated_at = now() where endpoint = p_endpoint;
$$;
revoke all on function public.mm_push_gone(text) from public, anon, authenticated;
