import { db } from "./database";
import { Transaction, NewTransaction } from "../models/transaction.model";
import { transactionSortKey } from "./transaction-migration";
import {
  PageCursor,
  TransactionPage,
  TransactionQuery,
  cursorAfter,
  matchesTransactionQuery,
  pageBounds,
} from "../utilities/transaction-query";

/** Optional fields that, when cleared in an edit, must be removed rather than kept. */
const CLEARABLE_FIELDS: (keyof Transaction)[] = [
  "time",
  "paymentMethod",
  "notes",
  "specialNotes",
  "merchant",
  "tripId",
  "tripDescription",
  "tripMemory",
  "cashDenominations",
  "cardEntry",
  "cardId",
  "cardName",
];

export function generateId(): string {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return "id-" + Date.now() + "-" + Math.random().toString(36).slice(2, 11);
}

/** Drops empty optional values so records stay clean and indexes stay accurate. */
function cleanOptional(record: Transaction): Transaction {
  for (const field of CLEARABLE_FIELDS) {
    const value = record[field];
    if (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0)) {
      delete record[field];
    }
  }
  return record;
}

export class TransactionRepository {
  async getAll(): Promise<Transaction[]> {
    return db.transactions.orderBy("date").reverse().toArray();
  }

  async getById(id: string): Promise<Transaction | undefined> {
    return db.transactions.get(id);
  }

  async add(data: NewTransaction): Promise<Transaction> {
    const now = new Date().toISOString();
    const transaction = cleanOptional({
      id: generateId(),
      ...data,
      createdAt: now,
      updatedAt: now,
    });
    transaction.sortKey = transactionSortKey(transaction);
    await db.transactions.add(transaction);
    return transaction;
  }

  async update(
    id: string,
    data: Partial<NewTransaction>,
  ): Promise<Transaction> {
    const existing = await db.transactions.get(id);
    if (!existing) {
      throw new Error(`Transaction ${id} not found`);
    }
    const updated = cleanOptional({
      ...existing,
      ...data,
      updatedAt: new Date().toISOString(),
    });
    // A user-edited record is no longer demo data, so "Undo Demo Data" keeps it.
    delete updated.isDemo;
    // The user picked a category from the current list: the old one no longer applies.
    if (data.category !== undefined && data.category !== existing.category) {
      delete updated.legacyCategory;
    }
    updated.sortKey = transactionSortKey(updated);
    await db.transactions.put(updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    await db.transactions.delete(id);
  }

  async deleteAllDemo(): Promise<number> {
    const demoTransactions = await db.transactions
      .filter((transaction) => transaction.isDemo === true)
      .toArray();

    await db.transactions.bulkDelete(demoTransactions.map((transaction) => transaction.id));
    return demoTransactions.length;
  }

  async deleteAll(): Promise<number> {
    const count = await db.transactions.count();
    await db.transactions.clear();
    return count;
  }

  async count(): Promise<number> {
    return db.transactions.count();
  }

  async bulkAdd(transactions: Transaction[]): Promise<void> {
    await db.transactions.bulkAdd(
      transactions.map((t) => ({ ...t, sortKey: transactionSortKey(t) })),
    );
  }

  /** Inserts or replaces by id (restoring a backup twice never duplicates). */
  async bulkPut(transactions: Transaction[]): Promise<void> {
    await db.transactions.bulkPut(
      transactions.map((t) => ({ ...t, sortKey: transactionSortKey(t) })),
    );
  }

  async getByDateRange(start: string, end: string): Promise<Transaction[]> {
    return db.transactions
      .where("date")
      .between(start, end, true, true)
      .reverse()
      .toArray();
  }

  async getByTrip(tripId: string): Promise<Transaction[]> {
    return db.transactions.where("tripId").equals(tripId).toArray();
  }

  /** Assigns (or, with null, removes) the trip of several transactions in one write. */
  /**
   * Tags (or with null, untags) transactions with a trip. `retime` moves the
   * listed transactions to a new date/time in the same database transaction
   * (used when the user confirms moving an out-of-range transaction to the trip start).
   */
  async setTrip(
    ids: string[],
    tripId: string | null,
    retime: ReadonlyMap<string, { date: string; time: string }> = new Map(),
  ): Promise<Transaction[]> {
    return db.transaction("rw", db.transactions, async () => {
      const records = (await db.transactions.bulkGet(ids)).filter(
        (t): t is Transaction => !!t,
      );
      const now = new Date().toISOString();
      const updated = records.map((t) => {
        const next: Transaction = { ...t, updatedAt: now };
        if (tripId) {
          next.tripId = tripId;
          const moved = retime.get(t.id);
          if (moved) {
            next.date = moved.date;
            next.time = moved.time;
            next.sortKey = transactionSortKey(next);
          }
        } else {
          delete next.tripId;
          delete next.tripDescription;
          delete next.tripMemory;
        }
        return next;
      });
      await db.transactions.bulkPut(updated);
      return updated;
    });
  }

  /**
   * One page of the filtered, sorted list, read from the index (keyset
   * pagination): only rows after the cursor are visited, and the scan stops as
   * soon as the page is full.
   */
  async queryPage(
    query: TransactionQuery,
    cursor: PageCursor | null,
    limit: number,
    tripTitles?: ReadonlyMap<string, string>,
  ): Promise<TransactionPage> {
    const b = pageBounds(query, cursor);
    let collection = db.transactions
      .where(b.index)
      .between(b.lower, b.upper, b.includeLower, b.includeUpper);

    if (b.reverse) {
      collection = collection.reverse();
    }

    const rows = await collection
      .filter((t) => matchesTransactionQuery(t, query, tripTitles))
      .limit(limit + 1)
      .toArray();

    const items = rows.slice(0, limit);

    return {
      items,
      next: rows.length > limit ? cursorAfter(items[items.length - 1]) : null,
    };
  }
}
