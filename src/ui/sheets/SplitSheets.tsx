/** Splitwise sheets: split a bill (I paid / a friend paid) and settle up. */
import { useMemo, useState } from 'preact/hooks';
import { db, today } from '../../store/store';
import { addDays, isValidISODate } from '../../lib/dates';
import { centsToInput, money, toCents } from '../../lib/money';
import { spendableAccounts } from '../../lib/ledger';
import { suggestCategory } from '../../lib/categorise';
import { EARLIER_LABEL, equalShare, friendKey, knownFriends, parseFriends, splitSummary } from '../../lib/splitwise';
import { Field, MoneyInput, Seg, Sheet, toast } from '../components';
import { closeSheet } from '../state';
import { saveSplitBill, settleUp } from '../actions';
import { Icon } from '../icons';

export interface SplitPreset {
  total?: number;
  what?: string;
  categoryId?: string | null;
  date?: string;
  accountId?: string;
}

function DatePick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const t = today.value;
  return (
    <div class="chips">
      {[t, addDays(t, -1)].map((dc, i) => (
        <button key={dc} type="button" class={'chip' + (value === dc ? ' on' : '')} aria-pressed={value === dc} onClick={() => onChange(dc)}>
          {['Today', 'Yesterday'][i]}
        </button>
      ))}
      <input class="input" type="date" value={value} onInput={(e) => isValidISODate(e.currentTarget.value) && onChange(e.currentTarget.value)} style={{ minHeight: 38, padding: '6px 10px', width: 'auto', fontSize: 14 }} aria-label="Pick a date" />
    </div>
  );
}

function PaidFrom({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const accs = spendableAccounts(db.value);
  if (accs.length < 2) return null;
  return (
    <Field label={label}>
      <select class="input" value={value} onChange={(e) => onChange(e.currentTarget.value)}>
        {accs.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function SplitBillSheet({ preset, whoPaid: startWho, friend }: { preset?: SplitPreset; whoPaid?: 'me' | 'friend'; friend?: string }) {
  const d = db.value;
  const [who, setWho] = useState<'me' | 'friend'>(startWho ?? 'me');
  const [amount, setAmount] = useState(preset?.total ? centsToInput(preset.total) : '');
  const [what, setWhat] = useState(preset?.what ?? '');
  const [friendsText, setFriendsText] = useState(friend ?? '');
  const [how, setHow] = useState<'equal' | 'custom'>('equal');
  const [people, setPeople] = useState<number | null>(null); // null = everyone named + me
  const [mine, setMine] = useState('');
  const [catId, setCatId] = useState<string | null>(preset?.categoryId ?? null);
  const [catTouched, setCatTouched] = useState(!!preset?.categoryId);
  const [date, setDate] = useState(preset?.date ?? today.value);
  const [account, setAccount] = useState(preset?.accountId ?? spendableAccounts(d)[0]?.id ?? '');
  const known = useMemo(() => knownFriends(d), []);
  const cats = d.categories.filter((c) => !c.deleted && !c.archived && c.kind === 'expense').sort((a, b) => a.sort - b.sort);

  const names = parseFriends(friendsText);
  const shownNames = who === 'friend' ? names.slice(0, 1) : names;
  const total = toCents(amount) || 0;
  const count = Math.max(2, people ?? shownNames.length + 1);
  const myShare = how === 'equal' ? equalShare(total, count) : Math.min(total, toCents(mine) || 0);
  const owedToMe = total - myShare;

  const toggleFriend = (n: string) => {
    if (who === 'friend') return setFriendsText(friendKey(names[0] ?? '') === friendKey(n) ? '' : n);
    const has = names.some((x) => friendKey(x) === friendKey(n));
    setFriendsText((has ? names.filter((x) => friendKey(x) !== friendKey(n)) : [...names, n]).join(', '));
  };
  const onWhat = (v: string) => {
    setWhat(v);
    if (!catTouched) setCatId(suggestCategory(v, 'expense', d.rules, d.categories, d.transactions) ?? null);
  };

  const valid = total > 0 && (who === 'me' ? owedToMe > 0 || myShare > 0 : myShare > 0 && shownNames.length === 1);
  const save = () => {
    if (!(total > 0)) return toast('Enter the total bill');
    if (who === 'friend' && !shownNames.length) return toast('Type who paid');
    if (who === 'friend' && !(myShare > 0)) return toast('Enter your share');
    saveSplitBill({ whoPaid: who, total, myShare, friends: shownNames, what, categoryId: myShare > 0 ? catId : null, date, accountId: account });
    closeSheet();
  };

  const summary =
    total <= 0
      ? null
      : who === 'me'
        ? owedToMe > 0
          ? `${shownNames.length ? shownNames.join(' & ') : 'Your friends'} will owe you ${money(owedToMe)}${shownNames.length > 1 ? ` (${money(Math.floor(owedToMe / shownNames.length))} each)` : ''}.`
          : 'Nobody owes you anything for this one.'
        : `You'll owe ${shownNames[0] || 'them'} ${money(myShare)}.`;

  return (
    <Sheet
      title="Split a bill"
      onClose={closeSheet}
      footer={
        <button class="btn primary block" onClick={save} disabled={!valid}>
          <Icon name="check" size={18} /> Save split
        </button>
      }
    >
      <Seg
        value={who}
        onChange={(v) => {
          setWho(v);
          if (v === 'friend' && names.length > 1) setFriendsText(names[0]);
        }}
        options={[
          { value: 'me', label: 'I paid' },
          { value: 'friend', label: 'A friend paid' },
        ]}
      />
      <div class="label" style={{ margin: '12px 0 2px' }}>
        Total bill
      </div>
      <MoneyInput big value={amount} onInput={setAmount} autoFocus={!preset?.total} id="split-total" />
      <div class="fields">
        <Field label="What for">
          <input class="input" value={what} placeholder="e.g. Dinner, groceries, Uber" onInput={(e) => onWhat(e.currentTarget.value)} autoComplete="off" />
        </Field>
        <Field label={who === 'me' ? 'Split with' : 'Who paid?'} hint={who === 'me' ? 'Type names separated by commas, or tap a friend.' : undefined}>
          <input class="input" value={friendsText} placeholder={who === 'me' ? 'e.g. Sam, Priya' : 'e.g. Sam'} onInput={(e) => setFriendsText(e.currentTarget.value)} autoComplete="off" aria-label={who === 'me' ? 'Friends to split with' : 'Friend who paid'} />
          {known.length > 0 && (
            <div class="chips">
              {known.slice(0, 8).map((n) => {
                const on = shownNames.some((x) => friendKey(x) === friendKey(n));
                return (
                  <button key={n} type="button" class={'chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => toggleFriend(n)}>
                    {n}
                  </button>
                );
              })}
            </div>
          )}
        </Field>
        <Field label="How to split">
          <Seg
            value={how}
            onChange={setHow}
            options={[
              { value: 'equal', label: 'Equally' },
              { value: 'custom', label: 'My share is…' },
            ]}
          />
        </Field>
        {how === 'equal' ? (
          <div class="row between split-people">
            <span class="ink2" style={{ fontWeight: 650 }}>
              Between <b>{count}</b> people{' '}
              <span class="muted" style={{ fontWeight: 550 }}>
                (including you)
              </span>
            </span>
            <div class="row" style={{ gap: 6 }}>
              <button type="button" class="icon-btn" aria-label="One person fewer" disabled={count <= 2} onClick={() => setPeople(Math.max(2, count - 1))}>
                <Icon name="minus" size={18} />
              </button>
              <button type="button" class="icon-btn" aria-label="One person more" onClick={() => setPeople(Math.min(50, count + 1))}>
                <Icon name="plus" size={18} />
              </button>
            </div>
          </div>
        ) : (
          <Field label="My share">
            <MoneyInput value={mine} onInput={setMine} id="split-mine" />
            {total > 0 && (
              <div class="chips">
                {who === 'me' && (
                  <button type="button" class="chip" onClick={() => setMine('0')}>
                    None — I paid for them
                  </button>
                )}
                {who === 'friend' && (
                  <button type="button" class="chip" onClick={() => setMine(centsToInput(total))}>
                    All of it — they paid for me
                  </button>
                )}
                <button type="button" class="chip" onClick={() => setMine(centsToInput(Math.floor(total / 2)))}>
                  Half
                </button>
              </div>
            )}
          </Field>
        )}
        {summary && (
          <div class={'split-summary ' + (who === 'me' ? 'in' : 'out')} role="status">
            <div style={{ fontWeight: 800 }}>{summary}</div>
            <div class="muted" style={{ fontSize: 13, fontWeight: 550 }}>
              {myShare > 0 ? `Your share ${money(myShare)} counts as your spending.` : 'None of it counts as your spending.'}
              {who === 'me' && owedToMe > 0 ? ' The rest is money you get back, not spending.' : ''}
            </div>
          </div>
        )}
        {myShare > 0 && (
          <Field label="Category for your share">
            <select
              class="input"
              value={catId ?? ''}
              onChange={(e) => {
                setCatId(e.currentTarget.value || null);
                setCatTouched(true);
              }}
            >
              <option value="">Choose…</option>
              {cats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Date">
          <DatePick value={date} onChange={setDate} />
        </Field>
        {who === 'me' && <PaidFrom value={account} onChange={setAccount} label="Paid from" />}
      </div>
    </Sheet>
  );
}

export function SettleSheet({ friend: startFriend }: { friend?: string }) {
  const d = db.value;
  const sum = splitSummary(d);
  const open = sum.friends.filter((f) => f.cents !== 0);
  const first = startFriend !== undefined ? startFriend : open.find((f) => f.key)?.name ?? (open[0]?.key === '' ? '' : '');
  const balOf = (name: string) => sum.friends.find((f) => f.key === friendKey(name))?.cents ?? 0;
  const [friend, setFriend] = useState(first);
  const startBal = balOf(first);
  const [dir, setDir] = useState<'they-paid-me' | 'i-paid-them'>(startBal < 0 ? 'i-paid-them' : 'they-paid-me');
  const [amount, setAmount] = useState(startBal ? centsToInput(Math.abs(startBal)) : '');
  const [date, setDate] = useState(today.value);
  const [account, setAccount] = useState(spendableAccounts(d)[0]?.id ?? '');
  const bal = balOf(friend);
  const cents = toCents(amount) || 0;
  const after = bal + (dir === 'they-paid-me' ? -cents : cents);
  const label = friend.trim() || EARLIER_LABEL;

  const pick = (name: string) => {
    setFriend(name);
    const b = balOf(name);
    if (b) {
      setDir(b < 0 ? 'i-paid-them' : 'they-paid-me');
      setAmount(centsToInput(Math.abs(b)));
    }
  };
  const save = () => {
    if (!(cents > 0)) return toast('Enter an amount');
    settleUp({ direction: dir, friend: friend.trim(), amount: cents, date, accountId: account });
    closeSheet();
  };
  const owesLine = (c: number, who: string) => (c > 0 ? `${who} owes you ${money(c)}` : c < 0 ? `You owe ${who} ${money(-c)}` : `All settled with ${who}`);

  return (
    <Sheet
      title="Settle up"
      onClose={closeSheet}
      footer={
        <button class="btn primary block" onClick={save} disabled={!(cents > 0)}>
          <Icon name="check" size={18} /> Record payment
        </button>
      }
    >
      <Seg
        value={dir}
        onChange={setDir}
        options={[
          { value: 'they-paid-me', label: 'They paid me' },
          { value: 'i-paid-them', label: 'I paid them' },
        ]}
      />
      <div class="fields" style={{ marginTop: 12 }}>
        <Field label="Friend" hint={friend.trim() ? undefined : `Leave empty for your ${EARLIER_LABEL.toLowerCase()}.`}>
          <input class="input" value={friend} placeholder="e.g. Sam" onInput={(e) => setFriend(e.currentTarget.value)} autoComplete="off" aria-label="Friend" />
          {open.length > 0 && (
            <div class="chips">
              {open.map((f) => {
                const on = friendKey(friend) === f.key;
                return (
                  <button key={f.key || 'earlier'} type="button" class={'chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => pick(f.key ? f.name : '')}>
                    {f.name} · {f.cents > 0 ? 'owes you' : 'you owe'} {money(Math.abs(f.cents))}
                  </button>
                );
              })}
            </div>
          )}
        </Field>
        <div class="label" style={{ margin: '4px 0 2px' }}>
          Amount
        </div>
        <MoneyInput big value={amount} onInput={setAmount} id="settle-amount" />
        <div class={'split-summary ' + (after === 0 ? 'in' : after > 0 ? 'in' : 'out')} role="status">
          <div style={{ fontWeight: 800 }}>{cents > 0 ? (after === 0 ? `All settled with ${label} 🎉` : `After this: ${owesLine(after, label)}`) : owesLine(bal, label)}</div>
          {cents > 0 && (
            <div class="muted" style={{ fontSize: 13, fontWeight: 550 }}>
              {dir === 'they-paid-me' ? `${money(cents)} comes into your account.` : `${money(cents)} goes out of your account.`} Paying back isn't spending.
            </div>
          )}
        </div>
        <Field label="Date">
          <DatePick value={date} onChange={setDate} />
        </Field>
        <PaidFrom value={account} onChange={setAccount} label={dir === 'they-paid-me' ? 'Paid into' : 'Paid from'} />
      </div>
    </Sheet>
  );
}
