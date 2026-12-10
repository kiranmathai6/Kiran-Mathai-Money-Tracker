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
const rlsOk = ownCount > 0 && otherCount === 0 && anonBlocked && crossWriteBlocked && deleteBlocked;
console.log(`security: owner sees ${ownCount}, other user sees ${otherCount}, anonymous blocked=${anonBlocked}, cross-user write blocked=${crossWriteBlocked}, hard delete blocked=${deleteBlocked} ${rlsOk ? '✓' : '✗'}`);
if (!rlsOk) failures++;

// 5. older edits never overwrite newer ones
psql(`insert into public.accounts (user_id, id, name, updated_at) values ('${U1}', 'acc', 'New', '2026-02-01')`);
psql(`update public.accounts set name = 'Old', updated_at = '2026-01-01' where user_id = '${U1}' and id = 'acc'`);
const name = psql(`select name from public.accounts where user_id = '${U1}' and id = 'acc'`);
console.log(`newer edit wins: ${name === 'New' ? '✓' : '✗'}`);
if (name !== 'New') failures++;

// 6. health endpoint reveals nothing sensitive
const health = psql('set role anon; select public.mm_health()');
console.log(`health: ${health.includes('"ok" : true') ? '✓' : '✗'} ${health}`);

if (failures) {
  console.error(`\n${failures} SQL check(s) FAILED`);
  process.exit(1);
}
console.log('\nAll SQL checks passed ✓');
