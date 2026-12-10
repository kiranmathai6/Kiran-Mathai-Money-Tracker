-- Mathai Money v2 — schema
-- Safe to run more than once. Creates NEW tables only; the v1 tables
-- (banks, expenses, income, expense_categories, income_categories, recurring_expenses)
-- are left exactly as they are.
--
-- Conventions
--   * every table: (user_id, id) primary key, Row Level Security → only the owner can see/change rows
--   * money: bigint cents · dates: date (Australia/Adelaide calendar days)
--   * rows are soft-deleted (deleted = true), never removed by the app
--   * synced_at is set by the server on every write and drives incremental sync

create table if not exists public.accounts (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  name text not null,
  type text not null default 'everyday' check (type in ('everyday','savings','credit','cash','offset')),
  opening_cents bigint not null default 0,
  include_in_spendable boolean not null default true,
  archived boolean not null default false,
  sort integer not null default 0,
  color text not null default '#6366F1',
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.categories (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  name text not null,
  kind text not null check (kind in ('expense','income')),
  color text not null default '#64748B',
  icon text not null default 'tag',
  sort integer not null default 0,
  archived boolean not null default false,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.schedules (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  name text not null,
  kind text not null check (kind in ('expense','income','transfer')),
  tag text not null default 'other',
  amount_cents bigint not null check (amount_cents >= 0),
  amount_varies boolean not null default false,
  account_id text not null,
  to_account_id text,
  category_id text,
  freq text not null check (freq in ('daily','weekly','monthly','yearly')),
  "interval" integer not null default 1 check ("interval" between 1 and 366),
  anchor_date date not null,
  month_day integer check (month_day = -1 or month_day between 1 and 31),
  end_date date,
  max_count integer check (max_count is null or max_count > 0),
  generate_from date not null,
  auto_confirm boolean not null default false,
  paused boolean not null default false,
  pause_from date,
  pause_until date,
  set_aside boolean not null default true,
  is_payday boolean not null default false,
  notes text not null default '',
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.transactions (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  date date not null,
  kind text not null check (kind in ('expense','income','transfer')),
  amount_cents bigint not null check (amount_cents >= 0),
  account_id text not null,
  to_account_id text,
  category_id text,
  payee text not null default '',
  note text not null default '',
  status text not null default 'confirmed' check (status in ('confirmed','pending','skipped')),
  source text not null default 'manual' check (source in ('manual','schedule','import','legacy','adjustment')),
  schedule_id text,
  import_ref text,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists transactions_user_date on public.transactions (user_id, date);
create index if not exists transactions_user_synced on public.transactions (user_id, synced_at);

create table if not exists public.budgets (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  category_id text not null,
  period text not null check (period in ('week','fortnight','month')),
  amount_cents bigint not null check (amount_cents >= 0),
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.goals (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  name text not null,
  target_cents bigint not null default 0,
  saved_cents bigint not null default 0,
  target_date date,
  account_id text,
  color text not null default '#10B981',
  icon text not null default 'target',
  archived boolean not null default false,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.loans (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  name text not null,
  balance_cents bigint not null default 0,
  balance_date date not null,
  annual_rate numeric(6,3) not null default 0,
  repayment_cents bigint not null default 0,
  repayment_freq text not null default 'monthly' check (repayment_freq in ('weekly','fortnightly','monthly')),
  schedule_id text,
  archived boolean not null default false,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.rules (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  pattern text not null,
  category_id text not null,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.settings (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  id text not null,
  buffer_cents bigint not null default 0,
  week_start integer not null default 2 check (week_start between 0 and 6),
  fortnight_anchor date,
  theme text not null default 'system',
  low_balance_alert_cents bigint not null default 0,
  onboarded boolean not null default false,
  hide_amounts boolean not null default false,
  updated_at timestamptz not null default now(),
  deleted boolean not null default false,
  synced_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- server timestamp + "newer edit wins" protection --------------------------------
create or replace function public.mm_touch() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return null; -- an older edit arrived late: keep the newer row
  end if;
  new.synced_at := clock_timestamp();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['accounts','categories','schedules','transactions','budgets','goals','loans','rules','settings'] loop
    execute format('drop trigger if exists mm_touch on public.%I', t);
    execute format('create trigger mm_touch before insert or update on public.%I for each row execute function public.mm_touch()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists owner_all on public.%I', t);
    execute format('create policy owner_all on public.%I for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end $$;
