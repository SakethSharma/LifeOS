import { db } from './database';
import type { NewTrip, Trip, TripAiSummary, TripBalanceEntry } from '../models/trip.model';
import type { Transaction } from '../models/transaction.model';
import { generateId } from './transaction.repository';

export class TripRepository {
  async getAll(): Promise<Trip[]> {
    return db.trips.toArray();
  }

  async getById(id: string): Promise<Trip | undefined> {
    return db.trips.get(id);
  }

  async add(data: NewTrip): Promise<Trip> {
    const now = new Date().toISOString();
    const trip: Trip = { ...data, id: generateId(), createdAt: now, updatedAt: now };
    await db.trips.add(trip);
    return trip;
  }

  async update(id: string, data: Partial<Trip>): Promise<Trip> {
    const existing = await db.trips.get(id);
    if (!existing) {
      throw new Error(`Trip ${id} not found`);
    }
    const updated: Trip = { ...existing, ...data, id, updatedAt: new Date().toISOString() };
    // Optional values cleared in the form are removed, not kept as "".
    for (const key of ['endDate', 'endTime', 'startTime', 'finalCashActual', 'finalOnlineActual', 'initialCashDenominations'] as const) {
      const value = updated[key];
      if (value === undefined || value === null || (value as unknown) === '' || (Array.isArray(value) && value.length === 0)) {
        delete updated[key];
      }
    }
    await db.trips.put(updated);
    return updated;
  }

  /** Stores an AI summary without touching updatedAt (it doesn't change the trip). */
  async saveSummary(id: string, summary: TripAiSummary): Promise<void> {
    await db.trips.update(id, { aiSummary: summary });
  }

  /**
   * Deletes a trip and its balance entries. Its transactions are kept (they
   * are real income/expenses) and simply lose the trip tag — in one
   * transaction, so a failure changes nothing.
   */
  async delete(id: string): Promise<Transaction[]> {
    return db.transaction('rw', db.trips, db.tripLedger, db.transactions, async () => {
      const tagged = await db.transactions.where('tripId').equals(id).toArray();
      const now = new Date().toISOString();
      const untagged = tagged.map((t) => {
        const next: Transaction = { ...t, updatedAt: now };
        delete next.tripId;
        delete next.tripDescription;
        delete next.tripMemory;
        return next;
      });
      await db.transactions.bulkPut(untagged);
      await db.tripLedger.where('tripId').equals(id).delete();
      await db.trips.delete(id);
      return untagged;
    });
  }

  async getLedger(tripId: string): Promise<TripBalanceEntry[]> {
    return db.tripLedger.where('tripId').equals(tripId).toArray();
  }

  async getAllLedger(): Promise<TripBalanceEntry[]> {
    return db.tripLedger.toArray();
  }

  async addLedgerEntry(entry: Omit<TripBalanceEntry, 'id' | 'createdAt'>): Promise<TripBalanceEntry> {
    const record: TripBalanceEntry = { ...entry, id: generateId(), createdAt: new Date().toISOString() };
    await db.tripLedger.add(record);
    return record;
  }

  async deleteLedgerEntry(id: string): Promise<void> {
    await db.tripLedger.delete(id);
  }

  async bulkPut(trips: Trip[], ledger: TripBalanceEntry[]): Promise<void> {
    await db.transaction('rw', db.trips, db.tripLedger, async () => {
      await db.trips.bulkPut(trips);
      await db.tripLedger.bulkPut(ledger);
    });
  }

  async deleteAll(): Promise<void> {
    await db.transaction('rw', db.trips, db.tripLedger, async () => {
      await db.trips.clear();
      await db.tripLedger.clear();
    });
  }
}
