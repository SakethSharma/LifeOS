import type { Transaction, TransactionType } from '../models/transaction.model';
import { needsNotes } from '../models/transaction.model';
import { transactionSortKey } from '../repositories/transaction-migration';

export type TransactionSort = 'date-desc' | 'date-asc' | 'amount-desc' | 'amount-asc';

/** Everything the Transactions list can filter on. Empty arrays mean "any". */
export interface TransactionQuery {
  search: string;
  types: TransactionType[];
  categories: string[];
  paymentMethods: string[];
  /** Inclusive "YYYY-MM-DD" bounds. */
  dateFrom?: string;
  dateTo?: string;
  /**
   * When off, trip tags are ignored (tagged and untagged transactions all show).
   * When on: every trip transaction, or only those of `tripIds` when one is chosen.
   */
  tripFilterEnabled: boolean;
  tripIds: string[];
  /** Only transactions whose notes are still NOTES_NEEDED (e.g. imported from SMS). */
  notesNeeded?: boolean;
  sort: TransactionSort;
}

/** Sentinel in paymentMethods for transactions with no payment method recorded. */
export const PAYMENT_NOT_SET = '__none__';

export function emptyTransactionQuery(): TransactionQuery {
  return {
    search: '',
    types: [],
    categories: [],
    paymentMethods: [],
    tripFilterEnabled: false,
    tripIds: [],
    sort: 'date-desc',
  };
}

/** Number of drawer filters in effect (search and default sort excluded). */
export function activeFilterCount(q: TransactionQuery): number {
  return (
    (q.types.length ? 1 : 0) +
    (q.categories.length ? 1 : 0) +
    (q.paymentMethods.length ? 1 : 0) +
    (q.dateFrom || q.dateTo ? 1 : 0) +
    (q.tripFilterEnabled ? 1 : 0) +
    (q.notesNeeded ? 1 : 0) +
    (q.sort !== 'date-desc' ? 1 : 0)
  );
}

const CURRENCY_OR_SPACE = /[,₹$€£¥\s]/g;

/**
 * Case-insensitive, partial-text search over description, amount, notes,
 * special notes, trip description/memory, merchant/recipient, category and
 * the trip's title. Amount matching accepts "1250", "1,250" or "₹1,250".
 */
export function matchesSearch(t: Transaction, rawSearch: string, tripTitles?: ReadonlyMap<string, string>): boolean {
  const search = rawSearch.trim().toLowerCase();

  if (!search) {
    return true;
  }

  const fields = [
    t.description,
    t.notes,
    t.specialNotes,
    t.tripDescription,
    t.tripMemory,
    t.merchant,
    t.category,
    t.tripId ? tripTitles?.get(t.tripId) : undefined,
    t.importDetails?.bank,
    t.importDetails?.mode,
    t.importDetails?.counterparty,
    t.importDetails?.reference,
  ];

  if (fields.some((f) => (f ?? '').toLowerCase().includes(search))) {
    return true;
  }

  if (/^[\d.,₹$€£¥\s]+$/.test(search)) {
    const numeric = search.replace(CURRENCY_OR_SPACE, '');

    if (numeric && /\d/.test(numeric)) {
      return String(t.amount).includes(numeric) || t.amount.toFixed(2).includes(numeric);
    }
  }

  return false;
}

/** True when a transaction passes every filter and the search. */
export function matchesTransactionQuery(
  t: Transaction,
  q: TransactionQuery,
  tripTitles?: ReadonlyMap<string, string>,
): boolean {
  if (q.types.length && !q.types.includes(t.type)) return false;
  if (q.categories.length && !q.categories.includes(t.category)) return false;

  if (q.paymentMethods.length) {
    const method = t.paymentMethod?.trim() ? t.paymentMethod : PAYMENT_NOT_SET;
    if (!q.paymentMethods.includes(method)) return false;
  }

  if (q.notesNeeded && !needsNotes(t)) return false;
  if (q.dateFrom && t.date < q.dateFrom) return false;
  if (q.dateTo && t.date > q.dateTo) return false;

  if (q.tripFilterEnabled && (!t.tripId || (q.tripIds.length > 0 && !q.tripIds.includes(t.tripId)))) {
    return false;
  }

  return matchesSearch(t, q.search, tripTitles);
}

// ---- Keyset pagination --------------------------------------------------------

/** Position after the last row of a page; the next page starts strictly after it. */
export interface PageCursor {
  sortKey: string;
  amount: number;
}

export type IndexKey = string | [number, string];

/** Index range a page reads, in Dexie terms (where(index).between(lower, upper, incL, incU)). */
export interface PageBounds {
  index: 'sortKey' | '[amount+sortKey]';
  lower: IndexKey;
  upper: IndexKey;
  includeLower: boolean;
  includeUpper: boolean;
  reverse: boolean;
}

const MAX_CHAR = '\uffff';

/**
 * Index bounds for one page. Date sorts walk the sortKey index and narrow it
 * to the date filter; amount sorts walk [amount+sortKey]. The cursor bound is
 * exclusive, so consecutive pages never overlap.
 */
export function pageBounds(q: TransactionQuery, cursor: PageCursor | null): PageBounds {
  const reverse = q.sort === 'date-desc' || q.sort === 'amount-desc';

  if (q.sort === 'date-desc' || q.sort === 'date-asc') {
    let lower: string = q.dateFrom ?? '';
    let upper: string = q.dateTo ? `${q.dateTo}${MAX_CHAR}` : MAX_CHAR;
    let includeLower = true;
    let includeUpper = true;

    if (cursor) {
      if (reverse) {
        upper = cursor.sortKey;
        includeUpper = false;
      } else {
        lower = cursor.sortKey;
        includeLower = false;
      }
    }

    return { index: 'sortKey', lower, upper, includeLower, includeUpper, reverse };
  }

  let lower: [number, string] = [-Infinity, ''];
  let upper: [number, string] = [Infinity, MAX_CHAR];
  let includeLower = true;
  let includeUpper = true;

  if (cursor) {
    if (reverse) {
      upper = [cursor.amount, cursor.sortKey];
      includeUpper = false;
    } else {
      lower = [cursor.amount, cursor.sortKey];
      includeLower = false;
    }
  }

  return { index: '[amount+sortKey]', lower, upper, includeLower, includeUpper, reverse };
}

export function cursorAfter(t: Transaction): PageCursor {
  return { sortKey: t.sortKey ?? transactionSortKey(t), amount: t.amount };
}

/** IndexedDB key order for the two index shapes used here. */
export function compareIndexKeys(a: IndexKey, b: IndexKey): number {
  if (typeof a === 'string' && typeof b === 'string') {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  const [aAmount, aKey] = a as [number, string];
  const [bAmount, bKey] = b as [number, string];

  if (aAmount !== bAmount) return aAmount < bAmount ? -1 : 1;
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
}

export function indexKeyOf(t: Transaction, index: PageBounds['index']): IndexKey {
  const sortKey = t.sortKey ?? transactionSortKey(t);
  return index === 'sortKey' ? sortKey : [t.amount, sortKey];
}

export function withinBounds(key: IndexKey, b: PageBounds): boolean {
  const lo = compareIndexKeys(key, b.lower);
  const hi = compareIndexKeys(key, b.upper);
  return (b.includeLower ? lo >= 0 : lo > 0) && (b.includeUpper ? hi <= 0 : hi < 0);
}

export interface TransactionPage {
  items: Transaction[];
  /** Null when there is nothing after this page. */
  next: PageCursor | null;
}

/**
 * Reference implementation of one page over an in-memory list, with exactly
 * the semantics the IndexedDB repository uses. Used when IndexedDB is not
 * available and by tests to check pagination behaviour.
 */
export function pageInMemory(
  all: Transaction[],
  q: TransactionQuery,
  cursor: PageCursor | null,
  limit: number,
  tripTitles?: ReadonlyMap<string, string>,
): TransactionPage {
  const bounds = pageBounds(q, cursor);
  const ordered = all
    .map((t) => ({ t, key: indexKeyOf(t, bounds.index) }))
    .filter(({ key }) => withinBounds(key, bounds))
    .sort((x, y) => compareIndexKeys(x.key, y.key) * (bounds.reverse ? -1 : 1));

  const items: Transaction[] = [];
  let more = false;

  for (const { t } of ordered) {
    if (!matchesTransactionQuery(t, q, tripTitles)) continue;
    if (items.length === limit) {
      more = true;
      break;
    }
    items.push(t);
  }

  return { items, next: more ? cursorAfter(items[items.length - 1]) : null };
}
