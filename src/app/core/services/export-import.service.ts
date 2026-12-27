import { Injectable, inject } from '@angular/core';
import { TransactionService } from './transaction.service';
import { SettingsService } from './settings.service';
import { TripService } from './trip.service';
import { CreditCardService } from './credit-card.service';
import { db } from '../repositories/database';
import { MAX_BACKUP_BYTES, buildBackup, parseBackup, transactionsCsv } from '../utilities/backup.util';

export interface ImportSummary {
  transactions: number;
  trips: number;
  tripLedger: number;
  creditCards: number;
}

/** Backup (JSON), CSV export, restore and delete-everything for the Settings page. */
@Injectable({ providedIn: 'root' })
export class ExportImportService {
  private transactionService = inject(TransactionService);
  private tripService = inject(TripService);
  private settingsService = inject(SettingsService);
  private creditCardService = inject(CreditCardService);

  backupJson(): string {
    const settings = this.settingsService.current;
    return JSON.stringify(
      buildBackup(
        this.transactionService.transactions(),
        this.tripService.trips(),
        this.tripService.ledger(),
        settings ? { ...settings } : null,
        new Date(),
        this.creditCardService.cards(),
      ),
      null,
      2,
    );
  }

  csv(): string {
    return transactionsCsv(this.transactionService.transactions(), this.tripService.titles(), this.creditCardService.byId());
  }

  /**
   * Restores a backup file. Records are added, or replace the record with the
   * same id; nothing else is removed. The whole file is validated first.
   */
  async restore(file: File): Promise<ImportSummary> {
    if (file.size > MAX_BACKUP_BYTES) {
      throw new Error('This file is too large to be a LifeOS backup.');
    }
    const result = parseBackup(await file.text());
    if (!result.ok) throw new Error(result.error);

    const { transactions, trips, tripLedger, creditCards } = result.data;
    // Cards first, so restored card transactions find their card.
    await this.creditCardService.bulkPut(creditCards);
    await this.transactionService.bulkPut(transactions);
    if (trips.length || tripLedger.length) {
      await this.tripService.bulkPut(trips, tripLedger);
    }
    return { transactions: transactions.length, trips: trips.length, tripLedger: tripLedger.length, creditCards: creditCards.length };
  }

  /** Deletes all transactions, trips, trip balance history, credit cards and saved AI analyses. Settings stay. */
  async deleteAllData(): Promise<void> {
    await this.transactionService.deleteAll();
    await this.tripService.deleteAll();
    await this.creditCardService.deleteAll();
    await db.aiCache.clear();
    // SMS import: scan history, review items and consent/on-off state (import is off afterwards).
    await db.transaction('rw', db.smsMessages, db.smsImportState, async () => {
      await db.smsMessages.clear();
      await db.smsImportState.clear();
    });
  }

  /** Saves a file through the browser's download. */
  download(content: string, filename: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
