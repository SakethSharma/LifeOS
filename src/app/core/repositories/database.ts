import Dexie, { Table } from 'dexie';
import { Transaction } from '../models/transaction.model';
import { AppSettings } from '../models/settings.model';
import type { AiCacheEntry, Trip, TripBalanceEntry } from '../models/trip.model';
import type { CreditCard } from '../models/credit-card.model';
import type { SmsImportState, SmsMessageRecord } from '../../features/sms-import/models/sms-import.model';
import { migrateTransactionToV3 } from './transaction-migration';

export class LifeOSDatabase extends Dexie {
  transactions!: Table<Transaction, string>;
  settings!: Table<AppSettings, string>;
  /** SMS importer checkpoint (one row). */
  smsImportState!: Table<SmsImportState, string>;
  /** Minimal per-message metadata (hash, status, date) — never message text. */
  smsMessages!: Table<SmsMessageRecord, string>;
  trips!: Table<Trip, string>;
  /** Trip balance transfers and adjustments (never income or expenses). */
  tripLedger!: Table<TripBalanceEntry, string>;
  /** Saved AI results, keyed by what they describe (e.g. "monthly:2026-12"). */
  aiCache!: Table<AiCacheEntry, string>;
  /** Registered credit cards (name and limit only; balances are derived from transactions). */
  creditCards!: Table<CreditCard, string>;

  constructor() {
    super('LifeOSDB');
    this.version(1).stores({
      transactions: 'id, type, category, date, isDemo, createdAt',
      settings: 'id',
    });
    // Additive: existing transactions and settings are kept as they are.
    this.version(2).stores({
      transactions: 'id, type, category, date, isDemo, createdAt, importKey',
      settings: 'id',
      smsImportState: 'id',
      smsMessages: 'messageKey, status, smsDate',
    });
    // v3 (additive): trips, trip ledger and AI cache tables; transactions gain a
    // trip index and a derived ordering key for paginated lists, and expense
    // categories move to the final list (the old value is kept in legacyCategory).
    this.version(3)
      .stores({
        transactions: 'id, type, category, date, isDemo, createdAt, importKey, tripId, sortKey, [amount+sortKey]',
        settings: 'id',
        smsImportState: 'id',
        smsMessages: 'messageKey, status, smsDate',
        trips: 'id, status, startDate, updatedAt',
        tripLedger: 'id, tripId, date',
        aiCache: 'id, kind',
      })
      .upgrade((tx) =>
        tx
          .table<Transaction, string>('transactions')
          .toCollection()
          .modify((t) => {
            migrateTransactionToV3(t);
          }),
      );
    // v4 (additive, no data rewritten): the credit card registry, and a
    // transactions index on the card a card entry belongs to. Card entries
    // saved by v3 (card name, no card id) are left exactly as they are.
    this.version(4).stores({
      transactions: 'id, type, category, date, isDemo, createdAt, importKey, tripId, sortKey, [amount+sortKey], cardId',
      settings: 'id',
      smsImportState: 'id',
      smsMessages: 'messageKey, status, smsDate',
      trips: 'id, status, startDate, updatedAt',
      tripLedger: 'id, tripId, date',
      aiCache: 'id, kind',
      creditCards: 'id',
    });
  }
}

export const db = new LifeOSDatabase();

/**
 * Opens the database, reporting a failed upgrade instead of leaving the app
 * blank. Dexie runs upgrades inside one transaction, so a failure leaves the
 * previous version's data exactly as it was.
 */
export async function openDatabase(): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await db.open();
    return { ok: true };
  } catch (err) {
    const name = (err as { name?: string } | null)?.name ?? 'Error';
    console.error('LifeOS database could not be opened', err);
    return {
      ok: false,
      message:
        name === 'VersionError'
          ? 'This device has data from a newer LifeOS version. Update the app to open it.'
          : 'LifeOS could not open its local database. Your data has not been changed. Close other LifeOS tabs and reload.',
    };
  }
}
