import type { Transaction } from '../models/transaction.model';
import type {
  DashboardSummary,
  CategoryAggregation,
  MonthlyData,
  DailyData,
  AnalyticsSummary,
  ChartData,
  DateRange,
} from '../models/analytics.model';
import { getMonthKey, getMonthLabel, getDayLabel, isInRange, getPreviousDateRange } from './date.util';
import { formatCurrency, toDateString } from './format.util';
import { balanceEffectMinor, isCardBillPayment, isCardPurchase, isCardRefund, isOrdinaryExpense, isOrdinaryIncome } from './credit-card.util';
import { fromMinor, toMinor } from './money.util';

/** Newest first: by date, then time of day, then creation time. */
export function sortRecentFirst(transactions: Transaction[]): Transaction[] {
  return [...transactions].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (b.time ?? '').localeCompare(a.time ?? '') ||
      b.createdAt.localeCompare(a.createdAt),
  );
}

export function getRecentTransactions(transactions: Transaction[], limit: number): Transaction[] {
  return sortRecentFirst(transactions).slice(0, limit);
}

/**
 * One-sentence summary of the given transactions (savings + top expense category),
 * computed only from those transactions. Returns null when there is nothing to
 * say, so callers can show an empty state instead of made-up text.
 */
export function buildSpendingInsight(transactions: Transaction[], symbol: string): string | null {
  if (transactions.length === 0) {
    return null;
  }

  const summary = calculateSummary(transactions);
  const sentences: string[] = [];

  if (summary.totalIncome > 0) {
    if (summary.netBalance >= 0) {
      const rate = Number(((summary.netBalance / summary.totalIncome) * 100).toFixed(1));
      sentences.push(`You saved ${rate}% of your income this month.`);
    } else {
      sentences.push(
        `Your expenses exceeded your income by ${formatCurrency(-summary.netBalance, symbol)} this month.`,
      );
    }
  } else if (summary.totalExpenses > 0) {
    sentences.push(
      `No income recorded this month; expenses total ${formatCurrency(summary.totalExpenses, symbol)}.`,
    );
  }

  const [top] = aggregateByCategory(filterOrdinaryExpenses(transactions));

  if (top) {
    const share = Number(top.percentage.toFixed(1));
    sentences.push(
      `Top spending category: ${top.category} at ${formatCurrency(top.amount, symbol)} (${share}% of expenses).`,
    );
  }

  return sentences.length > 0 ? sentences.join(' ') : null;
}

export function filterByDateRange(transactions: Transaction[], range: DateRange): Transaction[] {
  return transactions.filter((t) => isInRange(t.date, range.start, range.end));
}

export function filterByType(transactions: Transaction[], type: 'income' | 'expense'): Transaction[] {
  return transactions.filter((t) => t.type === type);
}

/** Ordinary expenses: paid from the bank, UPI or cash (no card purchases, no card bill payments). */
export function filterOrdinaryExpenses(transactions: Transaction[]): Transaction[] {
  return transactions.filter(isOrdinaryExpense);
}

/**
 * Ordinary finance (bank, UPI and cash) for a set of transactions, with the
 * credit card totals kept beside it, never mixed in:
 * - totalIncome / totalExpenses: ordinary income and expenses only;
 * - netBalance: the change to the bank/cash balance (income − ordinary
 *   expenses − card bills paid). Card purchases and refunds don't touch it.
 * Without card entries everything is exactly as before (income − expenses).
 */
export function calculateSummary(transactions: Transaction[]): DashboardSummary {
  let income = 0;
  let expenses = 0;
  let card = 0;
  let billPayments = 0;
  let refunds = 0;
  let balance = 0;

  for (const t of transactions) {
    const amount = toMinor(t.amount);
    balance += balanceEffectMinor(t);
    if (isOrdinaryIncome(t)) income += amount;
    else if (isOrdinaryExpense(t)) expenses += amount;
    else if (isCardPurchase(t)) card += amount;
    else if (isCardBillPayment(t)) billPayments += amount;
    else if (isCardRefund(t)) refunds += amount;
  }

  const transactionCount = transactions.length;
  const avgTransactionValue = transactionCount > 0
    ? transactions.reduce((sum, t) => sum + t.amount, 0) / transactionCount
    : 0;

  return {
    totalIncome: fromMinor(income),
    totalExpenses: fromMinor(expenses),
    netBalance: fromMinor(balance),
    savingsRate: income > 0 ? Math.max(0, (balance / income) * 100) : 0,
    cardSpending: fromMinor(card),
    cardBillPayments: fromMinor(billPayments),
    cardRefunds: fromMinor(refunds),
    transactionCount,
    avgTransactionValue,
  };
}

export function aggregateByCategory(transactions: Transaction[]): CategoryAggregation[] {
  const map = new Map<string, { amount: number; count: number }>();

  for (const t of transactions) {
    const existing = map.get(t.category) ?? { amount: 0, count: 0 };
    existing.amount += t.amount;
    existing.count += 1;
    map.set(t.category, existing);
  }

  const total = Array.from(map.values()).reduce((sum, v) => sum + v.amount, 0);

  return Array.from(map.entries())
    .map(([category, val]) => ({
      category,
      amount: val.amount,
      percentage: total > 0 ? (val.amount / total) * 100 : 0,
      count: val.count,
    }))
    .sort((a, b) => b.amount - a.amount);
}

export function aggregateMonthly(transactions: Transaction[], monthsBack: number = 6): MonthlyData[] {
  const map = new Map<string, MonthlyData>();
  const now = new Date();

  for (let i = monthsBack - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = getMonthKey(d);
    map.set(key, {
      month: key,
      label: getMonthLabel(d),
      income: 0,
      expenses: 0,
      cardBillPayments: 0,
      net: 0,
      savingsRate: 0,
      transactionCount: 0,
    });
  }

  for (const t of transactions) {
    const d = new Date(t.date + 'T00:00:00');
    const key = getMonthKey(d);
    const entry = map.get(key);
    if (entry) {
      if (isOrdinaryIncome(t)) {
        entry.income += t.amount;
      } else if (isOrdinaryExpense(t)) {
        entry.expenses += t.amount;
      } else if (isCardBillPayment(t)) {
        entry.cardBillPayments += t.amount;
      }
      entry.transactionCount += 1;
    }
  }

  // Cash flow: card bills paid leave the bank/cash balance in the month they are paid.
  for (const entry of map.values()) {
    entry.net = entry.income - entry.expenses - entry.cardBillPayments;
    entry.savingsRate = entry.income > 0 ? (entry.net / entry.income) * 100 : 0;
  }

  return Array.from(map.values());
}

export function aggregateDaily(transactions: Transaction[], range: DateRange): DailyData[] {
  const map = new Map<string, DailyData>();
  const days: Date[] = [];

  const cursor = new Date(range.start);
  while (cursor <= range.end) {
    // Local date, matching how transaction dates are stored (toISOString shifts to UTC).
    const key = toDateString(cursor);
    map.set(key, {
      date: key,
      label: getDayLabel(new Date(cursor)),
      expenses: 0,
      income: 0,
      transactionCount: 0,
    });
    days.push(new Date(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }

  for (const t of transactions) {
    const entry = map.get(t.date);
    if (entry) {
      if (isOrdinaryIncome(t)) {
        entry.income += t.amount;
      } else if (isOrdinaryExpense(t)) {
        entry.expenses += t.amount;
      }
      entry.transactionCount += 1;
    }
  }

  return Array.from(map.values());
}

export function buildChartData(
  transactions: Transaction[],
  range: DateRange,
  monthsBack: number = 6
): ChartData {
  const filtered = filterByDateRange(transactions, range);
  const expenses = filterOrdinaryExpenses(filtered);

  return {
    categories: aggregateByCategory(expenses),
    monthly: aggregateMonthly(transactions, monthsBack),
    daily: aggregateDaily(filtered, range),
  };
}

export function buildAnalyticsSummary(
  transactions: Transaction[],
  range: DateRange
): AnalyticsSummary {
  const filtered = filterByDateRange(transactions, range);
  const summary = calculateSummary(filtered);
  const expenses = filterOrdinaryExpenses(filtered);
  const categories = aggregateByCategory(expenses);

  const topCategory = categories.length > 0 ? categories[0].category : null;
  const topCategoryAmount = categories.length > 0 ? categories[0].amount : 0;

  const result: AnalyticsSummary = {
    totalIncome: summary.totalIncome,
    totalExpenses: summary.totalExpenses,
    netBalance: summary.netBalance,
    topCategory,
    topCategoryAmount,
    avgTransactionValue: summary.avgTransactionValue,
    transactionCount: summary.transactionCount,
  };

  const prevRange = getPreviousDateRange(range);
  const prevFiltered = filterByDateRange(transactions, prevRange);
  if (prevFiltered.length > 0) {
    const prevSummary = calculateSummary(prevFiltered);
    result.previousIncome = prevSummary.totalIncome;
    result.previousExpenses = prevSummary.totalExpenses;
    result.previousNetBalance = prevSummary.netBalance;
    result.incomeChange = result.totalIncome - prevSummary.totalIncome;
    result.expensesChange = result.totalExpenses - prevSummary.totalExpenses;
    result.netBalanceChange = result.netBalance - prevSummary.netBalance;
  }

  return result;
}

export interface CategoryBreakdownRow {
  category: string;
  amount: number;
  /** Share of total expenses in the period, 0–100, one decimal. */
  percentage: number;
  count: number;
}

/**
 * Spending per category for a set of transactions. By default ordinary
 * expenses only; pass isCardPurchase for credit card spending, which is
 * analysed separately. Every configured category appears, including those
 * with no spending, plus any other category found in the data. Sorted by
 * amount (highest first), then alphabetically, so the order is stable.
 * Percentages share one base: the period's total of the included records.
 */
export function buildCategoryBreakdown(
  transactions: Transaction[],
  configured: readonly string[],
  include: (t: Transaction) => boolean = isOrdinaryExpense,
): CategoryBreakdownRow[] {
  const totals = new Map<string, { minor: number; count: number }>();
  for (const c of configured) totals.set(c, { minor: 0, count: 0 });

  let totalMinor = 0;
  for (const t of transactions) {
    if (!include(t)) continue;
    const minor = Math.round(t.amount * 100);
    const entry = totals.get(t.category) ?? { minor: 0, count: 0 };
    entry.minor += minor;
    entry.count += 1;
    totals.set(t.category, entry);
    totalMinor += minor;
  }

  return [...totals.entries()]
    .map(([category, v]) => ({
      category,
      amount: v.minor / 100,
      percentage: totalMinor > 0 ? Math.round((v.minor / totalMinor) * 1000) / 10 : 0,
      count: v.count,
    }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));
}

// ---- Cumulative spending, this month vs last month ---------------------------------

export interface CumulativeSpendSeries {
  /** Days in the current month (x axis runs 1..daysInMonth). */
  daysInMonth: number;
  /** Day of the month reached so far (the current series stops here). */
  dayReached: number;
  /** Running expense total for this month, index 0 = day 1. */
  current: number[];
  /** Running expense total for the previous month, index 0 = day 1, capped to daysInMonth. */
  previous: number[];
  /** Previous month's running total at the same day reached. */
  previousAtSameDay: number;
}

/**
 * Running expense totals day by day for a month ("YYYY-MM") and the month
 * before it, so the two can be compared on the same day of the month.
 */
export function cumulativeMonthSpend(transactions: Transaction[], monthKey: string, today: Date = new Date()): CumulativeSpendSeries {
  const [year, month] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const prevYear = month === 1 ? year - 1 : year;
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevDays = new Date(prevYear, prevMonth, 0).getDate();
  const prevKey = `${prevYear}-${String(prevMonth).padStart(2, '0')}`;

  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
  const dayReached = todayKey === monthKey ? today.getDate() : todayKey > monthKey ? daysInMonth : 0;

  const perDay = (key: string, days: number) => {
    const minor = new Array<number>(days).fill(0);
    for (const t of transactions) {
      if (!isOrdinaryExpense(t) || !t.date.startsWith(key)) continue;
      const day = Number(t.date.slice(8, 10));
      if (day >= 1 && day <= days) minor[day - 1] += Math.round(t.amount * 100);
    }
    let running = 0;
    return minor.map((m) => (running += m) / 100);
  };

  const current = perDay(monthKey, daysInMonth).slice(0, dayReached);
  const previousFull = perDay(prevKey, prevDays);
  const previous = previousFull.slice(0, Math.min(prevDays, daysInMonth));
  const sameDay = Math.min(dayReached, prevDays);

  return {
    daysInMonth,
    dayReached,
    current,
    previous,
    previousAtSameDay: sameDay > 0 ? previousFull[sameDay - 1] : 0,
  };
}
