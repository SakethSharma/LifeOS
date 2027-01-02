import {
  Component,
  ElementRef,
  OnDestroy,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  Injector,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { TransactionService } from "../../core/services/transaction.service";
import { TripService } from "../../core/services/trip.service";
import { SettingsService } from "../../core/services/settings.service";
import { CreditCardService } from "../../core/services/credit-card.service";
import { cardLabel, isCardBillPayment, isCardPurchase, isCardRefund } from "../../core/utilities/credit-card.util";
import { BackButtonService } from "../../core/services/back-button.service";
import {
  Transaction,
  EXPENSE_CATEGORIES,
  INCOME_CATEGORIES,
  PAYMENT_METHODS,
} from "../../core/models/transaction.model";
import {
  PAYMENT_NOT_SET,
  PageCursor,
  TransactionQuery,
  TransactionSort,
  activeFilterCount,
  emptyTransactionQuery,
  matchesTransactionQuery,
} from "../../core/utilities/transaction-query";
import { monthBounds } from "../../core/utilities/date.util";
import { formatTime12 } from "../../core/utilities/format.util";
import { formatDayMonYear, formatTripRange } from "../../core/utilities/trip.util";
import { SelectComponent, type SelectOption } from "../../shared/components/select/select.component";
import { EmptyStateComponent } from "../../shared/components/empty-state/empty-state.component";
import { PageHeaderComponent } from "../../shared/components/page-header/page-header.component";
import { ConfirmDialogComponent } from "../../shared/components/confirm-dialog/confirm-dialog.component";
import { DateFieldComponent } from "../../shared/components/date-field/date-field.component";
import { TransactionFormDialogComponent } from "../../shared/components/transaction-form-dialog/transaction-form-dialog.component";
import { CurrencyFormatPipe } from "../../shared/pipes/currency-format.pipe";
import { DateFormatPipe } from "../../shared/pipes/date-format.pipe";

export const PAGE_SIZE = 10;
const SEARCH_DEBOUNCE_MS = 200;

interface ChipOption {
  value: string;
  label: string;
}

import { needsNotes } from "../../core/models/transaction.model";
@Component({
  selector: "app-transactions",
  templateUrl: "./transactions.component.html",
  styleUrl: "./transactions.component.scss",
  imports: [
    FormsModule,
    RouterLink,
    EmptyStateComponent,
    PageHeaderComponent,
    ConfirmDialogComponent,
    DateFieldComponent,
    TransactionFormDialogComponent,
    SelectComponent,
    CurrencyFormatPipe,
    DateFormatPipe,
  ],
})
export class TransactionsComponent implements OnInit, OnDestroy {
  private transactionService = inject(TransactionService);
  private tripService = inject(TripService);
  private settingsService = inject(SettingsService);
  private creditCards = inject(CreditCardService);
  private backButton = inject(BackButtonService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private injector = inject(Injector);

  private sentinel = viewChild<ElementRef<HTMLElement>>("sentinel");

  // ---- Search placeholder (scrolls when wider than the field) -----------------------
  readonly searchPlaceholder = "Search description, amount, notes, merchant, trip…";
  private placeholderBox = viewChild<ElementRef<HTMLElement>>("placeholderBox");
  private placeholderText = viewChild<ElementRef<HTMLElement>>("placeholderText");
  private placeholderObserver: ResizeObserver | null = null;
  /** How far (px) the placeholder must slide to show its end; 0 when it fits. */
  readonly placeholderShift = signal(0);
  /** One slide, at a readable ~30 px/s (pauses at both ends are part of the animation). */
  readonly placeholderDuration = computed(() => Math.max(4, this.placeholderShift() / 30 + 2));
  private observer: IntersectionObserver | null = null;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Increases on every reset, so answers to an outdated query are dropped. */
  private generation = 0;

  readonly allTransactions = this.transactionService.transactions;
  symbol = this.settingsService.currencySymbol;
  tripTitles = this.tripService.titles;
  trips = this.tripService.trips;

  // ---- Query --------------------------------------------------------------------
  /** Text in the search box (applied after a short pause). */
  searchInput = signal("");
  private appliedSearch = signal("");
  /** Filters in effect (search excluded). */
  filters = signal<TransactionQuery>(emptyTransactionQuery());
  query = computed<TransactionQuery>(() => ({ ...this.filters(), search: this.appliedSearch() }));
  filterCount = computed(() => activeFilterCount(this.filters()));

  // ---- Drawer (edits a draft; Apply commits it) -------------------------------------
  drawerOpen = signal(false);
  draft = signal<TransactionQuery>(emptyTransactionQuery());

  readonly typeOptions: ChipOption[] = [
    { value: "expense", label: "Expense" },
    { value: "income", label: "Income" },
  ];
  readonly categoryOptions: ChipOption[] = [
    ...EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c })),
    ...INCOME_CATEGORIES.filter((c) => !(EXPENSE_CATEGORIES as readonly string[]).includes(c)).map((c) => ({ value: c, label: `${c} (income)` })),
  ];
  readonly paymentOptions: ChipOption[] = [
    ...PAYMENT_METHODS.map((p) => ({ value: p, label: p })),
    { value: PAYMENT_NOT_SET, label: "Not set" },
  ];
  readonly sortOptions: { value: TransactionSort; label: string }[] = [
    { value: "date-desc", label: "Newest" },
    { value: "date-asc", label: "Oldest" },
    { value: "amount-desc", label: "Amount ↓" },
    { value: "amount-asc", label: "Amount ↑" },
  ];

  // ---- Paged list -----------------------------------------------------------------
  items = signal<Transaction[]>([]);
  private cursor: PageCursor | null = null;
  loadingPage = signal(false);
  done = signal(false);
  pageError = signal<string | null>(null);
  initialLoad = signal(true);

  /** Matching total, from the in-memory list every view already shares. */
  matchCount = computed(() => {
    const q = this.query();
    const titles = this.tripTitles();
    return this.allTransactions().filter((t) => matchesTransactionQuery(t, q, titles)).length;
  });

  // ---- Dialogs -------------------------------------------------------------------
  formOpen = signal(false);
  editing = signal<Transaction | null>(null);
  readonly needsNotes = needsNotes;

  /** "Card · HDFC Millennia", "Card bill · …", "Card refund · …" for credit card entries. */
  cardBadge(tx: Transaction): string | null {
    const kind = isCardPurchase(tx) ? "Card" : isCardBillPayment(tx) ? "Card bill" : isCardRefund(tx) ? "Card refund" : null;
    return kind ? `${kind} · ${cardLabel(tx, this.creditCards.byId())}` : null;
  }
  deleting = signal<Transaction | null>(null);
  highlightId = signal<string | null>(null);
  toast = signal<string | null>(null);

  /** Summary chips for filters in effect. */
  filterSummary = computed(() => {
    const f = this.filters();
    const parts: string[] = [];
    if (f.dateFrom || f.dateTo) {
      parts.push(`${f.dateFrom ? formatDayMonYear(f.dateFrom) : "…"} → ${f.dateTo ? formatDayMonYear(f.dateTo) : "…"}`);
    }
    if (f.types.length === 1) parts.push(f.types[0] === "income" ? "Income" : "Expense");
    if (f.categories.length) parts.push(countLabel(f.categories, "categories"));
    if (f.paymentMethods.length) parts.push(countLabel(f.paymentMethods.map((p) => (p === PAYMENT_NOT_SET ? "Not set" : p)), "payment methods"));
    if (f.notesNeeded) parts.push("Needs notes");
    if (f.tripFilterEnabled) {
      parts.push(f.tripIds.length ? countLabel(f.tripIds.map((id) => this.tripTitles().get(id) ?? "Trip"), "trips") : "All trips");
    }
    return parts;
  });

  constructor() {
    // Any change to the query, or to the stored data, restarts the list from
    // page one (keeping as many rows as were already shown after a data change).
    effect(() => {
      const q = this.query();
      const version = this.transactionService.version();
      untracked(() => void this.reset(q, version));
    });

    // Android Back closes the drawer first.
    effect((onCleanup) => {
      if (this.drawerOpen()) {
        onCleanup(this.backButton.register(() => this.closeDrawer()));
      }
    });

    // Re-measure the placeholder whenever the field's width changes.
    afterNextRender(() => {
      const box = this.placeholderBox()?.nativeElement;
      if (!box || typeof ResizeObserver === "undefined") return;
      this.placeholderObserver = new ResizeObserver(() => this.measurePlaceholder());
      this.placeholderObserver.observe(box);
      this.measurePlaceholder();
    });
  }

  private lastQuery: TransactionQuery | null = null;

  ngOnInit(): void {
    const params = this.route.snapshot.queryParamMap;
    const next = emptyTransactionQuery();
    const month = params.get("month");
    const bounds = month ? monthBounds(month) : null;

    if (bounds) {
      next.dateFrom = bounds.from;
      next.dateTo = bounds.to;
    }
    const from = params.get("from");
    const to = params.get("to");
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) next.dateFrom = from;
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) next.dateTo = to;
    if (params.get("notes") === "needed") next.notesNeeded = true;
    const trip = params.get("trip");
    if (trip) {
      next.tripFilterEnabled = true;
      next.tripIds = [trip];
    }
    this.filters.set(next);

    const highlight = params.get("highlight");
    if (highlight) {
      this.highlightId.set(highlight);
      this.showToast(params.get("added") ? "Transaction added" : "Transaction saved");
    }
  }

  private measurePlaceholder(): void {
    const box = this.placeholderBox()?.nativeElement;
    const text = this.placeholderText()?.nativeElement;
    if (!box || !text || box.hidden) return;
    this.placeholderShift.set(Math.max(0, Math.ceil(text.scrollWidth - box.clientWidth)));
  }

  ngOnDestroy(): void {
    this.placeholderObserver?.disconnect();
    this.observer?.disconnect();
    if (this.searchTimer) clearTimeout(this.searchTimer);
  }

  // ---- Search --------------------------------------------------------------------

  onSearch(value: string): void {
    this.searchInput.set(value);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.appliedSearch.set(value), SEARCH_DEBOUNCE_MS);
  }

  clearSearch(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchInput.set("");
    this.appliedSearch.set("");
  }

  // ---- Paging --------------------------------------------------------------------

  private async reset(q: TransactionQuery, _version: number): Promise<void> {
    const sameQuery = this.lastQuery !== null && JSON.stringify(this.lastQuery) === JSON.stringify(q);
    this.lastQuery = q;
    // After an edit/add/delete keep the rows already shown; a new query starts at ten.
    const keep = sameQuery ? Math.max(PAGE_SIZE, this.items().length) : PAGE_SIZE;
    const generation = ++this.generation;

    this.cursor = null;
    this.done.set(false);
    this.pageError.set(null);
    await this.loadPage(generation, keep, true);
  }

  async loadMore(): Promise<void> {
    if (this.loadingPage() || this.done() || this.pageError()) return;
    await this.loadPage(this.generation, PAGE_SIZE, false);
  }

  retry(): void {
    this.pageError.set(null);
    void this.loadPage(this.generation, PAGE_SIZE, this.items().length === 0);
  }

  private async loadPage(generation: number, size: number, replace: boolean): Promise<void> {
    this.loadingPage.set(true);

    try {
      const page = await this.transactionService.queryPage(this.query(), replace ? null : this.cursor, size, this.tripTitles());
      if (generation !== this.generation) return;

      this.cursor = page.next;
      this.done.set(page.next === null);
      if (replace) {
        this.items.set(page.items);
      } else {
        const seen = new Set(this.items().map((t) => t.id));
        this.items.update((list) => [...list, ...page.items.filter((t) => !seen.has(t.id))]);
      }
      this.afterPageRendered();
    } catch (err) {
      if (generation !== this.generation) return;
      console.error("Loading transactions failed", err);
      this.pageError.set("Couldn't load more transactions.");
    } finally {
      if (generation === this.generation) {
        this.loadingPage.set(false);
        this.initialLoad.set(false);
      }
    }
  }

  /** Watches the end of the list; loads the next page as it comes near the screen. */
  private afterPageRendered(): void {
    afterNextRender(
      () => {
        const el = this.sentinel()?.nativeElement;
        this.observer?.disconnect();
        if (el && typeof IntersectionObserver !== "undefined" && !this.done()) {
          this.observer = new IntersectionObserver(
            (entries) => {
              if (entries.some((e) => e.isIntersecting)) void this.loadMore();
            },
            { rootMargin: "400px 0px" },
          );
          this.observer.observe(el);
        }
        this.scrollToHighlight();
      },
      { injector: this.injector },
    );
  }

  private scrollToHighlight(): void {
    const id = this.highlightId();
    if (!id) return;
    const row = document.querySelector<HTMLElement>(`[data-tx-id="${CSS.escape(id)}"]`);
    if (row) {
      row.scrollIntoView({ block: "center", behavior: "smooth" });
      setTimeout(() => this.highlightId.set(null), 2500);
    }
  }

  // ---- Drawer --------------------------------------------------------------------

  openDrawer(): void {
    this.draft.set(structuredClone(this.filters()));
    this.drawerOpen.set(true);
  }

  closeDrawer(): void {
    this.drawerOpen.set(false);
  }

  applyFilters(): void {
    const d = this.draft();
    if (d.dateFrom && d.dateTo && d.dateFrom > d.dateTo) {
      this.draft.set({ ...d, dateFrom: d.dateTo, dateTo: d.dateFrom });
    }
    this.filters.set(structuredClone(this.draft()));
    this.closeDrawer();
  }

  clearAll(): void {
    this.draft.set(emptyTransactionQuery());
  }

  /** Clears every filter at once from the page (the search text stays). */
  clearFilters(): void {
    this.filters.set(emptyTransactionQuery());
  }

  toggleIn(key: "types" | "categories" | "paymentMethods", value: string): void {
    this.draft.update((d) => {
      const list = d[key] as string[];
      const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
      return { ...d, [key]: next };
    });
  }

  isIn(key: "types" | "categories" | "paymentMethods", value: string): boolean {
    return (this.draft()[key] as string[]).includes(value);
  }

  setDraft(patch: Partial<TransactionQuery>): void {
    this.draft.update((d) => ({ ...d, ...patch }));
  }

  /**
   * Trip picker: "All trips" plus every trip, newest first. Trips can share a
   * destination, so each shows its dates ("17-Dec-26 → 20-Dec-26" / "→ Present").
   */
  readonly tripOptions = computed<SelectOption[]>(() => [
    { value: "", label: "All trips" },
    ...[...this.trips()]
      .sort((a, b) => b.startDate.localeCompare(a.startDate) || a.title.localeCompare(b.title))
      .map((t) => ({ value: t.id, label: t.title, detail: formatTripRange(t) })),
  ]);

  /** Turning the Trips filter on shows every trip transaction, newest first. */
  setTripFilter(enabled: boolean): void {
    this.setDraft(enabled ? { tripFilterEnabled: true, tripIds: [], sort: "date-desc" } : { tripFilterEnabled: false, tripIds: [] });
  }

  selectTrip(id: string): void {
    this.setDraft({ tripIds: id ? [id] : [] });
  }

  // ---- Rows & dialogs -------------------------------------------------------------

  open(tx: Transaction): void {
    void this.router.navigate(["/transactions", tx.id]);
  }

  openAddForm(): void {
    this.editing.set(null);
    this.formOpen.set(true);
  }

  openEditForm(tx: Transaction, event?: Event): void {
    event?.stopPropagation();
    this.editing.set(tx);
    this.formOpen.set(true);
  }

  onSaved(tx: Transaction): void {
    const wasEdit = !!this.editing();
    this.formOpen.set(false);
    this.editing.set(null);
    this.highlightId.set(tx.id);
    this.showToast(wasEdit ? "Transaction updated" : "Transaction added");
  }

  confirmDelete(tx: Transaction, event?: Event): void {
    event?.stopPropagation();
    this.deleting.set(tx);
  }

  async deleteTransaction(): Promise<void> {
    const tx = this.deleting();
    this.deleting.set(null);
    if (!tx) return;
    try {
      await this.transactionService.delete(tx.id);
      this.showToast("Transaction deleted");
    } catch (err) {
      console.error("Deleting the transaction failed", err);
      this.showToast("The transaction could not be deleted");
    }
  }

  time12(time: string | undefined): string {
    return formatTime12(time);
  }

  private showToast(message: string): void {
    this.toast.set(message);
    setTimeout(() => {
      if (this.toast() === message) this.toast.set(null);
    }, 3000);
  }
}

function countLabel(values: string[], noun: string): string {
  return values.length <= 2 ? values.join(", ") : `${values.length} ${noun}`;
}

