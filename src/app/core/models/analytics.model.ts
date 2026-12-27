import { Transaction } from './transaction.model';

/**
 * Ordinary finance (bank, UPI and cash) for a period, with the credit card
 * totals beside it. Card figures are never part of the ordinary ones.
 */
export interface DashboardSummary {
  /** Ordinary income (refunds credited to a card are not included). */
  totalIncome: number;
  /** Ordinary expenses paid from the bank, UPI or cash (no card purchases, no card bill payments). */
  totalExpenses: number;
  /**
   * Change to the bank/cash balance: income − ordinary expenses − card bills
   * paid. Card purchases and card refunds don't touch it. Over all time this
   * is the Total Balance; for a period it is the net cash flow (savings).
   */
  netBalance: number;
  /** netBalance as a share of income, never below 0. */
  savingsRate: number;
  /** Credit card purchases (card spending; not in totalExpenses). */
  cardSpending: number;
  /** Credit card bills paid from the bank, UPI or cash (in netBalance; never spending). */
  cardBillPayments: number;
  /** Refunds credited to credit cards (lower the card outstanding; not income). */
  cardRefunds: number;
  transactionCount: number;
  avgTransactionValue: number;
}

export interface CategoryAggregation {
  category: string;
  amount: number;
  percentage: number;
  count: number;
}

export interface MonthlyData {
  month: string;
  label: string;
  income: number;
  /** Ordinary expenses. */
  expenses: number;
  /** Credit card bills paid this month (cash flow, not spending). */
  cardBillPayments: number;
  /** Cash flow: income − expenses − card bills paid. */
  net: number;
  savingsRate: number;
  transactionCount: number;
}

export interface DailyData {
  date: string;
  label: string;
  expenses: number;
  income: number;
  transactionCount: number;
}

export interface AnalyticsSummary {
  totalIncome: number;
  totalExpenses: number;
  netBalance: number;
  topCategory: string | null;
  topCategoryAmount: number;
  avgTransactionValue: number;
  transactionCount: number;
  previousIncome?: number;
  previousExpenses?: number;
  previousNetBalance?: number;
  incomeChange?: number;
  expensesChange?: number;
  netBalanceChange?: number;
}

export interface DateRange {
  start: Date;
  end: Date;
  label: string;
}

export interface ChartData {
  categories: CategoryAggregation[];
  monthly: MonthlyData[];
  daily: DailyData[];
}

export interface PeriodComparison {
  current: DashboardSummary;
  previous?: DashboardSummary;
  incomeChange?: number;
  expensesChange?: number;
  netBalanceChange?: number;
}
