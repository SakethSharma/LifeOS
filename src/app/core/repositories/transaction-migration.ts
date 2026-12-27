import type { Transaction } from '../models/transaction.model';
import { normalizeExpenseCategory } from '../models/transaction.model';
import { sanitizeCardFields } from '../utilities/credit-card.util';

/**
 * Ordering key for the indexed transaction list: newest first when read in
 * reverse. Matches sortRecentFirst (date, then time — a record without a time
 * sorts below timed ones on the same day — then creation time), and the id
 * keeps every key unique so keyset pagination never skips or repeats a row.
 */
export function transactionSortKey(t: Pick<Transaction, 'date' | 'time' | 'createdAt' | 'id'>): string {
  return `${t.date}T${t.time || '--:--'}|${t.createdAt}|${t.id}`;
}

/**
 * Brings one stored transaction up to the v3 shape, in place:
 * - expense categories are mapped to the final list; the original value is
 *   kept in `legacyCategory` when it changed (nothing is lost);
 * - the derived `sortKey` is filled in.
 * Descriptions, notes, amounts and dates are never touched.
 * Returns true when anything changed.
 */
export function migrateTransactionToV3(t: Transaction): boolean {
  let changed = false;

  if (t.type === 'expense') {
    const { category, changed: renamed } = normalizeExpenseCategory(t.category);

    if (renamed) {
      if (!t.legacyCategory) {
        t.legacyCategory = t.category;
      }
      t.category = category;
      changed = true;
    }
  }

  const key = transactionSortKey(t);

  if (t.sortKey !== key) {
    t.sortKey = key;
    changed = true;
  }

  return changed;
}

/**
 * Same normalization for records coming from a backup file (any version).
 * Credit card details are kept only when they are complete and valid (a known
 * card entry kind on the matching type, with a card id or name); otherwise
 * they are dropped and the record keeps its ordinary meaning.
 */
export function normalizeImportedTransaction(t: Transaction): Transaction {
  const copy: Transaction = sanitizeCardFields({ ...t });
  migrateTransactionToV3(copy);
  return copy;
}
