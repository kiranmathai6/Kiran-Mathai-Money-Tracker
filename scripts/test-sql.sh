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
