import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { TripService } from '../../../core/services/trip.service';
import { TransactionService } from '../../../core/services/transaction.service';
import { SettingsService } from '../../../core/services/settings.service';
import { ThemeService } from '../../../core/services/theme.service';
import { AiService } from '../../../core/services/ai.service';
import { InsightsService } from '../../../core/services/insights.service';
import type { Trip, TripAccount, TripBalanceEntry } from '../../../core/models/trip.model';
import type { DenominationCount, Transaction } from '../../../core/models/transaction.model';
import type { AiErrorAction, AiErrorView } from '../../../core/ai/ai-errors';
import { describeAiError, toAiErrorCode } from '../../../core/ai/ai-errors';
import { AI_CONNECT_FRAGMENT, AI_SETUP_ROUTE } from '../../../core/ai/ai-provider-guides';
import { TRIP_LIFECYCLE_LABELS, checkTripAssignment, formatTripDate, tripInterval, validateTransfer } from '../../../core/utilities/trip.util';
import type { TripLifecycle } from '../../../core/utilities/trip.util';
import { formatCurrency, formatDateDisplay, formatTime12, toDateString } from '../../../core/utilities/format.util';
import { categoryColor } from '../../../core/utilities/category-colors';
import { generateId } from '../../../core/repositories/transaction.repository';
import { CollapsibleSectionComponent } from '../../../shared/components/collapsible-section/collapsible-section.component';
import { ConfirmDialogComponent } from '../../../shared/components/confirm-dialog/confirm-dialog.component';
import { EmptyStateComponent } from '../../../shared/components/empty-state/empty-state.component';
import { AiStatusCardComponent } from '../../../shared/components/ai-status-card/ai-status-card.component';
import { DenominationInputComponent } from '../../../shared/components/denomination-input/denomination-input.component';
import { DateFieldComponent } from '../../../shared/components/date-field/date-field.component';
import { TimeFieldComponent } from '../../../shared/components/time-field/time-field.component';
import { TransactionFormDialogComponent } from '../../../shared/components/transaction-form-dialog/transaction-form-dialog.component';
import { CurrencyFormatPipe } from '../../../shared/pipes/currency-format.pipe';
import { TripFormDialogComponent } from '../trip-form-dialog/trip-form-dialog.component';
import { TripDateMismatchDialogComponent } from '../../../shared/components/trip-date-mismatch-dialog/trip-date-mismatch-dialog.component';
import type { TripMismatchItem } from '../../../shared/components/trip-date-mismatch-dialog/trip-date-mismatch-dialog.component';
import { BackButtonService } from '../../../core/services/back-button.service';

type Confirm =
  | { kind: 'delete-trip' }
  | { kind: 'delete-entry'; entry: TripBalanceEntry }
  | { kind: 'untag'; tx: Transaction }
  | { kind: 'delete-memory'; id: string };

type MoneyDialog = { kind: 'transfer' } | { kind: 'adjust' };

const ACCOUNT_LABEL: Record<TripAccount, string> = { cash: 'Cash', online: 'Online / UPI' };

@Component({
  selector: 'app-trip-detail',
  imports: [
    FormsModule,
    RouterLink,
    CollapsibleSectionComponent,
    ConfirmDialogComponent,
    EmptyStateComponent,
    AiStatusCardComponent,
    DenominationInputComponent,
    DateFieldComponent,
    TimeFieldComponent,
    TransactionFormDialogComponent,
    TripFormDialogComponent,
    TripDateMismatchDialogComponent,
    CurrencyFormatPipe,
  ],
  templateUrl: './trip-detail.component.html',
  styleUrl: './trip-detail.component.scss',
})
export class TripDetailComponent {
  private tripService = inject(TripService);
  private transactionService = inject(TransactionService);
  private settings = inject(SettingsService);
  private theme = inject(ThemeService);
  private ai = inject(AiService);
  private insights = inject(InsightsService);
  private router = inject(Router);
  private backButton = inject(BackButtonService);

  /** Route parameter (/trips/:id). */
  id = input.required<string>();

  symbol = this.settings.currencySymbol;
  currencyCode = computed(() => this.settings.settings()?.currency ?? 'INR');
  loaded = this.tripService.loaded;
  trip = computed(() => this.tripService.get(this.id()));
  /** Upcoming / active / completed, from the trip's dates (see tripLifecycle). */
  phase = computed<TripLifecycle>(() => {
    const trip = this.trip();
    return trip ? this.tripService.lifecycle(trip) : 'active';
  });
  readonly lifecycleLabels = TRIP_LIFECYCLE_LABELS;

  readonly accountLabel = ACCOUNT_LABEL;

  // Sections (collapsible where useful; the analysis starts collapsed).
  aboutOpen = signal(true);
  balancesOpen = signal(true);
  txOpen = signal(true);
  analysisOpen = signal(false);
  itineraryOpen = signal(true);
  memoriesOpen = signal(true);
  linksOpen = signal(true);
  aiOpen = signal(true);

  f = computed(() => {
    const trip = this.trip();
    this.transactionService.transactions();
    this.tripService.ledger();
    return trip ? this.tripService.financials(trip) : null;
  });

  tripTransactions = computed(() => {
    const id = this.id();
    return this.transactionService
      .transactions()
      .filter((t) => t.tripId === id)
      .sort((a, b) => `${b.date}${b.time ?? ''}${b.createdAt}`.localeCompare(`${a.date}${a.time ?? ''}${a.createdAt}`));
  });

  ledger = computed(() => {
    this.tripService.ledger();
    return [...this.tripService.ledgerFor(this.id())].sort((a, b) =>
      `${b.date}${b.time ?? ''}${b.createdAt}`.localeCompare(`${a.date}${a.time ?? ''}${a.createdAt}`),
    );
  });

  maxCategory = computed(() => Math.max(1, ...(this.f()?.categories.map((c) => c.amount) ?? [0])));
  maxDaily = computed(() => Math.max(1, ...(this.f()?.daily.map((d) => d.amount) ?? [0])));

  // ---- Dialog and toast state ----
  editingTrip = signal(false);
  addingTx = signal(false);
  editingTx = signal<Transaction | null>(null);
  confirm = signal<Confirm | null>(null);
  busy = signal(false);
  message = signal<{ text: string; tone: 'ok' | 'error' } | null>(null);
  private messageTimer: ReturnType<typeof setTimeout> | null = null;

  // Link existing transactions.
  linking = signal(false);
  linkSearch = signal('');
  linkSelected = signal<ReadonlySet<string>>(new Set());
  linkShowAll = signal(false);
  private unregisterLinkBack: (() => void) | null = null;

  // Transfer / adjustment dialog.
  moneyDialog = signal<MoneyDialog | null>(null);
  moneyFrom = signal<TripAccount>('online');
  moneyAccount = signal<TripAccount>('cash');
  moneyDirection = signal<'add' | 'remove'>('add');
  moneyAmount = signal<number | null>(null);
  moneyDate = signal('');
  moneyTime = signal('');
  moneyNote = signal('');
  moneyDenoms = signal<DenominationCount[]>([]);
  moneyShowDenoms = signal(false);
  moneyError = signal<string | null>(null);
  private unregisterMoneyBack: (() => void) | null = null;

  // Counted balances (reconciliation).
  countedCash = signal<number | null>(null);
  countedOnline = signal<number | null>(null);

  // Memory points.
  newMemory = signal('');

  // AI summary.
  aiBusy = signal(false);
  aiError = signal<AiErrorView | null>(null);
  aiConnected = this.ai.isConnected;
  aiStale = computed(() => {
    const trip = this.trip();
    this.transactionService.transactions();
    this.tripService.ledger();
    return !!trip?.aiSummary && trip.aiSummary.dataFingerprint !== this.insights.tripFingerprint(trip);
  });

  constructor() {
    // Keep the counted-balance inputs in step with the saved values.
    effect(() => {
      const trip = this.trip();
      untracked(() => {
        this.countedCash.set(trip?.finalCashActual ?? null);
        this.countedOnline.set(trip?.finalOnlineActual ?? null);
      });
    });
  }

  // ---- Formatting ----
  tripDate = formatTripDate;
  dateDisplay = (d: string) => formatDateDisplay(d);
  time12 = formatTime12;
  money = (n: number) => formatCurrency(n, this.symbol());

  catColor(category: string): string {
    return categoryColor(category, this.theme.isDark());
  }

  entryText(e: TripBalanceEntry): string {
    if (e.kind === 'transfer') return `${ACCOUNT_LABEL[e.from ?? 'online']} → ${ACCOUNT_LABEL[e.to ?? 'cash']}`;
    return `${e.direction === 'remove' ? 'Removed from' : 'Added to'} ${ACCOUNT_LABEL[e.account ?? 'cash']}`;
  }

  isUrl(value: string): boolean {
    return /^https?:\/\//i.test(value);
  }

  // ---- Trip actions ----
  async onTripSaved(): Promise<void> {
    this.editingTrip.set(false);
    this.toast('Trip updated');
  }

  async endTrip(): Promise<void> {
    await this.run(() => this.tripService.endTrip(this.id()), 'Trip ended. You can reopen it any time.');
  }

  async reopenTrip(): Promise<void> {
    await this.run(() => this.tripService.reopenTrip(this.id()), 'Trip reopened');
  }

  async onConfirm(): Promise<void> {
    const c = this.confirm();
    this.confirm.set(null);
    if (!c) return;

    switch (c.kind) {
      case 'delete-trip':
        if (await this.run(() => this.tripService.delete(this.id()))) {
          void this.router.navigate(['/trips']);
        }
        break;
      case 'delete-entry':
        await this.run(() => this.tripService.deleteEntry(c.entry.id), 'Balance entry deleted');
        break;
      case 'untag':
        await this.run(() => this.transactionService.setTrip([c.tx.id], null), 'Removed from this trip. The transaction is kept.');
        break;
      case 'delete-memory': {
        const trip = this.trip();
        if (trip) {
          await this.run(() => this.tripService.update(trip.id, { memories: trip.memories.filter((m) => m.id !== c.id) }));
        }
        break;
      }
    }
  }

  confirmTitle(): string {
    switch (this.confirm()?.kind) {
      case 'delete-trip':
        return 'Delete trip?';
      case 'delete-entry':
        return 'Delete balance entry?';
      case 'untag':
        return 'Remove from trip?';
      default:
        return 'Delete memory?';
    }
  }

  confirmMessage(): string {
    const c = this.confirm();
    switch (c?.kind) {
      case 'delete-trip':
        return `"${this.trip()?.title}" and its balance history will be deleted. Its ${this.tripTransactions().length} transaction(s) are kept and simply no longer belong to a trip.`;
      case 'delete-entry':
        return 'Balances will be recalculated without it.';
      case 'untag':
        return `"${c.tx.description}" stays in your transactions; it will no longer count towards this trip.`;
      default:
        return 'This memory point will be removed.';
    }
  }

  // ---- Transactions ----
  onTxSaved(tx: Transaction): void {
    const wasEdit = !!this.editingTx();
    this.addingTx.set(false);
    this.editingTx.set(null);
    this.toast(tx.tripId === this.id() ? (wasEdit ? 'Transaction updated' : 'Added to this trip') : 'Saved. It is no longer tagged to this trip.');
  }

  openTx(tx: Transaction): void {
    void this.router.navigate(['/transactions', tx.id]);
  }

  /** Candidates to link: by default untagged transactions dated within the trip; optionally all untagged ones. */
  linkCandidates = computed(() => {
    const trip = this.trip();
    if (!trip) return [];
    const term = this.linkSearch().trim().toLowerCase();
    const { start, end } = tripInterval(trip);
    const from = toDateString(new Date(start));
    const to = end === null ? '9999-12-31' : toDateString(new Date(end));
    return this.transactionService
      .transactions()
      .filter((t) => t.tripId !== trip.id)
      .filter((t) => this.linkShowAll() || (!t.tripId && t.date >= from && t.date <= to))
      .filter(
        (t) =>
          !term ||
          [t.description, t.category, t.merchant ?? '', String(t.amount)].some((v) => v.toLowerCase().includes(term)),
      )
      .sort((a, b) => `${b.date}${b.time ?? ''}`.localeCompare(`${a.date}${a.time ?? ''}`))
      .slice(0, 200);
  });

  tripTitle(id: string | undefined): string | null {
    return id ? (this.tripService.get(id)?.title ?? null) : null;
  }

  openLink(): void {
    this.linkSelected.set(new Set());
    this.linkSearch.set('');
    this.linkShowAll.set(false);
    this.linking.set(true);
    this.unregisterLinkBack = this.backButton.register(() => this.closeLink());
  }

  closeLink(): void {
    this.linking.set(false);
    this.unregisterLinkBack?.();
    this.unregisterLinkBack = null;
  }

  toggleLink(id: string): void {
    this.linkSelected.update((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Selected transactions dated outside the trip, waiting for the user's confirmation. */
  linkMismatch = signal<{ ids: string[]; items: TripMismatchItem[]; retime: Map<string, { date: string; time: string }> } | null>(null);

  /**
   * Links the selected transactions. Any dated outside the trip are not
   * assigned until the user confirms moving them to the trip start.
   */
  async linkSelectedTransactions(): Promise<void> {
    const trip = this.trip();
    const ids = [...this.linkSelected()];
    if (!trip || ids.length === 0) return;
    const byId = this.transactionService.byId();
    const items: TripMismatchItem[] = [];
    const retime = new Map<string, { date: string; time: string }>();
    for (const id of ids) {
      const tx = byId.get(id);
      if (!tx) continue;
      const check = checkTripAssignment(trip, tx);
      if (check.mismatch) {
        items.push({ description: tx.description, current: check.current, proposed: check.proposed });
        retime.set(id, check.proposed);
      }
    }
    if (items.length) {
      this.linkMismatch.set({ ids, items, retime });
      return;
    }
    if (await this.run(() => this.transactionService.setTrip(ids, trip.id), `${ids.length} transaction(s) added to this trip`)) {
      this.closeLink();
    }
  }

  /** "Continue and Assign": assign all selected, moving the out-of-range ones to the trip start. */
  async confirmLinkMismatch(): Promise<void> {
    const pending = this.linkMismatch();
    if (!pending) return;
    const moved = pending.retime.size;
    const ok = await this.run(
      () => this.transactionService.setTrip(pending.ids, this.id(), pending.retime),
      `${pending.ids.length} transaction(s) added to this trip${moved ? ` (${moved} moved to the trip start)` : ''}`,
    );
    if (ok) {
      this.linkMismatch.set(null);
      this.closeLink();
    }
  }

  // ---- Balances ----
  openMoney(kind: 'transfer' | 'adjust'): void {
    this.moneyDialog.set({ kind });
    this.moneyFrom.set('online');
    this.moneyAccount.set('cash');
    this.moneyDirection.set('add');
    this.moneyAmount.set(null);
    this.moneyDate.set(toDateString(new Date()));
    this.moneyTime.set('');
    this.moneyNote.set('');
    this.moneyDenoms.set([]);
    this.moneyShowDenoms.set(false);
    this.moneyError.set(null);
    this.unregisterMoneyBack = this.backButton.register(() => this.closeMoney());
  }

  closeMoney(): void {
    this.moneyDialog.set(null);
    this.unregisterMoneyBack?.();
    this.unregisterMoneyBack = null;
  }

  /** Cash denominations apply when cash is received (online → cash). */
  moneyCashReceived = computed(() => this.moneyDialog()?.kind === 'transfer' && this.moneyFrom() === 'online');

  async saveMoney(): Promise<void> {
    const dialog = this.moneyDialog();
    const f = this.f();
    if (!dialog || !f) return;
    const amount = Number(this.moneyAmount());
    if (!(amount > 0)) {
      this.moneyError.set('Enter an amount greater than 0.');
      return;
    }
    const details = { date: this.moneyDate(), time: this.moneyTime(), note: this.moneyNote() };

    if (dialog.kind === 'transfer') {
      const problem = validateTransfer(f, this.moneyFrom(), amount);
      if (problem) {
        this.moneyError.set(problem);
        return;
      }
    }

    this.busy.set(true);
    this.moneyError.set(null);
    try {
      if (dialog.kind === 'transfer') {
        await this.tripService.transfer(this.id(), this.moneyFrom(), amount, {
          ...details,
          ...(this.moneyCashReceived() ? { cashDenominations: this.moneyDenoms() } : {}),
        });
        this.toast('Transfer recorded. It is not counted as spending.');
      } else {
        await this.tripService.adjust(this.id(), this.moneyAccount(), this.moneyDirection(), amount, details);
        this.toast('Balance adjusted');
      }
      this.closeMoney();
    } catch (e) {
      console.error(e);
      this.moneyError.set(e instanceof Error ? e.message : 'Could not save. Please try again.');
    } finally {
      this.busy.set(false);
    }
  }

  async saveCounted(): Promise<void> {
    const cash = this.countedCash();
    const online = this.countedOnline();
    const valid = (v: number | null) => v === null || (Number.isFinite(Number(v)) && Number(v) >= 0);
    if (!valid(cash) || !valid(online)) {
      this.toast('Counted balances cannot be negative.', 'error');
      return;
    }
    const patch: Partial<Trip> = {
      finalCashActual: cash === null || (cash as unknown) === '' ? undefined : Number(cash),
      finalOnlineActual: online === null || (online as unknown) === '' ? undefined : Number(online),
    };
    await this.run(() => this.tripService.update(this.id(), patch), 'Counted balances saved');
  }

  // ---- Memories ----
  async addMemory(): Promise<void> {
    const text = this.newMemory().trim();
    const trip = this.trip();
    if (!text || !trip) return;
    const memories = [...trip.memories, { id: generateId(), text: text.slice(0, 500), createdAt: new Date().toISOString() }];
    if (await this.run(() => this.tripService.update(trip.id, { memories }))) {
      this.newMemory.set('');
    }
  }

  // ---- AI summary ----
  async generateSummary(): Promise<void> {
    const trip = this.trip();
    if (!trip || this.aiBusy()) return;
    this.aiBusy.set(true);
    this.aiError.set(null);
    try {
      await this.insights.generateTripSummary(trip);
    } catch (err) {
      const code = toAiErrorCode(err);
      if (code !== 'CANCELLED') this.aiError.set(describeAiError(code));
    } finally {
      this.aiBusy.set(false);
    }
  }

  async onAiAction(action: AiErrorAction): Promise<void> {
    if (action === 'retry') {
      await this.generateSummary();
    } else if (action === 'billing') {
      this.ai.openBillingPage();
    } else {
      await this.router.navigate([AI_SETUP_ROUTE], { fragment: AI_CONNECT_FRAGMENT });
    }
  }

  connectAi(): void {
    void this.router.navigate([AI_SETUP_ROUTE], { fragment: AI_CONNECT_FRAGMENT });
  }

  // ---- Helpers ----
  private async run(action: () => Promise<unknown>, success?: string): Promise<boolean> {
    this.busy.set(true);
    try {
      await action();
      if (success) this.toast(success);
      return true;
    } catch (e) {
      console.error(e);
      this.toast(e instanceof Error && e.message ? e.message : 'Something went wrong. Please try again.', 'error');
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  private toast(text: string, tone: 'ok' | 'error' = 'ok'): void {
    this.message.set({ text, tone });
    if (this.messageTimer) clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => this.message.set(null), tone === 'error' ? 6000 : 3500);
  }
}
