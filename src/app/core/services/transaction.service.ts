import { Injectable, signal, computed } from '@angular/core';
import { Transaction, NewTransaction } from '../models/transaction.model';
import { TransactionRepository } from '../repositories/transaction.repository';
import type { PageCursor, TransactionPage, TransactionQuery } from '../utilities/transaction-query';

@Injectable({ providedIn: 'root' })
export class TransactionService {
  private repo = new TransactionRepository();
  private _transactions = signal<Transaction[]>([]);
  private _loading = signal<boolean>(false);
  private _error = signal<string | null>(null);
  private _version = signal(0);

  /**
   * Every stored transaction. Analytics (dashboard, home, trips, AI) are all
   * computed from this one list, so one edit updates every view.
   */
  readonly transactions = this._transactions.asReadonly();
  readonly loading = this._loading.asReadonly();
  readonly error = this._error.asReadonly();
  /** Increases after every write; paginated lists re-query when it changes. */
  readonly version = this._version.asReadonly();
  readonly count = computed(() => this._transactions().length);
  readonly hasDemoData = computed(() =>
    this._transactions().some((t) => t.isDemo === true),
  );
  readonly byId = computed(() => new Map(this._transactions().map((t) => [t.id, t])));

  async loadAll(): Promise<void> {
    this._loading.set(true);
    this._error.set(null);
    try {
      const data = await this.repo.getAll();
      this._transactions.set(data);
      this.bump();
    } catch (e) {
      this._error.set('Failed to load transactions');
      console.error(e);
    } finally {
      this._loading.set(false);
    }
  }

  async add(data: NewTransaction): Promise<Transaction> {
    const tx = await this.repo.add(data);
    this._transactions.update((list) => [tx, ...list]);
    this.bump();
    return tx;
  }

  async update(id: string, data: Partial<NewTransaction>): Promise<Transaction> {
    const tx = await this.repo.update(id, data);
    this._transactions.update((list) => list.map((t) => (t.id === id ? tx : t)));
    this.bump();
    return tx;
  }

  async delete(id: string): Promise<void> {
    await this.repo.delete(id);
    this._transactions.update((list) => list.filter((t) => t.id !== id));
    this.bump();
  }

  /**
   * Tags (or with null, untags) several transactions with a trip. `retime`
   * also moves the listed ones to a confirmed new date/time, atomically.
   */
  async setTrip(
    ids: string[],
    tripId: string | null,
    retime?: ReadonlyMap<string, { date: string; time: string }>,
  ): Promise<void> {
    if (ids.length === 0) return;
    this.applyUpdates(await this.repo.setTrip(ids, tripId, retime));
  }

  /** Mirrors records already written to the database (e.g. by a trip delete). */
  applyUpdates(updated: Transaction[]): void {
    if (updated.length === 0) return;
    const byId = new Map(updated.map((t) => [t.id, t]));
    this._transactions.update((list) => list.map((t) => byId.get(t.id) ?? t));
    this.bump();
  }

  async deleteAllDemo(): Promise<void> {
    await this.repo.deleteAllDemo();
    await this.loadAll();
  }

  async deleteAll(): Promise<void> {
    await this.repo.deleteAll();
    this._transactions.set([]);
    this.bump();
  }

  async bulkAdd(transactions: Transaction[]): Promise<void> {
    await this.repo.bulkAdd(transactions);
    await this.loadAll();
  }

  /** Inserts or replaces by id (used by backup restore). */
  async bulkPut(transactions: Transaction[]): Promise<void> {
    await this.repo.bulkPut(transactions);
    await this.loadAll();
  }

  async getById(id: string): Promise<Transaction | undefined> {
    return this.byId().get(id) ?? this.repo.getById(id);
  }

  queryPage(
    query: TransactionQuery,
    cursor: PageCursor | null,
    limit: number,
    tripTitles?: ReadonlyMap<string, string>,
  ): Promise<TransactionPage> {
    return this.repo.queryPage(query, cursor, limit, tripTitles);
  }

  async getCount(): Promise<number> {
    return this.repo.count();
  }

  private bump(): void {
    this._version.update((v) => v + 1);
  }
}
