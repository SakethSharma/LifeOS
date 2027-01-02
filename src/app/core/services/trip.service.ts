import { Injectable, computed, inject, signal } from '@angular/core';
import type { NewTrip, Trip, TripAccount, TripAiSummary, TripBalanceEntry } from '../models/trip.model';
import { TripRepository } from '../repositories/trip.repository';
import { TransactionService } from './transaction.service';
import { computeTripFinancials, findOverlappingTrips, formatTripRange, sortTripsForDisplay, tripLifecycle, validateTransfer } from '../utilities/trip.util';
import type { TripDates, TripFinancials, TripLifecycle } from '../utilities/trip.util';
import { currentTimeString, toDateString } from '../utilities/format.util';
import { cleanDenominations } from '../utilities/denomination.util';
import type { DenominationCount } from '../models/transaction.model';

/** Saving would make trips overlap (see tripsOverlap). Carries every conflicting trip. */
export class TripOverlapError extends Error {
  constructor(readonly conflicts: Trip[]) {
    super(
      `These dates overlap ${conflicts.map((t) => `"${t.title}" (${formatTripRange(t)})`).join(', ')}. ` +
        'Trips can\'t overlap: change the dates first.',
    );
    this.name = 'TripOverlapError';
  }
}

const DATE_FIELDS: (keyof Trip)[] = ['startDate', 'startTime', 'endDate', 'endTime'];

/**
 * Trips and their balance ledger. A trip's spending is never stored twice:
 * it is computed from the ordinary transactions that carry the trip's id, so
 * editing, re-tagging or deleting a transaction updates the trip immediately.
 */
@Injectable({ providedIn: 'root' })
export class TripService {
  private repo = new TripRepository();
  private transactionService = inject(TransactionService);

  private _trips = signal<Trip[]>([]);
  private _ledger = signal<TripBalanceEntry[]>([]);
  private _loaded = signal(false);
  private _error = signal<string | null>(null);

  /**
   * Today's local date ("YYYY-MM-DD"). Trip status is worked out from it, so
   * it is refreshed when the day changes while the app stays open.
   */
  readonly today = signal(toDateString(new Date()));

  readonly trips = computed(() => sortTripsForDisplay(this._trips(), this.today()));
  readonly ledger = this._ledger.asReadonly();
  readonly loaded = this._loaded.asReadonly();
  readonly error = this._error.asReadonly();
  /**
   * Trips new transactions may be tagged with automatically: every trip not
   * ended with "End Trip". Whether the transaction's date falls inside the
   * trip is checked separately (resolveAutoTrip), so a backdated expense can
   * still land in a trip that has since finished by date, as before.
   */
  readonly taggableTrips = computed(() => this.trips().filter((t) => t.status === 'active'));
  /** Upcoming / active / completed for every trip, from its dates and today. */
  readonly lifecycles = computed<ReadonlyMap<string, TripLifecycle>>(
    () => new Map(this._trips().map((t) => [t.id, tripLifecycle(t, this.today())])),
  );
  readonly byId = computed(() => new Map(this._trips().map((t) => [t.id, t])));
  readonly titles = computed<ReadonlyMap<string, string>>(
    () => new Map(this._trips().map((t) => [t.id, t.title])),
  );

  constructor() {
    // A trip ending today turns completed at midnight: notice the new day.
    if (typeof window !== 'undefined') {
      const refresh = () => {
        const day = toDateString(new Date());
        if (day !== this.today()) this.today.set(day);
      };
      window.setInterval(refresh, 60_000);
      document.addEventListener('visibilitychange', refresh);
    }
  }

  lifecycle(trip: Trip): TripLifecycle {
    return this.lifecycles().get(trip.id) ?? tripLifecycle(trip, this.today());
  }

  async loadAll(): Promise<void> {
    this._error.set(null);
    try {
      const [trips, ledger] = await Promise.all([this.repo.getAll(), this.repo.getAllLedger()]);
      this._trips.set(trips);
      this._ledger.set(ledger);
    } catch (e) {
      console.error(e);
      this._error.set('Failed to load trips');
    } finally {
      this._loaded.set(true);
    }
  }

  get(id: string): Trip | undefined {
    return this.byId().get(id);
  }

  financials(trip: Trip): TripFinancials {
    return computeTripFinancials(trip, this.transactionService.transactions(), this._ledger());
  }

  ledgerFor(tripId: string): TripBalanceEntry[] {
    return this._ledger()
      .filter((e) => e.tripId === tripId)
      .sort((a, b) => `${b.date}${b.time ?? ''}${b.createdAt}`.localeCompare(`${a.date}${a.time ?? ''}${a.createdAt}`));
  }

  /** Trips these dates would overlap (the trip with `excludeId` — the one being edited — left out). */
  overlapsFor(dates: TripDates, excludeId?: string): Trip[] {
    return findOverlappingTrips(this._trips(), dates, excludeId);
  }

  /**
   * Every way of saving trip dates goes through here (create, edit, reopen),
   * against the stored trips, so overlaps can't slip in by another route.
   */
  private async assertNoOverlap(dates: TripDates, excludeId?: string): Promise<void> {
    if (!this._loaded()) await this.loadAll();
    const conflicts = this.overlapsFor(dates, excludeId);
    if (conflicts.length) throw new TripOverlapError(conflicts);
  }

  async create(data: NewTrip): Promise<Trip> {
    await this.assertNoOverlap(data);
    const trip = await this.repo.add(normalize(data));
    this._trips.update((list) => [...list, trip]);
    return trip;
  }

  async update(id: string, data: Partial<Trip>): Promise<Trip> {
    // Only date changes are checked, so unrelated edits (memories, balances…) never fail.
    if (DATE_FIELDS.some((k) => k in data)) {
      if (!this._loaded()) await this.loadAll();
      await this.assertNoOverlap({ ...this.require(id), ...data }, id);
    }
    const trip = await this.repo.update(id, normalize(data));
    this.replace(trip);
    return trip;
  }

  /** Marks the trip completed, filling the end date/time with now unless one is set. */
  async endTrip(id: string, now = new Date()): Promise<Trip> {
    const trip = this.require(id);
    return this.update(id, {
      status: 'completed',
      endDate: trip.endDate ?? toDateString(now),
      endTime: trip.endDate ? trip.endTime : currentTimeString(),
    });
  }

  /**
   * Reopens a completed trip: it becomes active again and its end date/time
   * (filled in when it was ended) is cleared, so new transactions can be
   * tagged automatically. The user can set an end date again when editing.
   */
  async reopenTrip(id: string): Promise<Trip> {
    return this.update(id, { status: 'active', endDate: undefined, endTime: undefined });
  }

  async delete(id: string): Promise<void> {
    const untagged = await this.repo.delete(id);
    this._trips.update((list) => list.filter((t) => t.id !== id));
    this._ledger.update((list) => list.filter((e) => e.tripId !== id));
    this.transactionService.applyUpdates(untagged);
  }

  async saveSummary(id: string, summary: TripAiSummary): Promise<void> {
    await this.repo.saveSummary(id, summary);
    const trip = this.get(id);
    if (trip) this.replace({ ...trip, aiSummary: summary });
  }

  /** Moves money between cash and online/UPI. Never recorded as income or expense. */
  async transfer(
    tripId: string,
    from: TripAccount,
    amount: number,
    details: { date?: string; time?: string; note?: string; cashDenominations?: DenominationCount[] } = {},
  ): Promise<TripBalanceEntry> {
    const error = validateTransfer(this.financials(this.require(tripId)), from, amount);
    if (error) throw new Error(error);

    return this.addEntry({
      tripId,
      kind: 'transfer',
      amount,
      from,
      to: from === 'cash' ? 'online' : 'cash',
      date: details.date || toDateString(new Date()),
      time: details.time || currentTimeString(),
      ...(details.note?.trim() ? { note: details.note.trim() } : {}),
      ...(cleanDenominations(details.cashDenominations).length ? { cashDenominations: cleanDenominations(details.cashDenominations) } : {}),
    });
  }

  /** Adds money to, or removes it from, one balance (top-up or correction). */
  async adjust(
    tripId: string,
    account: TripAccount,
    direction: 'add' | 'remove',
    amount: number,
    details: { date?: string; time?: string; note?: string } = {},
  ): Promise<TripBalanceEntry> {
    if (!(amount > 0)) throw new Error('Enter an amount greater than 0.');
    this.require(tripId);

    return this.addEntry({
      tripId,
      kind: 'adjustment',
      amount,
      account,
      direction,
      date: details.date || toDateString(new Date()),
      time: details.time || currentTimeString(),
      ...(details.note?.trim() ? { note: details.note.trim() } : {}),
    });
  }

  async deleteEntry(id: string): Promise<void> {
    await this.repo.deleteLedgerEntry(id);
    this._ledger.update((list) => list.filter((e) => e.id !== id));
  }

  /** Restores trips and balance entries from a backup (insert or replace by id). */
  async bulkPut(trips: Trip[], ledger: TripBalanceEntry[]): Promise<void> {
    await this.repo.bulkPut(trips, ledger);
    await this.loadAll();
  }

  async deleteAll(): Promise<void> {
    await this.repo.deleteAll();
    this._trips.set([]);
    this._ledger.set([]);
  }

  private async addEntry(entry: Omit<TripBalanceEntry, 'id' | 'createdAt'>): Promise<TripBalanceEntry> {
    const record = await this.repo.addLedgerEntry(entry);
    this._ledger.update((list) => [...list, record]);
    return record;
  }

  private require(id: string): Trip {
    const trip = this.get(id);
    if (!trip) throw new Error('Trip not found');
    return trip;
  }

  private replace(trip: Trip): void {
    this._trips.update((list) => list.map((t) => (t.id === trip.id ? trip : t)));
  }
}

function normalize<T extends Partial<Trip>>(data: T): T {
  const copy = { ...data };
  if (copy.title !== undefined) copy.title = copy.title.trim();
  if (copy.members) copy.members = copy.members.map((m) => m.trim()).filter(Boolean);
  if (copy.initialCashDenominations) copy.initialCashDenominations = cleanDenominations(copy.initialCashDenominations);
  return copy;
}
