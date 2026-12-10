# Mathai Money Tracker — Transformation Plan

Status: **approved 10 Dec 2026 — phases 1–6 and 6b (owner's additional requirements) built on branch `claude/serene-ride-v6fha2`, awaiting owner review before going live.**
Nothing in production has been changed.

### Progress
| Phase | State |
|---|---|
| 1 Safety net | ✅ v1 kept at `/legacy/`; v1 data import is read-only and repeatable; tests for all money maths |
| 2 Foundation | ✅ new code structure, login + Row Level Security, additive schema, Adelaide-time fix, per-row sync |
| 3 Automation | ✅ schedules (weekly/fortnightly/4-weekly/monthly/quarterly/yearly/custom), hourly cloud job, catch-up, no duplicates, pause/skip/end, expected vs to-confirm vs confirmed |
| 4 Design & screens | ✅ Home (safe to spend, countdown, coming up), Activity, Plan (calendar, recurring, budgets, goals, loans), Insights, More, onboarding, dark mode, installable PWA |
| 5 Intelligence | ✅ forecast, budgets, goals (per-payday + automate), loans (payoff, extra repayments), insights, unusual spending, automatic summaries, CSV import with matching, learned categories |
| 6 Operations | ✅ CI, Pages deploy (main only), daily health check, weekly encrypted backup, CLAUDE.md + docs |
| 6b Owner's requirements (10 Dec) | ✅ see below |
| 7 Fresh start | ✅ 10 Dec 2026: preview shown, owner gave final confirmation, old tables emptied and locked (RUNBOOK §G). Migrations 1–5 applied, security and automation verified on the live project |
| 8 Go live | ⏳ owner: login URL setting, GitHub variables/secrets (RUNBOOK §A3–A7), review, approval (§B), then disable sign-ups (§A5) |

Deferred (need approval or a later phase): email summaries (needs a mail provider), automatic bank feeds (paid services).

### 6b — additional requirements (figures live only in the app/database, never here)
- **Variable weekly pay**: no amount assumed; payday prompt on Home + phone reminder; one-tap entry updates
  balance, weekly plan, safe-to-spend and forecast. Extra income any time.
- **Rent**: fortnightly schedule, configurable start date/amount; counted in safe-to-spend and set aside between rent days.
- **Fixed-total loan tracker**: total/already-repaid/outstanding/% /payments & months left/next date/completion/final
  payment/history; progress ring, milestones and repayment dots; extra repayments shorten it; repayments generated
  monthly and capped so the last one is the exact remainder; a repayment made before tracking counts as repaid
  without touching today's balance.
- **Joint savings**: joint account + weekly transfer (savings, not spending); own section with totals, history, this
  month, joint goals, optional partner contributions (never assumed); excluded from personal income/spending.
- **Budgeting method** ("commitments first, then savings, then spending", built for weekly variable pay): every
  commitment turned into a weekly cost; each pay is split commitments → savings → spending money; low pay shrinks
  savings first, then a shortfall warning; budgets *learned* from your own weeks (no fixed percentages); savings
  suggestion = usual surplus minus room for a pricier week; emergency fund sized from your essential costs;
  overspending/pace alerts, "easy win" trims, comparisons, forecasts.
- **Safe to spend**: today / week / fortnight / month; breakdown separates balance, upcoming payments, savings
  transfers, money reserved for later bills and buffer; future pay never counted (estimate shown separately).
- **Phone reminders** (free): payday + payments due tomorrow, via a scheduled GitHub job and Web Push; app-icon badge.

---

## 1. What exists today (review findings)

The whole app is one 1,450-line file, `index.html` (HTML + CSS + JavaScript together), plus an empty
leftover file `mathai-money-tracker-single (7).html` and a one-line README.

**What works and is worth keeping**
- Clean, calm visual base (navy + white, monospaced numbers, bottom tab bar on mobile).
- Expenses, income, multiple bank accounts with opening balances, editable categories.
- Cashflow for a date range with a monthly table; spending-by-category breakdown.
- Recurring expense / income *reminders* ("Log now" buttons), JSON export / import.
- Optional Supabase sync, configured inside the app (no keys stored in the code — good).

**Problems found (most serious first)**

| # | Problem | Why it matters |
|---|---------|----------------|
| 1 | **Sync wipes and re-writes every table on every save** (`delete all` then `insert all`). | If the connection drops mid-save, or two devices are open, records can be lost. This is the biggest risk to your data. |
| 2 | **No login.** The database is reached with the public "anon" key only. | Anyone who obtains the project URL + key can read or delete everything, unless the database has extra protection we can't see. |
| 3 | **Dates use UTC, not Adelaide time.** | Before ~10:30 am Adelaide time the app thinks it is *yesterday*: new entries get the wrong default date and "due" dates shift by a day. |
| 4 | **Recurring items are monthly only** and must be logged by hand. | Can't express "salary every Tuesday" or "rent every second Thursday". Nothing happens unless you open the app and press a button. |
| 5 | Recurring income is **not synced** (only stored on one device). | Lost if the browser is cleared; different on each device. |
| 6 | Transactions **can't be edited**, only deleted and re-entered. No search or filters. | More manual work, more mistakes. |
| 7 | Text you type (category names, notes) is inserted into the page unescaped. | A stray `<` in a note can break the page; a security weakness. |
| 8 | Totals are "all time" only on Home; no weekly/fortnightly view; no forecast, budgets or goals. | You can see the past but not what you can afford now. |
| 9 | No tests, no documentation, no automated deployment, no backups beyond a manual JSON download. | Every change is risky; recovery depends on remembering to export. |
| 10 | Free Supabase projects **pause after ~7 days without activity**. | Background automation would silently stop. Needs a keep-alive health check. |

---

## 2. The product idea

Not "a list of what I spent" but **"tell me what I can safely spend, and handle the routine for me."**

Because salary arrives **weekly** but rent leaves **fortnightly**, the most useful number is not the bank
balance — it's the money that is genuinely free after everything already committed before the next payday.
The app will be built around that number.

### Home screen (mobile-first)
- **Safe to spend** — big, central number: balance − bills due before next payday − rent reserve − goal
  contributions. With a per-day allowance ("$43/day until Tuesday").
- **Payday countdown** ring ("Payday in 3 days").
- **Coming up** — next 7 days of bills/income, each marked *expected* or *confirmed*.
- **This pay week** — spent vs. budget bar, and a one-line insight ("Dining out is 40% higher than your usual week").
- Large **+** button: quick-add with number pad, recent/smart category suggestions, one-tap repeat of frequent purchases.

### Five tabs
1. **Home** — as above.
2. **Activity** — all transactions, searchable and filterable, grouped by day; swipe to edit/delete; expected items shown faintly until confirmed.
3. **Plan** — financial calendar (month grid with paydays/bills), recurring schedules, budgets, savings goals, loans.
4. **Insights** — period switcher **Week / Fortnight / Month / Year / Custom** (fortnights aligned to your rent cycle), income vs. spending, savings rate, category breakdown with comparison to the previous period, trend charts, 60-day balance forecast.
5. **More** — accounts, categories, preferences, backups, import, sign-out.

### Design identity
- Deep ink-navy base with a single confident accent (emerald for money in, warm coral for money out,
  amber for "due soon"). Colour is used sparingly and always means the same thing.
- Typography: Inter for text, tabular (aligned) figures for every amount.
- Automatic **dark mode**, soft depth, rounded "native app" cards, smooth transitions, bottom sheets instead of new pages.
- **Installable on your phone's home screen** (Progressive Web App): full-screen, own icon, opens instantly, works offline and syncs when back online.
- Desktop: same app widened into a two-column dashboard, not a stretched phone screen.

---

## 3. Automation (your #1 priority)

**Schedules** replace the old "recurring" lists. Each has: name, amount (fixed or "varies"), category,
account, frequency (weekly, fortnightly, every 4 weeks, monthly incl. "last day", quarterly, yearly, custom
every N days/weeks/months), start date, optional end date or number of payments.
Pre-filled for you: **Salary — every Tuesday** and **Rent — every second [day]**.

**Runs without the app open:** a scheduled job inside your Supabase database (free `pg_cron`) runs every
night shortly after midnight Adelaide time and creates any transactions that have come due.

- **No duplicates:** each schedule + date can only ever exist once (enforced by the database itself).
- **Missed runs:** if the job didn't run for a few days, the next run catches up all missed dates.
- **Expected vs confirmed:** future items are shown as *expected* (forecast only, not stored).
  On the day, they become *posted, awaiting confirmation*; you confirm with one tap — or adjust the amount
  (e.g. if salary varied). Per schedule you can choose **auto-confirm** for fixed amounts like rent.
- **Edit / pause / skip / cancel:** change the amount from a date onward (history untouched), pause until a
  date, skip one occurrence, or end the schedule.
- These only update your records — **never move real money.**

**Other manual-work reducers**
- **Bank CSV import** (CommBank and others): download a statement, drop it in; the app auto-categorises,
  matches it against expected items, and skips duplicates. Optional — a free alternative to paid bank-feed services.
- **Learns your categories** from notes/merchants ("Woolworths" → Groceries).
- **Rent reserve**: each payday, automatically earmarks half the fortnightly rent so it's never "spendable".
- Everything (amounts, dates, categories, budgets, pay day, time zone, currency) editable in-app — no code changes needed when life changes.

---

## 4. Intelligence features (kept deliberately focused)

| Feature | What it does |
|---|---|
| Safe-to-spend & daily allowance | The headline number described above. |
| 60-day forecast | Projected balance line using schedules + typical spending; warns if any day dips below a buffer you choose. |
| Budgets per pay week / month | Per-category limits, rollover optional, gentle warnings at 80% and 100%. |
| Savings goals | Target + date → "save $X per payday"; progress rings. |
| Loans & interest | Balance, rate, repayment schedule → payoff date, total interest, effect of paying extra. |
| Unusual spending | Flags a purchase or category week far above your normal pattern. |
| Subscription check | Lists all subscriptions with yearly cost; spots new recurring charges in CSV imports. |
| Comparisons | This period vs. last period and vs. your average, per category. |
| Automatic summaries | Weekly (each payday) and monthly summary card in-app: earned, spent, saved, top changes. Optional email later (free tier, needs your approval). |
| Reminders | In-app "coming up" list; optional phone notifications once installed as an app (phase 2). |

---

## 5. Technical foundation

- **Code**: rebuild as a small, structured project (Vite + TypeScript + Preact — tiny and fast) instead of one giant file. Money stored as whole cents to avoid rounding errors; all dates calculated in `Australia/Adelaide`; AUD formatting.
- **Database (Supabase)**: new, properly designed tables (accounts, categories, transactions, schedules, budgets, goals, loans, settings) with **login (email + password or magic link)** and **row-level security** so only you can read or write your data. Changes are saved row-by-row — no more delete-everything syncing.
- **Your existing data is preserved**: the old tables are left untouched (read-only to the new app). A one-time, repeatable migration copies records into the new tables, then shows you totals side-by-side to confirm nothing is missing. The JSON export/import keeps working.
- **Offline**: works without signal; changes queue and sync when back online.
- **Testing**: automated tests for every money calculation (schedules, fortnight boundaries, daylight-saving changes, safe-to-spend), plus browser tests of key screens on phone and desktop sizes.
- **Deployment**: GitHub Actions checks every change and publishes automatically (free). A preview is available for you to try before anything goes live.
- **Health & backups**: a free daily GitHub Action checks the database and the nightly job are working (and keeps the free Supabase project from pausing); a weekly encrypted backup; one-tap backup download in the app.
- **Docs**: `CLAUDE.md` (how the app works, for future sessions), `docs/` for architecture, database, runbook (what to do if something breaks), and a plain-English user guide.

All of this stays on free tiers. No paid services without your approval.

---

## 6. Delivery phases

1. **Safety net** — back up current data, document current behaviour, tests for existing totals.
2. **Foundation** — new code structure, login, new database + security, data migration, Adelaide-time fix.
3. **Automation engine** — schedules, nightly job, expected/confirmed, pause/skip/edit, catch-up.
4. **New design & core screens** — Home, Activity, quick-add, Plan, Insights with all period views.
5. **Intelligence** — forecast, budgets, goals, loans, insights, unusual spending, summaries, CSV import.
6. **Operations** — CI, previews, health checks, backups, CLAUDE.md and docs.
7. **Your review** on the preview → your approval → go live (old version kept available as fallback).

---

## 7. What is needed from the owner

1. ~~Approval of this plan.~~ Approved 10 Dec 2026.
2. ~~Supabase access~~ given 10 Dec 2026 (revocable token; revoke after setup).
3. ~~Final confirmation of the old records to delete~~ given 10 Dec 2026; done.
4. ~~Next rent date~~ given (entered in-app at setup — not recorded here).
5. GitHub variables/secrets and the Supabase login URL (RUNBOOK §A) — owner-only settings pages.
6. Approval to go live.
