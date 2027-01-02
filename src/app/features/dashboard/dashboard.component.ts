import { Component, ElementRef, Injector, afterNextRender, inject, computed, effect, signal, viewChild, OnInit } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { DASHBOARD_INCOME_EXPENSES_FRAGMENT, scrollToSection } from "../../core/utilities/section-links";
import { TransactionService } from "../../core/services/transaction.service";
import { SettingsService } from "../../core/services/settings.service";
import { AnalyticsService } from "../../core/services/analytics.service";
import { DemoDataService } from "../../core/services/demo-data.service";
import { TripService } from "../../core/services/trip.service";
import { ThemeService } from "../../core/services/theme.service";
import { CreditCardService } from "../../core/services/credit-card.service";
import {
  DateRangePreset,
  DATE_RANGE_PRESETS,
} from "../../core/models/settings.model";
import { EXPENSE_CATEGORIES, Transaction } from "../../core/models/transaction.model";
import { getDateRange } from "../../core/utilities/date.util";
import { formatCurrency, toDateString } from "../../core/utilities/format.util";
import { buildCategoryBreakdown } from "../../core/utilities/analytics.util";
import { CARD_ENTRY_LABELS, cardLabel, cardMonthly, cardPaymentHistory, cardPeriodTotals, isCardPurchase } from "../../core/utilities/credit-card.util";
import { categoryColor } from "../../core/utilities/category-colors";
import { TRIP_LIFECYCLE_LABELS, formatDayMonYear } from "../../core/utilities/trip.util";
import type { Trip } from "../../core/models/trip.model";
import {
  ChartComponent,
  ChartSeries,
} from "../../shared/components/chart/chart.component";
import { EmptyStateComponent } from "../../shared/components/empty-state/empty-state.component";
import { PageHeaderComponent } from "../../shared/components/page-header/page-header.component";
import { ConfirmDialogComponent } from "../../shared/components/confirm-dialog/confirm-dialog.component";
import { CollapsibleSectionComponent } from "../../shared/components/collapsible-section/collapsible-section.component";
import { DateFieldComponent } from "../../shared/components/date-field/date-field.component";
import { TransactionFormDialogComponent } from "../../shared/components/transaction-form-dialog/transaction-form-dialog.component";
import {
  SelectComponent,
  SelectOption,
} from "../../shared/components/select/select.component";
import { CurrencyFormatPipe } from "../../shared/pipes/currency-format.pipe";
import { DateFormatPipe } from "../../shared/pipes/date-format.pipe";

export type TrendMonths = 3 | 6 | 12;
const TOP_CATEGORIES = 5;
const RECENT_COUNT = 10;

@Component({
  selector: "app-dashboard",
  standalone: true,
  templateUrl: "./dashboard.component.html",
  styleUrl: "./dashboard.component.scss",
  imports: [
    RouterLink,
    ChartComponent,
    EmptyStateComponent,
    PageHeaderComponent,
    ConfirmDialogComponent,
    CollapsibleSectionComponent,
    DateFieldComponent,
    TransactionFormDialogComponent,
    SelectComponent,
    CurrencyFormatPipe,
    DateFormatPipe,
  ],
})
export class DashboardComponent implements OnInit {
  private transactionService = inject(TransactionService);
  private settingsService = inject(SettingsService);
  private analyticsService = inject(AnalyticsService);
  private demoData = inject(DemoDataService);
  private tripService = inject(TripService);
  private theme = inject(ThemeService);
  private creditCards = inject(CreditCardService);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  private injector = inject(Injector);

  /** The "Income vs Expenses" card: Home → Interactive Analytics lands here. */
  private incomeExpensesCard = viewChild<ElementRef<HTMLElement>>("incomeExpensesCard");
  /** Set by #income-vs-expenses; cleared once the card (rendered after data loads) is scrolled to. */
  private scrollToIncomeExpenses = signal(false);

  constructor() {
    this.route.fragment.pipe(takeUntilDestroyed()).subscribe((fragment) => {
      if (fragment === DASHBOARD_INCOME_EXPENSES_FRAGMENT) this.scrollToIncomeExpenses.set(true);
    });

    // The charts appear only once transactions have loaded, so wait for the card.
    effect(() => {
      const card = this.incomeExpensesCard()?.nativeElement;
      if (!card || !this.scrollToIncomeExpenses()) return;
      this.scrollToIncomeExpenses.set(false);
      afterNextRender(() => scrollToSection(card), { injector: this.injector });
    });
  }

  transactions = this.transactionService.transactions;
  loading = this.transactionService.loading;

  loadingDemo = signal(false);
  removingDemo = signal(false);
  showRemoveDemoConfirm = signal(false);
  addOpen = signal(false);

  hasDemoData = this.transactionService.hasDemoData;

  // ---- Range -----------------------------------------------------------------------
  selectedPreset = signal<DateRangePreset>("this_month");
  /** Custom range bounds ("YYYY-MM-DD"), used when the preset is "custom". */
  customStart = signal(toDateString(new Date(new Date().getFullYear(), new Date().getMonth(), 1)));
  customEnd = signal(toDateString(new Date()));

  presetOptions: SelectOption[] = DATE_RANGE_PRESETS.map((preset) => ({
    value: preset.value,
    label: preset.label,
  }));

  symbol = this.settingsService.currencySymbol;

  dateRange = computed(() =>
    getDateRange(this.selectedPreset(), this.customStart(), this.customEnd()),
  );

  dateRangeLabel = computed(() => {
    const range = this.dateRange();
    if (this.selectedPreset() !== "all") return range.label;
    // "All": show the span the data actually covers.
    const dates = this.transactions().map((t) => t.date).sort();
    return dates.length
      ? `All Time · ${formatDayMonYear(dates[0])} --> ${formatDayMonYear(dates[dates.length - 1])}`
      : "All Time";
  });

  filteredTransactions = computed(() =>
    this.selectedPreset() === "all"
      ? this.transactions()
      : this.analyticsService.getFiltered(this.transactions(), this.dateRange()),
  );

  summary = computed(() =>
    this.analyticsService.getSummary(this.filteredTransactions()),
  );

  // ---- Income vs Expenses ------------------------------------------------------------
  trendMonths = signal<TrendMonths>(3);
  readonly trendOptions: TrendMonths[] = [3, 6, 12];

  monthlyData = computed(() =>
    this.analyticsService.getMonthly(this.transactions(), this.trendMonths()),
  );

  monthlyLabels = computed(() => this.monthlyData().map((month) => month.label));

  monthlySeries = computed<ChartSeries[]>(() => [
    { name: "Income", data: this.monthlyData().map((month) => month.income) },
    { name: "Expenses", data: this.monthlyData().map((month) => month.expenses) },
  ]);

  trendSeries = computed<ChartSeries[]>(() => [
    { name: "Expenses", data: this.monthlyData().map((month) => month.expenses) },
  ]);

  hasMonthlyData = computed(() =>
    this.monthlyData().some((month) => month.income > 0 || month.expenses > 0),
  );

  // ---- Expense categories --------------------------------------------------------------
  showAllCategories = signal(false);

  categoryRows = computed(() => {
    const dark = this.theme.isDark();
    return buildCategoryBreakdown(this.filteredTransactions(), EXPENSE_CATEGORIES).map((row) => ({
      ...row,
      color: categoryColor(row.category, dark),
    }));
  });

  visibleCategoryRows = computed(() =>
    this.showAllCategories() ? this.categoryRows() : this.categoryRows().slice(0, TOP_CATEGORIES),
  );

  /** Bar length is relative to the largest category so small shares stay visible. */
  maxCategoryAmount = computed(() => Math.max(0, ...this.categoryRows().map((r) => r.amount)));

  hasExpenses = computed(() => this.summary().totalExpenses > 0);

  // ---- Credit card finance (kept apart from the ordinary figures above) ------------------
  /** Cards to show: every active card, archived ones only while they still have activity, and unlinked history. */
  cardAccounts = computed(() => {
    const a = this.creditCards.accounts();
    return [...a.cards.filter((c) => !c.archived || c.purchaseCount + c.repaymentCount + c.refundCount > 0), ...a.unassigned];
  });
  hasCardFinance = computed(() => this.cardAccounts().length > 0);
  /** Purchases, repayments and refunds in the selected period. */
  cardPeriod = computed(() => cardPeriodTotals(this.filteredTransactions()));
  cardOutstanding = this.creditCards.totalOutstanding;
  cardTotals = this.creditCards.totals;
  readonly cardEntryLabels = CARD_ENTRY_LABELS;

  cardMonthlyData = computed(() => cardMonthly(this.transactions(), this.monthlyData().map((m) => m.month)));
  cardMonthlySeries = computed<ChartSeries[]>(() => [
    { name: "Card purchases", data: this.cardMonthlyData().map((m) => m.purchases) },
  ]);
  /** Card colour (validated categorical slot 3; its dark-mode step on dark surfaces). */
  cardColor = computed(() => (this.theme.isDark() ? "#00a888" : "#00b894"));
  hasCardMonthly = computed(() => this.cardMonthlyData().some((m) => m.purchases > 0));

  cardCategoryRows = computed(() => {
    const dark = this.theme.isDark();
    return buildCategoryBreakdown(this.filteredTransactions(), EXPENSE_CATEGORIES, isCardPurchase)
      .filter((row) => row.amount > 0)
      .map((row) => ({ ...row, color: categoryColor(row.category, dark) }));
  });
  maxCardCategoryAmount = computed(() => Math.max(0, ...this.cardCategoryRows().map((r) => r.amount)));

  cardHistory = computed(() => cardPaymentHistory(this.filteredTransactions(), RECENT_COUNT));

  cardName(tx: Transaction): string {
    return cardLabel(tx, this.creditCards.byId());
  }

  cardBarWidth(amount: number): number {
    const max = this.maxCardCategoryAmount();
    return max > 0 ? (amount / max) * 100 : 0;
  }

  // ---- Recent & trips ---------------------------------------------------------------------
  recentTransactions = computed(() =>
    this.analyticsService.getRecent(this.filteredTransactions(), RECENT_COUNT),
  );

  tripsOpen = signal(false);
  /** Up to three trips: active first, then upcoming, then the most recently completed. */
  trips = computed(() => this.tripService.trips().slice(0, 3));
  tripCount = computed(() => this.tripService.trips().length);
  readonly lifecycleLabels = TRIP_LIFECYCLE_LABELS;

  /** " · 1 active · 2 upcoming" (only the phases that have trips besides completed ones). */
  tripCountsText = computed(() => {
    const counts = { active: 0, upcoming: 0, completed: 0 };
    for (const phase of this.tripService.lifecycles().values()) counts[phase] += 1;
    return [counts.active ? `${counts.active} active` : "", counts.upcoming ? `${counts.upcoming} upcoming` : ""]
      .filter(Boolean)
      .map((part) => ` · ${part}`)
      .join("");
  });

  lifecycle(trip: Trip) {
    return this.tripService.lifecycle(trip);
  }

  money(amount: number): string {
    return formatCurrency(amount, this.symbol());
  }
  tripSpend = computed(() => {
    const map = new Map<string, number>();
    for (const trip of this.trips()) map.set(trip.id, this.tripService.financials(trip).totalExpenses);
    return map;
  });

  ngOnInit(): void {
    const settings = this.settingsService.current;

    if (settings) {
      this.selectedPreset.set(settings.defaultDateRange);
    }
  }

  selectPreset(preset: DateRangePreset): void {
    this.selectedPreset.set(preset);
  }

  setCustomStart(value: string): void {
    this.customStart.set(value);
    if (value > this.customEnd()) this.customEnd.set(value);
  }

  setCustomEnd(value: string): void {
    this.customEnd.set(value);
    if (value < this.customStart()) this.customStart.set(value);
  }

  formatTripDate(date: string | undefined): string {
    return date ? formatDayMonYear(date) : "Ongoing";
  }

  barWidth(amount: number): number {
    const max = this.maxCategoryAmount();
    return max > 0 ? (amount / max) * 100 : 0;
  }

  addTransaction(): void {
    this.addOpen.set(true);
  }

  /** Saved once by the dialog; then show it on the Transactions page. */
  onTransactionAdded(tx: Transaction): void {
    this.addOpen.set(false);
    void this.router.navigate(["/transactions"], { queryParams: { highlight: tx.id, added: 1 } });
  }

  openTransaction(tx: Transaction): void {
    void this.router.navigate(["/transactions", tx.id]);
  }

  viewAllTransactions(): void {
    this.router.navigate(["/transactions"]);
  }

  async loadDemo(): Promise<void> {
    // Demo data is loaded once; repeated clicks must not add more copies.
    if (this.loadingDemo() || this.hasDemoData()) return;

    this.loadingDemo.set(true);

    try {
      const demo = this.demoData.generate(120);

      await this.transactionService.bulkAdd(demo);
    } finally {
      this.loadingDemo.set(false);
    }
  }

  confirmRemoveDemo(): void {
    this.showRemoveDemoConfirm.set(true);
  }

  async removeDemo(): Promise<void> {
    if (this.removingDemo()) return;

    this.removingDemo.set(true);
    try {
      await this.transactionService.deleteAllDemo();
    } finally {
      this.removingDemo.set(false);
      this.showRemoveDemoConfirm.set(false);
    }
  }
}
