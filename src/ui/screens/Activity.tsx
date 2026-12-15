import { useMemo, useState } from 'preact/hooks';
import { db, today } from '../../store/store';
import { addDays, relativeDay, displayDate } from '../../lib/dates';
import { removedTxns } from '../../lib/ledger';
import { money } from '../../lib/money';
import { Icon } from '../icons';
import { Avatar, Empty } from '../components';
import { accMap, openSheet, route, txnVisual, catOf } from '../state';
import { SyncButton } from './Home';
import { confirmTxn } from '../actions';
import type { Txn } from '../../lib/types';
import { describeSplitTxn, isSplitTxn, SPLIT_COLOR } from '../../lib/splitwise';

type Filter = 'all' | 'expense' | 'income' | 'transfer' | 'pending' | 'scheduled';

export function TxnRow({ t, showDate }: { t: Txn; showDate?: boolean }) {
  const base = txnVisual(t);
  const sw = isSplitTxn(t) ? describeSplitTxn(t, base.name) : null;
  const v = sw ? { ...base, icon: 'users', color: SPLIT_COLOR } : base;
  const acc = accMap.value.get(t.account_id);
  const sign = t.kind === 'income' ? '+' : t.kind === 'expense' ? '−' : '';
  const needsAmount = t.status === 'pending' && t.kind === 'income' && t.amount_cents === 0;
  return (
    <button class="lrow" onClick={() => openSheet(needsAmount ? { type: 'pay', entry: t } : { type: 'txn', txn: t })} style={{ opacity: t.status === 'skipped' ? 0.5 : 1 }}>
      <Avatar icon={v.icon} color={v.color} />
      <div class="grow">
        <div class="t1">{sw ? sw.title : t.payee || v.name}</div>
        <div class="t2">
          {showDate ? relativeDay(t.date, today.value) + ' · ' : ''}
          {sw ? sw.sub : t.kind === 'transfer' ? `${acc?.name ?? ''} → ${accMap.value.get(t.to_account_id ?? '')?.name ?? ''}` : v.name}
          {!sw && t.note ? ' · ' + t.note : ''}
        </div>
      </div>
      <div style={{ textAlign: 'right' }}>
        {needsAmount ? (
          <span class="badge pending">Enter amount</span>
        ) : (
          <div class="amt" style={{ color: t.kind === 'income' ? 'var(--in)' : undefined, textDecoration: t.status === 'skipped' ? 'line-through' : undefined }}>
            {sign}
            {money(t.amount_cents)}
          </div>
        )}
        {t.status === 'pending' && !needsAmount && <span class="badge pending">To confirm</span>}
        {t.status === 'skipped' && <span class="badge paused">Skipped</span>}
        {t.status === 'confirmed' && t.source === 'schedule' && (
          <span class="muted" style={{ fontSize: 11, fontWeight: 650 }}>
            <Icon name="repeat" size={11} style={{ display: 'inline', verticalAlign: -1 }} /> Automatic
          </span>
        )}
      </div>
    </button>
  );
}

export function Activity() {
  const initial = (route.value.params.get('filter') as Filter) || 'all';
  const [filter, setFilter] = useState<Filter>(initial);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(150);
  const removedCount = removedTxns(db.value.transactions, addDays(today.value, -90) + 'T00:00:00Z').length;
  const d = db.value;
  const t = today.value;

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const amountNeedle = needle.replace(/[$,]/g, '');
    return d.transactions
      .filter((x) => !x.deleted)
      .filter((x) => (filter === 'pending' ? true : x.status !== 'skipped'))
      .filter((x) => {
        switch (filter) {
          case 'expense':
          case 'income':
          case 'transfer':
            return x.kind === filter;
          case 'pending':
            return x.status === 'pending';
          case 'scheduled':
            return !!x.schedule_id;
          default:
            return true;
        }
      })
      .filter((x) => {
        if (!needle) return true;
        const hay = `${x.payee} ${x.note} ${catOf(x.category_id)?.name ?? ''} ${accMap.value.get(x.account_id)?.name ?? ''}`.toLowerCase();
        return hay.includes(needle) || (/^\d+(\.\d+)?$/.test(amountNeedle) && (x.amount_cents / 100).toFixed(2).startsWith(amountNeedle));
      })
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.updated_at < b.updated_at ? 1 : -1));
  }, [d.transactions, filter, q]);

  const groups: { date: string; items: Txn[]; net: number }[] = [];
  for (const r of rows.slice(0, limit)) {
    let g = groups[groups.length - 1];
    if (!g || g.date !== r.date) {
      g = { date: r.date, items: [], net: 0 };
      groups.push(g);
    }
    g.items.push(r);
    g.net += r.kind === 'income' ? r.amount_cents : r.kind === 'expense' ? -r.amount_cents : 0;
  }
  const pendingRows = rows.filter((x) => x.status === 'pending');
  const totalIn = rows.filter((x) => x.kind === 'income' && x.status !== 'skipped').reduce((s, x) => s + x.amount_cents, 0);
  const totalOut = rows.filter((x) => x.kind === 'expense' && x.status !== 'skipped').reduce((s, x) => s + x.amount_cents, 0);

  const chips: [Filter, string][] = [
    ['all', 'All'],
    ['expense', 'Spending'],
    ['income', 'Income'],
    ['pending', `To confirm${d.transactions.some((x) => !x.deleted && x.status === 'pending') ? ' •' : ''}`],
    ['scheduled', 'Automatic'],
    ['transfer', 'Transfers'],
  ];

  return (
    <div class="page">
      <div class="topbar">
        <h1>Activity</h1>
        <button class="icon-btn" aria-label="Import bank statement" title="Import bank statement" onClick={() => openSheet({ type: 'import' })}>
          <Icon name="upload" />
        </button>
        <SyncButton />
      </div>
      <div style={{ position: 'relative', marginBottom: 10 }}>
        <Icon name="search" size={18} style={{ position: 'absolute', left: 14, top: 15, color: 'var(--ink-3)' }} />
        <input class="input" style={{ paddingLeft: 40 }} placeholder="Search payee, note, category or amount" value={q} onInput={(e) => setQ(e.currentTarget.value)} aria-label="Search" />
      </div>
      <div class="chips" style={{ marginBottom: 10 }}>
        {chips.map(([v, l]) => (
          <button key={v} class={'chip' + (filter === v ? ' on' : '')} onClick={() => setFilter(v)}>
            {l}
          </button>
        ))}
      </div>
      {(q || filter !== 'all') && rows.length > 0 && (
        <div class="row" style={{ gap: 16, fontSize: 13, fontWeight: 650, margin: '0 4px 10px' }}>
          <span class="muted">{rows.length} results</span>
          {totalIn > 0 && <span class="in amt">+{money(totalIn)}</span>}
          {totalOut > 0 && <span class="amt">−{money(totalOut)}</span>}
        </div>
      )}
      {filter === 'pending' && pendingRows.length > 0 && (
        <div class="banner" style={{ marginBottom: 12 }}>
          <Icon name="info" size={18} class="pend" />
          <div class="grow" style={{ fontSize: 13 }}>
            These were added automatically. Tap one to check the amount, or confirm as-is.
          </div>
        </div>
      )}
      <section class="card flush">
        {!groups.length && (
          <Empty icon="list" text={q ? 'No matches.' : filter === 'pending' ? 'Nothing to confirm — all caught up.' : 'No transactions yet.'}>
            {!q && filter === 'all' && (
              <button class="btn primary" onClick={() => openSheet({ type: 'txn' })}>
                <Icon name="plus" size={18} /> Add your first
              </button>
            )}
          </Empty>
        )}
        {groups.map((g) => (
          <div key={g.date}>
            <div class="day-h">
              <span>{relativeDay(g.date, t) === displayDate(g.date, t) ? displayDate(g.date, t) : `${relativeDay(g.date, t)} · ${displayDate(g.date, t, false)}`}</span>
              <span class="amt" style={{ color: g.net > 0 ? 'var(--in)' : undefined }}>
                {g.net > 0 ? '+' : g.net < 0 ? '−' : ''}
                {money(Math.abs(g.net))}
              </span>
            </div>
            {g.items.map((x) => (
              <div key={x.id} style={{ position: 'relative' }}>
                <TxnRow t={x} />
                {x.status === 'pending' && filter === 'pending' && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 18px 10px' }}>
                    <button class="btn sm success" onClick={() => confirmTxn(x)}>
                      <Icon name="check" size={16} /> Confirm {money(x.amount_cents)}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ))}
        {removedCount > 0 && (
          <div style={{ padding: '6px 14px 14px' }}>
            <button class="btn soft block" onClick={() => openSheet({ type: 'deleted' })}>
              <Icon name="trash" size={18} /> Recently deleted ({removedCount})
            </button>
          </div>
        )}
        {rows.length > limit && (
          <div style={{ padding: 14 }}>
            <button class="btn soft block" onClick={() => setLimit(limit + 300)}>
              Show more ({rows.length - limit})
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
