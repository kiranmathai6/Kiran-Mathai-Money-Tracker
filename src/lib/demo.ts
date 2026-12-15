/**
 * Fictional sample data for the demo/preview mode (open the app with ?demo).
 * Contains NO real personal information. Never used outside demo mode.
 */
import { addDays, weekday } from './dates';
import { defaultCategories, defaultSettings, newAccount } from './defaults';
import { generateDue } from './schedule';
import { effectOn, SPLIT_ACCOUNT_ID } from './ledger';
import { emptyDB, type DB, type Schedule, type Txn } from './types';

export function buildDemo(today: string): DB {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const now = new Date().toISOString();
  let n = 0;
  const id = () => 'demo-' + ++n;
  const db = emptyDB();
  db.categories = defaultCategories(now, id);
  const cat = (name: string) => db.categories.find((c) => c.name === name)!.id;
  const everyday = newAccount('demo-acc-1', 'Everyday', now, 210000, 0);
  const savings = { ...newAccount('demo-acc-2', 'Savings', now, 520000, 1), type: 'savings' as const, include_in_spendable: false, color: '#14B8A6' };
  const joint = { ...newAccount('demo-acc-3', 'Holiday fund with Sam', now, 0, 2), type: 'savings' as const, include_in_spendable: false, joint: true, color: '#EC4899' };
  db.accounts = [everyday, savings, joint];
  const start = addDays(today, -130);
  const tue = addDays(start, (2 - weekday(start) + 7) % 7);
  const thu = addDays(start, (4 - weekday(start) + 7) % 7);
  const base = (p: Partial<Schedule>): Schedule => ({
    id: id(), name: '', kind: 'expense', tag: 'bill', amount_cents: 0, amount_varies: false, account_id: everyday.id, to_account_id: null, category_id: null,
    freq: 'monthly', interval: 1, anchor_date: start, month_day: null, end_date: null, max_count: null, generate_from: start, auto_confirm: true, paused: false,
    pause_from: null, pause_until: null, set_aside: true, is_payday: false, notes: '', updated_at: now, deleted: false, ...p,
  });
  db.schedules = [
    base({ name: 'Salary', kind: 'income', tag: 'salary', amount_cents: 0, amount_varies: true, auto_confirm: false, category_id: cat('Salary'), freq: 'weekly', anchor_date: tue, is_payday: true, set_aside: false }),
    base({ name: 'Rent', tag: 'rent', amount_cents: 86000, category_id: cat('Rent'), freq: 'weekly', interval: 2, anchor_date: thu }),
    base({ name: 'Phone plan', amount_cents: 4500, category_id: cat('Bills'), anchor_date: addDays(start, 11) }),
    base({ name: 'Netflix', tag: 'subscription', amount_cents: 1899, category_id: cat('Subscriptions'), anchor_date: addDays(start, 3) }),
    base({ name: 'Spotify', tag: 'subscription', amount_cents: 1399, category_id: cat('Subscriptions'), anchor_date: addDays(start, 19) }),
    base({ name: 'Car insurance', tag: 'insurance', amount_cents: 9200, category_id: cat('Insurance'), anchor_date: addDays(start, 24) }),
    base({ name: 'Electricity', amount_cents: 31000, category_id: cat('Bills'), interval: 3, anchor_date: addDays(start, 40) }),
    base({ name: 'Family loan', tag: 'loan', amount_cents: 40000, category_id: cat('Loan Repayment'), anchor_date: addDays(start, 15) }),
    base({ name: 'Holiday fund with Sam', kind: 'transfer', tag: 'savings', amount_cents: 3500, to_account_id: joint.id, freq: 'weekly', anchor_date: addDays(thu, 1), set_aside: false }),
    base({ name: 'Savings', kind: 'transfer', tag: 'savings', amount_cents: 15000, to_account_id: savings.id, freq: 'weekly', anchor_date: addDays(tue, 1), set_aside: false }),
  ];
  const loanSched = db.schedules[7];
  db.loans = [{ id: id(), name: 'Family loan', mode: 'fixed', total_cents: 1200000, prior_paid_cents: 100000, prior_paid_date: addDays(start, -15), balance_cents: 0, balance_date: start, annual_rate: 0, repayment_cents: 40000, repayment_freq: 'monthly', schedule_id: loanSched.id, archived: false, updated_at: now, deleted: false }];
  const created = generateDue(db.schedules, new Set(), today, now, new Map([[loanSched.id, 1100000]]));
  // pay varies: past paydays have their amount entered; this week's is waiting so the payday prompt shows
  const lastPay = created.filter((t) => t.kind === 'income').sort((a, b) => (a.date < b.date ? 1 : -1))[0];
  const payThisWeek = lastPay && lastPay.date > addDays(today, -7);
  db.transactions = created.map((t) => (t === lastPay && payThisWeek ? t : { ...t, status: 'confirmed', amount_cents: t.kind === 'income' ? 145000 + Math.round((rnd() - 0.5) * 30000) : t.amount_cents }));
  // a partner contribution to the joint fund
  db.transactions.push({ id: id(), date: addDays(today, -20), kind: 'income', amount_cents: 20000, account_id: joint.id, to_account_id: null, category_id: cat('Partner Contribution'), payee: 'Sam', note: '', status: 'confirmed', source: 'manual', schedule_id: null, import_ref: null, loan_id: null, updated_at: now, deleted: false });
  const everydaySpend: [string, string[], number, number, number][] = [
    ['Groceries', ['Woolworths', 'Coles', 'Aldi', 'Foodland'], 0.32, 2500, 14000],
    ['Dining Out', ['Grill’d', 'Cafe Brunelli', 'Uber Eats', 'Sushi Train'], 0.38, 1200, 6500],
    ['Car Fuel', ['Shell', 'Ampol', 'OTR'], 0.12, 5500, 9000],
    ['Transport', ['Adelaide Metro', 'Uber'], 0.12, 400, 2800],
    ['Shopping', ['Kmart', 'JB Hi-Fi', 'Amazon', 'Rebel'], 0.1, 1500, 12000],
    ['Activity', ['Hoyts', 'Anytime Fitness', 'Bowling'], 0.06, 1500, 4500],
    ['Health', ['Priceline', 'Chemist Warehouse'], 0.05, 900, 4000],
  ];
  const extra: Txn[] = [];
  for (let d = start; d <= today; d = addDays(d, 1)) {
    for (const [c, payees, p, lo, hi] of everydaySpend) {
      if (rnd() < p) {
        extra.push({ id: id(), date: d, kind: 'expense', amount_cents: Math.round(lo + rnd() * (hi - lo)), account_id: everyday.id, to_account_id: null, category_id: cat(c), payee: payees[Math.floor(rnd() * payees.length)], note: '', status: 'confirmed', source: 'manual', schedule_id: null, import_ref: null, loan_id: null, updated_at: now, deleted: false });
      }
    }
  }
  // one unusual purchase, a few days ago
  extra.push({ id: id(), date: addDays(today, -3), kind: 'expense', amount_cents: 64900, account_id: everyday.id, to_account_id: null, category_id: cat('Shopping'), payee: 'JB Hi-Fi', note: 'Headphones', status: 'confirmed', source: 'manual', schedule_id: null, import_ref: null, loan_id: null, updated_at: now, deleted: false });
  db.transactions.push(...extra);
  // Splitwise with fictional friends: Jordan owes you for dinner, you owe Alex for movie tickets
  const sw = { ...newAccount(SPLIT_ACCOUNT_ID, 'Splitwise', now, 0, 99), type: 'cash' as const, include_in_spendable: false, color: '#10B981' };
  db.accounts.push(sw);
  const swTx = (p: Partial<Txn>): Txn => ({ id: id(), date: today, kind: 'transfer', amount_cents: 0, account_id: everyday.id, to_account_id: null, category_id: null, payee: '', note: '', status: 'confirmed', source: 'manual', schedule_id: null, import_ref: null, loan_id: null, updated_at: now, deleted: false, ...p });
  db.transactions.push(
    swTx({ date: addDays(today, -4), kind: 'expense', amount_cents: 4200, category_id: cat('Dining Out'), payee: 'Dinner at Gilbert St', note: 'My share · split with Jordan' }),
    swTx({ date: addDays(today, -4), amount_cents: 4200, to_account_id: sw.id, payee: 'Jordan', note: 'Dinner at Gilbert St' }),
    swTx({ date: addDays(today, -2), kind: 'expense', amount_cents: 2350, account_id: sw.id, category_id: cat('Activity'), payee: 'Alex', note: 'Movie tickets' }),
  );
  // starting balance chosen so the demo balance looks realistic today (~$1,900)
  let bal = everyday.opening_cents;
  for (const t of db.transactions) bal += effectOn(t, everyday.id);
  everyday.opening_cents += 190000 - bal;
  db.budgets = [
    { id: id(), category_id: cat('Dining Out'), period: 'week', amount_cents: 9000, updated_at: now, deleted: false },
    { id: id(), category_id: cat('Groceries'), period: 'week', amount_cents: 16000, updated_at: now, deleted: false },
    { id: id(), category_id: cat('Shopping'), period: 'month', amount_cents: 25000, updated_at: now, deleted: false },
  ];
  db.goals = [
    { id: id(), kind: 'joint', name: 'Bali trip', target_cents: 300000, saved_cents: 0, target_date: addDays(today, 270), account_id: joint.id, color: '#EC4899', icon: 'plane', archived: false, updated_at: now, deleted: false },
    { id: id(), kind: 'emergency', name: 'Emergency fund', target_cents: 900000, saved_cents: 520000, target_date: null, account_id: savings.id, color: '#10B981', icon: 'shield', archived: false, updated_at: now, deleted: false },
  ];
  db.settings = [{ ...defaultSettings(now), onboarded: true, week_start: 2, fortnight_anchor: thu, buffer_cents: 10000, low_balance_alert_cents: 30000 }];
  return db;
}
