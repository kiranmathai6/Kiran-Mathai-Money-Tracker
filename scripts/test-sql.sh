#!/usr/bin/env bash
# Runs the Supabase migrations against a throwaway local PostgreSQL and checks that the
# database's schedule engine produces exactly the same dates as the app's (src/lib/schedule.ts),
# plus security (row level security) and idempotency checks.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
WORK="$(mktemp -d)"
PORT="${PGPORT_TEST:-54329}"
RUNAS=""
if [ "$(id -u)" = "0" ]; then RUNAS="runuser -u postgres --"; chown postgres "$WORK"; fi
cleanup() { $RUNAS "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
$RUNAS "$PGBIN/initdb" -D "$WORK/data" -U postgres -A trust >/dev/null
$RUNAS "$PGBIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -k $WORK -c listen_addresses=''" -l "$WORK/log" start >/dev/null
export PGOPTIONS="-c client_min_messages=warning" PGHOST="$WORK" PGPORT="$PORT" PGUSER=postgres PGDATABASE=postgres
for i in $(seq 1 30); do "$PGBIN/pg_isready" -q && break; sleep 0.3; done
PSQL="psql -v ON_ERROR_STOP=1 -q"
$PSQL -f "$ROOT/tests/sql/supabase-stub.sql"
for f in "$ROOT"/supabase/migrations/*.sql; do
  case "$f" in *_cron.sql) continue;; esac   # pg_cron isn't available locally
  $PSQL -f "$f"
  $PSQL -f "$f"   # run twice: migrations must be safe to re-run
done
echo "migrations applied (twice) ✓"
cd "$ROOT" && npx vite-node tests/sql/compare.ts

# Fresh-start one-off scripts: on made-up old (v1) tables, the preview changes nothing and the
# delete empties only the old tables, keeps their structure, and leaves new-app data untouched.
$PSQL <<'SQL'
create table if not exists public.banks (id serial primary key, name text, balance numeric);
create table if not exists public.expenses (id serial primary key, date date, amount numeric, description text);
create table if not exists public.income (id serial primary key, date date, amount numeric, description text);
create table if not exists public.expense_categories (id serial primary key, name text);
create table if not exists public.income_categories (id serial primary key, name text);
create table if not exists public.recurring_expenses (id serial primary key, name text, amount numeric);
grant select, insert on public.expenses, public.income, public.banks to anon;
insert into public.banks (name, balance) values ('Test bank', 1);
insert into public.expenses (date, amount, description) values ('2025-01-01', 1, 'x'), ('2025-02-01', 2, 'y');
insert into public.income (date, amount, description) values ('2025-01-03', 3, 'z');
insert into public.expense_categories (name) values ('a');
SQL
before_v2=$($PSQL -At -c "select count(*) from public.transactions")
$PSQL -At -f "$ROOT/supabase/one-off/fresh-start-1-preview.sql" >/dev/null
still=$($PSQL -At -c "select count(*) from public.expenses")
$PSQL -At -f "$ROOT/supabase/one-off/fresh-start-2-delete.sql" >/dev/null 2>&1
left=$($PSQL -At -c "select (select count(*) from public.expenses)+(select count(*) from public.income)+(select count(*) from public.banks)+(select count(*) from public.expense_categories)")
cols=$($PSQL -At -c "select count(*) from information_schema.columns where table_schema='public' and table_name='expenses'")
anon=$($PSQL -At -c "select has_table_privilege('anon','public.expenses','select')")
after_v2=$($PSQL -At -c "select count(*) from public.transactions")
if [ "$still" = "2" ] && [ "$left" = "0" ] && [ "$cols" = "4" ] && [ "$anon" = "f" ] && [ "$before_v2" = "$after_v2" ]; then
  echo "fresh start scripts: preview read-only, old rows cleared, structure kept, old tables locked, new data untouched ✓"
else
  echo "fresh start scripts FAILED (still=$still left=$left cols=$cols anon=$anon v2 $before_v2→$after_v2)"; exit 1
fi
