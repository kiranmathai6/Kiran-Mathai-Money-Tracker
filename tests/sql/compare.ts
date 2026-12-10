/**
 * Cross-checks the database schedule engine (SQL) against the app's (TypeScript),
 * and verifies idempotency + row level security. Run via scripts/test-sql.sh.
 */
import { execFileSync } from 'node:child_process';
import { generateDue, occurrences } from '../../src/lib/schedule';
import type { Schedule } from '../../src/lib/types';
import { addDays } from '../../src/lib/dates';

const psql = (sql: string, extra: string[] = []) => execFileSync('psql', ['-v', 'ON_ERROR_STOP=1', '-qAt', ...extra, '-c', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
const U1 = '11111111-1111-1111-1111-111111111111';
const U2 = '22222222-2222-2222-2222-222222222222';
const q = (v: unknown) => (v === null ? 'null' : typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : String(v));

function randomSchedule(i: number): Schedule {
  const freq = pick(['daily', 'weekly', 'weekly', 'weekly', 'monthly', 'monthly', 'yearly'] as const);
  const anchor = addDays('2024-01-01', Math.floor(rnd() * 1200));
  const paused = rnd() < 0.25;
  const pf = paused && rnd() < 0.7 ? addDays(anchor, Math.floor(rnd() * 200)) : null;
  return {
    id: `s${i}`,
    name: `S${i}`,
    kind: pick(['expense', 'income', 'transfer'] as const),
    tag: 'other',
    amount_cents: Math.floor(rnd() * 100000),
    amount_varies: rnd() < 0.3,
    account_id: 'a1',
    to_account_id: 'a2',
    category_id: 'c1',
    freq,
    interval: freq === 'daily' ? 1 + Math.floor(rnd() * 10) : 1 + Math.floor(rnd() * 4),
    anchor_date: anchor,
    month_day: freq === 'monthly' ? pick([null, null, -1, 29, 30, 31, 1, 15]) : null,
    end_date: rnd() < 0.3 ? addDays(anchor, Math.floor(rnd() * 600)) : null,
    max_count: rnd() < 0.2 ? 1 + Math.floor(rnd() * 20) : null,
    generate_from: addDays(anchor, Math.floor(rnd() * 300) - 100),
    auto_confirm: rnd() < 0.5,
    paused,
    pause_from: pf,
    pause_until: pf && rnd() < 0.6 ? addDays(pf, Math.floor(rnd() * 90)) : null,
    set_aside: true,
    is_payday: false,
    notes: '',
    updated_at: '2026-01-01T00:00:00.000Z',
    deleted: false,
  };
}

const cols = ['id', 'name', 'kind', 'tag', 'amount_cents', 'amount_varies', 'account_id', 'to_account_id', 'category_id', 'freq', 'interval', 'anchor_date', 'month_day', 'end_date', 'max_count', 'generate_from', 'auto_confirm', 'paused', 'pause_from', 'pause_until', 'set_aside', 'is_payday', 'notes', 'updated_at', 'deleted'] as const;

psql(`insert into auth.users (id, created_at) values ('${U1}', '2020-01-01'), ('${U2}', '2021-01-01') on conflict do nothing;`);

const N = 400;
const schedules = Array.from({ length: N }, (_, i) => randomSchedule(i));
const values = schedules.map((s) => `('${U1}', ${cols.map((c) => q((s as any)[c])).join(', ')})`).join(',\n');
psql(`insert into public.schedules (user_id, ${cols.map((c) => (c === 'interval' ? '"interval"' : c)).join(', ')}) values ${values};`);

let failures = 0;
// 1. occurrences for random windows
const windows = schedules.map((s) => {
  const from = addDays(s.anchor_date, Math.floor(rnd() * 400) - 60);
  return { s, from, to: addDays(from, Math.floor(rnd() * 500)) };
});
const sqlRows = psql(
  windows
    .map((w) => `select '${w.s.id}' || '|' || coalesce(string_agg(d::text, ',' order by d), '') from public.schedules s, lateral public.mm_occurrences(s, '${w.from}', '${w.to}') d where s.id = '${w.s.id}' and s.user_id = '${U1}'`)
    .map((x) => `(${x})`)
    .join(' union all '),
);
const sqlMap = new Map(sqlRows.split('\n').filter(Boolean).map((l) => l.split('|') as [string, string]));
for (const w of windows) {
  const ts = occurrences(w.s, w.from, w.to).join(',');
  const sql = sqlMap.get(w.s.id) ?? '';
  if (ts !== sql) {
    failures++;
    if (failures < 5) console.error('MISMATCH', w.s, w.from, w.to, '\n ts:', ts, '\nsql:', sql);
  }
}
console.log(`occurrence engine: ${N - failures}/${N} schedules identical in SQL and app ${failures ? '✗' : '✓'}`);

// 2. generation: same rows as the app, idempotent
const today = '2026-12-17';
const created = Number(psql(`select public.mm_generate_due('${today}')`));
const again = Number(psql(`select public.mm_generate_due('${today}')`));
const expected = generateDue(schedules, new Set(), today, 'x');
const sqlIds = new Set(psql(`select id || ':' || status from public.transactions where user_id = '${U1}'`).split('\n').filter(Boolean));
const tsIds = new Set(expected.map((t) => `${t.id}:${t.status}`));
const same = sqlIds.size === tsIds.size && [...tsIds].every((x) => sqlIds.has(x));
console.log(`generation: created ${created}, app expects ${expected.length}, identical=${same} ${same && created === expected.length ? '✓' : '✗'}`);
console.log(`idempotent: second run created ${again} ${again === 0 ? '✓' : '✗'}`);
if (!same || created !== expected.length || again !== 0) failures++;

// 3. skipped occurrence is never re-created
psql(`update public.transactions set status = 'skipped', updated_at = now() + interval '1 second' where user_id = '${U1}' and id = (select min(id) from public.transactions where user_id = '${U1}')`);
const afterSkip = Number(psql(`select public.mm_generate_due('${today}')`));
console.log(`skip respected: ${afterSkip === 0 ? '✓' : '✗'}`);
if (afterSkip !== 0) failures++;

// 4. row level security
const asUser = (uid: string, sql: string) => psql(`set role authenticated; set request.jwt.claim.sub = '${uid}'; ${sql}`);
const ownCount = Number(asUser(U1, 'select count(*) from public.transactions'));
const otherCount = Number(asUser(U2, 'select count(*) from public.transactions'));
let anonBlocked = false;
try {
  psql('set role anon; select count(*) from public.transactions');
} catch {
  anonBlocked = true;
}
let crossWriteBlocked = false;
try {
  asUser(U2, `insert into public.accounts (user_id, id, name) values ('${U1}', 'evil', 'x')`);
} catch {
  crossWriteBlocked = true;
}
let deleteBlocked = false;
try {
  asUser(U1, `delete from public.transactions where id = 'nope'`);
} catch {
  deleteBlocked = true;
}
const privs = psql(`select string_agg(c.relname, ',') from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
  and (has_table_privilege('anon', c.oid, 'select,insert,update,delete') or has_table_privilege('authenticated', c.oid, 'delete,truncate'))`);
const fnOpen = psql(`select string_agg(proname, ',') from pg_proc where pronamespace = 'public'::regnamespace
  and proname <> 'mm_health' and has_function_privilege('anon', oid, 'execute')`);
const grantsOk = privs === '' && fnOpen === '';
console.log(`permissions: public key can't touch tables (${privs || 'none open'}), app can't delete (${grantsOk ? '✓' : '✗'}), public can only call health check (${fnOpen || 'ok'})`);
if (!grantsOk) failures++;
const rlsOk = ownCount > 0 && otherCount === 0 && anonBlocked && crossWriteBlocked && deleteBlocked;
console.log(`security: owner sees ${ownCount}, other user sees ${otherCount}, anonymous blocked=${anonBlocked}, cross-user write blocked=${crossWriteBlocked}, hard delete blocked=${deleteBlocked} ${rlsOk ? '✓' : '✗'}`);
if (!rlsOk) failures++;
// two-step sign-in: once U1 has a verified factor, a password-only session (aal1) sees nothing and can't write
const asAal = (uid: string, aal: string, sql: string) =>
  psql(`set role authenticated; set request.jwt.claim.sub = '${uid}'; set request.jwt.claims = '{"sub":"${uid}","aal":"${aal}"}'; ${sql}`);
const beforeMfa = Number(asAal(U1, 'aal1', 'select count(*) from public.transactions'));
psql(`insert into auth.mfa_factors (user_id, status) values ('${U1}', 'verified')`);
const aal1Sees = Number(asAal(U1, 'aal1', 'select count(*) from public.transactions'));
const aal2Sees = Number(asAal(U1, 'aal2', 'select count(*) from public.transactions'));
let aal1WriteBlocked = false;
try {
  asAal(U1, 'aal1', `insert into public.accounts (user_id, id, name) values ('${U1}', 'mfa-test', 'x')`);
} catch {
  aal1WriteBlocked = true;
}
let aal2Write = false;
try {
  asAal(U1, 'aal2', `insert into public.accounts (user_id, id, name) values ('${U1}', 'mfa-test', 'x')`);
  aal2Write = true;
} catch {
  /* fails the check below */
}
const otherUnaffected = Number(asAal(U2, 'aal1', 'select count(*) from public.transactions')) === otherCount;
const mfaOk = beforeMfa === ownCount && aal1Sees === 0 && aal2Sees === ownCount && aal1WriteBlocked && aal2Write && otherUnaffected;
console.log(`two-step sign-in: before setup sees ${beforeMfa}; after setup password-only sees ${aal1Sees}, write blocked=${aal1WriteBlocked}; with code sees ${aal2Sees}, can write=${aal2Write} ${mfaOk ? '✓' : '✗'}`);
if (!mfaOk) failures++;
psql(`delete from auth.mfa_factors where user_id = '${U1}'`);
psql(`delete from public.accounts where id = 'mfa-test'`);
const liveTables = psql(`select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'`);
console.log(`live updates between devices: ${liveTables} tables ${liveTables === '9' ? '✓' : '✗'}`);
if (liveTables !== '9') failures++;

// 5. older edits never overwrite newer ones
psql(`insert into public.accounts (user_id, id, name, updated_at) values ('${U1}', 'acc', 'New', '2026-02-01')`);
psql(`update public.accounts set name = 'Old', updated_at = '2026-01-01' where user_id = '${U1}' and id = 'acc'`);
const name = psql(`select name from public.accounts where user_id = '${U1}' and id = 'acc'`);
console.log(`newer edit wins: ${name === 'New' ? '✓' : '✗'}`);
if (name !== 'New') failures++;

// 6. health endpoint reveals nothing sensitive
const health = psql('set role anon; select public.mm_health()');
console.log(`health: ${health.includes('"ok" : true') ? '✓' : '✗'} ${health}`);

// 7. fixed-total loan: the database stops at the exact remainder, like the app (made-up figures)
{
  const ls = { ...schedules[0], id: 'loanS', kind: 'expense' as const, tag: 'loan' as const, amount_cents: 50000, amount_varies: false, freq: 'monthly' as const, interval: 1, anchor_date: '2026-01-05', month_day: null, end_date: null, max_count: null, generate_from: '2026-01-05', auto_confirm: true, paused: false, pause_from: null, pause_until: null, to_account_id: null };
  psql(`insert into public.schedules (user_id, id, name, kind, tag, amount_cents, amount_varies, account_id, freq, "interval", anchor_date, generate_from, auto_confirm) values ('${U2}', 'loanS', 'Loan', 'expense', 'loan', 50000, false, 'a', 'monthly', 1, '2026-01-05', '2026-01-05', true)`);
  psql(`insert into public.loans (user_id, id, name, balance_date, mode, total_cents, prior_paid_cents, schedule_id) values ('${U2}', 'L1', 'Loan', '2026-01-01', 'fixed', 330000, 30000, 'loanS')`);
  // one extra repayment before the job runs
  psql(`insert into public.transactions (user_id, id, date, kind, amount_cents, account_id, status, source, loan_id) values ('${U2}', 'x1', '2026-01-02', 'expense', 25000, 'a', 'confirmed', 'manual', 'L1')`);
  psql(`select public.mm_generate_due('2027-12-31')`);
  const sqlLoan = psql(`select string_agg(amount_cents::text, ',' order by date) from public.transactions where user_id = '${U2}' and schedule_id = 'loanS'`);
  const tsLoan = generateDue([ls], new Set(), '2027-12-31', 'x', new Map([['loanS', 330000 - 30000 - 25000]]))
    .map((t) => t.amount_cents)
    .join(',');
  const again = Number(psql(`select count(*) from public.transactions where user_id = '${U2}' and schedule_id = 'loanS'`));
  psql(`select public.mm_generate_due('2028-12-31')`);
  const after = Number(psql(`select count(*) from public.transactions where user_id = '${U2}' and schedule_id = 'loanS'`));
  const ok = sqlLoan === tsLoan && sqlLoan.endsWith(',25000') && again === after;
  console.log(`fixed loan: database ${sqlLoan} | app ${tsLoan} | stops when repaid=${again === after} ${ok ? '✓' : '✗'}`);
  if (!ok) failures++;
}

// 8. reminders: payday prompt + tomorrow's payments, only for subscribed phones, not callable by the app
{
  const day = '2027-03-02';
  psql(`insert into public.settings (user_id, id) values ('${U2}', 'settings') on conflict do nothing`);
  psql(`insert into public.schedules (user_id, id, name, kind, tag, amount_cents, amount_varies, account_id, freq, "interval", anchor_date, generate_from, auto_confirm, is_payday) values ('${U2}', 'payS', 'Salary', 'income', 'salary', 0, true, 'a', 'weekly', 1, '2027-02-23', '2027-02-23', false, true)`);
  psql(`insert into public.schedules (user_id, id, name, kind, tag, amount_cents, account_id, freq, "interval", anchor_date, generate_from) values ('${U2}', 'billS', 'Phone', 'expense', 'bill', 4200, 'a', 'monthly', 1, '2027-02-03', '2027-02-03')`);
  psql(`select public.mm_generate_due('${day}')`);
  const none = Number(psql(`select count(*) from public.mm_reminders('${day}')`));
  asUser(U2, `insert into public.push_subscriptions (user_id, id, endpoint, p256dh, auth) values ('${U2}', 'p1', 'https://push.example/1', 'k', 'a')`);
  const msgs = psql(`select title || ':' || body from public.mm_reminders('${day}') order by title`).split('\n');
  const otherSees = Number(asUser(U1, 'select count(*) from public.push_subscriptions'));
  let appBlocked = false;
  try {
    asUser(U2, `select * from public.mm_reminders('${day}')`);
  } catch {
    appBlocked = true;
  }
  const ok = none === 0 && msgs.length === 2 && msgs[0].startsWith('Due tomorrow:Phone $42.00') && msgs[1].startsWith('Payday:') && otherSees === 0 && appBlocked;
  console.log(`reminders: ${JSON.stringify(msgs)} · none before subscribing=${none === 0} · private=${otherSees === 0} · app can't call=${appBlocked} ${ok ? '✓' : '✗'}`);
  if (!ok) failures++;
}

if (failures) {
  console.error(`\n${failures} SQL check(s) FAILED`);
  process.exit(1);
}
console.log('\nAll SQL checks passed ✓');
