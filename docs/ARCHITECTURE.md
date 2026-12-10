# Architecture

```
 phone / desktop browser (installable PWA)
 ┌───────────────────────────────────────────────┐
 │ Preact UI (src/ui)                            │
 │   ↕ signals                                   │
 │ store (src/store/store.ts)  ── localStorage   │  ← works fully offline
 │   │  runAutomation(): create due occurrences  │
 │   ↕ sync.ts (dirty rows ↑, changed rows ↓)    │
 └───┼───────────────────────────────────────────┘
     │ HTTPS (supabase-js, signed-in user JWT)
 ┌───▼───────────────────────────────────────────┐
 │ Supabase (free tier)                          │
 │  Postgres tables + Row Level Security         │
 │  pg_cron hourly → mm_generate_due()           │  ← automation while the app is closed
 │  Auth (email + password)                      │
 └───────────────────────────────────────────────┘
 GitHub Actions: CI · Pages deploy · daily health · weekly encrypted backup
```

## Data model (src/lib/types.ts ↔ supabase/migrations/*_schema.sql)
| table | purpose |
|---|---|
| accounts | bank accounts; `opening_cents` + transactions = balance; `include_in_spendable` |
| categories | expense / income categories with colour + icon |
| transactions | every money movement; `kind` expense/income/transfer; `status` confirmed/pending/skipped; `source` |
| schedules | recurring rules (salary, rent, bills, transfers). One `is_payday` drives countdown/safe-to-spend |
| budgets | per category per week/fortnight/month |
| goals | savings goals (target, saved, date) |
| loans | balance, rate, repayment → payoff projection |
| rules | learned "payee text → category" rules |
| settings | single row `id = 'settings'` |

All rows: `(user_id, id)` primary key, `updated_at` (client), `synced_at` (server), `deleted` (soft delete).

## Key algorithms
- **Recurrence** (`schedule.ts` / `mm_occurrences`): daily/weekly by fixed steps from `anchor_date`; monthly/yearly by
  calendar with day clamping (31st → last day; −1 = last day); `end_date`, `max_count`, pause window; `generate_from`
  prevents back-filling.
- **Automation**: due occurrences (≤ today, Adelaide) without a row are inserted with deterministic ids.
  Fixed + auto-confirm → `confirmed`; varying amount or manual check → `pending`.
- **Safe to spend** (`planner.ts`): spendable balance − projected outflows before next payday − set-aside shares of larger
  bills after payday (share = paydays passed since last occurrence ÷ paydays in its cycle) − buffer.
- **Forecast**: today's balance + projected schedules + future-dated entries − average daily discretionary spending (8 weeks).
- **Comparisons**: in-progress periods are compared with the same number of days of earlier periods.
- **Bank import**: CSV → rows with a fingerprint (`import_ref`); matched against schedule entries (±4 days, amount ±2% or
  variable), then manual entries (same amount ±3 days), else new + auto-category.

## Sync
1. Push: upsert every row in the `dirty` set (chunks of 400). Server trigger rejects older `updated_at` (newer wins).
2. Pull: `select * where synced_at > last_mark` per table, merged; local unsynced edits that are newer are kept.
3. Triggers: after local edits (1.5 s debounce), on focus/online, every 2 min while visible.

## Security
- Supabase Auth login; RLS `user_id = auth.uid()` on all tables; `anon` has no table access; no DELETE grant.
- Only the anon/publishable key is ever in the client (by design). Service keys / DB passwords only in GitHub Secrets.
- CSP meta tag restricts scripts to self and network to Supabase.
- After creating the owner's login, sign-ups should be disabled in Supabase (see RUNBOOK).
