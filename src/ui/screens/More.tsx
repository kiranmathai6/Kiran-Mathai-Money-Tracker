import { useState } from 'preact/hooks';
import { db, today, exportBackup, importBackup } from '../../store/store';
import { syncState, lastSynced, session } from '../../store/sync';
import { activeAccounts, accountBalance } from '../../lib/ledger';
import { Icon } from '../icons';
import { Amount, Avatar, toast } from '../components';
import { openSheet } from '../state';
import { todayAdelaide } from '../../lib/dates';

function MenuRow({ icon, title, sub, onClick, color = 'var(--accent)' }: { icon: string; title: string; sub?: string; onClick: () => void; color?: string }) {
  return (
    <button class="lrow" onClick={onClick}>
      <div class="avatar sm" style={{ background: `color-mix(in srgb, ${color} 14%, transparent)`, color }}>
        <Icon name={icon} size={17} />
      </div>
      <div class="grow">
        <div class="t1">{title}</div>
        {sub && <div class="t2">{sub}</div>}
      </div>
      <Icon name="chev-right" size={18} class="muted" />
    </button>
  );
}

export function download(name: string, text: string, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function More() {
  const d = db.value;
  const accs = activeAccounts(d);
  const archived = d.accounts.filter((a) => !a.deleted && a.archived);
  const [showCats, setShowCats] = useState(false);
  const cats = d.categories.filter((c) => !c.deleted).sort((a, b) => (a.kind === b.kind ? a.sort - b.sort : a.kind === 'expense' ? -1 : 1));
  const s = syncState.value;
  const syncSub =
    s === 'synced'
      ? `Synced${lastSynced.value ? ' · ' + new Date(lastSynced.value).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', timeZone: 'Australia/Adelaide' }) : ''}${session.value?.user.email ? ' · ' + session.value.user.email : ''}`
      : s === 'off'
        ? 'Off — saved on this device only'
        : s === 'signed-out'
          ? 'Signed out'
          : s === 'error'
            ? 'Problem syncing — tap for details'
            : s === 'offline'
              ? 'Offline — will sync when back online'
              : 'Syncing…';

  const restore = () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        const o = JSON.parse(text);
        if (o.app === 'mathai-money') {
          const n = importBackup(text);
          toast(`Restored — ${n} records updated`);
        } else {
          openSheet({ type: 'legacy' });
          toast('That looks like a backup from the old app — use “Bring across my old records”.');
        }
      } catch (e) {
        toast('Could not read that file');
      }
    };
    inp.click();
  };

  return (
    <div class="page">
      <div class="topbar">
        <h1>More</h1>
      </div>

      <div class="section-title">Accounts</div>
      <section class="card flush">
        {accs.map((a) => (
          <button class="lrow" key={a.id} onClick={() => openSheet({ type: 'account', account: a })}>
            <Avatar icon={a.type === 'savings' ? 'piggy' : a.type === 'credit' ? 'wallet' : 'bank'} color={a.color} size="sm" />
            <div class="grow">
              <div class="t1">{a.name}</div>
              <div class="t2">
                {{ everyday: 'Everyday', savings: 'Savings', credit: 'Credit card', cash: 'Cash', offset: 'Offset' }[a.type]}
                {a.include_in_spendable ? ' · spendable' : ''}
              </div>
            </div>
            <Amount cents={accountBalance(d, a, today.value)} />
          </button>
        ))}
        {archived.length > 0 && <div class="lrow muted" style={{ fontSize: 13 }}>{archived.length} archived account{archived.length > 1 ? 's' : ''} hidden</div>}
        <button class="lrow" onClick={() => openSheet({ type: 'account' })} style={{ color: 'var(--accent)', fontWeight: 700 }}>
          <Icon name="plus" /> Add account
        </button>
      </section>

      <div class="section-title">Automation & data</div>
      <section class="card flush">
        <MenuRow icon="cloud" title="Cloud sync & sign in" sub={syncSub} onClick={() => openSheet({ type: 'cloud' })} color={s === 'synced' ? 'var(--in)' : s === 'error' ? 'var(--out)' : 'var(--accent)'} />
        <MenuRow icon="upload" title="Import bank statement" sub="CSV from CommBank or any bank — no duplicates" onClick={() => openSheet({ type: 'import' })} />
        <MenuRow icon="undo" title="Bring across my old records" sub="From the previous version of this app" onClick={() => openSheet({ type: 'legacy' })} />
        <MenuRow
          icon="download"
          title="Download a backup"
          sub="Everything, as a file you keep"
          onClick={() => {
            download(`mathai-money-backup-${todayAdelaide()}.json`, exportBackup());
            localStorage.setItem('mm_last_backup', new Date().toISOString());
            toast('Backup downloaded');
          }}
        />
        <MenuRow icon="file" title="Restore from a backup" sub="Merges — never deletes anything" onClick={restore} />
      </section>

      <div class="section-title">Personalise</div>
      <section class="card flush">
        <MenuRow icon="settings" title="Preferences" sub="Safety buffer, alerts, week start, theme" onClick={() => openSheet({ type: 'settings' })} />
        <MenuRow icon="tag" title="Categories" sub={`${cats.filter((c) => c.kind === 'expense').length} spending · ${cats.filter((c) => c.kind === 'income').length} income`} onClick={() => setShowCats(!showCats)} />
        {showCats && (
          <div style={{ padding: '4px 18px 14px' }} class="fade-in">
            {(['expense', 'income'] as const).map((k) => (
              <div key={k} style={{ marginBottom: 10 }}>
                <div class="label" style={{ margin: '6px 0 8px' }}>
                  {k === 'expense' ? 'Spending' : 'Income'}
                </div>
                <div class="cat-grid">
                  {cats
                    .filter((c) => c.kind === k)
                    .map((c) => (
                      <button key={c.id} class="cat-btn" style={{ opacity: c.archived ? 0.45 : 1 }} onClick={() => openSheet({ type: 'category', category: c })}>
                        <Avatar icon={c.icon} color={c.color} size="sm" />
                        <span>{c.name}</span>
                      </button>
                    ))}
                  <button class="cat-btn" onClick={() => openSheet({ type: 'category', kind: k })}>
                    <div class="avatar sm" style={{ background: 'var(--surface-3)' }}>
                      <Icon name="plus" size={17} />
                    </div>
                    <span>Add</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <MenuRow icon="help" title="How this app works" sub="Safe to spend, automation, expected vs confirmed" onClick={() => openSheet({ type: 'help' })} />
      </section>
      <div class="muted" style={{ textAlign: 'center', fontSize: 12, margin: '22px 0 8px' }}>
        Mathai Money v2 · Australian dollars · Adelaide time
        <br />
        <a href="./legacy/" style={{ fontSize: 12 }}>
          Open the previous version
        </a>
      </div>
    </div>
  );
}
