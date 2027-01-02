import { Component, computed, effect, inject, signal, untracked } from "@angular/core";
import { Router, RouterLink } from "@angular/router";
import { TransactionService } from "../../core/services/transaction.service";
import { AnalyticsService } from "../../core/services/analytics.service";
import { SettingsService } from "../../core/services/settings.service";
import { AiService } from "../../core/services/ai.service";
import { CreditCardService } from "../../core/services/credit-card.service";
import { InsightsService, type CachedAiAnalysis } from "../../core/services/insights.service";
import { monthlyFactsFingerprint, type MonthlyFacts } from "../../core/ai/insight-payloads";
import { getDateRange, getMonthKey, getMonthLabel, getMonthName } from "../../core/utilities/date.util";
import { cumulativeMonthSpend } from "../../core/utilities/analytics.util";
import { formatCurrency } from "../../core/utilities/format.util";
import { describeAiError, toAiErrorCode, type AiErrorAction, type AiErrorView } from "../../core/ai/ai-errors";
import { AI_CONNECT_FRAGMENT, AI_SETUP_ROUTE } from "../../core/ai/ai-provider-guides";
import { CurrencyFormatPipe } from "../../shared/pipes/currency-format.pipe";
import { AppFooterComponent } from "../../shared/components/app-footer/app-footer.component";
import { AiStatusCardComponent } from "../../shared/components/ai-status-card/ai-status-card.component";
import { EmiCalculatorComponent } from "./emi-calculator/emi-calculator.component";
import { SalaryTaxCalculatorComponent } from "../salary-tax/components/salary-tax-calculator/salary-tax-calculator.component";
import { DASHBOARD_INCOME_EXPENSES_FRAGMENT, INFO_AI_FRAGMENT, INFO_PRIVACY_FRAGMENT } from "../../core/utilities/section-links";

/** Chart geometry (SVG user units). */
const W = 300;
const H = 96;
const PAD_X = 4;
const PAD_TOP = 8;

@Component({
  selector: "app-home",
  standalone: true,
  templateUrl: "./home.component.html",
  styleUrl: "./home.component.scss",
  imports: [
    RouterLink,
    CurrencyFormatPipe,
    EmiCalculatorComponent,
    SalaryTaxCalculatorComponent,
    AppFooterComponent,
    AiStatusCardComponent,
  ],
})
export class HomeComponent {
  readonly privacyFragment = INFO_PRIVACY_FRAGMENT;
  readonly aiInfoFragment = INFO_AI_FRAGMENT;
  readonly incomeExpensesFragment = DASHBOARD_INCOME_EXPENSES_FRAGMENT;

  private transactionService = inject(TransactionService);
  private analyticsService = inject(AnalyticsService);
  private settingsService = inject(SettingsService);
  private ai = inject(AiService);
  private creditCards = inject(CreditCardService);
  private insights = inject(InsightsService);
  private router = inject(Router);

  // Monthly Overview reads the same transaction signal and analytics helpers
  // as the Dashboard, so demo load/undo and edits show up here too.
  transactions = this.transactionService.transactions;
  symbol = this.settingsService.currencySymbol;

  private readonly today = new Date();
  monthLabel = getMonthLabel(this.today);
  monthName = getMonthName(this.today);
  monthKey = getMonthKey(this.today);

  monthTransactions = computed(() =>
    this.analyticsService.getFiltered(this.transactions(), getDateRange("this_month")),
  );

  summary = computed(() => this.analyticsService.getSummary(this.monthTransactions()));

  /**
   * Bank and cash balance over all time: the same figure the Dashboard shows
   * as Net Balance for "All". Card purchases and card refunds never change
   * it; a card bill leaves it when it is paid.
   */
  totalBalance = computed(() => this.analyticsService.getSummary(this.transactions()).netBalance);

  /** Credit card finance, kept apart from the balance above. */
  cardAccounts = computed(() => {
    const a = this.creditCards.accounts();
    return [...a.cards.filter((c) => !c.archived || c.outstanding > 0), ...a.unassigned];
  });
  cardOutstanding = this.creditCards.totalOutstanding;
  cardTotals = this.creditCards.totals;

  recentTransactions = computed(() => this.analyticsService.getRecent(this.monthTransactions(), 5));

  // ---- Cumulative spending chart: this month vs last month ----
  spend = computed(() => cumulativeMonthSpend(this.transactions(), this.monthKey, this.today));

  hasSpendChart = computed(() => {
    const s = this.spend();
    return (s.current.at(-1) ?? 0) > 0 || (s.previous.at(-1) ?? 0) > 0;
  });

  private scale = computed(() => {
    const s = this.spend();
    const max = Math.max(1, s.current.at(-1) ?? 0, s.previous.at(-1) ?? 0);
    const step = (W - PAD_X * 2) / Math.max(1, s.daysInMonth - 1);
    return {
      x: (i: number) => PAD_X + i * step,
      y: (v: number) => PAD_TOP + (H - PAD_TOP) * (1 - v / max),
    };
  });

  currentPath = computed(() => this.path(this.spend().current));
  previousPath = computed(() => this.path(this.spend().previous));

  /** End of this month's line, for its marker. */
  currentEnd = computed(() => {
    const c = this.spend().current;
    if (!c.length) return null;
    const { x, y } = this.scale();
    return { x: x(c.length - 1), y: y(c[c.length - 1]) };
  });

  spendChange = computed(() => {
    const s = this.spend();
    const now = s.current.at(-1) ?? 0;
    const before = s.previousAtSameDay;
    if (before <= 0) return null;
    return Math.round(((now - before) / before) * 1000) / 10;
  });

  spendChartLabel = computed(() => {
    const s = this.spend();
    return `Spending so far this month: ${formatCurrency(s.current.at(-1) ?? 0, this.symbol())}. Same day last month: ${formatCurrency(s.previousAtSameDay, this.symbol())}.`;
  });

  readonly chartWidth = W;
  readonly chartHeight = H;

  private path(values: number[]): string {
    if (values.length === 0) return "";
    const { x, y } = this.scale();
    return values.map((v, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  }

  // ---- Monthly spending analysis (collapsed by default) ----
  analysisOpen = signal(false);
  monthly = computed(() => this.insights.monthly(this.monthKey, this.today));
  hasAnalysis = computed(() => {
    const l = this.monthly().local;
    return l.observations.length + l.unusual.length + l.savings.length > 0;
  });

  aiConnected = this.ai.isConnected;
  aiResult = signal<CachedAiAnalysis | null>(null);
  aiBusy = signal(false);
  aiError = signal<AiErrorView | null>(null);
  private cacheLoadedFor = "";

  constructor() {
    // When the accordion opens (or the month's data changes while open),
    // show the saved AI analysis if there is one. No AI call is made here.
    effect(() => {
      if (!this.analysisOpen()) return;
      const facts = this.monthly().facts;
      untracked(() => void this.loadCached(facts));
    });
  }

  toggleAnalysis(): void {
    this.analysisOpen.update((v) => !v);
  }

  private async loadCached(facts: MonthlyFacts): Promise<void> {
    const key = monthlyFactsFingerprint(facts);
    if (this.cacheLoadedFor === key) return;
    this.cacheLoadedFor = key;
    try {
      this.aiResult.set(await this.insights.cachedMonthly(facts));
    } catch (err) {
      console.error("Could not read the saved analysis", err);
    }
  }

  async askAi(force = false): Promise<void> {
    if (this.aiBusy()) return;
    this.aiBusy.set(true);
    this.aiError.set(null);
    try {
      this.aiResult.set(await this.insights.generateMonthly(this.monthly().facts, force));
    } catch (err) {
      const code = toAiErrorCode(err);
      if (code !== "CANCELLED") this.aiError.set(describeAiError(code));
    } finally {
      this.aiBusy.set(false);
    }
  }

  async onAiAction(action: AiErrorAction): Promise<void> {
    if (action === "retry") {
      await this.askAi(true);
    } else if (action === "billing") {
      this.ai.openBillingPage();
    } else {
      await this.router.navigate([AI_SETUP_ROUTE], { fragment: AI_CONNECT_FRAGMENT });
    }
  }

  connectAi(): void {
    void this.router.navigate([AI_SETUP_ROUTE], { fragment: AI_CONNECT_FRAGMENT });
  }
}
