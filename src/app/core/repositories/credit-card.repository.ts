import { db } from './database';
import type { CreditCard } from '../models/credit-card.model';
import type { Transaction } from '../models/transaction.model';

/** Registered credit cards. Writes that also touch transactions run in one database transaction. */
export class CreditCardRepository {
  async getAll(): Promise<CreditCard[]> {
    return db.creditCards.toArray();
  }

  async add(card: CreditCard): Promise<void> {
    await db.creditCards.add(card);
  }

  /**
   * Saves a card. When it was renamed, the name stored with its transactions
   * is updated too (atomically), so exports and receipts show the new name.
   * Returns the transactions that changed.
   */
  async save(card: CreditCard, renamed: boolean): Promise<Transaction[]> {
    return db.transaction('rw', db.creditCards, db.transactions, async () => {
      await db.creditCards.put(card);
      if (!renamed) return [];
      const linked = await db.transactions.where('cardId').equals(card.id).toArray();
      const updated = linked.map((t) => ({ ...t, cardName: card.name }));
      await db.transactions.bulkPut(updated);
      return updated;
    });
  }

  /**
   * Deletes a card that has no transactions. Checked again inside the
   * database transaction, so a card with history is never deleted and its
   * transactions are never orphaned.
   */
  async deleteUnused(id: string): Promise<void> {
    await db.transaction('rw', db.creditCards, db.transactions, async () => {
      const used = await db.transactions.where('cardId').equals(id).count();
      if (used > 0) throw new Error('This card has transactions, so it was not deleted. Archive it instead.');
      await db.creditCards.delete(id);
    });
  }

  /**
   * Links card entries that aren't attached to a registered card (saved
   * before cards were registered) to the given card. Only the listed
   * records change, and only their card id and name.
   */
  async link(ids: string[], card: CreditCard): Promise<Transaction[]> {
    return db.transaction('rw', db.creditCards, db.transactions, async () => {
      if (!(await db.creditCards.get(card.id))) throw new Error('That card no longer exists.');
      const records = (await db.transactions.bulkGet(ids)).filter((t): t is Transaction => !!t);
      const now = new Date().toISOString();
      const updated = records.map((t) => ({ ...t, cardId: card.id, cardName: card.name, updatedAt: now }));
      await db.transactions.bulkPut(updated);
      return updated;
    });
  }

  async bulkPut(cards: CreditCard[]): Promise<void> {
    await db.creditCards.bulkPut(cards);
  }

  async deleteAll(): Promise<void> {
    await db.creditCards.clear();
  }
}
