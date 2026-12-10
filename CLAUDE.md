# CLAUDE.md — Mathai Money

Personal finance PWA for one owner (non-technical). You are the owner's developer: make decisions,
test thoroughly, explain in plain English. **The repository is PUBLIC.**

## Hard rules
- **Never put personal financial data in the repo** (amounts, dates, employer, bank names tied to the owner,
  emails, Supabase URL/keys). It lives only in the app / the owner's Supabase. Demo data (`src/lib/demo.ts`)
  must stay obviously fictional.
- **Never make destructive database changes.** Migrations are additive and re-runnable. The app never
  hard-deletes rows (soft delete `deleted = true`), and `authenticated` has no DELETE grant.
  The v1 tables (`banks`, `expenses`, `income`, `expense_categories`, `income_categories`,
  `recurring_expenses`) must never be altered or dropped. **Single owner-approved exception:** the owner asked for a
  fresh start with no backup — `supabase/one-off/fresh-start-2-delete.sql` empties and locks those tables, and may be
  run only after showing the owner `fresh-start-1-preview.sql` output and getting final confirmation (RUNBOOK §G).
- **No paid services** without the owner's approval. Everything runs on free tiers (GitHub Pages/Actions, Supabase free).
- **Production changes need the owner's approval**: work on a branch; `main` deploys to the live site.
- Currency AUD, time zone `Australia/Adelaide` everywhere. Dates are `'YYYY-MM-DD'` strings; money is integer cents.

## Commands
```bash
npm install
npm run dev            # local dev server
npm run typecheck
npm test               # unit tests (vitest) — fast, run always
npm run test:sql       # applies migrations to a throwaway Postgres and cross-checks SQL vs TS engine
npm run build
npm run test:e2e       # Playwright (needs `npm run build` first). In sandboxes: PW_CHROMIUM=/path/to/chrome
```
Open `http://localhost:5173/?demo` for the app with fictional sample data (separate storage, sync off).

## Architecture (see docs/ARCHITECTURE.md)
- Vite + TypeScript + Preact + @preact/signals. No UI library; charts are hand-written SVG (`src/ui/components.tsx`).
- `src/lib/` — **pure, tested** logic: `dates` (Adelaide), `money` (cents), `schedule` (recurrence engine),
  `planner` (safe-to-spend + horizons, forecast, pay history, budgets, goals, loans), `coach` (weekly money plan, learned
  budgets, savings suggestion, emergency fund, joint savings), `loans` (fixed-total loan tracker + repayment caps),
  `insights`, `periods`, `ledger`, `csv` (bank import),
  `categorise`, `demo`.
- `src/store/store.ts` — whole DB in a signal, persisted to localStorage, `dirty` set for sync, `runAutomation()`.
- `src/store/push.ts` — Web Push subscribe/unsubscribe, app badge. Sending: `.github/workflows/reminders.yml` + `scripts/send-reminders.mjs`.
- `src/store/sync.ts` — Supabase: per-row upsert of dirty rows; pull by server `synced_at`; newer `updated_at` wins.
  **Supabase is the single source of truth.** A device is bound to one login (`mm_bound_user`): when it signs in to a
  login that already has data it discards its own local setup (a safety copy stays on the device) and loads the cloud;
  only the first device ever uploads its setup. Open devices hear about each other's changes live (Supabase realtime),
  with focus/30 s polling as the fallback.
  **Sign-in security:** email + password + TOTP code (MFA), enforced by the database (`_mfa.sql`: restrictive
  `mfa_required` policies need JWT `aal2` once a factor is verified); sync pauses until `aal2`. No sign-up in the app
  (sign-ups are off in Supabase). Optional Face ID / fingerprint device lock (`src/store/lock.ts`, WebAuthn).
  UI: `src/ui/Security.tsx`. Tested: `tests/e2e/sync.spec.ts` (stand-in server does real TOTP). Sign-out uploads pending changes, then clears the device. Setup
  (onboarding) updates existing commitments instead of adding new ones; built-in categories have fixed ids
  (`cat-<kind>-<name>`). Tested with two devices against a stand-in Supabase: `tests/e2e/sync.spec.ts`.
- `src/ui/` — `App.tsx` (shell, routing via hash `#/tab?params`), `screens/*`, `sheets/*` (bottom-sheet forms), `actions.ts`.
- `supabase/migrations/` — schema + RLS, automation (`mm_occurrences`, `mm_generate_due`, `mm_health`,
  `mm_legacy_export`), pg_cron hourly job.

## The schedule engine exists twice — keep them identical
`src/lib/schedule.ts` (app) and `mm_occurrences` in `supabase/migrations/*_automation.sql` (database).
Fixed-total loan repayments are capped at what's still owed in BOTH (`loanCaps` ↔ `mm_generate_due`).
Occurrence ids are deterministic: `${schedule_id}_${YYYY-MM-DD}` so app + server never duplicate.
Skipped/deleted occurrences stay as rows (`status = 'skipped'`) so they're never re-created.
`npm run test:sql` compares 400 random schedules between the two — run it after touching either.

## Conventions
- Table fields are snake_case and identical in TS types (`src/lib/types.ts`) and SQL → no mapping in sync.
  Adding a column = new migration file (`alter table … add column if not exists …` with a default) + type + default in code.
- Every user-facing string is plain, friendly English. Mobile first (test at iPhone size), then desktop (≥980px two-column + sidebar).
- Colour meanings: `--in` money in, `--out` money out, `--warn` due soon/caution, `--pending` expected/awaiting confirmation.
- Transaction statuses: `confirmed`, `pending` (auto-created, awaiting check), `skipped`. "Expected" = projected, not stored.

## Deployment & ops (see docs/RUNBOOK.md)
- `.github/workflows/ci.yml` every push; `deploy.yml` → GitHub Pages on `main` only;
  `health.yml` daily (DB reachable + automation ran recently; keeps free project awake);
  `backup.yml` weekly encrypted `pg_dump` (needs secrets).
- Repository **Variables** (a same-named Secret also works): `SUPABASE_URL`, `SUPABASE_ANON_KEY` — `scripts/check-public-key.mjs` blocks an admin key. **Secrets**: `SUPABASE_DB_URL`, `BACKUP_PASSPHRASE`.
- The previous app (`/legacy/`) and the old-records import were removed after the owner's fresh start; the new app also
  deletes the old app's leftover browser data on each device.

## Owner's setup (lives only in the app/database — never in the repo)
Weekly pay that varies (entered on payday, never estimated), fortnightly rent, a fixed-total family loan with monthly
repayments, weekly joint savings with a partner. Personal figures are entered in-app (onboarding / Plan) only.

## Status / next ideas
See docs/TRANSFORMATION_PLAN.md (plan + progress). Candidate next steps: email summaries (needs approval for a mail
provider), receipt photos, bank feeds (paid).
