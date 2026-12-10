# Runbook — setting up, going live, and fixing problems

Written for the owner (no coding needed) and for future developer sessions.

## A. One-time cloud setup (Supabase)
1. Sign in at https://supabase.com and open your existing project (or create a free one, region: Sydney).
2. **SQL Editor → New query**. Paste and run each file from `supabase/migrations/` **in filename order**:
   `…_schema.sql`, then `…_automation.sql`, then `…_cron.sql`. Each is safe to run again; none touches your old tables.
   - If `…_cron.sql` says the extension isn't available: **Database → Extensions**, search `pg_cron`, enable it, run the file again.
3. **Project Settings → API**: copy the *Project URL* and the *anon / publishable* key.
4. In the app: **More → Cloud sync & sign in** → paste both → **Connect** → **Create login** (your email + a strong password).
5. Back in Supabase: **Authentication → Sign In / Providers → turn OFF "Allow new users to sign up"**,
   so nobody else can create a login in your project.
6. In the app: **More → Bring across my old records → From the old cloud** (or it happens on first open if the old app was used in the same browser).
7. Optional but recommended — GitHub → repository **Settings → Secrets and variables → Actions**:
   - *Variables*: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (enables the daily health check and pre-fills the app).
   - *Secrets*: `SUPABASE_DB_URL` (Supabase → Connect → "Session pooler" connection string, with your DB password)
     and `BACKUP_PASSPHRASE` (any long phrase — keep it in your password manager) → enables weekly encrypted backups.

## B. Going live (owner approval required)
1. Review the preview; approve.
2. GitHub → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Merge the development branch into `main` (pull request → Merge). The *Deploy* workflow publishes the site.
4. The old version stays reachable at `…/legacy/`.

## C. Daily automation — how to check
- In the app, scheduled items appear on their date; varying ones show under **Activity → To confirm**.
- GitHub → **Actions → Health check** runs daily; a red ✗ means a problem (you'll get an email from GitHub).
- Supabase → SQL Editor: `select * from mm_job_runs order by ran_at desc limit 5;` shows recent runs.
- Run it by hand anytime: `select mm_generate_due();` (returns how many entries it created; safe to repeat).

## D. Common problems
| Symptom | Fix |
|---|---|
| Health check: "never run" / "hasn't run for 3 hours" | Supabase → Database → Extensions → ensure `pg_cron` on; re-run `…_cron.sql`. Project paused? Open Supabase dashboard → Restore. |
| App says "Problem syncing" | More → Cloud sync shows the message. Usually signed out (sign in again) or the migrations weren't run. Data is safe on the device meanwhile. |
| A payment appeared twice | Shouldn't be possible (unique ids). If two *different* schedules cover the same bill, delete one schedule (past entries stay). |
| Wrong amount on an automatic entry | Tap it → change the amount → Save. To change future ones: Plan → Recurring → the schedule. |
| Balance differs from the bank | Home → Accounts → tap the account → type the bank's balance → Match (records an adjustment). |
| Supabase project paused (free tier, 7 days idle) | Dashboard → Restore project. Setting up step A7 prevents this. |

## E. Backups & restore
- In-app: **More → Download a backup** (JSON). **Restore from a backup** merges by id — never deletes.
- Weekly encrypted backup (step A7): GitHub → Actions → Backup → latest run → *backup* artifact.
  Decrypt: `gpg -d mathai-money-YYYYMMDD.sql.gpg > backup.sql`, then restore into a Supabase project with
  `psql "<connection string>" -f backup.sql` (on an empty project, after running the migrations).
- Supabase's own daily backups are a paid feature; the two above are free.

## F. For developers
- Never edit an applied migration's meaning — add a new file. Run `npm run test:sql` (needs local PostgreSQL).
- Schema change checklist: migration → `src/lib/types.ts` → defaults in code → `npm test && npm run test:sql && npm run build && npm run test:e2e`.
