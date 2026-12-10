/** Starter data for a brand-new setup. Contains no personal information. */
import type { Account, Category, CategoryKind, Settings } from './types';

export const PALETTE = ['#6366F1', '#0EA5E9', '#14B8A6', '#22C55E', '#84CC16', '#EAB308', '#F59E0B', '#F97316', '#EF4444', '#EC4899', '#A855F7', '#64748B'];

const EXPENSE: [string, string, string][] = [
  ['Rent', 'home', '#6366F1'],
  ['Groceries', 'cart', '#22C55E'],
  ['Dining Out', 'utensils', '#F97316'],
  ['Transport', 'bus', '#0EA5E9'],
  ['Car Fuel', 'fuel', '#64748B'],
  ['Bills', 'bolt', '#EAB308'],
  ['Subscriptions', 'repeat', '#A855F7'],
  ['Shopping', 'bag', '#EC4899'],
  ['Health', 'heart', '#EF4444'],
  ['Insurance', 'shield', '#14B8A6'],
  ['Activity', 'ticket', '#F59E0B'],
  ['Travel', 'plane', '#06B6D4'],
  ['Investment', 'trend-up', '#10B981'],
  ['Loan Repayment', 'bank', '#8B5CF6'],
  ['Other', 'dots', '#94A3B8'],
];
const INCOME: [string, string, string][] = [
  ['Salary', 'briefcase', '#10B981'],
  ['Interest', 'percent', '#14B8A6'],
  ['Refund', 'undo', '#0EA5E9'],
  ['Other Income', 'plus', '#84CC16'],
  ['Partner Contribution', 'heart', '#EC4899'],
];

/** Icon + colour for a category name (used when importing old categories). */
export function styleFor(name: string, kind: CategoryKind, i = 0): { icon: string; color: string } {
  const list = kind === 'expense' ? EXPENSE : INCOME;
  const hit = list.find(([n]) => n.toLowerCase() === name.toLowerCase());
  if (hit) return { icon: hit[1], color: hit[2] };
  const guess: [RegExp, string][] = [
    [/rent|home|house/i, 'home'],
    [/food|grocer/i, 'cart'],
    [/dining|eat|restaurant|coffee/i, 'utensils'],
    [/car|fuel|petrol/i, 'fuel'],
    [/travel|holiday/i, 'plane'],
    [/bill|power|phone|internet/i, 'bolt'],
    [/invest|shares/i, 'trend-up'],
    [/salary|pay|wage/i, 'briefcase'],
    [/gift/i, 'gift'],
    [/health|medical/i, 'heart'],
  ];
  const g = guess.find(([re]) => re.test(name));
  return { icon: g ? g[1] : kind === 'income' ? 'plus' : 'tag', color: PALETTE[i % PALETTE.length] };
}

/** Stable id for a built-in category, the same on every device, so two devices can never create two "Groceries". */
export const defaultCategoryId = (kind: CategoryKind, name: string) => `cat-${kind}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;

export function defaultCategories(now: string, _makeId?: () => string): Category[] {
  const mk = (kind: CategoryKind) => ([name, icon, color]: [string, string, string], sort: number): Category => ({
    id: defaultCategoryId(kind, name),
    name,
    kind,
    icon,
    color,
    sort,
    archived: false,
    updated_at: now,
    deleted: false,
  });
  return [...EXPENSE.map(mk('expense')), ...INCOME.map(mk('income'))];
}

export function defaultSettings(now: string): Settings {
  return {
    id: 'settings',
    buffer_cents: 10000,
    week_start: 2, // Tuesday (payday) — changed automatically when you set your payday
    fortnight_anchor: null,
    theme: 'system',
    low_balance_alert_cents: 20000,
    onboarded: false,
    hide_amounts: false,
    savings_target_cents: 0,
    emergency_months: 3,
    remind_pay: true,
    remind_bills: true,
    updated_at: now,
    deleted: false,
  };
}

export function newAccount(id: string, name: string, now: string, opening = 0, sort = 0): Account {
  return {
    id,
    name,
    type: 'everyday',
    opening_cents: opening,
    include_in_spendable: true,
    archived: false,
    sort,
    color: PALETTE[sort % PALETTE.length],
    joint: false,
    updated_at: now,
    deleted: false,
  };
}
