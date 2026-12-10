/**
 * Data model. Field names are snake_case and match the Supabase columns exactly,
 * so rows can be synced without any mapping. Money = integer cents, dates = 'YYYY-MM-DD' (Adelaide).
 */
import type { ISODate } from './dates';
import type { Cents } from './money';

export interface BaseRow {
  id: string;
  updated_at: string; // ISO timestamp of the last local change
  deleted: boolean; // soft delete: rows are never hard-deleted so sync and schedules stay consistent
}

export type AccountType = 'everyday' | 'savings' | 'credit' | 'cash' | 'offset';

export interface Account extends BaseRow {
  name: string;
  type: AccountType;
  opening_cents: Cents;
  include_in_spendable: boolean; // counted in "safe to spend"
  archived: boolean;
  sort: number;
  color: string;
  joint: boolean; // shared with a partner (e.g. joint savings): balance shown separately, not "spendable"
}

export type CategoryKind = 'expense' | 'income';

export interface Category extends BaseRow {
  name: string;
  kind: CategoryKind;
  color: string;
  icon: string;
  sort: number;
  archived: boolean;
}

export type TxnKind = 'expense' | 'income' | 'transfer';
/**
 * confirmed – it happened, figures are final
 * pending   – created automatically by a schedule and awaiting your confirmation
 * skipped   – a scheduled occurrence you skipped (kept so it is never re-created)
 */
export type TxnStatus = 'confirmed' | 'pending' | 'skipped';
export type TxnSource = 'manual' | 'schedule' | 'import' | 'legacy' | 'adjustment';

export interface Txn extends BaseRow {
  date: ISODate;
  kind: TxnKind;
  amount_cents: Cents; // always positive; kind decides direction
  account_id: string;
  to_account_id: string | null; // transfers only
  category_id: string | null;
  payee: string;
  note: string;
  status: TxnStatus;
  source: TxnSource;
  schedule_id: string | null;
  import_ref: string | null; // fingerprint used to avoid importing a bank line twice
  loan_id: string | null; // an extra (one-off) loan repayment
}

export type Freq = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type ScheduleTag = 'salary' | 'rent' | 'bill' | 'subscription' | 'insurance' | 'loan' | 'savings' | 'other';

export interface Schedule extends BaseRow {
  name: string;
  kind: TxnKind;
  tag: ScheduleTag;
  amount_cents: Cents;
  amount_varies: boolean; // e.g. salary that changes: created as "pending" with an estimate
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  freq: Freq;
  interval: number; // every N days / weeks / months / years
  anchor_date: ISODate; // first occurrence; defines the rhythm (e.g. which Tuesday a fortnight starts on)
  month_day: number | null; // monthly: 1–31, or -1 for "last day"; null = same day as anchor
  end_date: ISODate | null;
  max_count: number | null; // stop after N payments (e.g. a loan)
  generate_from: ISODate; // never create occurrences before this (prevents back-filling history)
  auto_confirm: boolean; // fixed amounts can be confirmed automatically
  paused: boolean;
  pause_until: ISODate | null; // paused until (inclusive); null + paused = indefinitely
  pause_from: ISODate | null;
  set_aside: boolean; // reserve a share of this bill from each pay (sinking fund)
  is_payday: boolean; // the main pay schedule; drives countdown + safe to spend
  notes: string;
}

export type BudgetPeriod = 'week' | 'fortnight' | 'month';

export interface Budget extends BaseRow {
  category_id: string;
  period: BudgetPeriod;
  amount_cents: Cents;
}

export type GoalKind = 'personal' | 'joint' | 'emergency';

export interface Goal extends BaseRow {
  name: string;
  kind: GoalKind;
  target_cents: Cents;
  saved_cents: Cents;
  target_date: ISODate | null;
  account_id: string | null;
  color: string;
  icon: string;
  archived: boolean;
}

/**
 * interest – a normal loan: balance + rate, payoff projected with interest
 * fixed    – a set total to repay (e.g. a family loan): no interest maths, just progress
 */
export type LoanMode = 'interest' | 'fixed';

export interface Loan extends BaseRow {
  name: string;
  mode: LoanMode;
  total_cents: Cents; // fixed: the total to repay (editable)
  prior_paid_cents: Cents; // fixed: repaid before you started tracking (not taken from any balance)
  prior_paid_date: ISODate | null;
  balance_cents: Cents; // balance owing on balance_date
  balance_date: ISODate;
  annual_rate: number; // percent, e.g. 6.49
  repayment_cents: Cents;
  repayment_freq: 'weekly' | 'fortnightly' | 'monthly';
  schedule_id: string | null; // repayments schedule, if any
  archived: boolean;
}

export interface Rule extends BaseRow {
  pattern: string; // lower-case text to look for in payee / description
  category_id: string;
}

export interface Settings extends BaseRow {
  buffer_cents: Cents; // always keep at least this much aside
  week_start: number; // 0–6; weeks start on payday by default
  fortnight_anchor: ISODate | null; // a date that starts a fortnight (defaults to rent cycle)
  theme: 'system' | 'light' | 'dark';
  low_balance_alert_cents: Cents;
  onboarded: boolean;
  hide_amounts: boolean;
  savings_target_cents: Cents; // personal savings to put aside each pay week (0 = let the app suggest)
  emergency_months: number; // emergency fund size, in months of essential costs
  remind_pay: boolean; // phone reminder on payday to enter the amount
  remind_bills: boolean; // phone reminder the day before a payment
}

export interface DB {
  accounts: Account[];
  categories: Category[];
  transactions: Txn[];
  schedules: Schedule[];
  budgets: Budget[];
  goals: Goal[];
  loans: Loan[];
  rules: Rule[];
  settings: Settings[];
}

export type TableName = keyof DB;
export const TABLES: TableName[] = ['accounts', 'categories', 'schedules', 'transactions', 'budgets', 'goals', 'loans', 'rules', 'settings'];

export function emptyDB(): DB {
  return { accounts: [], categories: [], transactions: [], schedules: [], budgets: [], goals: [], loans: [], rules: [], settings: [] };
}

/** Values for columns added after v2.0, so older saved rows keep working. */
export const COLUMN_DEFAULTS: Partial<Record<TableName, Record<string, unknown>>> = {
  accounts: { joint: false },
  transactions: { loan_id: null },
  goals: { kind: 'personal' },
  loans: { mode: 'interest', total_cents: 0, prior_paid_cents: 0, prior_paid_date: null },
  settings: { savings_target_cents: 0, emergency_months: 3, remind_pay: true, remind_bills: true },
};

export function withDefaults<T extends BaseRow>(table: TableName, row: T): T {
  const d = COLUMN_DEFAULTS[table];
  if (!d) return row;
  let out: T | null = null;
  for (const k in d) {
    if ((row as any)[k] === undefined) {
      out ??= { ...row };
      (out as any)[k] = d[k];
    }
  }
  return out ?? row;
}
