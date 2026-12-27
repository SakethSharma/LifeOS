import { Component, OnDestroy, OnInit, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { TransactionService } from '../../../core/services/transaction.service';
import { TripService } from '../../../core/services/trip.service';
import { SettingsService } from '../../../core/services/settings.service';
import { CreditCardService } from '../../../core/services/credit-card.service';
import { BackButtonService } from '../../../core/services/back-button.service';
import {
  CardEntry,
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
import { TRIP_LIFECYCLE_LABELS, checkTripAssignment, formatTripDate, manualTripDefaults, resolveAutoTrip, tripContains } from '../../../core/utilities/trip.util';
import { cleanDenominations, denominationMismatch } from '../../../core/utilities/denomination.util';
import { roundMoney } from '../../../core/utilities/money.util';
import {
  BILL_SOURCE_METHODS,
  CARD_BILL_CATEGORY,
  CARD_REFUND_CATEGORY,
  CREDIT_CARD_METHOD,
  cardEntryType,
  isCardEntry,
  outstandingBefore,
} from '../../../core/utilities/credit-card.util';
import { formatCurrency } from '../../../core/utilities/format.util';
import { ConfirmDialogComponent } from '../confirm-dialog/confirm-dialog.component';
import { SelectComponent, SelectOption } from '../select/select.component';
import { DateFieldComponent } from '../date-field/date-field.component';
import { TimeFieldComponent } from '../time-field/time-field.component';
import { DenominationInputComponent } from '../denomination-input/denomination-input.component';
import { TripDateMismatchDialogComponent } from '../trip-date-mismatch-dialog/trip-date-mismatch-dialog.component';
import type { TripMismatchItem } from '../trip-date-mismatch-dialog/trip-date-mismatch-dialog.component';

/** Card option meaning "keep the card this record already has" (not linked to a registered card). */
const KEEP_CARD = '__keep__';

/**
 * The one add/edit transaction form, used by Transactions, Dashboard, the
 * receipt view and trip pages, so a transaction is always saved the same way
 * and exactly once. The parent renders it while open and removes it on
 * `closed` / `saved`.
 */
@Component({
  selector: 'app-transaction-form-dialog',
  imports: [FormsModule, RouterLink, SelectComponent, DateFieldComponent, TimeFieldComponent, DenominationInputComponent, TripDateMismatchDialogComponent, ConfirmDialogComponent],
  templateUrl: './transaction-form-dialog.component.html',
  styleUrl: './transaction-form-dialog.component.scss',
})
export class TransactionFormDialogComponent implements OnInit, OnDestroy {
  private transactionService = inject(TransactionService);
  private tripService = inject(TripService);
  private settings = inject(SettingsService);
  private creditCards = inject(CreditCardService);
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
  /** With payment method Credit Card: what the user is doing with the card. */
  cardAction = signal<CardEntry | ''>('');
  /** The registered card, or KEEP_CARD to keep the card an edited record already has (not linked to a registered card). */
  cardId = signal('');
  /** Card bill payments: where the money came from (UPI, bank transfer, cash…). */
  billSource = signal('');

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
      label: `${t.title}${this.tripService.lifecycle(t) === 'active' ? '' : ` (${TRIP_LIFECYCLE_LABELS[this.tripService.lifecycle(t)].toLowerCase()})`}`,
    })),
  ]);

  selectedTrip = computed<Trip | null>(() => (this.tripId() ? (this.tripService.get(this.tripId()) ?? null) : null));

  /** Automatic tagging applies only to new transactions not started from a trip page. */
  autoTrip = computed(() => {
    if (this.isEdit() || this.presetTripId()) return { kind: 'none' } as const;
    return resolveAutoTrip(this.tripService.taggableTrips(), this.date(), this.time() || undefined);
  });

  /** Several active trips overlap this date/time and the user hasn't chosen yet. */
  needsTripChoice = computed(() => this.autoTrip().kind === 'ambiguous' && !this.tripTouched());

  autoTagged = computed(() => {
    const auto = this.autoTrip();
    return auto.kind === 'single' && !this.tripTouched() && this.tripId() === auto.trip.id ? auto.trip : null;
  });

  /** Paid in cash (for a card bill, the source it was paid from). */
  isCash = computed(() => isCashPayment(this.isBillPayment() ? this.billSource() : this.paymentMethod()));

  // ---- Credit card ----
  readonly cardActionOptions: SelectOption[] = [
    { value: 'purchase', label: 'Making a Credit Card Purchase' },
    { value: 'bill_payment', label: 'Paying Credit Card Bill' },
    { value: 'refund', label: 'Refund credited to the card' },
  ];

  readonly billSourceOptions: SelectOption[] = BILL_SOURCE_METHODS.map((m) => ({ value: m, label: m }));

  isCardMethod = computed(() => this.paymentMethod() === CREDIT_CARD_METHOD);
  /** The card entry being recorded, if any. */
  activeCardAction = computed<CardEntry | null>(() => (this.isCardMethod() && this.cardAction() ? (this.cardAction() as CardEntry) : null));
  isBillPayment = computed(() => this.activeCardAction() === 'bill_payment');

  /**
   * A Credit Card record saved before card tracking: it keeps its original
   * meaning (an ordinary expense) unless the user chooses what it was.
   */
  legacyCardRecord = computed(() => {
    const tx = this.transaction();
    return !!tx && tx.paymentMethod === CREDIT_CARD_METHOD && !isCardEntry(tx);
  });

  /** Active registered cards, plus the edited record's own card when it is archived or not linked. */
  cardOptions = computed<SelectOption[]>(() => {
    const options: SelectOption[] = this.creditCards.activeCards().map((c) => ({ value: c.id, label: c.name }));
    const tx = this.transaction();
    if (tx && isCardEntry(tx)) {
      const card = tx.cardId ? this.creditCards.byId().get(tx.cardId) : undefined;
      if (card?.archived) options.push({ value: card.id, label: `${card.name} (archived)` });
      else if (!card) options.push({ value: KEEP_CARD, label: `${tx.cardName || 'Unknown card'} (not linked to a registered card)` });
    }
    return options;
  });

  hasCards = computed(() => this.cardOptions().length > 0);

  private selectedCardRef = computed<{ cardId?: string; cardName?: string } | null>(() => {
    const id = this.cardId();
    if (!id) return null;
    if (id === KEEP_CARD) {
      const tx = this.transaction();
      return tx ? { cardId: tx.cardId, cardName: tx.cardName } : null;
    }
    const card = this.creditCards.byId().get(id);
    return card ? { cardId: card.id, cardName: card.name } : null;
  });

  cardHint = computed(() => {
    switch (this.activeCardAction()) {
      case 'purchase':
        return 'Credit card spending: added to this card\'s outstanding and lowers its available credit. Not taken from your bank or cash balance, and not an ordinary expense.';
      case 'bill_payment':
        return 'Taken from your bank or cash balance and lowers this card\'s outstanding. Not counted as an expense: the purchases it pays for were already counted.';
      case 'refund':
        return 'Lowers this card\'s outstanding and raises its available credit. Not added to your bank or cash balance.';
      default:
        return this.legacyCardRecord()
          ? 'Saved before card tracking, so it counts as an ordinary expense paid from your balance, as before. Choose what it was to move it to credit card finance.'
          : '';
    }
  });

  /** "Credit Card Bills" picked with another payment method: explain how to record a card bill instead. */
  cardBillCategoryHint = computed(
    () => this.type() === 'expense' && this.category() === CARD_BILL_CATEGORY && !this.isCardMethod(),
  );

  /** Bill payment above the card's outstanding: waiting for the user to confirm or change it. */
  excessPayment = signal<{ title: string; message: string } | null>(null);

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
      if (isCardEntry(tx)) {
        const entry = tx.cardEntry as CardEntry;
        this.paymentMethod.set(CREDIT_CARD_METHOD);
        this.cardAction.set(entry);
        if (entry === 'bill_payment') this.billSource.set(tx.paymentMethod && tx.paymentMethod !== CREDIT_CARD_METHOD ? tx.paymentMethod : '');
        const card = tx.cardId ? this.creditCards.byId().get(tx.cardId) : undefined;
        this.cardId.set(card ? card.id : KEEP_CARD);
      }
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
    // A card action implies the type (purchase/bill: expense, refund: income): choose again if it no longer fits.
    const action = this.cardAction();
    if (action && cardEntryType(action) !== type) this.cardAction.set('');
    if (!this.categoryOptions().some((o) => o.value === this.category())) {
      this.category.set('');
    }
  }

  choosePaymentMethod(method: string): void {
    this.paymentMethod.set(method);
    if (method !== CREDIT_CARD_METHOD) this.cardAction.set('');
  }

  chooseCardAction(value: string): void {
    const action = value as CardEntry | '';
    this.cardAction.set(action);
    if (!action) return;
    this.setType(cardEntryType(action));
    this.cardAction.set(action);
    if (action === 'bill_payment') this.category.set(CARD_BILL_CATEGORY);
    else if (action === 'refund' && !this.category()) this.category.set(CARD_REFUND_CATEGORY);
    else if (action === 'purchase' && this.category() === CARD_BILL_CATEGORY && this.transaction()?.cardEntry === 'bill_payment') this.category.set('');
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
    if (!this.category() && !this.isBillPayment()) errors['category'] = 'Category is required';
    // A card bill gets a description from its card when left empty.
    if (!this.description().trim() && !this.isBillPayment()) errors['description'] = 'Description is required';
    if (this.isCardMethod() && !this.cardAction() && !this.legacyCardRecord()) {
      errors['cardAction'] = 'Choose what you are doing with the credit card.';
    }
    if (this.activeCardAction() && !this.selectedCardRef()) {
      errors['cardId'] = this.hasCards()
        ? 'Choose the credit card.'
        : 'Add this card in Settings → Credit Cards first, then choose it here.';
    }
    if (this.isBillPayment() && !this.billSource()) errors['billSource'] = 'Choose where the payment came from (bank, UPI, cash…).';
    if (this.needsTripChoice()) errors['trip'] = 'This date falls in more than one active trip. Choose the trip (or "No trip").';

    if (this.isCash() && this.showDenominations()) {
      const mismatch = denominationMismatch(this.denominations(), amount);
      if (mismatch) errors['denominations'] = mismatch;
    }

    this.errors.set(errors);
    return Object.keys(errors).length === 0;
  }

  /** A manual trip choice dated outside that trip: waiting for "Continue and Assign" or Cancel. */
  tripMismatch = signal<TripMismatchItem | null>(null);

  async save(options: { confirmedTripMove?: boolean; confirmedExcess?: boolean } = {}): Promise<void> {
    if (this.saving() || !this.validate()) return;

    const action = this.activeCardAction();
    const cardRef = action ? this.selectedCardRef() : null;

    // A bill payment above what is recorded as owed on the card: confirm first.
    if (action === 'bill_payment' && cardRef && !options.confirmedExcess) {
      const owed = outstandingBefore(cardRef, this.creditCards.cards(), this.transactionService.transactions(), this.transaction()?.id ?? null);
      const amount = roundMoney(Number(this.amount()));
      if (amount > owed) {
        const money = (v: number) => formatCurrency(v, this.symbol());
        const name = cardRef.cardName ?? 'this card';
        this.pendingSaveOptions = options;
        this.excessPayment.set({
          title: 'Payment is more than the outstanding',
          message:
            `${money(amount)} is ${money(roundMoney(amount - owed))} more than the ${money(owed)} recorded as outstanding on ${name}. ` +
            'Save it if that is right (for example dues from before you started recording): the card\'s outstanding shows as ' +
            `${money(0)} with a credit balance of ${money(roundMoney(amount - owed))}, and nothing is counted as spending. Otherwise go back and change the amount.`,
        });
        return;
      }
    }

    const trip = this.selectedTrip();
    let date = this.date();
    let time = this.time();

    // Assigning a trip by hand (a different trip than the record had, or the
    // trip this was started from) to a transaction dated outside it: ask first.
    const originalTripId = this.transaction()?.tripId ?? '';
    if (trip && date && this.tripTouched() && trip.id !== originalTripId) {
      const check = checkTripAssignment(trip, { date, time: time || undefined });
      if (check.mismatch) {
        if (!options.confirmedTripMove) {
          this.tripMismatch.set({ description: this.description().trim(), current: check.current, proposed: check.proposed });
          return;
        }
        ({ date, time } = check.proposed);
      }
    }

    if (trip && !date) {
      ({ date } = manualTripDefaults(trip));
      time = time || manualTripDefaults(trip).time;
    }

    const denominations = this.isCash() && this.showDenominations() ? cleanDenominations(this.denominations()) : [];
    const text = (value: string) => value.trim() || undefined;
    const type: TransactionType = action ? cardEntryType(action) : this.type();
    const description = this.description().trim() || (action === 'bill_payment' ? `${cardRef?.cardName ?? 'Credit card'} bill payment` : '');

    // Every optional key is present so that clearing a field in an edit removes it.
    const data: NewTransaction = {
      type,
      amount: roundMoney(Number(this.amount())),
      category: action === 'bill_payment' ? CARD_BILL_CATEGORY : this.category(),
      date,
      time: time || undefined,
      description,
      merchant: text(this.merchant()),
      paymentMethod: (action === 'bill_payment' ? this.billSource() : this.paymentMethod()) || undefined,
      notes: text(this.notes()) ?? (this.notesNeeded() ? NOTES_NEEDED : undefined),
      specialNotes: text(this.specialNotes()),
      tripId: trip?.id,
      tripDescription: trip ? text(this.tripDescription()) : undefined,
      tripMemory: trip ? text(this.tripMemory()) : undefined,
      cashDenominations: denominations.length ? denominations : undefined,
      cardEntry: action ?? undefined,
      cardId: cardRef?.cardId,
      cardName: cardRef?.cardName,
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

  private pendingSaveOptions: { confirmedTripMove?: boolean } = {};
  /** Set once the user confirmed an excess payment, so the trip-date question that may follow doesn't ask again. */
  private excessConfirmed = false;

  /** Save the bill payment above the outstanding, as confirmed. */
  async confirmExcess(): Promise<void> {
    this.excessPayment.set(null);
    this.excessConfirmed = true;
    await this.save({ ...this.pendingSaveOptions, confirmedExcess: true });
  }

  /** Change the amount instead: nothing is saved. */
  cancelExcess(): void {
    this.excessPayment.set(null);
  }

  /** Cancel: nothing is assigned and the date/time stay as they were. */
  cancelTripMismatch(): void {
    this.tripMismatch.set(null);
    this.excessConfirmed = false;
  }

  /** Continue and Assign: save with the trip start as the new date/time. */
  async confirmTripMismatch(): Promise<void> {
    const pending = this.tripMismatch();
    if (!pending) return;
    this.tripMismatch.set(null);
    this.date.set(pending.proposed.date);
    this.time.set(pending.proposed.time);
    await this.save({ confirmedTripMove: true, confirmedExcess: this.excessConfirmed });
  }

  tripDateLabel(trip: Trip): string {
    return formatTripDate(trip.startDate) + (trip.endDate ? ` → ${formatTripDate(trip.endDate)}` : ' → ongoing');
  }
}
