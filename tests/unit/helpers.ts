import { emptyDB, type Account, type DB, type Schedule, type Txn } from '../../src/lib/types';
import { defaultSettings } from '../../src/lib/defaults';

export const NOW = '2026-01-01T00:00:00.000Z';

export function sched(p: Partial<Schedule> & Pick<Schedule, 'id' | 'anchor_date'>): Schedule {
  return {
    name: p.id,
    kind: 'expense',
    tag: 'other',
    amount_cents: 1000,
    amount_varies: false,
    account_id: 'a1',
    to_account_id: null,
    category_id: 'c1',
    freq: 'weekly',
    interval: 1,
    month_day: null,
    end_date: null,
    max_count: null,
    generate_from: p.anchor_date,
    auto_confirm: true,
    paused: false,
    pause_from: null,
    pause_until: null,
    set_aside: true,
    is_payday: false,
    notes: '',
    updated_at: NOW,
    deleted: false,
    ...p,
  };
}

export function acc(p: Partial<Account> & Pick<Account, 'id'>): Account {
  return { name: p.id, type: 'everyday', opening_cents: 0, include_in_spendable: true, archived: false, sort: 0, color: '#000', joint: false, updated_at: NOW, deleted: false, ...p };
}

export function txn(p: Partial<Txn> & Pick<Txn, 'id' | 'date' | 'amount_cents'>): Txn {
  return { kind: 'expense', account_id: 'a1', to_account_id: null, category_id: 'c1', payee: '', note: '', status: 'confirmed', source: 'manual', schedule_id: null, import_ref: null, loan_id: null, updated_at: NOW, deleted: false, ...p };
}

export function makeDB(p: Partial<DB> = {}): DB {
  const d = emptyDB();
  d.settings = [{ ...defaultSettings(NOW), buffer_cents: 0 }];
  return { ...d, ...p };
}
