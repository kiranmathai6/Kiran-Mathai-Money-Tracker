import { useState } from 'preact/hooks';
import { db, today, upsert, nowIso, uid } from '../../store/store';
import { getConf, setConf, resetClient, session, signIn, signOut, signUp, syncNow, syncState, syncError, lastSynced } from '../../store/sync';
import { parseStatement, planImport, type ImportAction } from '../../lib/csv';
import { activeAccounts } from '../../lib/ledger';
import { publicKeyProblem } from '../../lib/keys';
import { displayDate } from '../../lib/dates';
import { money } from '../../lib/money';
import { Icon } from '../icons';
import { Field, Sheet, toast } from '../components';
import { catOf, closeSheet, openSheet } from '../state';
import type { Txn } from '../../lib/types';

/* ---------------- bank statement import ---------------- */
export function ImportSheet() {
  const accounts = activeAccounts(db.value);
  const [acc, setAcc] = useState(accounts[0]?.id ?? '');
  const [plan, setPlan] = useState<ImportAction[] | null>(null);
  const [info, setInfo] = useState('');
  const [skip, setSkip] = useState<Set<number>>(new Set());

  const pick = () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.csv,text/csv';
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      const r = parseStatement(await f.text());
      if (!r.rows.length) {
        toast('No transactions found in that file');
        return;
      }
      setInfo(`${r.rows.length} lines · ${r.format}${r.errors ? ` · ${r.errors} unreadable lines ignored` : ''}`);
      setPlan(planImport(db.value, r.rows, today.value));
      setSkip(new Set());
    };
    inp.click();
  };

  const apply = () => {
    if (!plan) return;
    const now = nowIso();
    const rows: Txn[] = [];
    plan.forEach((a, i) => {
      if (skip.has(i)) return;
      const amt = Math.abs(a.row.amount_cents);
      if (a.type === 'confirm') {
        const base = a.existing ?? db.value.transactions.find((t) => t.id === a.txnId);
        const sched = db.value.schedules.find((s) => a.txnId.startsWith(s.id + '_'));
        const t: Txn = base
          ? { ...base, status: 'confirmed', amount_cents: amt, date: a.row.date, import_ref: a.row.ref }
          : {
              id: a.txnId,
              date: a.row.date,
              kind: a.row.amount_cents < 0 ? 'expense' : 'income',
              amount_cents: amt,
              account_id: sched?.account_id ?? acc,
              to_account_id: null,
              category_id: sched?.category_id ?? null,
              payee: a.scheduleName,
              note: '',
              status: 'confirmed',
              source: 'schedule',
              schedule_id: sched?.id ?? null,
              import_ref: a.row.ref,
              loan_id: null,
              updated_at: now,
              deleted: false,
            };
        rows.push(t);
      } else if (a.type === 'match') {
        rows.push({ ...a.existing, import_ref: a.row.ref });
      } else if (a.type === 'new') {
        rows.push({
          id: uid(),
          date: a.row.date,
          kind: a.row.amount_cents < 0 ? 'expense' : 'income',
          amount_cents: amt,
          account_id: acc,
          to_account_id: null,
          category_id: a.category_id,
          payee: a.row.description.slice(0, 80),
          note: '',
          status: 'confirmed',
          source: 'import',
          schedule_id: null,
          import_ref: a.row.ref,
          loan_id: null,
          updated_at: now,
          deleted: false,
        });
      }
    });
    upsert('transactions', rows);
    toast(`Imported — ${rows.length} records added or matched`);
    closeSheet();
  };

  const counts = plan ? { new: plan.filter((p) => p.type === 'new').length, confirm: plan.filter((p) => p.type === 'confirm').length, match: plan.filter((p) => p.type === 'match').length, dup: plan.filter((p) => p.type === 'duplicate').length } : null;
  const label = { new: 'New', confirm: 'Confirms scheduled', match: 'Matches yours', duplicate: 'Already imported' };
  return (
    <Sheet
      title="Import bank statement"
      onClose={closeSheet}
      footer={
        plan ? (
          <>
            <button class="btn soft" onClick={() => setPlan(null)}>
              Back
            </button>
            <button class="btn primary" onClick={apply}>
              Import
            </button>
          </>
        ) : (
          <button class="btn primary" onClick={pick}>
            <Icon name="file" size={18} /> Choose CSV file
          </button>
        )
      }
    >
      {!plan ? (
        <div class="fields">
          <p class="ink2" style={{ margin: 0, fontSize: 14 }}>
            In the CommBank app or NetBank, open your account, choose <b>Export</b> → <b>CSV</b> for the dates you want, then pick the file here. Other banks' CSV files work too.
          </p>
          <Field label="Into account">
            <select class="input" value={acc} onChange={(e) => setAcc(e.currentTarget.value)}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <div class="banner">
            <Icon name="shield" size={18} />
            <div class="grow" style={{ fontSize: 13 }}>
              The file is read on your device. Lines already in the app are recognised and skipped, and scheduled payments are confirmed rather than duplicated.
            </div>
          </div>
        </div>
      ) : (
        <div>
          <div class="muted" style={{ fontSize: 13, marginBottom: 10 }}>{info}</div>
          <div class="chips" style={{ marginBottom: 10 }}>
            <span class="badge in">{counts!.new} new</span>
            <span class="badge pending">{counts!.confirm} confirm scheduled</span>
            <span class="badge paused">{counts!.match} match existing</span>
            <span class="badge paused">{counts!.dup} duplicates skipped</span>
          </div>
          <div class="card flush" style={{ boxShadow: 'none' }}>
            {plan.map((a, i) => (
              <label class="lrow" key={i} style={{ opacity: a.type === 'duplicate' || skip.has(i) ? 0.45 : 1, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={a.type !== 'duplicate' && !skip.has(i)}
                  disabled={a.type === 'duplicate'}
                  onChange={() => {
                    const n = new Set(skip);
                    n.has(i) ? n.delete(i) : n.add(i);
                    setSkip(n);
                  }}
                  aria-label="Include"
                />
                <div class="grow">
                  <div class="t1" style={{ fontSize: 14 }}>
                    {a.row.description}
                  </div>
                  <div class="t2">
                    {displayDate(a.row.date, today.value)} · {label[a.type]}
                    {a.type === 'confirm' ? `: ${a.scheduleName}` : ''}
                    {a.type === 'new' ? ` · ${catOf(a.category_id)?.name ?? 'Uncategorised'}` : ''}
                  </div>
                </div>
                <span class={'amt ' + (a.row.amount_cents > 0 ? 'in' : '')}>
                  {a.row.amount_cents > 0 ? '+' : '−'}
                  {money(Math.abs(a.row.amount_cents))}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </Sheet>
  );
}

/* ---------------- bring across v1 data ---------------- */
export function CloudSheet() {
  const conf = getConf();
  const [url, setUrl] = useState(conf?.url ?? '');
  const [key, setKey] = useState(conf?.key ?? '');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [busy, setBusy] = useState(false);
  const s = syncState.value;
  const user = session.value?.user;
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet title="Cloud sync" onClose={closeSheet}>
      <div class="fields">
        {!conf && (
          <>
            <p class="ink2" style={{ margin: 0, fontSize: 14 }}>
              Connect your free Supabase project to back up automatically, use the app on any device, and have bills and pay added overnight even when the app is closed.
            </p>
            <Field label="Project URL">
              <input class="input" value={url} placeholder="https://xxxx.supabase.co" onInput={(e) => setUrl(e.currentTarget.value.trim())} autoComplete="off" />
            </Field>
            <Field label="Publishable (anon) key" hint="Supabase → Project Settings → API. This key is safe to use in an app; your login and database security protect the data.">
              <input class="input" value={key} placeholder="eyJ… or sb_publishable_…" onInput={(e) => setKey(e.currentTarget.value.trim())} autoComplete="off" />
            </Field>
            {key.length >= 20 && publicKeyProblem(key) && <div class="badge warn" style={{ whiteSpace: 'normal' }}>{publicKeyProblem(key)}</div>}
            <button
              class="btn primary"
              disabled={!/^https:\/\/.+/.test(url) || key.length < 20 || !!publicKeyProblem(key)}
              onClick={() => {
                setConf({ url, key });
                resetClient();
                toast('Saved — now sign in');
                closeSheet();
                setTimeout(() => openSheet({ type: 'cloud' }), 50);
              }}
            >
              Connect
            </button>
          </>
        )}
        {conf && !user && (
          <>
            <div class="seg">
              <button class={mode === 'in' ? 'on' : ''} onClick={() => setMode('in')}>
                Sign in
              </button>
              <button class={mode === 'up' ? 'on' : ''} onClick={() => setMode('up')}>
                Create login
              </button>
            </div>
            <Field label="Email">
              <input class="input" type="email" autoComplete="email" value={email} onInput={(e) => setEmail(e.currentTarget.value.trim())} />
            </Field>
            <Field label="Password" hint={mode === 'up' ? 'At least 8 characters. Use a password manager if you can.' : undefined}>
              <input class="input" type="password" autoComplete={mode === 'up' ? 'new-password' : 'current-password'} value={pw} onInput={(e) => setPw(e.currentTarget.value)} />
            </Field>
            <button
              class="btn primary"
              disabled={busy || !email || pw.length < (mode === 'up' ? 8 : 1)}
              onClick={() =>
                run(async () => {
                  if (mode === 'in') {
                    await signIn(email, pw);
                    toast('Signed in — syncing');
                    closeSheet();
                  } else {
                    const ok = await signUp(email, pw);
                    toast(ok ? 'Login created — syncing' : 'Check your email to confirm, then sign in');
                    if (ok) closeSheet();
                    else setMode('in');
                  }
                })
              }
            >
              {busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : 'Create login'}
            </button>
          </>
        )}
        {conf && user && (
          <>
            <div class="card" style={{ background: 'var(--surface-2)' }}>
              <div class="kv">
                <span>Signed in as</span>
                <span>{user.email}</span>
              </div>
              <div class="kv">
                <span>Status</span>
                <span class={s === 'synced' ? 'in' : s === 'error' ? 'out' : ''}>{{ off: 'Off', 'signed-out': 'Signed out', syncing: 'Syncing…', synced: 'Up to date', offline: 'Offline', error: 'Problem' }[s]}</span>
              </div>
              {lastSynced.value && (
                <div class="kv">
                  <span>Last synced</span>
                  <span>{new Date(lastSynced.value).toLocaleString('en-AU', { timeZone: 'Australia/Adelaide', dateStyle: 'medium', timeStyle: 'short' })}</span>
                </div>
              )}
              {syncError.value && <div class="out" style={{ fontSize: 13, marginTop: 8 }}>{syncError.value}</div>}
            </div>
            <button class="btn primary" disabled={busy} onClick={() => run(syncNow)}>
              <Icon name="sync" size={18} /> Sync now
            </button>
            <button
              class="btn soft"
              onClick={() =>
                run(async () => {
                  try {
                    await signOut();
                  } catch (e) {
                    const m = e instanceof Error ? /^UNSYNCED:(\d+)/.exec(e.message) : null;
                    if (!m) throw e;
                    if (!confirm(`${m[1]} change(s) haven’t reached the cloud yet (are you offline?). Sign out anyway and lose them?`)) return;
                    await signOut(true);
                  }
                  toast('Signed out — your data stays safe in the cloud');
                  closeSheet();
                })
              }
            >
              Sign out on this device
            </button>
          </>
        )}
        {conf && (
          <button
            class="btn soft sm"
            onClick={() => {
              setConf(null);
              resetClient();
              syncState.value = 'off';
              toast('Disconnected — your data stays on this device');
              closeSheet();
            }}
          >
            Disconnect this device from the cloud
          </button>
        )}
      </div>
    </Sheet>
  );
}
