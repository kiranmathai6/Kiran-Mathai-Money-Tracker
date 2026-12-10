# Mathai Money

A private, mobile-first personal finance app: **safe to spend until payday**, pay/rent/bills recorded
automatically, weekly · fortnightly · monthly · yearly insights, budgets, goals, loans and a balance forecast.
Australian dollars, Adelaide time. Installable on your phone; works offline; syncs through your own Supabase project.

- **Using it:** [docs/USER_GUIDE.md](docs/USER_GUIDE.md)
- **Setting up / going live / fixing things:** [docs/RUNBOOK.md](docs/RUNBOOK.md)
- **How it's built:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · developer notes in [CLAUDE.md](CLAUDE.md)
- **Plan & progress:** [docs/TRANSFORMATION_PLAN.md](docs/TRANSFORMATION_PLAN.md)

Try it with made-up sample data: open the app with `?demo` at the end of the address.

```bash
npm install && npm run dev        # then open http://localhost:5173/?demo
npm test && npm run test:sql && npm run build && npm run test:e2e
```
