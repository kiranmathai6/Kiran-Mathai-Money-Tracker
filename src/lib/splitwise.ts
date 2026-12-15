/**
 * Splitwise: money shared with friends, tracked both ways.
 *
 * It is one special account (fixed id) whose balance is what friends owe you minus what you owe them:
 *   positive = friends owe you, negative = you owe friends. It is never counted as spendable money.
 *
 *   I paid a shared bill   → my share is an expense from my account; the rest is a transfer my account → Splitwise
 *                            (the money has left my bank, but it is owed back, so it isn't my spending).
 *   A friend paid for me   → my share is an expense from the Splitwise account (my spending, and now I owe it).
 *   A friend pays me back  → transfer Splitwise → my account.
 *   I pay a friend back    → transfer my account → Splitwise.
 *
 * On every entry that touches the Splitwise account, `payee` is the friend's name and `note` says what it was for.
 * Balances per friend are worked out from those entries; the account's opening balance is "Earlier balance".
 */
import type { ISODate } from './dates';
import { effectOn, live, SPLIT_ACCOUNT_ID } from './ledger';
import type { Account, DB, Txn } from './types';

export { SPLIT_ACCOUNT_ID };
export const SPLIT_COLOR = '#10B981';

export function splitAccount(db: DB): Account | undefined {
  return db.accounts.find((a) => a.id === SPLIT_ACCOUNT_ID && !a.deleted);
}

export function isSplitTxn(t: Pick<Txn, 'account_id' | 'to_account_id'>): boolean {
  return t.account_id === SPLIT_ACCOUNT_ID || t.to_account_id === SPLIT_ACCOUNT_ID;
}

export function friendKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Split a typed list of friends ("Sam, Priya & Alex") into names. */
export function parseFriends(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/,|&|\band\b|\+/i)) {
    const n = raw.trim().replace(/\s+/g, ' ');
    if (!n || seen.has(friendKey(n))) continue;
    seen.add(friendKey(n));
    out.push(n);
  }
  return out;
}

export interface FriendBalance {
  key: string; // '' = earlier balance / entries without a name
  name: string;
  cents: number; // + they owe you, − you owe them
  last: ISODate | null;
  count: number;
}

export interface SplitSummary {
  net: number; // + friends owe you overall, − you owe overall
  owedToMe: number; // sum of positive friend balances
  iOwe: number; // sum of negative friend balances (as a positive number)
  friends: FriendBalance[]; // unsettled first (biggest first), then settled
  entries: Txn[]; // newest first
}

export const EARLIER_LABEL = 'Earlier balance';

export function splitSummary(db: DB, asOf?: ISODate): SplitSummary {
  const acc = splitAccount(db);
  const empty: SplitSummary = { net: 0, owedToMe: 0, iOwe: 0, friends: [], entries: [] };
  if (!acc) return empty;
  const entries = live(db.transactions)
    .filter((t) => isSplitTxn(t) && (!asOf || t.date <= asOf))
    .sort((a, b) => (a.date === b.date ? (a.updated_at < b.updated_at ? 1 : -1) : a.date < b.date ? 1 : -1));
  const map = new Map<string, FriendBalance>();
  const bucket = (name: string, date: ISODate | null) => {
    const key = friendKey(name);
    let f = map.get(key);
    if (!f) map.set(key, (f = { key, name: key ? name.trim().replace(/\s+/g, ' ') : EARLIER_LABEL, cents: 0, last: null, count: 0 }));
    if (date && (!f.last || date > f.last)) f.last = date;
    return f;
  };
  if (acc.opening_cents) bucket('', null).cents += acc.opening_cents;
  // oldest first so the most recent (capitalised) spelling of a name wins
  for (const t of [...entries].reverse()) {
    const f = bucket(t.payee, t.date);
    const spelt = t.payee.trim().replace(/\s+/g, ' ');
    if (f.key && (spelt !== spelt.toLowerCase() || f.name === f.name.toLowerCase())) f.name = spelt; // keep a capitalised spelling
    f.cents += effectOn(t, SPLIT_ACCOUNT_ID);
    f.count++;
  }
  const friends = [...map.values()].sort((a, b) => {
    const ua = a.cents !== 0 ? 1 : 0;
    const ub = b.cents !== 0 ? 1 : 0;
    if (ua !== ub) return ub - ua;
    if (Math.abs(a.cents) !== Math.abs(b.cents)) return Math.abs(b.cents) - Math.abs(a.cents);
    return (b.last ?? '') < (a.last ?? '') ? -1 : 1;
  });
  const owedToMe = friends.reduce((s, f) => s + Math.max(0, f.cents), 0);
  const iOwe = friends.reduce((s, f) => s + Math.max(0, -f.cents), 0);
  return { net: owedToMe - iOwe, owedToMe, iOwe, friends, entries };
}

/** Friends you've shared with before, most recent first (for quick picking). */
export function knownFriends(db: DB): string[] {
  return splitSummary(db)
    .friends.filter((f) => f.key)
    .sort((a, b) => ((b.last ?? '') < (a.last ?? '') ? -1 : 1))
    .map((f) => f.name);
}

/** Share `total` equally between `people`; you take the rounded share, any leftover cent goes to the others. */
export function equalShare(total: number, people: number): number {
  if (people <= 1) return total;
  return Math.floor(total / people);
}

/** Divide `cents` between n friends: equal parts, any leftover cents go to the first ones. */
export function divide(cents: number, n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(cents / n);
  const rest = cents - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rest ? 1 : 0));
}

export interface SplitBillInput {
  whoPaid: 'me' | 'friend';
  total: number; // cents, the whole bill
  myShare: number; // cents, my part of it
  friends: string[]; // who owes me (I paid) — or the one friend who paid
  what: string;
  categoryId: string | null;
  date: ISODate;
  accountId: string; // my account that paid (I paid)
}

type TxnDraft = Pick<Txn, 'kind' | 'amount_cents' | 'account_id' | 'to_account_id' | 'category_id' | 'payee' | 'note' | 'date'>;

/** The entries a shared bill becomes. */
export function planSplitBill(i: SplitBillInput): TxnDraft[] {
  const what = i.what.trim();
  const myShare = Math.max(0, Math.min(i.myShare, i.total));
  const out: TxnDraft[] = [];
  if (i.whoPaid === 'me') {
    if (myShare > 0)
      out.push({ kind: 'expense', amount_cents: myShare, account_id: i.accountId, to_account_id: null, category_id: i.categoryId, payee: what || 'Shared bill', note: i.friends.length ? `My share · split with ${i.friends.join(', ')}` : 'My share of a split bill', date: i.date });
    const owed = i.total - myShare;
    const names = i.friends.length ? i.friends : [''];
    divide(owed, names.length).forEach((c, k) => {
      if (c > 0) out.push({ kind: 'transfer', amount_cents: c, account_id: i.accountId, to_account_id: SPLIT_ACCOUNT_ID, category_id: null, payee: names[k], note: what || 'Shared bill', date: i.date });
    });
  } else if (myShare > 0) {
    out.push({ kind: 'expense', amount_cents: myShare, account_id: SPLIT_ACCOUNT_ID, to_account_id: null, category_id: i.categoryId, payee: i.friends[0] ?? '', note: what || 'Shared bill', date: i.date });
  }
  return out;
}

export interface SettleInput {
  direction: 'they-paid-me' | 'i-paid-them';
  friend: string;
  amount: number;
  date: ISODate;
  accountId: string;
}

export function planSettle(i: SettleInput): TxnDraft {
  const theyPaid = i.direction === 'they-paid-me';
  return {
    kind: 'transfer',
    amount_cents: i.amount,
    account_id: theyPaid ? SPLIT_ACCOUNT_ID : i.accountId,
    to_account_id: theyPaid ? i.accountId : SPLIT_ACCOUNT_ID,
    category_id: null,
    payee: i.friend.trim(),
    note: theyPaid ? 'Paid me back' : 'I paid them back',
    date: i.date,
  };
}

/** How a Splitwise entry reads in lists. */
export function describeSplitTxn(t: Txn, categoryName: string): { title: string; sub: string } {
  const who = t.payee.trim();
  if (t.kind === 'expense' && t.source === 'adjustment') return { title: t.note || EARLIER_LABEL, sub: `You owed ${who || 'a friend'} from before` };
  if (t.kind === 'expense') return { title: t.note || categoryName, sub: `${who ? `${who} paid` : 'A friend paid'} · your share · ${categoryName}` };
  if (t.to_account_id === SPLIT_ACCOUNT_ID) {
    const settle = isRepayNote(t.note);
    return { title: settle ? `Paid ${who || 'a friend'} back` : `${who || 'Friends'} owe${who ? 's' : ''} you`, sub: settle ? 'Splitwise · settled up' : `Splitwise · ${t.note || 'shared bill'}` };
  }
  return { title: `${who || 'A friend'} paid you back`, sub: 'Splitwise · settled up' };
}

/* ---------------- paid or not, per split ---------------- */

const isRepayNote = (note: string) => note.startsWith('I paid them back') || note.startsWith('Paid me back');

/** A split itself (someone owes someone for a bill) — not a payment settling it. */
export function isSplitCharge(t: Txn): boolean {
  if (t.kind === 'expense') return t.account_id === SPLIT_ACCOUNT_ID;
  return t.kind === 'transfer' && t.to_account_id === SPLIT_ACCOUNT_ID && !isRepayNote(t.note);
}

/** The payment that marks one split as paid has a fixed id, so it can be undone and is never doubled. */
export const paidIdFor = (entryId: string) => `${entryId}_paid`;

export interface SplitItem {
  entry: Txn;
  what: string;
  friend: string;
  owesMe: boolean; // true: the friend owes me; false: I owe the friend
  cents: number;
  status: 'paid' | 'settled' | 'open'; // paid = marked paid here; settled = everything with that friend is settled
  payment: Txn | null;
}

export function splitItems(db: DB): SplitItem[] {
  const sum = splitSummary(db);
  const bal = new Map(sum.friends.map((f) => [f.key, f.cents]));
  const byId = new Map(db.transactions.map((t) => [t.id, t]));
  return sum.entries.filter(isSplitCharge).map((entry) => {
    const pay = byId.get(paidIdFor(entry.id));
    const payment = pay && !pay.deleted && pay.status !== 'skipped' ? pay : null;
    const key = friendKey(entry.payee);
    return {
      entry,
      what: entry.kind === 'expense' ? entry.note || 'Shared bill' : entry.note || 'Shared bill',
      friend: entry.payee.trim(),
      owesMe: entry.kind === 'transfer',
      cents: entry.amount_cents,
      status: payment ? 'paid' : key && bal.get(key) === 0 ? 'settled' : 'open',
      payment,
    };
  });
}

/** The payment that marks a split as paid: the friend paid me back, or I paid the friend back. */
export function planMarkPaid(item: SplitItem, accountId: string, date: ISODate): TxnDraft & { id: string } {
  const p = planSettle({ direction: item.owesMe ? 'they-paid-me' : 'i-paid-them', friend: item.friend, amount: item.cents, date, accountId: item.owesMe ? item.entry.account_id || accountId : accountId });
  return { ...p, id: paidIdFor(item.entry.id), note: `${p.note} · ${item.what}` };
}

/** A debt from before the app, owed to one friend (not counted as spending). */
export function planEarlierDebt(friend: string, cents: number, date: ISODate): TxnDraft & { source: 'adjustment' } {
  return { kind: 'expense', amount_cents: cents, account_id: SPLIT_ACCOUNT_ID, to_account_id: null, category_id: null, payee: friend.trim(), note: EARLIER_LABEL, date, source: 'adjustment' };
}
