/** Splitwise: who owes whom, at a glance, with one-tap "Split a bill" and "Settle up". */
import { db } from '../../store/store';
import { money } from '../../lib/money';
import { relativeDay } from '../../lib/dates';
import { useState } from 'preact/hooks';
import { isSplitCharge, splitAccount, splitItems, splitSummary, SPLIT_COLOR, type FriendBalance, type SplitItem } from '../../lib/splitwise';
import { markSplitPaid, unmarkSplitPaid } from '../actions';
import { today } from '../../store/store';
import { Avatar } from '../components';
import { Icon } from '../icons';
import { go, openSheet } from '../state';
import { TxnRow } from './Activity';

function headline(net: number): { text: string; cls: string } {
  if (net > 0) return { text: `You're owed ${money(net)}`, cls: 'in' };
  if (net < 0) return { text: `You owe ${money(-net)}`, cls: 'out' };
  return { text: 'All settled up', cls: 'in' };
}

function FriendRow({ f }: { f: FriendBalance }) {
  const owes = f.cents > 0;
  const settled = f.cents === 0;
  return (
    <button class="lrow" onClick={() => openSheet({ type: 'settle', friend: f.key ? f.name : '' })} aria-label={`${f.name}: ${settled ? 'settled up' : owes ? `owes you ${money(f.cents)}` : `you owe ${money(-f.cents)}`}. Settle up`}>
      <Avatar icon={f.key ? 'user' : 'clock'} color={settled ? '#94A3B8' : owes ? '#2F8A69' : '#C9545B'} size="sm" />
      <div class="grow">
        <div class="t1">{f.name}</div>
        <div class="t2">{settled ? 'Settled up' : owes ? 'owes you' : 'you owe'}{f.last ? ` · ${relativeDay(f.last, today.value)}` : ''}</div>
      </div>
      {!settled && (
        <div class={'amt ' + (owes ? 'in' : 'out')} style={{ fontWeight: 800 }}>
          {money(Math.abs(f.cents))}
        </div>
      )}
    </button>
  );
}

function SplitActions() {
  return (
    <div class="btn-row split-actions">
      <button class="btn primary" onClick={() => openSheet({ type: 'split' })}>
        <Icon name="users" size={17} /> Split a bill
      </button>
      <button class="btn soft" onClick={() => openSheet({ type: 'settle' })}>
        <Icon name="swap" size={17} /> Settle up
      </button>
    </div>
  );
}

/** Home card: compact, laid out like "Last pay week". Shown once Splitwise is in use. */
export function SplitCard() {
  const d = db.value;
  if (!splitAccount(d)) return null;
  const s = splitSummary(d);
  const h = headline(s.net);
  const top = s.friends.find((f) => f.cents !== 0);
  const unpaid = splitItems(d).filter((i) => i.status === 'open').length;
  const fig = { fontWeight: 800, fontSize: 17 };
  const lab = { fontSize: 12, fontWeight: 700 };
  return (
    <section class="card split-card split-home" aria-label={`Splitwise: ${h.text}`}>
      <div class="card-h">
        <h2>Splitwise</h2>
        <button class="link" onClick={() => go('#/plan?tab=split')}>
          See all
        </button>
      </div>
      <div class="tiles" style={{ gridTemplateColumns: 'repeat(3,1fr)' }}>
        <div>
          <div class="muted" style={lab}>Owed to you</div>
          <div class="amt in" style={fig}>{money(s.owedToMe)}</div>
        </div>
        <div>
          <div class="muted" style={lab}>You owe</div>
          <div class="amt out" style={fig}>{money(s.iOwe)}</div>
        </div>
        <div>
          <div class="muted" style={lab}>Overall</div>
          <div class={'amt ' + (s.net < 0 ? 'out' : 'in')} style={fig}>{s.net === 0 ? 'Settled' : (s.net > 0 ? '+' : '−') + money(Math.abs(s.net))}</div>
        </div>
      </div>
      <div class="muted split-line">
        <b class={'split-net-line ' + h.cls}>{h.text}</b>
        {top && top.key ? ` · ${top.name} ${top.cents > 0 ? 'owes you' : 'you owe'} ${money(Math.abs(top.cents))}` : ''}
        {unpaid > 0 ? ` · ${unpaid} not paid yet` : ''}
      </div>
      <div class="btn-row" style={{ marginTop: 12 }}>
        <button class="btn sm primary" onClick={() => openSheet({ type: 'split' })}>
          <Icon name="users" size={15} /> Split a bill
        </button>
        <button class="btn sm soft" onClick={() => openSheet({ type: 'settle' })}>
          <Icon name="swap" size={15} /> Settle up
        </button>
      </div>
    </section>
  );
}

/** One split, with whether it has been paid back. */
function SplitItemRow({ it }: { it: SplitItem }) {
  const t = today.value;
  const who = it.friend || 'A friend';
  const line = it.owesMe ? `${who} owes you` : `You owe ${it.friend || 'a friend'}`;
  const done = it.status !== 'open';
  return (
    <div class={'lrow split-item' + (done ? ' done' : '')}>
      <button class="split-item-main" onClick={() => openSheet({ type: 'txn', txn: it.entry })} aria-label={`${it.what}: ${line} ${money(it.cents)}. Edit`}>
        <Avatar icon={done ? 'check' : 'users'} color={done ? '#94A3B8' : it.owesMe ? '#2F8A69' : '#C9545B'} size="sm" />
        <div class="grow" style={{ minWidth: 0 }}>
          <div class="t1">{it.what}</div>
          <div class="t2">
            {line} · {relativeDay(it.entry.date, t)}
          </div>
        </div>
      </button>
      <div style={{ textAlign: 'right' }}>
        <div class={'amt ' + (done ? '' : it.owesMe ? 'in' : 'out')} style={{ fontWeight: 800, textDecoration: done ? 'line-through' : undefined }}>
          {money(it.cents)}
        </div>
        {it.status === 'paid' ? (
          <button class="badge in split-paid" onClick={() => unmarkSplitPaid(it)} aria-label={`${it.what}: paid. Tap to mark as not paid`}>
            <Icon name="check" size={11} /> Paid
          </button>
        ) : it.status === 'settled' ? (
          <span class="badge in">Settled</span>
        ) : (
          <button class="btn sm outline split-mark" onClick={() => markSplitPaid(it)} aria-label={`Mark ${it.what} as paid${it.owesMe ? ` by ${who}` : ''}`}>
            {it.owesMe ? 'They paid' : 'I paid'}
          </button>
        )}
      </div>
    </div>
  );
}

/** Plan → Splitwise tab. */
export function SplitwiseTab() {
  const d = db.value;
  const s = splitSummary(d);
  const h = headline(s.net);
  const started = !!splitAccount(d);
  const items = splitItems(d);
  const open = items.filter((i) => i.status === 'open').length;
  const payments = s.entries.filter((t) => !isSplitCharge(t));
  const [showAll, setShowAll] = useState(false);
  return (
    <div class="stack">
      <section class="card split-card">
        <div class="row" style={{ gap: 12, alignItems: 'center' }}>
          <Avatar icon="users" color={SPLIT_COLOR} />
          <div class="grow">
            <div class="label">Splitwise</div>
            <div class={'split-net amt ' + h.cls}>{started ? h.text : 'Share bills with friends'}</div>
          </div>
        </div>
        {started && s.owedToMe > 0 && s.iOwe > 0 && (
          <div class="tiles" style={{ gridTemplateColumns: 'repeat(2,1fr)', marginTop: 12 }}>
            <div>
              <div class="label">Friends owe you</div>
              <div class="v amt in">{money(s.owedToMe)}</div>
            </div>
            <div>
              <div class="label">You owe</div>
              <div class="v amt out">{money(s.iOwe)}</div>
            </div>
          </div>
        )}
        <p class="muted split-sub" style={{ margin: '12px 0 14px' }}>
          Paid for something together? Only your share counts as your spending. What friends owe you, or you owe them, is kept here until you settle up. It isn't counted in safe to spend.
        </p>
        <SplitActions />
      </section>
      {s.friends.length > 0 && (
        <section class="card flush split-list">
          <div class="card-h">
            <h2>Friends</h2>
            <span class="muted" style={{ fontSize: 12.5, fontWeight: 650 }}>
              Tap to settle up
            </span>
          </div>
          {s.friends.map((f) => (
            <FriendRow f={f} key={f.key || 'earlier'} />
          ))}
        </section>
      )}
      {items.length > 0 && (
        <section class="card flush split-list">
          <div class="card-h">
            <h2>Splits</h2>
            {open > 0 && (
              <span class="badge pending">
                {open} not paid yet
              </span>
            )}
          </div>
          {items.slice(0, showAll ? undefined : 15).map((it) => (
            <SplitItemRow it={it} key={it.entry.id} />
          ))}
          {items.length > 15 && (
            <button class="link" style={{ margin: '6px 18px 14px' }} onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show less' : `Show all ${items.length}`}
            </button>
          )}
        </section>
      )}
      {payments.length > 0 && (
        <section class="card flush split-list">
          <div class="card-h">
            <h2>Payments</h2>
          </div>
          {payments.slice(0, 20).map((t) => (
            <TxnRow t={t} showDate key={t.id} />
          ))}
        </section>
      )}
    </div>
  );
}
