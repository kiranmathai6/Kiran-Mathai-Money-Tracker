# One-off scripts (never applied automatically)

| File | What it does | Destructive? |
|---|---|---|
| `fresh-start-1-preview.sql` | Lists all tables, row counts, old-record date range, and whether the public key can read them. | No — read-only |
| `fresh-start-2-delete.sql` | Deletes all rows of the old v1 tables (`expenses`, `income`, `recurring_expenses`, `banks`, `expense_categories`, `income_categories`) and locks those tables. Keeps every table, login, security setting and the new app's data. | **Yes — irreversible, no backup (owner's explicit choice)** |

Rules: run step 2 only after the owner has seen step 1's output and confirmed in writing in the
session. Record the date it was run in `docs/TRANSFORMATION_PLAN.md` (no figures).
