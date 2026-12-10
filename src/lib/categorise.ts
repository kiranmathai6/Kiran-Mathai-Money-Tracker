/** Automatic categorisation: your own learned rules first, then common Australian merchants. */
import type { Category, Rule, Txn } from './types';

const BUILT_IN: [RegExp, string[]][] = [
  [/woolworths|coles|aldi|iga\b|foodland|drakes|costco|harris farm|fruit|butcher|bakery/, ['groceries']],
  [/uber ?eats|menulog|doordash|mcdonald|kfc|hungry jack|domino|pizza|subway|grill'd|guzman|cafe|coffee|restaurant|sushi|nando|oporto|red rooster|bar\b|pub\b|hotel/, ['dining out', 'eating out', 'food']],
  [/shell|ampol|caltex|bp\b|7-eleven|7 eleven|united petrol|puma|on the run|otr\b|liberty|fuel|petrol/, ['car fuel', 'fuel', 'transport']],
  [/uber(?! ?eats)|didi|ola\b|metrocard|adelaide metro|taxi|parking|wilson parking|translink|opal|myki|toll|linkt/, ['transport']],
  [/agl|origin|energy|sa water|water|telstra|optus|vodafone|tpg|aussie broadband|belong|amaysim|boost|internet|council|electric|gas\b/, ['bills', 'utilities']],
  [/netflix|spotify|disney|stan\b|binge|kayo|youtube|apple\.com|icloud|google storage|amazon prime|prime video|paramount|audible|chatgpt|openai|claude|adobe|microsoft/, ['subscriptions', 'entertainment', 'bills']],
  [/kmart|target|big w|myer|david jones|jb hi|harvey norman|officeworks|bunnings|ikea|amazon|ebay|uniqlo|cotton on|rebel/, ['shopping']],
  [/chemist|pharmacy|priceline|terry white|doctor|medical|dental|dentist|physio|hospital|medicare|bupa|hcf|medibank|nib\b|ahm/, ['health', 'medical']],
  [/qantas|virgin|jetstar|airbnb|booking\.com|expedia|hotel|rex\b|flight/, ['travel']],
  [/insurance|aami|nrma|racv|raa\b|allianz|budget direct|youi|suncorp|qbe/, ['insurance', 'bills']],
  [/rent|real estate|ray white|harcourts|lj hooker|property/, ['rent']],
  [/gym|fitness|anytime|f45|cinema|hoyts|event cinemas|ticketek|ticketmaster|golf|bowling/, ['activity', 'entertainment']],
  [/salary|payroll|wage|pay\b|employer/, ['salary']],
  [/vanguard|commsec|stake|raiz|spaceship|pearler|selfwealth|superhero|crypto|coinspot/, ['investment']],
];

export function normalisePayee(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(card|visa|eftpos|purchase|debit|credit|value date|pos|tap|aus|au|sa|nsw|vic|qld|adelaide)\b/g, ' ')
    .replace(/[0-9]{3,}/g, ' ')
    .replace(/[^a-z0-9&' .-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function suggestCategory(text: string, kind: 'expense' | 'income', rules: Rule[], categories: Category[], history: Txn[] = []): string | null {
  const t = normalisePayee(text);
  if (!t) return null;
  const cats = categories.filter((c) => !c.deleted && !c.archived && c.kind === kind);
  const valid = new Set(cats.map((c) => c.id));
  // 1. explicit rules (longest pattern wins)
  const r = rules
    .filter((x) => !x.deleted && valid.has(x.category_id) && x.pattern && t.includes(x.pattern))
    .sort((a, b) => b.pattern.length - a.pattern.length)[0];
  if (r) return r.category_id;
  // 2. what you chose last time for the same payee
  const prev = [...history].reverse().find((h) => !h.deleted && h.kind === kind && h.category_id && valid.has(h.category_id) && normalisePayee(h.payee) === t);
  if (prev) return prev.category_id;
  // 3. built-in merchant dictionary
  for (const [re, names] of BUILT_IN) {
    if (re.test(t)) {
      for (const n of names) {
        const c = cats.find((x) => x.name.toLowerCase() === n);
        if (c) return c.id;
      }
    }
  }
  return null;
}

/** A short, stable rule pattern from a payee, e.g. "WOOLWORTHS 1234 ADELAIDE" → "woolworths". */
export function rulePatternFor(payee: string): string {
  const n = normalisePayee(payee);
  return n.split(' ').slice(0, 2).join(' ').trim();
}
