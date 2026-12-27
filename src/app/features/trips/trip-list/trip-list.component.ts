import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TripService } from '../../../core/services/trip.service';
import { SettingsService } from '../../../core/services/settings.service';
import { TransactionService } from '../../../core/services/transaction.service';
import type { Trip } from '../../../core/models/trip.model';
import { TRIP_LIFECYCLE_LABELS, formatTripDate } from '../../../core/utilities/trip.util';
import type { TripLifecycle } from '../../../core/utilities/trip.util';
import { PageHeaderComponent } from '../../../shared/components/page-header/page-header.component';
import { EmptyStateComponent } from '../../../shared/components/empty-state/empty-state.component';
import { CurrencyFormatPipe } from '../../../shared/pipes/currency-format.pipe';
import { TripFormDialogComponent } from '../trip-form-dialog/trip-form-dialog.component';

type StatusFilter = 'all' | TripLifecycle;

@Component({
  selector: 'app-trip-list',
  imports: [FormsModule, RouterLink, PageHeaderComponent, EmptyStateComponent, CurrencyFormatPipe, TripFormDialogComponent],
  templateUrl: './trip-list.component.html',
  styleUrl: './trip-list.component.scss',
})
export class TripListComponent {
  private tripService = inject(TripService);
  private transactionService = inject(TransactionService);
  private settings = inject(SettingsService);
  private router = inject(Router);

  symbol = this.settings.currencySymbol;
  loaded = this.tripService.loaded;
  error = this.tripService.error;
  allTrips = this.tripService.trips;

  search = signal('');
  status = signal<StatusFilter>('all');
  creating = signal(false);

  readonly statusOptions: { value: StatusFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'active', label: 'Active' },
    { value: 'upcoming', label: 'Upcoming' },
    { value: 'completed', label: 'Completed' },
  ];

  readonly lifecycleLabels = TRIP_LIFECYCLE_LABELS;

  trips = computed(() => {
    const term = this.search().trim().toLowerCase();
    const status = this.status();
    return this.allTrips().filter(
      (t) =>
        (status === 'all' || this.lifecycle(t) === status) &&
        (!term ||
          [t.title, t.location, t.description, ...t.members].some((v) => (v ?? '').toLowerCase().includes(term))),
    );
  });

  /** Balances and spending per trip, recomputed whenever transactions or the ledger change. */
  money = computed(() => {
    this.transactionService.transactions();
    this.tripService.ledger();
    return new Map(this.trips().map((t) => [t.id, this.tripService.financials(t)]));
  });

  /** Upcoming / active / completed, from the trip's dates (see tripLifecycle). */
  lifecycle(trip: Trip): TripLifecycle {
    return this.tripService.lifecycle(trip);
  }

  dateText(trip: Trip): string {
    return `${formatTripDate(trip.startDate)} → ${trip.endDate ? formatTripDate(trip.endDate) : 'Ongoing'}`;
  }

  onCreated(trip: Trip): void {
    this.creating.set(false);
    void this.router.navigate(['/trips', trip.id]);
  }
}
