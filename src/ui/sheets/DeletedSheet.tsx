import { db, today } from '../../store/store';
import { addDays, relativeDay } from '../../lib/dates';
import { money } from '../../lib/money';
import { removedTxns } from '../../lib/ledger';
import { Avatar, Empty, Sheet } from '../components';
import { closeSheet, txnVisual } from '../state';
import { restoreTxn } from '../actions';

/** Deleted or skipped entries from the last 90 days, with Restore. Nothing is ever erased from the database. */
export function DeletedSheet() {
  const since = addDays(today.value, -90) + 'T00:00:00Z';
  const rows = removedTxns(db.value.transactions, since);
  return (
    <Sheet title="Recently deleted" onClose={closeSheet}>
      <p class="note" style={{ marginTop: 0 }}>
        Entries you deleted or skipped in the last 90 days. They don’t count towards your balance or plan. Tap Restore if one was removed by mistake.
      </p>
      {rows.length === 0 ? (
        <Empty icon="trash" text="Nothing deleted recently." />
      ) : (
        <div class="list">
          {rows.map((t) => {
            const v = txnVisual(t);
            const sign = t.kind === 'income' ? '+' : t.kind === 'expense' ? '−' : '';
            return (
              <div key={t.id} class="lrow" style={{ cursor: 'default' }}>
                <Avatar icon={v.icon} color={v.color} />
                <div class="grow">
                  <div class="t1">{t.payee || v.name}</div>
                  <div class="t2">
                    {relativeDay(t.date, today.value)} · {t.deleted ? 'Deleted' : 'Skipped'} · {sign}
                    {money(t.amount_cents)}
                  </div>
                </div>
                <button class="btn sm outline" onClick={() => restoreTxn(t)}>
                  Restore
                </button>
              </div>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}
