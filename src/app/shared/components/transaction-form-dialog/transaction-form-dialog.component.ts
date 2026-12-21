import { Component, OnDestroy, OnInit, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TransactionService } from '../../../core/services/transaction.service';
import { TripService } from '../../../core/services/trip.service';
import { SettingsService } from '../../../core/services/settings.service';
import { BackButtonService } from '../../../core/services/back-button.service';
import {
  DenominationCount,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  NewTransaction,
  PAYMENT_METHODS,
  Transaction,
  TransactionType,
  isCashPayment,
  NOTES_NEEDED,
  needsNotes,
} from '../../../core/models/transaction.model';
import type { Trip } from '../../../core/models/trip.model';
import { currentTimeString, toDateString } from '../../../core/utilities/format.util';
import { formatTripDate, manualTripDefaults, resolveAutoTrip, tripContains } from '../../../core/utilities/trip.util';
import { cleanDenominations, denominationMismatch } from '../../../core/utilities/denomination.util';
import { roundMoney } from '../../../core/utilities/money.util';
import { SelectComponent, SelectOption } from '../select/select.component';
import { DateFieldComponent } from '../date-field/date-field.component';
import { TimeFieldComponent } from '../time-field/time-field.component';
import { DenominationInputComponent } from '../denomination-input/denomination-input.component';

/**
 * The one add/edit transaction form, used by Transactions, Dashboard, the
 * receipt view and trip pages, so a transaction is always saved the same way
 * and exactly once. The parent renders it while open and removes it on
 * `closed` / `saved`.
 */
@Component({
  selector: 'app-transaction-form-dialog',
  imports: [FormsModule, SelectComponent, DateFieldComponent, TimeFieldComponent, DenominationInputComponent],
  templateUrl: './transaction-form-dialog.component.html',
  styleUrl: './transaction-form-dialog.component.scss',
})
export class TransactionFormDialogComponent implements OnInit, OnDestroy {
  private transactionService = inject(TransactionService);
  private tripService = inject(TripService);
  private settings = inject(SettingsService);
  private backButton = inject(BackButtonService);
  private unregisterBack: (() => void) | null = null;

  /** Record to edit; null/undefined = add a new one. */
  transaction = input<Transaction | null>(null);
  /** Trip to tag a new transaction with (e.g. "Add transaction" on a trip page). */
  presetTripId = input<string | null>(null);

  saved = output<Transaction>();
  closed = output<void>();

  symbol = this.settings.currencySymbol;
  currencyCode = computed(() => this.settings.settings()?.currency ?? 'INR');

  // Form state.
  type = signal<TransactionType>('expense');
  amount = signal<number | null>(null);
  date = signal(toDateString(new Date()));
  time = signal(currentTimeString());
  category = signal('');
  description = signal('');
  merchant = signal('');
  paymentMethod = signal('');
  notes = signal('');
  /** Editing a transaction still marked NOTES_NEEDED: shown as an empty field, kept if left empty. */
  notesNeeded = signal(false);
  specialNotes = signal('');
  tripId = signal('');
  tripDescription = signal('');
  tripMemory = signal('');
  denominations = signal<DenominationCount[]>([]);
  showDenominations = signal(false);

  /** The user picked a trip (or "No trip") themselves: automatic tagging stops. */
  tripTouched = signal(false);
  saving = signal(false);
  errors = signal<Record<string, string>>({});
  saveError = signal<string | null>(null);

  isEdit = computed(() => !!this.transaction());

  categoryOptions = computed<SelectOption[]>(() =>
    (this.type() === 'income' ? [...INCOME_CATEGORIES] : [...EXPENSE_CATEGORIES]).map((c) => ({ value: c, label: c })),
  );

  readonly paymentOptions: SelectOption[] = [
    { value: '', label: 'Not set' },
    ...PAYMENT_METHODS.map((pm) => ({ value: pm, label: pm })),
  ];

  tripOptions = computed<SelectOption[]>(() => [
    { value: '', label: 'No trip' },
    ...this.tripService.trips().map((t) => ({
      value: t.id,
      label: `${t.title}${t.status === 'completed' ? ' (completed)' : ''}`,
    })),
  ]);

  selectedTrip = computed<Trip | null>(() => (this.tripId() ? (this.tripService.get(this.tripId()) ?? null) : null));

  /** Automatic tagging applies only to new transactions not started from a trip page. */
  autoTrip = computed(() => {
    if (this.isEdit() || this.presetTripId()) return { kind: 'none' } as const;
    return resolveAutoTrip(this.tripService.activeTrips(), this.date(), this.time() || undefined);
  });

  /** Several active trips overlap this date/time and the user hasn't chosen yet. */
  needsTripChoice = computed(() => this.autoTrip().kind === 'ambiguous' && !this.tripTouched());

  autoTagged = computed(() => {
    const auto = this.autoTrip();
    return auto.kind === 'single' && !this.tripTouched() && this.tripId() === auto.trip.id ? auto.trip : null;
  });

  isCash = computed(() => isCashPayment(this.paymentMethod()));

  /** Hint for a trip transaction saved without a date. */
  tripDefaultHint = computed(() => {
    const trip = this.selectedTrip();
    if (!trip || this.date()) return '';
    const d = manualTripDefaults(trip);
    return `Leave empty to use the trip start: ${formatTripDate(d.date)}, 06:00 AM.`;
  });

  constructor() {
    // Keep the automatic trip in step with the date/time until the user chooses.
    effect(() => {
      const auto = this.autoTrip();
      if (untracked(this.tripTouched) || this.isEdit() || this.presetTripId()) return;
      this.tripId.set(auto.kind === 'single' ? auto.trip.id : '');
    });
  }

  ngOnInit(): void {
    this.unregisterBack = this.backButton.register(() => this.close());
    const tx = this.transaction();

    if (tx) {
      this.type.set(tx.type);
      this.amount.set(tx.amount);
      this.date.set(tx.date);
      // Older records have no time; leave it empty rather than inventing one.
      this.time.set(tx.time ?? '');
      this.category.set(tx.category);
      this.description.set(tx.description);
      this.merchant.set(tx.merchant ?? '');
      this.paymentMethod.set(tx.paymentMethod ?? '');
      this.notesNeeded.set(needsNotes(tx));
      this.notes.set(needsNotes(tx) ? '' : (tx.notes ?? ''));
      this.specialNotes.set(tx.specialNotes ?? '');
      this.tripId.set(tx.tripId ?? '');
      this.tripDescription.set(tx.tripDescription ?? '');
      this.tripMemory.set(tx.tripMemory ?? '');
      this.denominations.set(tx.cashDenominations ?? []);
      this.showDenominations.set(!!tx.cashDenominations?.length);
      this.tripTouched.set(true);
      return;
    }

    const presetId = this.presetTripId();
    const preset = presetId ? this.tripService.get(presetId) : undefined;

    if (preset) {
      this.tripId.set(preset.id);
      this.tripTouched.set(true);
      // Logging during an active trip: now. Adding to a past trip: no date
      // yet, so saving uses the trip start at 06:00 AM unless one is entered.
      const now = new Date();
      const nowInTrip = preset.status === 'active' && tripContains(preset, toDateString(now), currentTimeString());
      if (!nowInTrip) {
        this.date.set('');
        this.time.set('');
      }
    }
  }

  ngOnDestroy(): void {
    this.unregisterBack?.();
  }

  setType(type: TransactionType): void {
    this.type.set(type);
    if (!this.categoryOptions().some((o) => o.value === this.category())) {
      this.category.set('');
    }
  }

  chooseTrip(id: string): void {
    this.tripId.set(id);
    this.tripTouched.set(true);
  }

  close(): void {
    if (!this.saving()) this.closed.emit();
  }

  useDenominationTotal(total: number): void {
    this.amount.set(total);
  }

  validate(): boolean {
    const errors: Record<string, string> = {};
    const amount = Number(this.amount());

    if (!Number.isFinite(amount) || amount <= 0) {
      errors['amount'] = 'Amount must be greater than 0';
    } else if (amount > 1e12) {
      errors['amount'] = 'Amount is too large';
    }

    if (!this.date() && !this.selectedTrip()) errors['date'] = 'Date is required';
    if (this.time() && !/^\d{2}:\d{2}$/.test(this.time())) errors['time'] = 'Use a valid time';
    if (!this.category()) errors['category'] = 'Category is required';
    if (!this.description().trim()) errors['description'] = 'Description is required';
    if (this.needsTripChoice()) errors['trip'] = 'This date falls in more than one active trip. Choose the trip (or "No trip").';

    if (this.isCash() && this.showDenominations()) {
      const mismatch = denominationMismatch(this.denominations(), amount);
      if (mismatch) errors['denominations'] = mismatch;
    }

    this.errors.set(errors);
    return Object.keys(errors).length === 0;
  }

  async save(): Promise<void> {
    if (this.saving() || !this.validate()) return;

    const trip = this.selectedTrip();
    let date = this.date();
    let time = this.time();

    if (trip && !date) {
      ({ date } = manualTripDefaults(trip));
      time = time || manualTripDefaults(trip).time;
    }

    const denominations = this.isCash() && this.showDenominations() ? cleanDenominations(this.denominations()) : [];
    const text = (value: string) => value.trim() || undefined;

    // Every optional key is present so that clearing a field in an edit removes it.
    const data: NewTransaction = {
      type: this.type(),
      amount: roundMoney(Number(this.amount())),
      category: this.category(),
      date,
      time: time || undefined,
      description: this.description().trim(),
      merchant: text(this.merchant()),
      paymentMethod: this.paymentMethod() || undefined,
      notes: text(this.notes()) ?? (this.notesNeeded() ? NOTES_NEEDED : undefined),
      specialNotes: text(this.specialNotes()),
      tripId: trip?.id,
      tripDescription: trip ? text(this.tripDescription()) : undefined,
      tripMemory: trip ? text(this.tripMemory()) : undefined,
      cashDenominations: denominations.length ? denominations : undefined,
    };

    this.saving.set(true);
    this.saveError.set(null);

    try {
      const existing = this.transaction();
      const result = existing
        ? await this.transactionService.update(existing.id, data)
        : await this.transactionService.add(data);
      this.saving.set(false);
      this.saved.emit(result);
    } catch (err) {
      console.error('Saving the transaction failed', err);
      this.saveError.set('The transaction could not be saved. Please try again.');
      this.saving.set(false);
    }
  }

  tripDateLabel(trip: Trip): string {
    return formatTripDate(trip.startDate) + (trip.endDate ? ` → ${formatTripDate(trip.endDate)}` : ' → ongoing');
  }
}
