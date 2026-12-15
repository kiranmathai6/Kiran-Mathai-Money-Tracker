import { useMemo, useState } from 'preact/hooks';
import { db, today, upsert } from '../../store/store';
import { addDays, displayDate, isValidISODate } from '../../lib/dates';
import { centsToInput, money, toCents } from '../../lib/money';
import { suggestCategory } from '../../lib/categorise';
import { activeAccounts } from '../../lib/ledger';
import { Icon } from '../icons';
import { Avatar, Field, MoneyInput, Seg, Sheet, toast } from '../components';
import { closeSheet, openSheet, schedMap } from '../state';
import { deleteTxn, newTxn, payeeSuggestions, saveTxn } from '../actions';
import type { Txn } from '../../lib/types';
import { isSplitTxn, splitAccount } from '../../lib/splitwise';

export function TxnSheet({ txn, defaults }: { txn?: Txn; defaults?: Partial<Txn> }) {
  const exists = !!txn && db.value.transactions.some((x) => x.id === txn.id);
  const [t, setT] = useState<Txn>(() => ({ ...(txn ?? newTxn()), ...(defaults ?? {}) }));
  const [amount, setAmount] = useState(t.amount_cents ? centsToInput(t.amount_cents) : '');
  const [catTouched, setCatTouched] = useState(!!t.category_id);
  const d = db.value;
  const swAcc = isSplitTxn(t) ? splitAccount(d) : undefined;
  const accounts = swAcc ? [...activeAccounts(d), swAcc] : activeAccounts(d);
  const cats = d.categories.filter((c) => !c.deleted && !c.archived && c.kind === (t.kind === 'income' ? 'income' : 'expense')).sort((a, b) => a.sort - b.sort);
  const schedule = t.schedule_id ? schedMap.value.get(t.schedule_id) : undefined;
  const isExpected = !!t.schedule_id && !exists;
  const set = (p: Partial<Txn>) => setT((x) => ({ ...x, ...p }));
  const [armed, setArmed] = useState(false);
  const askDelete = () => {
    if (!armed) {
      setArmed(true);
      setTimeout(() => setArmed(false), 4000);
      return;
    }
    deleteTxn(txn!);
    closeSheet();
  };
  const suggestions = useMemo(() => (t.payee.length >= 1 && !exists ? payeeSuggestions(t.payee, t.kind).filter((s) => s.payee.toLowerCase() !== t.payee.toLowerCase()).slice(0, 4) : []), [t.payee, t.kind]);
  const quick = useMemo(() => (!exists && !t.payee ? payeeSuggestions('', t.kind).slice(0, 5) : []), [t.kind, t.payee]);

  const onPayee = (v: string) => {
    const p: Partial<Txn> = { payee: v };
    if (!catTouched && t.kind !== 'transfer') {
      const c = suggestCategory(v, t.kind === 'income' ? 'income' : 'expense', d.rules, d.categories, d.transactions);
      if (c) p.category_id = c;
    }
    set(p);
  };

  const cents = toCents(amount);
  const valid = cents > 0 && isValidISODate(t.date) && !!t.account_id && (t.kind !== 'transfer' || (!!t.to_account_id && t.to_account_id !== t.account_id));

  const save = (status?: Txn['status']) => {
    if (!valid) {
      toast(cents > 0 ? 'Choose an account' : 'Enter an amount');
      return;
    }
    const final: Txn = { ...t, amount_cents: cents, status: status ?? (t.status === 'skipped' ? 'confirmed' : t.status), deleted: false };
    if (final.kind !== 'transfer') final.to_account_id = null;
    else final.category_id = null;
    saveTxn(final, exists ? txn : undefined);
    closeSheet();
  };

  const title = isExpected ? 'Expected payment' : exists ? (t.status === 'pending' ? 'Confirm entry' : 'Edit') : 'Add';
  const dateChips = [today.value, addDays(today.value, -1), addDays(today.value, -2)];

  return (
    <Sheet
      title={title}
      onClose={closeSheet}

      footer={
        isExpected ? (
          <>
            <button
              class="btn soft"
              onClick={() => {
                upsert('transactions', { ...t, status: 'skipped' });
                toast(`Skipped this ${schedule?.name ?? 'payment'}`);
                closeSheet();
              }}
            >
              <Icon name="skip" size={18} /> Skip this one
            </button>
            <button class="btn primary" onClick={() => save('confirmed')} disabled={!valid}>
              <Icon name="check" size={18} /> Mark as paid
            </button>
          </>
        ) : t.status === 'pending' ? (
          <>
            <button class="btn soft" onClick={() => save('pending')}>
              Save for later
            </button>
            <button class="btn success" onClick={() => save('confirmed')} disabled={!valid}>
              <Icon name="check" size={18} /> Confirm
            </button>
          </>
        ) : (
          <button class="btn primary" onClick={() => save()} disabled={!valid}>
            {exists ? 'Save changes' : t.kind === 'income' ? 'Add income' : t.kind === 'transfer' ? 'Add transfer' : 'Add expense'}
          </button>
        )
      }
    >
      {(t.status === 'pending' || isExpected) && schedule && (
        <div class="banner" style={{ marginBottom: 10 }}>
          <Icon name="repeat" size={18} class="pend" />
          <div class="grow" style={{ fontSize: 13 }}>
            {isExpected ? `Scheduled for ${displayDate(t.date, today.value)}. ` : 'Added automatically. '}
            {schedule.amount_varies ? 'Enter the actual amount if it was different.' : 'Check it, then confirm.'}
          </div>
          <button
            class="btn sm outline"
            onClick={() => {
              openSheet({ type: 'schedule', schedule });
            }}
          >
            Schedule
          </button>
        </div>
      )}
      {!exists && !schedule && (
        <Seg
          value={t.kind}
          onChange={(k) => {
            setCatTouched(false);
            set({ kind: k, category_id: null, to_account_id: k === 'transfer' ? (accounts.find((a) => a.id !== t.account_id)?.id ?? null) : null });
          }}
          options={[
            { value: 'expense', label: 'Expense' },
            { value: 'income', label: 'Income' },
            { value: 'transfer', label: 'Transfer' },
          ]}
        />
      )}
      <MoneyInput big value={amount} onInput={setAmount} autoFocus={!exists && !isExpected} />
      {!exists && !schedule && t.kind === 'expense' && (
        <button
          type="button"
          class="btn soft block split-link"
          onClick={() => openSheet({ type: 'split', preset: { total: cents > 0 ? cents : undefined, what: t.payee, categoryId: t.category_id, date: t.date, accountId: t.account_id } })}
        >
          <Icon name="users" size={17} /> Shared with friends? Split this bill
        </button>
      )}
      {swAcc && (
        <div class="banner" style={{ marginBottom: 10 }}>
          <Icon name="users" size={18} />
          <div class="grow" style={{ fontSize: 13 }}>
            A Splitwise entry. Changing or deleting it updates who owes whom.
          </div>
        </div>
      )}
      {quick.length > 0 && (
        <div class="chips" style={{ marginBottom: 12 }}>
          {quick.map((q) => (
            <button
              key={q.payee}
              class="chip"
              onClick={() => {
                set({ payee: q.payee, category_id: q.category_id });
                setCatTouched(true);
                if (!amount) setAmount(centsToInput(q.amount));
              }}
            >
              {q.payee} · {money(q.amount)}
            </button>
          ))}
        </div>
      )}
      <div class="fields">
        {t.kind !== 'transfer' && (
          <Field label={t.kind === 'income' ? 'From' : 'Where / what'}>
            <input class="input" value={t.payee} placeholder={t.kind === 'income' ? 'e.g. Employer' : 'e.g. Woolworths'} onInput={(e) => onPayee(e.currentTarget.value)} autoComplete="off" />
            {suggestions.length > 0 && (
              <div class="chips">
                {suggestions.map((s) => (
                  <button
                    key={s.payee}
                    class="chip"
                    onClick={() => {
                      set({ payee: s.payee, category_id: s.category_id });
                      setCatTouched(true);
                    }}
                  >
                    {s.payee}
                  </button>
                ))}
              </div>
            )}
          </Field>
        )}
        {t.kind !== 'transfer' && (
          <div class="field">
            <label>Category</label>
            <div class="cat-grid">
              {cats.map((c) => (
                <button
                  key={c.id}
                  class={'cat-btn' + (t.category_id === c.id ? ' on' : '')}
                  onClick={() => {
                    set({ category_id: c.id });
                    setCatTouched(true);
                  }}
                >
                  <Avatar icon={c.icon} color={c.color} size="sm" />
                  <span>{c.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <Field label="Date">
          <div class="chips">
            {dateChips.map((dc, i) => (
              <button key={dc} class={'chip' + (t.date === dc ? ' on' : '')} onClick={() => set({ date: dc })}>
                {['Today', 'Yesterday', displayDate(dc, today.value)][i]}
              </button>
            ))}
            <input class="input" type="date" value={t.date} onInput={(e) => isValidISODate(e.currentTarget.value) && set({ date: e.currentTarget.value })} style={{ minHeight: 38, padding: '6px 10px', width: 'auto', fontSize: 14 }} aria-label="Pick a date" />
          </div>
        </Field>
        {(accounts.length > 1 || t.kind === 'transfer') && (
          <div class={t.kind === 'transfer' ? 'fields-2' : ''}>
            <Field label={t.kind === 'transfer' ? 'From account' : t.kind === 'income' ? 'Paid into' : 'Paid from'}>
              <select class="input" value={t.account_id} onChange={(e) => set({ account_id: e.currentTarget.value })}>
                {accounts.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
            {t.kind === 'transfer' && (
              <Field label="To account">
                <select class="input" value={t.to_account_id ?? ''} onChange={(e) => set({ to_account_id: e.currentTarget.value })}>
                  <option value="">Choose…</option>
                  {accounts
                    .filter((a) => a.id !== t.account_id)
                    .map((a) => (
                      <option value={a.id} key={a.id}>
                        {a.name}
                      </option>
                    ))}
                </select>
              </Field>
            )}
          </div>
        )}
        <Field label="Note (optional)">
          <input class="input" value={t.note} placeholder="Add a note" onInput={(e) => set({ note: e.currentTarget.value })} />
        </Field>
        {exists && t.status === 'skipped' && <div class="muted" style={{ fontSize: 13 }}>This scheduled payment was skipped. Saving will restore it.</div>}
      </div>
      {exists && t.status !== 'skipped' && (
        <button class={'btn block ' + (armed ? 'danger' : 'outline')} style={{ marginTop: 16 }} onClick={askDelete}>
          <Icon name="trash" size={18} /> {armed ? 'Tap again to delete' : 'Delete this entry'}
        </button>
      )}
      {exists && armed && <p class="note" style={{ textAlign: 'center' }}>You can undo, or restore it later from Activity → Recently deleted.</p>}
    </Sheet>
  );
}
