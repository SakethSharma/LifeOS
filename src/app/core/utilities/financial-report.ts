/**
 * Financial Reports: every figure for one reporting period, worked out from
 * the recorded transactions with the same rules the rest of LifeOS uses
 * (calculateSummary, buildCategoryBreakdown, the credit card util and
 * computeTripFinancials). Nothing here re-interprets a transaction: whether
 * a record is ordinary income, an ordinary expense, a card purchase, a card
 * repayment or a card refund always comes from credit-card.util.ts.
 *
 * Framework-free and deterministic (the clock is passed in), so it can be
 * tested directly. No AI and no network.
 */
import type { Transaction } from '../models/transaction.model';
import { EXPENSE_CATEGORIES, NOTES_NEEDED } from '../models/transaction.model';
import type { CreditCard } from '../models/credit-card.model';
import type { Trip, TripBalanceEntry } from '../models/trip.model';
import type { DashboardSummary } from '../models/analytics.model';
import { buildCategoryBreakdown, calculateSummary, type CategoryBreakdownRow } from './analytics.util';
import {
  cardLabel,
  cardMonthly,
  cardPaymentHistory,
  cardPeriodTotals,
  creditCardAccounts,
  creditTotals,
  isCardBillPayment,
  isCardPurchase,
  isCardRefund,
  isOrdinaryExpense,
  isOrdinaryIncome,
  totalOutstanding,
  type CardMonth,
  type CardPeriodTotals,
  type CreditCardAccount,
  type CreditCardAccounts,
} from './credit-card.util';
import { computeTripFinancials, tripLifecycle, type TripLifecycle } from './trip.util';
import { fromMinor, toMinor } from './money.util';
import { parseDate, toDateString } from './format.util';
import { addDays, daysBetween, inReportPeriod, previousReportPeriod, type ReportPeriod } from './report-period';

// ---- Shapes ----------------------------------------------------------------------------

export interface ReportInput {
  period: ReportPeriod;
  /** Every stored transaction (the report filters them; history before the period is needed for card balances). */
  transactions: readonly Transaction[];
  cards: readonly CreditCard[];
  trips: readonly Trip[];
  tripLedger: readonly TripBalanceEntry[];
  currencySymbol: string;
  generatedAt: Date;
}

export interface Comparison {
  current: number;
  previous: number;
  change: number;
  /** Change as a percentage of the previous value; null when the previous value is 0. */
  changePct: number | null;
}

export interface MonthRow {
  month: string;
  label: string;
  /** False when the period covers only part of this month (custom ranges). */
  complete: boolean;
  income: number;
  expenses: number;
  cardBillPayments: number;
  /** income − ordinary expenses − card bills paid (the bank/cash cash flow). */
  net: number;
  cardPurchases: number;
  transactionCount: number;
}

export interface DayAmount {
  date: string;
  amount: number;
}

export interface WeekdayAmount {
  /** 0 = Monday … 6 = Sunday. */
  weekday: number;
  label: string;
  amount: number;
  count: number;
  /** How many of this weekday fall in the (elapsed part of the) period. */
  occurrences: number;
}

export interface WeekAmount {
  /** Monday of the week (or the period's first day for a partial first week). */
  start: string;
  end: string;
  amount: number;
}

export interface IncomeSection {
  total: number;
  count: number;
  byCategory: CategoryBreakdownRow[];
  highest: Transaction | null;
  /** Average per elapsed month; null when the period is a single month or months are incomplete. */
  averagePerMonth: number | null;
  averageNote: string;
  comparison: Comparison;
  monthsWithIncome: number;
  /** Different days on which income was received. */
  activeDays: number;
}

export interface CategoryChange {
  category: string;
  current: number;
  previous: number;
  change: number;
  /** Null when nothing was spent on the category in the previous period. */
  changePct: number | null;
}

export interface ExpenseSection {
  total: number;
  count: number;
  /** Every configured expense category (zeros included) plus any other found, highest first. */
  breakdown: CategoryBreakdownRow[];
  top: CategoryBreakdownRow[];
  highest: Transaction | null;
  /** Over the elapsed days of the period; null when no day of it has passed yet. */
  dailyAverage: number | null;
  elapsedDays: number;
  daily: DayAmount[];
  weekly: WeekAmount[];
  weekdays: WeekdayAmount[];
  comparison: Comparison;
  /** The category with the most ordinary expense records (ties: higher amount, then name). */
  mostFrequent: CategoryBreakdownRow | null;
  /** Daily average of the previous period; null when none of it has passed. */
  previousDailyAverage: number | null;
  /** Categories with spending in either period, largest change first. */
  categoryChanges: CategoryChange[];
}

export interface CashFlowSection {
  income: number;
  expenses: number;
  cardBillPayments: number;
  net: number;
  /** net / income × 100, one decimal; null without income. */
  savingsRate: number | null;
  previousSavingsRate: number | null;
  months: MonthRow[];
  incomeComparison: Comparison;
  expensesComparison: Comparison;
  netComparison: Comparison;
}

export interface CardPosition {
  key: string;
  name: string;
  archived: boolean;
  unassigned: boolean;
  creditLimit: number | null;
  outstanding: number;
  creditBalance: number;
  availableCredit: number | null;
  overLimit: number;
  utilizationPct: number | null;
}

export interface CardActivity {
  key: string;
  name: string;
  unassigned: boolean;
  purchases: number;
  repayments: number;
  refunds: number;
  purchaseCount: number;
}

/** One card's health: its recorded position, activity in the period and the previous period. */
export interface CardHealthRow extends CardPosition {
  purchases: number;
  repayments: number;
  refunds: number;
  purchaseCount: number;
  repaymentCount: number;
  refundCount: number;
  /** True when the card has any record up to the end of the previous period. */
  hasPreviousData: boolean;
  previousOutstanding: number;
  previousUtilizationPct: number | null;
  previousPurchases: number;
}

export interface CardHistoryRow {
  transaction: Transaction;
  card: string;
  kind: 'repayment' | 'refund';
}

export interface CardSection {
  /** Cards registered or card entries recorded anywhere (otherwise the section explains there is nothing). */
  hasCards: boolean;
  totals: CardPeriodTotals;
  previousTotals: CardPeriodTotals;
  purchasesComparison: Comparison;
  /** Per card, activity inside the period. */
  activity: CardActivity[];
  /** Per card, recorded position at asOf (from every card entry up to that day). */
  positions: CardPosition[];
  /** min(period end, today): the day positions are worked out for. */
  asOf: string;
  previousAsOf: string;
  totalOutstanding: number;
  totalLimit: number;
  totalAvailable: number;
  utilizationPct: number | null;
  previousUtilizationPct: number | null;
  /** Recorded outstanding at the end of the previous period. */
  previousTotalOutstanding: number;
  /** True when any card record exists up to the end of the previous period. */
  hasPreviousCardData: boolean;
  outstandingComparison: Comparison;
  repaymentsComparison: Comparison;
  /** Per card: position, activity and previous-period figures (same cards as positions). */
  health: CardHealthRow[];
  monthly: CardMonth[];
  categories: CategoryBreakdownRow[];
  history: CardHistoryRow[];
}

export interface MerchantRow {
  name: string;
  total: number;
  count: number;
  average: number;
  /** Part of the total charged to credit cards. */
  onCard: number;
  lastDate: string;
}

export interface MerchantSection {
  /** Ordinary expenses and card purchases in the period. */
  spendingCount: number;
  spendingTotal: number;
  averageSpend: number | null;
  withMerchant: number;
  withoutMerchant: number;
  byAmount: MerchantRow[];
  byFrequency: MerchantRow[];
  /** Ordinary expense categories with spending, with frequency and average amount. */
  categories: (CategoryBreakdownRow & { average: number })[];
}

export interface TripRow {
  trip: Trip;
  lifecycle: TripLifecycle;
  /** Whole-trip figures (every transaction of the trip, whenever recorded). */
  totalSpending: number;
  days: number;
  averageDaily: number;
  /** Spending recorded inside the reporting period. */
  periodSpending: number;
  periodCash: number;
  periodOnline: number;
  periodCard: number;
  periodUnspecified: number;
  periodCount: number;
  topCategory: { category: string; amount: number } | null;
  categories: { category: string; amount: number; percentage: number }[];
}

export interface TripMovementRow {
  entry: TripBalanceEntry;
  tripTitle: string;
  description: string;
}

export interface TripSection {
  rows: TripRow[];
  highest: TripRow | null;
  movements: TripMovementRow[];
}

/**
 * positive / negative: good or worrying for the user's money; neutral: a
 * fact; attention: worth a look; unavailable: not enough data, with the reason.
 */
export type InsightTone = 'positive' | 'negative' | 'neutral' | 'attention' | 'unavailable';
export type Direction = 'up' | 'down' | 'flat';

export interface Insight {
  /** Stable identifier (for tests and rendering). */
  id: string;
  /** The finding, as one short sentence. */
  title: string;
  /** What it means or why it matters (or why it is unavailable). */
  detail: string;
  tone: InsightTone;
  direction?: Direction;
}

export interface ReportInsights {
  habits: Insight[];
  cards: Insight[];
  changes: Insight[];
}

export type LedgerKind = 'income' | 'expense' | 'card_purchase' | 'card_repayment' | 'card_refund';

export const LEDGER_KIND_LABELS: Record<LedgerKind, string> = {
  income: 'Income',
  expense: 'Expense',
  card_purchase: 'Credit Card Purchase',
  card_repayment: 'Card Repayment',
  card_refund: 'Refund to Card',
};

/** What each kind does to the money, as shown under the amount. */
export const LEDGER_EFFECT_LABELS: Record<LedgerKind, string> = {
  income: 'Money in (bank, UPI or cash)',
  expense: 'Money out (bank, UPI or cash)',
  card_purchase: 'Charged to a card, paid later through the card bill',
  card_repayment: 'Paid towards a card bill; not a second expense',
  card_refund: 'Returned to a card; lowers what you owe, not income',
};

export interface LedgerRow {
  serial: number;
  id: string;
  date: string;
  time: string | null;
  description: string;
  /** False when the record had no description and a fallback is shown. */
  hasDescription: boolean;
  counterparty: string | null;
  counterpartyLabel: string;
  category: string;
  kind: LedgerKind;
  paymentMethod: string | null;
  cardName: string | null;
  amount: number;
  notes: string | null;
  notesPending: boolean;
  specialNotes: string | null;
  tripTitle: string | null;
  tripDescription: string | null;
  reference: string | null;
}

export interface LedgerSubtotal {
  kind: LedgerKind;
  label: string;
  count: number;
  amount: number;
}

export interface ReconciliationLine {
  label: string;
  ledger: number;
  report: number;
  matches: boolean;
  isCount?: boolean;
  /** Shown with a + or − sign (money left over can be negative). */
  signed?: boolean;
}

export interface Ledger {
  rows: LedgerRow[];
  subtotals: LedgerSubtotal[];
  reconciliation: ReconciliationLine[];
  allMatch: boolean;
}

export interface FinancialReport {
  period: ReportPeriod;
  previous: ReportPeriod;
  generatedAt: Date;
  today: string;
  currencySymbol: string;
  transactionCount: number;
  previousTransactionCount: number;
  summary: DashboardSummary;
  previousSummary: DashboardSummary;
  income: IncomeSection;
  expenses: ExpenseSection;
  cashFlow: CashFlowSection;
  cards: CardSection;
  merchants: MerchantSection;
  trips: TripSection;
  /** The category with the most records of any type (income, spending or card). */
  mostFrequentCategory: { category: string; count: number } | null;
  insights: ReportInsights;
  ledger: Ledger;
}

// ---- Helpers ---------------------------------------------------------------------------

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function compare(current: number, previous: number): Comparison {
  const change = fromMinor(toMinor(current) - toMinor(previous));
  return {
    current,
    previous,
    change,
    changePct: previous !== 0 ? Math.round((change / Math.abs(previous)) * 1000) / 10 : null,
  };
}

/** Oldest first: date, then time of day (records without a time first), then creation time, then id. */
export function compareChronological(a: Transaction, b: Transaction): number {
  return (
    a.date.localeCompare(b.date) ||
    (a.time ?? '').localeCompare(b.time ?? '') ||
    (a.createdAt ?? '').localeCompare(b.createdAt ?? '') ||
    a.id.localeCompare(b.id)
  );
}

/** Mon = 0 … Sun = 6 for a local "YYYY-MM-DD". */
function weekdayIndex(date: string): number {
  return (parseDate(date).getDay() + 6) % 7;
}

function monthLabel(key: string): string {
  return `${MONTH_SHORT[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
}

function sumMinor(list: readonly Transaction[]): number {
  return list.reduce((s, t) => s + toMinor(t.amount), 0);
}

/** The largest record; ties go to the earliest, so the answer is stable. */
function largest(list: readonly Transaction[]): Transaction | null {
  let best: Transaction | null = null;
  for (const t of [...list].sort(compareChronological)) {
    if (!best || toMinor(t.amount) > toMinor(best.amount)) best = t;
  }
  return best;
}

export function ledgerKind(t: Transaction): LedgerKind {
  if (isCardPurchase(t)) return 'card_purchase';
  if (isCardBillPayment(t)) return 'card_repayment';
  if (isCardRefund(t)) return 'card_refund';
  return isOrdinaryIncome(t) ? 'income' : 'expense';
}

/** Who was paid (or who paid): the merchant entered by the user, else the counterparty read from an import. */
export function counterpartyOf(t: Transaction): string | null {
  const merchant = t.merchant?.trim();
  if (merchant) return merchant;
  const imported = t.importDetails?.counterparty?.trim();
  return imported || null;
}

// ---- Sections --------------------------------------------------------------------------

function monthRows(current: readonly Transaction[], period: ReportPeriod): MonthRow[] {
  const groups = new Map<string, Transaction[]>(period.months.map((m) => [m, []]));
  for (const t of current) groups.get(t.date.slice(0, 7))?.push(t);
  return period.months.map((month) => {
    const list = groups.get(month) ?? [];
    const s = calculateSummary(list);
    const first = `${month}-01`;
    const last = toDateString(new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
    return {
      month,
      label: monthLabel(month),
      complete: period.from <= first && period.to >= last,
      income: s.totalIncome,
      expenses: s.totalExpenses,
      cardBillPayments: s.cardBillPayments,
      net: s.netBalance,
      cardPurchases: s.cardSpending,
      transactionCount: list.length,
    };
  });
}

/** Days of the period up to and including today (0 when the period is still in the future). */
function elapsedDays(period: ReportPeriod, today: string): number {
  if (today < period.from) return 0;
  return daysBetween(period.from, today < period.to ? today : period.to);
}

function incomeSection(current: readonly Transaction[], previousSummary: DashboardSummary, summary: DashboardSummary, months: MonthRow[], today: string, period: ReportPeriod): IncomeSection {
  const incomes = current.filter(isOrdinaryIncome);
  const elapsed = months.filter((m) => `${m.month}-01` <= today);
  let averagePerMonth: number | null = null;
  let averageNote: string;
  if (period.months.length < 2) {
    averageNote = 'A monthly average needs a period of at least two months.';
  } else if (months.some((m) => !m.complete)) {
    averageNote = 'Not shown: the period starts or ends part-way through a month, so a monthly average would mislead.';
  } else if (elapsed.length === 0) {
    averageNote = 'No month of this period has started yet.';
  } else {
    averagePerMonth = fromMinor(Math.round(toMinor(summary.totalIncome) / elapsed.length));
    averageNote = elapsed.length < months.length
      ? `Over the ${elapsed.length} month(s) of the period that have started.`
      : `Over the ${months.length} months of the period.`;
  }
  return {
    total: summary.totalIncome,
    count: incomes.length,
    byCategory: buildCategoryBreakdown(current as Transaction[], [], isOrdinaryIncome),
    highest: largest(incomes),
    averagePerMonth,
    averageNote,
    comparison: compare(summary.totalIncome, previousSummary.totalIncome),
    monthsWithIncome: months.filter((m) => m.income > 0).length,
    activeDays: new Set(incomes.map((t) => t.date)).size,
  };
}

function categoryChanges(current: CategoryBreakdownRow[], previous: CategoryBreakdownRow[]): CategoryChange[] {
  const before = new Map(previous.map((r) => [r.category, r.amount]));
  const now = new Map(current.map((r) => [r.category, r.amount]));
  const names = new Set([...now.keys(), ...before.keys()]);
  return [...names]
    .map((category) => {
      const c = compare(now.get(category) ?? 0, before.get(category) ?? 0);
      return { category, current: c.current, previous: c.previous, change: c.change, changePct: c.changePct };
    })
    .filter((c) => c.current > 0 || c.previous > 0)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.category.localeCompare(b.category));
}

function expenseSection(
  current: readonly Transaction[],
  previous: readonly Transaction[],
  summary: DashboardSummary,
  previousSummary: DashboardSummary,
  period: ReportPeriod,
  previousPeriod: ReportPeriod,
  today: string,
): ExpenseSection {
  const expenses = current.filter(isOrdinaryExpense);
  const breakdown = buildCategoryBreakdown(current as Transaction[], EXPENSE_CATEGORIES);
  const previousBreakdown = buildCategoryBreakdown(previous as Transaction[], EXPENSE_CATEGORIES);
  const elapsed = elapsedDays(period, today);
  const previousElapsed = elapsedDays(previousPeriod, today);

  const perDay = new Map<string, number>();
  for (const t of expenses) perDay.set(t.date, (perDay.get(t.date) ?? 0) + toMinor(t.amount));

  const daily: DayAmount[] = [];
  for (let d = period.from; d <= period.to; d = addDays(d, 1)) {
    daily.push({ date: d, amount: fromMinor(perDay.get(d) ?? 0) });
  }

  // Weeks run Monday–Sunday; the first and last may be partial.
  const weekly: WeekAmount[] = [];
  for (const day of daily) {
    const last = weekly[weekly.length - 1];
    if (!last || weekdayIndex(day.date) === 0) weekly.push({ start: day.date, end: day.date, amount: day.amount });
    else {
      last.end = day.date;
      last.amount = fromMinor(toMinor(last.amount) + toMinor(day.amount));
    }
  }

  const lastCounted = today < period.to ? today : period.to;
  const weekdays: WeekdayAmount[] = WEEKDAYS.map((label, weekday) => ({ weekday, label, amount: 0, count: 0, occurrences: 0 }));
  for (const day of daily) {
    if (day.date > lastCounted) break;
    weekdays[weekdayIndex(day.date)].occurrences += 1;
  }
  for (const t of expenses) {
    const w = weekdays[weekdayIndex(t.date)];
    w.amount = fromMinor(toMinor(w.amount) + toMinor(t.amount));
    w.count += 1;
  }

  return {
    total: summary.totalExpenses,
    count: expenses.length,
    breakdown,
    top: breakdown.filter((r) => r.amount > 0).slice(0, 5),
    highest: largest(expenses),
    dailyAverage: elapsed > 0 ? fromMinor(Math.round(toMinor(summary.totalExpenses) / elapsed)) : null,
    elapsedDays: elapsed,
    daily,
    weekly,
    weekdays,
    comparison: compare(summary.totalExpenses, previousSummary.totalExpenses),
    mostFrequent: [...breakdown].filter((c) => c.count > 0).sort((a, b) => b.count - a.count || b.amount - a.amount || a.category.localeCompare(b.category))[0] ?? null,
    previousDailyAverage: previousElapsed > 0 ? fromMinor(Math.round(toMinor(previousSummary.totalExpenses) / previousElapsed)) : null,
    categoryChanges: categoryChanges(breakdown, previousBreakdown),
  };
}

function savingsRate(s: DashboardSummary): number | null {
  return s.totalIncome > 0 ? Math.round((s.netBalance / s.totalIncome) * 1000) / 10 : null;
}

function position(a: CreditCardAccount): CardPosition {
  return {
    key: a.key,
    name: a.name,
    archived: a.archived,
    unassigned: a.card === null,
    creditLimit: a.creditLimit,
    outstanding: a.outstanding,
    creditBalance: a.creditBalance,
    availableCredit: a.availableCredit,
    overLimit: a.overLimit,
    utilizationPct: a.utilizationPct,
  };
}

function cardSection(input: ReportInput, current: readonly Transaction[], previous: readonly Transaction[], period: ReportPeriod, previousPeriod: ReportPeriod, today: string): CardSection {
  const { cards, transactions } = input;
  const asOf = today < period.to ? (today < period.from ? period.from : today) : period.to;
  const previousAsOf = previousPeriod.to;
  const upTo = (day: string) => transactions.filter((t) => t.date <= day);

  const atEnd = creditCardAccounts(cards, upTo(asOf));
  const atPreviousEnd = creditCardAccounts(cards, upTo(previousAsOf));
  const inPeriod = creditCardAccounts(cards, current);
  const totals = cardPeriodTotals(current);
  const previousTotals = cardPeriodTotals(previous);
  const end = creditTotals(atEnd);
  const prevEnd = creditTotals(atPreviousEnd);

  // Registered cards are listed when active or when they have any position or activity; archived ones only with something to show.
  const positions = [...atEnd.cards, ...atEnd.unassigned]
    .filter((a) => (!a.archived && a.card !== null) || a.outstanding > 0 || a.creditBalance > 0 || a.purchaseCount + a.repaymentCount + a.refundCount > 0)
    .map(position);

  const activity = [...inPeriod.cards, ...inPeriod.unassigned]
    .filter((a) => a.purchaseCount + a.repaymentCount + a.refundCount > 0)
    .map((a) => ({ key: a.key, name: a.name, unassigned: a.card === null, purchases: a.purchases, repayments: a.repayments, refunds: a.refunds, purchaseCount: a.purchaseCount }));

  // Per-card health: the same accounts as positions, with activity now and before.
  const inPrevious = creditCardAccounts(cards, previous);
  const find = (list: CreditCardAccounts, key: string) => [...list.cards, ...list.unassigned].find((a) => a.key === key);
  const health: CardHealthRow[] = positions.map((pos) => {
    const now = find(inPeriod, pos.key);
    const before = find(inPrevious, pos.key);
    const prevEnd = find(atPreviousEnd, pos.key);
    return {
      ...pos,
      purchases: now?.purchases ?? 0,
      repayments: now?.repayments ?? 0,
      refunds: now?.refunds ?? 0,
      purchaseCount: now?.purchaseCount ?? 0,
      repaymentCount: now?.repaymentCount ?? 0,
      refundCount: now?.refundCount ?? 0,
      hasPreviousData: !!prevEnd && prevEnd.purchaseCount + prevEnd.repaymentCount + prevEnd.refundCount > 0,
      previousOutstanding: prevEnd?.outstanding ?? 0,
      previousUtilizationPct: prevEnd?.utilizationPct ?? null,
      previousPurchases: before?.purchases ?? 0,
    };
  });
  const previousTotalOutstanding = totalOutstanding(atPreviousEnd);
  const hasPreviousCardData = transactions.some((t) => t.date <= previousAsOf && (isCardPurchase(t) || isCardBillPayment(t) || isCardRefund(t)));

  const byId = new Map(cards.map((c) => [c.id, c]));
  const history = cardPaymentHistory(current as Transaction[], Number.MAX_SAFE_INTEGER).map((t) => ({
    transaction: t,
    card: cardLabel(t, byId) || 'Unknown card',
    kind: (isCardBillPayment(t) ? 'repayment' : 'refund') as 'repayment' | 'refund',
  }));

  return {
    hasCards: cards.length > 0 || transactions.some((t) => isCardPurchase(t) || isCardBillPayment(t) || isCardRefund(t)),
    totals,
    previousTotals,
    purchasesComparison: compare(totals.purchases, previousTotals.purchases),
    activity,
    positions,
    asOf,
    previousAsOf,
    totalOutstanding: totalOutstanding(atEnd),
    totalLimit: end.limit,
    totalAvailable: end.available,
    utilizationPct: end.utilizationPct,
    previousUtilizationPct: prevEnd.utilizationPct,
    previousTotalOutstanding,
    hasPreviousCardData,
    outstandingComparison: compare(totalOutstanding(atEnd), previousTotalOutstanding),
    repaymentsComparison: compare(totals.repayments, previousTotals.repayments),
    health,
    monthly: cardMonthly(current as Transaction[], period.months),
    categories: buildCategoryBreakdown(current as Transaction[], [], isCardPurchase).filter((r) => r.amount > 0),
    history,
  };
}

function merchantSection(current: readonly Transaction[], breakdown: CategoryBreakdownRow[]): MerchantSection {
  const spending = current.filter((t) => isOrdinaryExpense(t) || isCardPurchase(t));
  const groups = new Map<string, { name: string; latest: string; total: number; count: number; onCard: number; lastDate: string }>();
  let withMerchant = 0;
  for (const t of spending) {
    const name = counterpartyOf(t);
    if (!name) continue;
    withMerchant += 1;
    const key = name.toLowerCase().replace(/\s+/g, ' ');
    const g = groups.get(key) ?? { name, latest: '', total: 0, count: 0, onCard: 0, lastDate: '' };
    const stamp = `${t.date}${t.time ?? ''}`;
    if (stamp >= g.latest) {
      g.latest = stamp;
      g.name = name;
    }
    g.total += toMinor(t.amount);
    g.count += 1;
    if (isCardPurchase(t)) g.onCard += toMinor(t.amount);
    if (t.date > g.lastDate) g.lastDate = t.date;
    groups.set(key, g);
  }
  const rows: MerchantRow[] = [...groups.values()].map((g) => ({
    name: g.name,
    total: fromMinor(g.total),
    count: g.count,
    average: fromMinor(Math.round(g.total / g.count)),
    onCard: fromMinor(g.onCard),
    lastDate: g.lastDate,
  }));
  const totalMinor = sumMinor(spending);
  return {
    spendingCount: spending.length,
    spendingTotal: fromMinor(totalMinor),
    averageSpend: spending.length > 0 ? fromMinor(Math.round(totalMinor / spending.length)) : null,
    withMerchant,
    withoutMerchant: spending.length - withMerchant,
    byAmount: [...rows].sort((a, b) => b.total - a.total || b.count - a.count || a.name.localeCompare(b.name)).slice(0, 10),
    byFrequency: [...rows].sort((a, b) => b.count - a.count || b.total - a.total || a.name.localeCompare(b.name)).slice(0, 10),
    categories: breakdown
      .filter((r) => r.count > 0)
      .map((r) => ({ ...r, average: fromMinor(Math.round(toMinor(r.amount) / r.count)) })),
  };
}

function tripSection(input: ReportInput, current: readonly Transaction[], period: ReportPeriod, today: string): TripSection {
  const tripIdsWithActivity = new Set(current.map((t) => t.tripId).filter((id): id is string => !!id));
  const overlapping = input.trips.filter((trip) => {
    const end = trip.endDate ?? (trip.startDate > today ? trip.startDate : today);
    return (trip.startDate <= period.to && end >= period.from) || tripIdsWithActivity.has(trip.id);
  });

  const rows: TripRow[] = overlapping.map((trip) => {
    const whole = computeTripFinancials(trip, input.transactions as Transaction[], input.tripLedger as TripBalanceEntry[], today);
    const inPeriod = computeTripFinancials(trip, current as Transaction[], [], today);
    const periodSpending = inPeriod.totalExpenses;
    return {
      trip,
      lifecycle: tripLifecycle(trip, today),
      totalSpending: whole.totalExpenses,
      days: whole.days,
      averageDaily: whole.averageDaily,
      periodSpending,
      periodCash: inPeriod.cashSpending,
      periodOnline: inPeriod.onlineSpending,
      periodCard: inPeriod.cardSpending,
      periodUnspecified: inPeriod.unspecifiedSpending,
      periodCount: inPeriod.transactionCount,
      topCategory: inPeriod.categories[0] ? { category: inPeriod.categories[0].category, amount: inPeriod.categories[0].amount } : null,
      categories: inPeriod.categories.map((c) => ({ category: c.category, amount: c.amount, percentage: c.percentage })),
    };
  }).sort((a, b) => a.trip.startDate.localeCompare(b.trip.startDate) || a.trip.title.localeCompare(b.trip.title));

  const highest = rows.reduce<TripRow | null>((best, r) => (r.periodSpending > 0 && (!best || r.periodSpending > best.periodSpending) ? r : best), null);

  const titles = new Map(input.trips.map((t) => [t.id, t.title]));
  const movements = input.tripLedger
    .filter((e) => inReportPeriod(e.date, period) && titles.has(e.tripId))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '').localeCompare(b.time ?? '') || a.createdAt.localeCompare(b.createdAt))
    .map((entry) => ({ entry, tripTitle: titles.get(entry.tripId) ?? '', description: describeMovement(entry) }));

  return { rows, highest, movements };
}

function describeMovement(e: TripBalanceEntry): string {
  const name = (a?: string) => (a === 'cash' ? 'cash' : 'online');
  if (e.kind === 'transfer') return `Transfer from ${name(e.from)} to ${name(e.to)}`;
  return `${e.direction === 'remove' ? 'Removed from' : 'Added to'} ${name(e.account)} balance`;
}

// ---- Insights --------------------------------------------------------------------------

/** Minimum earlier ordinary expenses needed before "unusually large" is judged. */
export const UNUSUAL_MIN_HISTORY = 20;
/** An expense is unusually large when it is at least this many times the earlier average. */
export const UNUSUAL_FACTOR = 3;

/** "12%" for large changes, "4.5%" for small ones. */
export function percentText(v: number): string {
  const abs = Math.abs(v);
  return `${abs >= 10 ? Math.round(abs) : Number(abs.toFixed(1))}%`;
}

function direction(change: number): Direction {
  return change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
}

/** How the previous period is named in sentences: "October 2026", or "the previous 26 days" for custom ranges. */
export function previousName(period: ReportPeriod, previous: ReportPeriod): string {
  return period.kind === 'custom' ? `the previous ${previous.days} day${previous.days === 1 ? '' : 's'}` : previous.label;
}

function plural(count: number, word: string, many = `${word}s`): string {
  return `${count} ${count === 1 ? word : many}`;
}

function habitInsights(r: Omit<FinancialReport, 'insights' | 'ledger'>, all: readonly Transaction[], current: readonly Transaction[], money: (n: number) => string, dateText: (d: string) => string): Insight[] {
  const out: Insight[] = [];
  const { expenses, income, period } = r;

  // Average daily spending.
  if (expenses.dailyAverage === null) {
    out.push({ id: 'average-daily', title: 'Average daily spending is not available yet.', detail: 'No day of this period has passed yet.', tone: 'unavailable' });
  } else {
    out.push({
      id: 'average-daily',
      title: `Your average daily spending was ${money(expenses.dailyAverage)}.`,
      detail: `${money(expenses.total)} of ordinary expenses spread over ${plural(expenses.elapsedDays, 'day')}. It shows your everyday spending level at a glance.`,
      tone: 'neutral',
    });
  }

  // Highest spending day.
  const topDay = expenses.daily.reduce<DayAmount | null>((best, d) => (d.amount > 0 && (!best || d.amount > best.amount) ? d : best), null);
  if (topDay) {
    const times = expenses.dailyAverage && expenses.dailyAverage > 0 ? topDay.amount / expenses.dailyAverage : 0;
    out.push({
      id: 'highest-day',
      title: `You spent the most on ${dateText(topDay.date)}: ${money(topDay.amount)}.`,
      detail: times >= 1.5 ? `That is about ${Math.round(times * 10) / 10} times your average day. Big days like this shape your total the most.` : 'Your spending was fairly even across days.',
      tone: 'neutral',
    });
  } else {
    out.push({ id: 'highest-day', title: 'No spending days to compare.', detail: 'No ordinary expenses were recorded in this period.', tone: 'unavailable' });
  }

  // Busiest weekday (only meaningful with at least two of each weekday).
  if (expenses.total > 0) {
    if (expenses.weekdays.every((w) => w.occurrences >= 2)) {
      const w = [...expenses.weekdays].sort((a, b) => b.amount - a.amount || a.weekday - b.weekday)[0];
      out.push({
        id: 'busiest-weekday',
        title: `You spent the most money on ${w.label}s.`,
        detail: `${money(w.amount)} across ${plural(w.occurrences, w.label)}. Knowing your heaviest day of the week helps you plan.`,
        tone: 'neutral',
      });
    } else {
      out.push({
        id: 'busiest-weekday',
        title: 'Weekday comparison is not available.',
        detail: 'Every day of the week needs to appear at least twice. Choose a period of two weeks or more.',
        tone: 'unavailable',
      });
    }
  }

  // Most frequent spending category, and most frequent category overall.
  const frequent = expenses.mostFrequent;
  const overall = r.mostFrequentCategory;
  if (frequent) {
    const same = overall?.category === frequent.category;
    out.push({
      id: 'frequent-spending-category',
      title: `${frequent.category} was where you spent most often: ${plural(frequent.count, 'time')}.`,
      detail: `${money(frequent.amount)} in total, about ${money(fromMinor(Math.round(toMinor(frequent.amount) / frequent.count)))} each time.${same ? ' It was also the most common category across all your transactions.' : ''}`,
      tone: 'neutral',
    });
  }
  if (overall && overall.category !== frequent?.category) {
    out.push({
      id: 'frequent-category',
      title: `Your most common transaction category was ${overall.category}.`,
      detail: `${overall.count} of ${r.transactionCount} transactions in this period, counting income, spending and card records.`,
      tone: 'neutral',
    });
  }

  // Income days and how regularly money came in.
  if (income.count > 0) {
    out.push({
      id: 'income-days',
      title: `You received income on ${plural(income.activeDays, 'different day', 'different days')}.`,
      detail: `${money(income.total)} came in from ${plural(income.count, 'transaction')}.`,
      tone: 'neutral',
    });
  } else {
    out.push({ id: 'income-days', title: 'No income was recorded in this period.', detail: 'Money left over is negative whenever anything was spent.', tone: 'attention' });
  }
  const startedMonths = r.cashFlow.months.filter((m) => `${m.month}-01` <= r.today);
  if (startedMonths.length >= 3) {
    const withIncome = startedMonths.filter((m) => m.income > 0);
    if (withIncome.length > 0) {
      const values = withIncome.map((m) => m.income);
      out.push({
        id: 'income-consistency',
        title: `You received money in ${withIncome.length} of ${startedMonths.length} months.`,
        detail: `Monthly income ranged from ${money(Math.min(...values))} to ${money(Math.max(...values))}. Regular income makes planning easier.`,
        tone: withIncome.length === startedMonths.length ? 'positive' : 'neutral',
      });
    } else {
      out.push({ id: 'income-consistency', title: `No income was recorded in any of the ${startedMonths.length} months.`, detail: 'How regularly you received money cannot be judged without income.', tone: 'attention' });
    }
  } else if (income.count > 0) {
    out.push({
      id: 'income-consistency',
      title: 'How regularly you received money is not shown.',
      detail: 'It needs at least three months. Choose a quarterly or longer period to see it.',
      tone: 'unavailable',
    });
  }

  // Unusually large expenses, judged against the user's own earlier expenses.
  const history = all.filter((t) => t.date < period.from && isOrdinaryExpense(t));
  if (history.length >= UNUSUAL_MIN_HISTORY) {
    const avg = sumMinor(history) / history.length;
    const unusual = current.filter((t) => isOrdinaryExpense(t) && toMinor(t.amount) >= avg * UNUSUAL_FACTOR).sort((a, b) => b.amount - a.amount || compareChronological(a, b));
    const avgText = money(fromMinor(Math.round(avg)));
    out.push(unusual.length > 0
      ? {
          id: 'unusual',
          title: unusual.length === 1 ? 'One expense was much larger than your usual spending.' : `${unusual.length} expenses were much larger than your usual spending.`,
          detail: `The largest was ${money(unusual[0].amount)} on ${dateText(unusual[0].date)}${unusual[0].description?.trim() ? ` (${unusual[0].description.trim()})` : ''}. Each is at least ${UNUSUAL_FACTOR} times your earlier average of ${avgText}, based on ${history.length} earlier expenses. Worth checking they were expected.`,
          tone: 'attention',
        }
      : {
          id: 'unusual',
          title: 'No unusually large expenses.',
          detail: `No expense reached ${UNUSUAL_FACTOR} times your earlier average of ${avgText}.`,
          tone: 'positive',
        });
  } else {
    out.push({
      id: 'unusual',
      title: 'Unusually large expenses are not checked yet.',
      detail: `This needs at least ${UNUSUAL_MIN_HISTORY} earlier expenses to know what is usual for you; ${history.length} ${history.length === 1 ? 'is' : 'are'} recorded before this period.`,
      tone: 'unavailable',
    });
  }

  // Largest single payment (ordinary expense or card purchase).
  const biggest = largest(current.filter((t) => isOrdinaryExpense(t) || isCardPurchase(t)));
  if (biggest) {
    out.push({
      id: 'largest',
      title: `Your largest single payment was ${money(biggest.amount)}.`,
      detail: `${dateText(biggest.date)}: ${biggest.description?.trim() || biggest.category} (${biggest.category}, ${isCardPurchase(biggest) ? 'paid by credit card' : 'paid from bank, UPI or cash'}).`,
      tone: 'neutral',
    });
  }
  return out;
}

function cardInsights(r: Omit<FinancialReport, 'insights' | 'ledger'>, money: (n: number) => string, dateText: (d: string) => string): Insight[] {
  const out: Insight[] = [];
  const c = r.cards;
  if (!c.hasCards) return out;
  const prevName = previousName(r.period, r.previous);
  const used = c.health.filter((h) => h.purchaseCount > 0).sort((a, b) => b.purchaseCount - a.purchaseCount || b.purchases - a.purchases || a.name.localeCompare(b.name));

  // Which card was used most.
  if (used.length > 1) {
    out.push({ id: 'card-most-used', title: `You used ${used[0].name} most often: ${plural(used[0].purchaseCount, 'purchase')}.`, detail: `${money(used[0].purchases)} was spent on it in this period.`, tone: 'neutral' });
  } else if (used.length === 1) {
    out.push({ id: 'card-most-used', title: `All card purchases were made on ${used[0].name}.`, detail: `${plural(used[0].purchaseCount, 'purchase')}, ${money(used[0].purchases)} in total.`, tone: 'neutral' });
  }

  // Highest share of the limit used.
  const withLimit = c.health.filter((h) => h.utilizationPct !== null).sort((a, b) => (b.utilizationPct ?? 0) - (a.utilizationPct ?? 0) || a.name.localeCompare(b.name));
  const top = withLimit[0];
  if (top && top.utilizationPct !== null) {
    out.push(top.overLimit > 0
      ? { id: 'card-highest-utilization', title: `${top.name} is over its credit limit by ${money(top.overLimit)}.`, detail: `${money(top.outstanding)} is recorded as still owed on a ${money(top.creditLimit ?? 0)} limit, as of ${dateText(c.asOf)}.`, tone: 'attention' }
      : {
          id: 'card-highest-utilization',
          title: `You used ${percentText(top.utilizationPct)} of your ${top.name} card's credit limit.`,
          detail: `${money(top.outstanding)} of its ${money(top.creditLimit ?? 0)} limit is still owed, as recorded on ${dateText(c.asOf)}.${withLimit.length > 1 ? ' That is the highest share of any card.' : ''}`,
          tone: 'neutral',
        });
  }

  // Highest amount still owed (when more than one card owes something).
  const owing = c.health.filter((h) => h.outstanding > 0).sort((a, b) => b.outstanding - a.outstanding || a.name.localeCompare(b.name));
  if (owing.length > 1) {
    out.push({ id: 'card-highest-outstanding', title: `${owing[0].name} has the most still owed: ${money(owing[0].outstanding)}.`, detail: `Across all cards, ${money(c.totalOutstanding)} is still owed in LifeOS records.`, tone: 'neutral' });
  }

  // Did the amount still owed go up or down?
  if (c.hasPreviousCardData) {
    const oc = c.outstandingComparison;
    out.push({
      id: 'card-outstanding-change',
      title: oc.change === 0
        ? `Your recorded card outstanding did not change compared with ${prevName}.`
        : `Your recorded card outstanding ${oc.change > 0 ? 'increased' : 'decreased'} by ${money(Math.abs(oc.change))} compared with ${prevName}.`,
      detail: `${money(oc.previous)} on ${dateText(c.previousAsOf)}, ${money(oc.current)} on ${dateText(c.asOf)}.`,
      tone: 'neutral',
      direction: direction(oc.change),
    });
  } else {
    out.push({ id: 'card-outstanding-change', title: 'No change in card outstanding can be shown.', detail: `No credit card records exist up to the end of ${prevName}, so there is nothing to compare with.`, tone: 'unavailable' });
  }

  // Purchases compared with repayments.
  const { purchases, repayments } = c.totals;
  if (purchases > 0 || repayments > 0) {
    const diff = fromMinor(toMinor(purchases) - toMinor(repayments));
    out.push({
      id: 'card-purchases-vs-repayments',
      title: diff > 0 ? 'Your repayments were lower than your purchases during this period.' : diff < 0 ? 'Your repayments were higher than your purchases during this period.' : 'Your repayments matched your purchases during this period.',
      detail: `Purchases ${money(purchases)}, repayments ${money(repayments)}.${diff > 0 ? ` The ${money(diff)} difference adds to what you owe.` : diff < 0 ? ` That brought what you owe down by ${money(-diff)}.` : ''}`,
      tone: 'neutral',
      direction: direction(diff),
    });
  } else {
    out.push({ id: 'card-purchases-vs-repayments', title: 'No card purchases or repayments in this period.', detail: c.totals.refunds > 0 ? `Only refunds were recorded: ${money(c.totals.refunds)}.` : 'Nothing was charged to or paid towards a card.', tone: 'neutral' });
  }

  // Card usage compared with the previous period.
  const pc = c.purchasesComparison;
  if (pc.previous > 0) {
    out.push({
      id: 'card-usage-change',
      title: pc.change === 0
        ? `You spent the same on cards as in ${prevName}.`
        : `You spent ${money(Math.abs(pc.change))} ${pc.change > 0 ? 'more' : 'less'} on cards than in ${prevName}${pc.changePct === null ? '' : ` (${pc.change > 0 ? '+' : '−'}${percentText(pc.changePct)})`}.`,
      detail: `${money(pc.current)} this period against ${money(pc.previous)} before.`,
      tone: 'neutral',
      direction: direction(pc.change),
    });
  } else if (pc.current > 0) {
    out.push({ id: 'card-usage-change', title: `You spent ${money(pc.current)} on cards.`, detail: `No card purchases were recorded in ${prevName}, so no percentage change is shown.`, tone: 'neutral' });
  }
  return out;
}

function changeInsights(r: Omit<FinancialReport, 'insights' | 'ledger'>, money: (n: number) => string): Insight[] {
  const prevName = previousName(r.period, r.previous);
  if (r.previousTransactionCount === 0) {
    return [{ id: 'no-previous', title: `Nothing to compare with in ${prevName}.`, detail: 'No transactions are recorded there, so changes are not shown.', tone: 'unavailable' }];
  }
  const out: Insight[] = [];
  const pct = (c: Comparison) => (c.changePct === null || c.change === 0 ? '' : ` (${c.change > 0 ? '+' : '−'}${percentText(c.changePct)})`);

  const ic = r.income.comparison;
  out.push(ic.previous > 0
    ? {
        id: 'change-income',
        title: ic.change === 0 ? `Your income was the same as in ${prevName}.` : `Your income ${ic.change > 0 ? 'increased' : 'decreased'} by ${money(Math.abs(ic.change))}${pct(ic)}.`,
        detail: `${money(ic.previous)} in ${prevName}, ${money(ic.current)} now.`,
        tone: ic.change > 0 ? 'positive' : ic.change < 0 ? 'negative' : 'neutral',
        direction: direction(ic.change),
      }
    : { id: 'change-income', title: `Your income was ${money(ic.current)}.`, detail: `No income was recorded in ${prevName}, so no percentage change is shown.`, tone: 'neutral', direction: direction(ic.change) });

  const ec = r.expenses.comparison;
  out.push(ec.previous > 0
    ? {
        id: 'change-expenses',
        title: ec.change === 0 ? `You spent the same as in ${prevName}.` : `You spent ${money(Math.abs(ec.change))} ${ec.change > 0 ? 'more' : 'less'} than in ${prevName}${pct(ec)}.`,
        detail: `Ordinary expenses: ${money(ec.previous)} before, ${money(ec.current)} now.`,
        tone: ec.change > 0 ? 'negative' : ec.change < 0 ? 'positive' : 'neutral',
        direction: direction(ec.change),
      }
    : { id: 'change-expenses', title: `You spent ${money(ec.current)} on ordinary expenses.`, detail: `None were recorded in ${prevName}, so no percentage change is shown.`, tone: 'neutral', direction: direction(ec.change) });

  const nc = r.cashFlow.netComparison;
  out.push({
    id: 'change-net',
    title: nc.change === 0 ? 'The same amount of money was left over.' : `${money(Math.abs(nc.change))} ${nc.change > 0 ? 'more' : 'less'} money was left over than in ${prevName}.`,
    detail: `Money left over: ${signedMoney(nc.previous, money)} before, ${signedMoney(nc.current, money)} now.`,
    tone: nc.change > 0 ? 'positive' : nc.change < 0 ? 'negative' : 'neutral',
    direction: direction(nc.change),
  });

  const avg = r.expenses.dailyAverage;
  const prevAvg = r.expenses.previousDailyAverage;
  if (avg !== null && prevAvg !== null) {
    const d = compare(avg, prevAvg);
    out.push({
      id: 'change-daily',
      title: d.change === 0 ? 'Your average daily spending did not change.' : `Your average daily spending ${d.change > 0 ? 'increased' : 'decreased'} from ${money(prevAvg)} to ${money(avg)}.`,
      detail: 'Comparing days evenly is fairer when periods have different lengths.',
      tone: d.change > 0 ? 'negative' : d.change < 0 ? 'positive' : 'neutral',
      direction: direction(d.change),
    });
  }

  // The two categories that changed the most.
  for (const cat of r.expenses.categoryChanges.filter((c) => c.change !== 0).slice(0, 2)) {
    out.push({
      id: `change-category-${cat.category}`,
      title: cat.previous > 0 && cat.current > 0
        ? `Your ${cat.category} expenses ${cat.change > 0 ? 'increased' : 'decreased'} by ${percentText(cat.changePct ?? 0)}.`
        : cat.previous === 0
          ? `You spent ${money(cat.current)} on ${cat.category}, which you did not spend on in ${prevName}.`
          : `You spent nothing on ${cat.category}, down from ${money(cat.previous)}.`,
      detail: `${money(cat.previous)} before, ${money(cat.current)} now (${cat.change > 0 ? '+' : '−'}${money(Math.abs(cat.change))}).`,
      tone: cat.change > 0 ? 'negative' : 'positive',
      direction: direction(cat.change),
    });
  }
  return out;
}

/** "+₹1,000", "−₹500" or "₹0". */
export function signedMoney(v: number, money: (n: number) => string): string {
  return v > 0 ? `+${money(v)}` : v < 0 ? `−${money(-v)}` : money(0);
}

function buildInsights(r: Omit<FinancialReport, 'insights' | 'ledger'>, all: readonly Transaction[], current: readonly Transaction[], money: (n: number) => string, dateText: (d: string) => string): ReportInsights {
  if (r.transactionCount === 0) {
    const none: Insight = { id: 'no-transactions', title: 'No transactions are recorded in this period.', detail: `Nothing was found between ${r.period.rangeLabel.replace(' to ', ' and ')}, so there are no habits to describe.`, tone: 'unavailable' };
    return { habits: [none], cards: cardInsights(r, money, dateText), changes: changeInsights(r, money) };
  }
  return { habits: habitInsights(r, all, current, money, dateText), cards: cardInsights(r, money, dateText), changes: changeInsights(r, money) };
}

// ---- Ledger ----------------------------------------------------------------------------

function buildLedger(current: readonly Transaction[], input: ReportInput, summary: DashboardSummary): Ledger {
  const cardsById = new Map(input.cards.map((c) => [c.id, c]));
  const tripTitles = new Map(input.trips.map((t) => [t.id, t.title]));
  const sorted = [...current].sort(compareChronological);

  const rows: LedgerRow[] = sorted.map((t, i) => {
    const kind = ledgerKind(t);
    const description = t.description?.trim() ?? '';
    const notes = t.notes?.trim() ?? '';
    const pending = notes === NOTES_NEEDED;
    const role = t.importDetails?.counterpartyRole;
    return {
      serial: i + 1,
      id: t.id,
      date: t.date,
      time: t.time && /^\d{1,2}:\d{2}$/.test(t.time) ? t.time : null,
      description: description || 'No description recorded',
      hasDescription: !!description,
      counterparty: counterpartyOf(t),
      counterpartyLabel: role === 'sender' || (!role && kind === 'income') ? 'From' : 'Paid to',
      category: t.category?.trim() || 'Uncategorised',
      kind,
      paymentMethod: t.paymentMethod?.trim() || null,
      cardName: kind.startsWith('card_') ? cardLabel(t, cardsById) || null : null,
      amount: fromMinor(toMinor(t.amount)),
      notes: notes && !pending ? notes : null,
      notesPending: pending,
      specialNotes: t.specialNotes?.trim() || null,
      tripTitle: t.tripId ? tripTitles.get(t.tripId) ?? 'Trip no longer on this device' : null,
      tripDescription: t.tripDescription?.trim() || null,
      reference: t.importDetails?.reference?.trim() || null,
    };
  });

  const kinds: LedgerKind[] = ['income', 'expense', 'card_purchase', 'card_repayment', 'card_refund'];
  const minorBy = new Map<LedgerKind, { count: number; minor: number }>(kinds.map((k) => [k, { count: 0, minor: 0 }]));
  for (const row of rows) {
    const s = minorBy.get(row.kind)!;
    s.count += 1;
    s.minor += toMinor(row.amount);
  }
  const subtotals = kinds.map((kind) => ({ kind, label: LEDGER_KIND_LABELS[kind], count: minorBy.get(kind)!.count, amount: fromMinor(minorBy.get(kind)!.minor) }));
  const m = (k: LedgerKind) => minorBy.get(k)!.minor;
  const ledgerNet = fromMinor(m('income') - m('expense') - m('card_repayment'));

  const line = (label: string, ledger: number, report: number, isCount = false, signed = false): ReconciliationLine => ({
    label,
    ledger,
    report,
    matches: isCount ? ledger === report : toMinor(ledger) === toMinor(report),
    ...(isCount ? { isCount } : {}),
    ...(signed ? { signed } : {}),
  });
  const reconciliation = [
    line('Number of transactions', rows.length, summary.transactionCount, true),
    line('Income', fromMinor(m('income')), summary.totalIncome),
    line('Ordinary expenses', fromMinor(m('expense')), summary.totalExpenses),
    line('Credit card purchases', fromMinor(m('card_purchase')), summary.cardSpending),
    line('Card bill repayments', fromMinor(m('card_repayment')), summary.cardBillPayments),
    line('Refunds to cards', fromMinor(m('card_refund')), summary.cardRefunds),
    line('Money left over (income − expenses − card bills)', ledgerNet, summary.netBalance, false, true),
  ];

  return { rows, subtotals, reconciliation, allMatch: reconciliation.every((l) => l.matches) };
}

function mostFrequentCategory(current: readonly Transaction[]): { category: string; count: number } | null {
  const counts = new Map<string, number>();
  for (const t of current) {
    const c = t.category?.trim();
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let best: { category: string; count: number } | null = null;
  for (const [category, count] of counts) {
    if (!best || count > best.count || (count === best.count && category.localeCompare(best.category) < 0)) best = { category, count };
  }
  return best;
}

// ---- Report ----------------------------------------------------------------------------

export function buildFinancialReport(input: ReportInput, format: { money: (n: number) => string; date: (d: string) => string }): FinancialReport {
  const { period, transactions } = input;
  const today = toDateString(input.generatedAt);
  const previous = previousReportPeriod(period);
  const current = transactions.filter((t) => inReportPeriod(t.date, period));
  const before = transactions.filter((t) => inReportPeriod(t.date, previous));

  const summary = calculateSummary(current as Transaction[]);
  const previousSummary = calculateSummary(before as Transaction[]);
  const months = monthRows(current, period);
  const expenses = expenseSection(current, before, summary, previousSummary, period, previous, today);

  const base = {
    period,
    previous,
    generatedAt: input.generatedAt,
    today,
    currencySymbol: input.currencySymbol,
    transactionCount: current.length,
    previousTransactionCount: before.length,
    summary,
    previousSummary,
    income: incomeSection(current, previousSummary, summary, months, today, period),
    expenses,
    cashFlow: {
      income: summary.totalIncome,
      expenses: summary.totalExpenses,
      cardBillPayments: summary.cardBillPayments,
      net: summary.netBalance,
      savingsRate: savingsRate(summary),
      previousSavingsRate: savingsRate(previousSummary),
      months,
      incomeComparison: compare(summary.totalIncome, previousSummary.totalIncome),
      expensesComparison: compare(summary.totalExpenses, previousSummary.totalExpenses),
      netComparison: compare(summary.netBalance, previousSummary.netBalance),
    },
    cards: cardSection(input, current, before, period, previous, today),
    merchants: merchantSection(current, expenses.breakdown),
    trips: tripSection(input, current, period, today),
    mostFrequentCategory: mostFrequentCategory(current),
  };

  return {
    ...base,
    insights: buildInsights(base, transactions, current, format.money, format.date),
    ledger: buildLedger(current, input, summary),
  };
}
