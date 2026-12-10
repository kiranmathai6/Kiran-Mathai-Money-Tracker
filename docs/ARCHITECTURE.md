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
 GitHub Actions: CI · Pages deploy · daily health · weekly encrypted backup · daily phone reminders (Web Push)
```

## Data model (src/lib/types.ts ↔ supabase/migrations/*_schema.sql)
| table | purpose |
|---|---|
| accounts | bank accounts; `opening_cents` + transactions = balance; `include_in_spendable`; `joint` (shared, e.g. joint savings — excluded from personal income/spending) |
| categories | expense / income categories with colour + icon |
| transactions | every money movement; `kind` expense/income/transfer; `status` confirmed/pending/skipped; `source`; `loan_id` (extra loan repayment) |
| schedules | recurring rules (salary, rent, bills, transfers). One `is_payday` drives countdown/safe-to-spend |
| budgets | per category per week/fortnight/month |
| goals | savings goals (target, saved, date); `kind` personal / joint (follows the joint account balance) / emergency |
| loans | `mode` interest (balance, rate → payoff projection) or fixed (`total_cents`, `prior_paid_cents` → progress tracker) |
| push_subscriptions | phones that turned on reminders (not synced into the app's local DB) |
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
- **Variable pay**: a payday schedule with `amount_varies` and amount 0 creates a `pending` entry with no amount; the app
  prompts for the real figure. Pay is never estimated into balances or safe-to-spend; forecasts may use the median of
  recent pay weeks, labelled as an estimate.
- **Fixed-total loans** (`loans.ts`): repaid = `prior_paid_cents` + live expenses linked by `schedule_id` or `loan_id`.
  `loanCaps()` caps each repayment occurrence at what is still owed (app `generateDue/projectSchedules` and SQL
  `mm_generate_due` both) → the final payment is the exact remainder and the schedule stops by itself.
- **Safe to spend horizons** (`safeUntil`): today (allowance = week ÷ days to payday, less today's spending), week (until
  payday), fortnight (rent-cycle fortnight), month (calendar month). Lines: balance, upcoming payments, savings transfers,
  set-aside, buffer. Transfers to savings are separate from bills, never counted as spending.
- **Money coach** (`coach.ts`): commitments → weekly cost (amount × per-year ÷ 52.18); weekly plan = pay received −
  commitments − savings target (savings shrink first, then shortfall); budgets learned from 3–8 full weeks of everyday
  spending (essentials = average, discretionary = median week); savings suggestion = typical pay − commitments − average
  everyday spending − weekly spending spread; emergency fund = N months × (non-savings commitments + essential spending).
- **Forecast**: today's balance + projected schedules + future-dated entries − average daily discretionary spending (8 weeks).
- **Comparisons**: in-progress periods are compared with the same number of days of earlier periods.
- **Bank import**: CSV → rows with a fingerprint (`import_ref`); matched against schedule entries (±4 days, amount ±2% or
  variable), then manual entries (same amount ±3 days), else new + auto-category.

## Sync
1. Push: upsert every row in the `dirty` set (chunks of 400). Server trigger rejects older `updated_at` (newer wins).
2. Pull: `select * where synced_at > last_mark` per table, merged; local unsynced edits that are newer are kept.
3. Triggers: after local edits (1.5 s debounce), on focus/visibility/online, every 30 s while visible, and live: a Supabase
   realtime subscription (`postgres_changes`, RLS-filtered) pulls within ~1 s of a change on another device. Live is best-effort;
   the other triggers guarantee it.

## Security
- Supabase Auth login; RLS `user_id = auth.uid()` on all tables; `anon` has no table access; no DELETE grant.
- Only the anon/publishable key is ever in the client (by design). Service keys / DB passwords only in GitHub Secrets.
- CSP meta tag restricts scripts to self and network to Supabase.
- Sign-ups are disabled in Supabase and the app has no sign-up screen (logins are added in the Supabase dashboard).
- Two-step sign-in (TOTP MFA): `mm_mfa_ok()` + a restrictive `mfa_required` policy on every table require JWT
  `aal = aal2` once the login has a verified factor. The app pauses sync until `aal2` (`mfaState` in sync.ts) so a
  half-signed-in device never mistakes the empty answers for an empty account. Screens: `src/ui/Security.tsx`.
- Optional device lock (`src/store/lock.ts`): WebAuthn platform authenticator (Face ID / Touch ID / fingerprint /
  Windows Hello), user verification required; local only, password + code fallback.
- `mm_reminders()` / `mm_push_gone()` / `mm_generate_due()` are revoked from `anon` and `authenticated`; only the
  database owner (cron, GitHub job via `SUPABASE_DB_URL`) can call them.
