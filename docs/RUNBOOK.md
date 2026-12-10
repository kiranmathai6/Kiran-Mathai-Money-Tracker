# Runbook — setting up, going live, and fixing problems

Written for the owner (no coding needed) and for future developer sessions.

## A. One-time cloud setup (Supabase)
1. Sign in at https://supabase.com and open your existing project (or create a free one, region: Sydney).
2. **SQL Editor → New query**. Paste and run each file from `supabase/migrations/` **in filename order**:
   `…_schema.sql`, `…_automation.sql`, `…_cron.sql`, `…_money_plan.sql`, `…_harden.sql`, `…_realtime.sql` (live updates between devices), `…_mfa.sql` (two-step sign-in enforced by the database). Each is safe to run again; none touches your old tables.
   (A developer session with a Supabase access token can do this step for you — see A8.)
   - If `…_cron.sql` says the extension isn't available: **Database → Extensions**, search `pg_cron`, enable it, run the file again.
3. **Project Settings → API**: copy the *Project URL* and the *anon / publishable* key.
4. Create your login in Supabase: **Authentication → Users → Add user** (your email + a strong password; tick
   *Auto confirm*). The app itself never offers sign-up. Then in the app: **More → Cloud sync & sign in** → sign in →
   the app walks you through two-step sign-in (an authenticator app) once.
5. Back in Supabase: **Authentication → Sign In / Providers → turn OFF "Allow new users to sign up"**,
   so nobody else can create a login in your project.
6. *(Not used — the owner chose a fresh start; see section G.)* Old records could otherwise be imported via **More → Bring across my old records**.
7. Optional but recommended — GitHub → repository **Settings → Secrets and variables → Actions**:
   - *Variables*: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (enables the daily health check and pre-fills the app). A Secret with the
     same name also works for the website build. The build stops if the admin (service_role / `sb_secret_`) key is given by mistake.
   - *Secrets*: `SUPABASE_DB_URL` (Supabase → Connect → "Session pooler" connection string, with your DB password)
     and `BACKUP_PASSPHRASE` (any long phrase — keep it in your password manager) → enables weekly encrypted backups.
   - Phone reminders: *Variable* `VAPID_PUBLIC_KEY` and *Secret* `VAPID_PRIVATE_KEY` (a key pair made with
     `npx web-push generate-vapid-keys`; a developer session can generate them) plus `SUPABASE_DB_URL` above.
     Then on the phone: install the app to the Home Screen → **More → Preferences → Turn on reminders**.
8. Developer access (optional, revocable): Supabase → **Account → Access Tokens → Generate new token**. Given to a
   development session through the secure credential form (never pasted in chat), it lets the session run the
   migrations, verify security and check automation via the Supabase Management API. Revoke it afterwards on the same page.

## B. Going live (owner approval required)
1. Review the preview; approve.
2. GitHub → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Merge the development branch into `main` (pull request → Merge). The *Deploy* workflow publishes the site.
4. (The old version was removed after the fresh start — there is no `/legacy/` page.)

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

## G. Fresh start (owner-approved, one-off)
The owner chose to start fresh **without migrating or backing up** the old app's records.
1. Run `supabase/one-off/fresh-start-1-preview.sql` (read-only) and show the owner the table list and row counts.
2. Only after the owner's explicit final confirmation, run `supabase/one-off/fresh-start-2-delete.sql`: it empties the
   six old (v1) tables, keeps their structure, and locks them (no access with the public key). New-app tables,
   logins and security settings are untouched. Irreversible.
3. Record the date in docs/TRANSFORMATION_PLAN.md (no figures). The `/legacy/` page was later removed entirely.

## H. Phone reminders — how they work
`.github/workflows/reminders.yml` runs each morning (~9am Adelaide summer / ~8am winter). It calls the database
function `mm_reminders()` (not callable by the app or the public) and sends Web Push messages: "Payday — enter your
pay" when a varying-pay entry is waiting, and "Due tomorrow" for scheduled payments. Expired phones are removed
automatically. The app icon also shows a badge with the number of things waiting.

## I. Using the app on several devices
- Set up **once**, on the first device. On every other phone or computer: open the app → **Sign in to my account**.
  Your data loads from the cloud; the setup screens are skipped.
- If a device was set up before signing in, signing in replaces that device's setup with the cloud copy (nothing is
  added twice; a private copy of what was on the device is kept on that device only).
- **Sign out** uploads anything pending, then removes your money data from that device.
- Checking for duplicates in Supabase (SQL Editor):
  `select tag, name, count(*) from schedules where not deleted group by 1,2 having count(*) > 1;` (should return nothing).

## J. Sign-in security
- **Two-step sign-in (MFA):** email + password, then a 6-digit code from an authenticator app (iPhone Passwords,
  Google/Microsoft Authenticator). Set up once on the first device; each new device asks for the code once and then
  stays signed in (Supabase refreshes the session; it keeps its two-step level). Enforced by the database
  (`…_mfa.sql`): once a login has a verified authenticator, a password-only session can't read or write anything.
- **Face ID / fingerprint lock (optional, per device):** More → Security. Locks on opening and after 5 minutes away;
  "Use my password instead" (password + code) always works. It protects an unlocked device — the cloud data itself
  is protected by the password + code.
- **Lost a device:** on another device, More → Security → *Sign out my other devices*. Consider changing your password
  (Supabase → Authentication → Users → your user → Send password recovery, or set it there).
- **Lost the authenticator app and the saved setup key:** in Supabase → **SQL Editor** run
  `delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'YOUR EMAIL');`
  then sign in again — the app asks you to set up a new authenticator. (Removes only the second step; no money data
  is touched.)
- Keep **Authentication → Sign In / Providers → Allow new users to sign up** OFF.

## F. For developers
- Never edit an applied migration's meaning — add a new file. Run `npm run test:sql` (needs local PostgreSQL).
- Schema change checklist: migration → `src/lib/types.ts` → defaults in code → `npm test && npm run test:sql && npm run build && npm run test:e2e`.
