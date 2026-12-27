/**
 * Structured input and validated output for the AI analysis tasks
 * (monthly_analysis, trip_summary), plus the deterministic on-device
 * observations shown when AI isn't available. Framework-free and tested.
 *
 * Privacy: monthly analysis sends only amounts, categories, dates and counts
 * (no descriptions, notes, merchants or payment details). A trip summary is
 * a user-requested write-up of that trip, so it also sends the trip's own
 * texts (title, description, members, memory points, itinerary, and the
 * descriptions/memory notes of its transactions) — never notes, special
 * notes, merchants, ids or other transactions.
 */
import type { Transaction } from '../models/transaction.model';
import type { Trip } from '../models/trip.model';
import type { TripFinancials } from '../utilities/trip.util';
import { formatDayMonYear, formatTripDate, paymentAccount, tripLifecycle } from '../utilities/trip.util';
import { formatCurrency, parseDate, toDateString } from '../utilities/format.util';
import { fingerprint, fromMinor, percentOf, toMinor } from '../utilities/money.util';
import { cardPeriodTotals, isOrdinaryExpense, isOrdinaryIncome } from '../utilities/credit-card.util';

// ---- Monthly facts ------------------------------------------------------------------

export interface MonthlyCategoryFact {
  category: string;
  amount: number;
  sharePct: number;
  count: number;
  /** Same category over the same days of the previous month. */
  previousSamePeriod: number;
}

export interface MonthlyFacts {
  month: string;
  monthKey: string;
  /** True while the month is still in progress (figures are month-to-date). */
  monthToDate: boolean;
  daysCovered: number;
  currency: { code: string; symbol: string };
  /** Ordinary finance (bank, UPI, cash). net = income − expenses − card bills paid. */
  totals: { income: number; expenses: number; net: number; expenseCount: number; savingsRatePct: number | null };
  /** Credit card activity this month, kept apart from expenses. Present only when there was any. */
  creditCard?: { purchases: number; billPayments: number; refunds: number };
  previousMonth: { month: string; expensesSamePeriod: number; expensesFullMonth: number; income: number };
  categories: MonthlyCategoryFact[];
  largestExpenses: { date: string; category: string; amount: number; timesTypical: number }[];
  typicalExpense: number;
  spendingByWeekday: Record<string, number>;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * Facts about one calendar month ("YYYY-MM"), computed from the given
 * transactions. For the current month, comparisons use the same number of
 * days of the previous month so a half month isn't compared with a full one.
 */
export function buildMonthlyFacts(
  transactions: Transaction[],
  monthKey: string,
  currency: { code: string; symbol: string },
  today: Date = new Date(),
): MonthlyFacts {
  const [year, month] = monthKey.split('-').map(Number);
  const first = new Date(year, month - 1, 1);
  const last = new Date(year, month, 0);
  const todayKey = toDateString(today);
  const monthToDate = todayKey >= toDateString(first) && todayKey <= toDateString(last);
  const daysCovered = monthToDate ? today.getDate() : last.getDate();

  const prevFirst = new Date(year, month - 2, 1);
  const prevLast = new Date(year, month - 1, 0);
  const prevSameEnd = new Date(year, month - 2, Math.min(daysCovered, prevLast.getDate()));

  const from = toDateString(first);
  const to = toDateString(monthToDate ? today : last);
  const current = transactions.filter((t) => t.date >= from && t.date <= to);
  const previous = transactions.filter((t) => t.date >= toDateString(prevFirst) && t.date <= toDateString(prevLast));
  const previousSame = previous.filter((t) => t.date <= toDateString(prevSameEnd));

  // Ordinary finance only: card purchases, bills and refunds are reported in creditCard.
  const matches = (t: Transaction, type: 'income' | 'expense') => (type === 'expense' ? isOrdinaryExpense(t) : isOrdinaryIncome(t));
  const sum = (list: Transaction[], type: 'income' | 'expense') =>
    fromMinor(list.filter((t) => matches(t, type)).reduce((s, t) => s + toMinor(t.amount), 0));

  const expenses = current.filter(isOrdinaryExpense);
  const income = sum(current, 'income');
  const spent = sum(current, 'expense');

  const byCategory = new Map<string, { minor: number; count: number }>();
  for (const t of expenses) {
    const e = byCategory.get(t.category) ?? { minor: 0, count: 0 };
    e.minor += toMinor(t.amount);
    e.count += 1;
    byCategory.set(t.category, e);
  }
  const prevByCategory = new Map<string, number>();
  for (const t of previousSame.filter(isOrdinaryExpense)) {
    prevByCategory.set(t.category, (prevByCategory.get(t.category) ?? 0) + toMinor(t.amount));
  }
  const spentMinor = toMinor(spent);
  const card = cardPeriodTotals(current);
  const billsMinor = toMinor(card.repayments);
  const categoryNames = new Set([...byCategory.keys(), ...prevByCategory.keys()]);
  const categories: MonthlyCategoryFact[] = [...categoryNames]
    .map((category) => {
      const cur = byCategory.get(category);
      return {
        category,
        amount: fromMinor(cur?.minor ?? 0),
        sharePct: percentOf(cur?.minor ?? 0, spentMinor),
        count: cur?.count ?? 0,
        previousSamePeriod: fromMinor(prevByCategory.get(category) ?? 0),
      };
    })
    .sort((a, b) => b.amount - a.amount || b.previousSamePeriod - a.previousSamePeriod || a.category.localeCompare(b.category));

  const sortedAmounts = expenses.map((t) => t.amount).sort((a, b) => a - b);
  const typical = sortedAmounts.length ? median(sortedAmounts) : 0;
  const largestExpenses = [...expenses]
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3)
    .map((t) => ({
      date: t.date,
      category: t.category,
      amount: t.amount,
      timesTypical: typical > 0 ? Math.round((t.amount / typical) * 10) / 10 : 0,
    }));

  const weekday: Record<string, number> = {};
  for (const t of expenses) {
    const name = WEEKDAYS[parseDate(t.date).getDay()];
    weekday[name] = fromMinor(toMinor(weekday[name] ?? 0) + toMinor(t.amount));
  }

  return {
    month: `${MONTHS[month - 1]} ${year}`,
    monthKey,
    monthToDate,
    daysCovered,
    currency,
    totals: {
      income,
      expenses: spent,
      net: fromMinor(toMinor(income) - spentMinor - billsMinor),
      expenseCount: expenses.length,
      savingsRatePct: income > 0 ? percentOf(toMinor(income) - spentMinor - billsMinor, toMinor(income)) : null,
    },
    ...(card.purchases || card.repayments || card.refunds
      ? { creditCard: { purchases: card.purchases, billPayments: card.repayments, refunds: card.refunds } }
      : {}),
    previousMonth: {
      month: `${MONTHS[prevFirst.getMonth()]} ${prevFirst.getFullYear()}`,
      expensesSamePeriod: sum(previousSame, 'expense'),
      expensesFullMonth: sum(previous, 'expense'),
      income: sum(previous, 'income'),
    },
    categories,
    largestExpenses,
    typicalExpense: typical,
    spendingByWeekday: weekday,
  };
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function monthlyFactsFingerprint(facts: MonthlyFacts): string {
  return fingerprint(facts);
}

// ---- Analysis results -----------------------------------------------------------------

export interface MonthlyAnalysis {
  observations: string[];
  unusual: string[];
  savings: string[];
}

export interface TripSummaryResult {
  narrative: string;
  highlights: string[];
  financialAnalysis: string[];
  savingTips: string[];
}

/** Thrown when an AI answer isn't the JSON shape asked for. */
export class AiOutputError extends Error {
  constructor(message = 'The AI answer could not be read') {
    super(message);
    this.name = 'AiOutputError';
  }
}

const MAX_ITEM_CHARS = 320;

/** Extracts the first JSON object from a reply (tolerates ```json fences or stray text). */
export function extractJsonObject(text: string): Record<string, unknown> {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new AiOutputError();
  try {
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new AiOutputError();
}

function stringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.replace(/^\s*[-•*\d.)]+\s*/, '').trim())
    .filter((v) => v.length > 0)
    .map((v) => (v.length > MAX_ITEM_CHARS ? `${v.slice(0, MAX_ITEM_CHARS - 1)}…` : v))
    .slice(0, max);
}

export function parseMonthlyAnalysis(text: string): MonthlyAnalysis {
  const obj = extractJsonObject(text);
  const result = {
    observations: stringList(obj['observations'], 5),
    unusual: stringList(obj['unusual'], 3),
    savings: stringList(obj['savings'], 3),
  };
  if (result.observations.length + result.unusual.length + result.savings.length === 0) {
    throw new AiOutputError('The AI answer had no observations');
  }
  return result;
}

export function parseTripSummary(text: string): TripSummaryResult {
  const obj = extractJsonObject(text);
  const narrative = typeof obj['narrative'] === 'string' ? obj['narrative'].trim().slice(0, 2400) : '';
  if (!narrative) throw new AiOutputError('The AI answer had no narrative');
  return {
    narrative,
    highlights: stringList(obj['highlights'], 4),
    financialAnalysis: stringList(obj['financialAnalysis'], 5),
    savingTips: stringList(obj['savingTips'], 4),
  };
}

// ---- On-device observations (no AI) ------------------------------------------------------

/** Planned, recurring costs: a large one is expected, never "unusual". */
const FIXED_COSTS = new Set(['Room Rent', 'EMIs', 'Credit Card Bills', 'Electricity Bills', 'Education', 'Mobile Recharge']);

const DISCRETIONARY = new Set([
  'Food',
  'Snacks',
  'Shopping (Accessories)',
  'Shopping (Clothes)',
  'Shopping (Electronics)',
  'Shopping (Others)',
  'Others',
  'Transportation',
]);

/**
 * Observations computed directly from the facts. Every sentence quotes a
 * figure from the data; when the data can't support a point, it is left out.
 */
export function localMonthlyAnalysis(f: MonthlyFacts): MonthlyAnalysis {
  const money = (n: number) => formatCurrency(n, f.currency.symbol);
  const period = f.monthToDate ? `so far in ${f.month}` : `in ${f.month}`;
  const observations: string[] = [];
  const unusual: string[] = [];
  const savings: string[] = [];

  if (f.totals.expenseCount === 0 && f.totals.income === 0) {
    return { observations, unusual, savings };
  }

  observations.push(
    `You spent ${money(f.totals.expenses)} across ${f.totals.expenseCount} ${f.totals.expenseCount === 1 ? 'expense' : 'expenses'} ${period}` +
      (f.totals.income > 0 ? `, against ${money(f.totals.income)} of income.` : ', with no income recorded yet.'),
  );

  const spending = f.categories.filter((c) => c.amount > 0);
  if (spending.length > 0) {
    const top = spending[0];
    observations.push(`${top.category} is your largest category at ${money(top.amount)} (${top.sharePct}% of spending).`);
    if (spending.length > 1) {
      const topThreeShare = Math.round(spending.slice(0, 3).reduce((s, c) => s + c.sharePct, 0) * 10) / 10;
      if (spending.length > 3 && topThreeShare >= 60) {
        observations.push(`Three categories (${spending.slice(0, 3).map((c) => c.category).join(', ')}) make up ${topThreeShare}% of your spending.`);
      }
    }
  }

  const prev = f.previousMonth.expensesSamePeriod;
  if (prev > 0 && f.totals.expenses > 0) {
    const change = Math.round(((f.totals.expenses - prev) / prev) * 1000) / 10;
    const span = f.monthToDate ? `the first ${f.daysCovered} days of ${f.previousMonth.month}` : f.previousMonth.month;
    if (Math.abs(change) >= 5) {
      observations.push(`Spending is ${change > 0 ? 'up' : 'down'} ${Math.abs(change)}% compared with ${span} (${money(prev)}).`);
    } else {
      observations.push(`Spending is in line with ${span} (${money(prev)}).`);
    }
  }

  if (f.totals.savingsRatePct !== null) {
    observations.push(
      f.totals.net >= 0
        ? `You kept ${f.totals.savingsRatePct}% of your income (${money(f.totals.net)}) ${period}.`
        : `Expenses are ${money(-f.totals.net)} more than income ${period}.`,
    );
  }

  // Unusual: single expenses far above the typical one, and sharp category jumps.
  for (const e of f.largestExpenses) {
    if (!FIXED_COSTS.has(e.category) && f.totals.expenseCount >= 4 && e.timesTypical >= 3 && e.amount >= f.totals.expenses * 0.1) {
      unusual.push(`A ${money(e.amount)} ${e.category} expense on ${formatDayMonYear(e.date)} is ${e.timesTypical}× your typical expense of ${money(f.typicalExpense)}.`);
    }
  }
  for (const c of f.categories) {
    if (unusual.length >= 3) break;
    if (!FIXED_COSTS.has(c.category) && c.previousSamePeriod > 0 && c.amount >= c.previousSamePeriod * 1.5 && c.amount - c.previousSamePeriod >= f.totals.expenses * 0.05) {
      unusual.push(`${c.category} rose to ${money(c.amount)} from ${money(c.previousSamePeriod)} over the same days last month.`);
    }
  }

  // Savings: categories you can control that grew, measured against last month.
  for (const c of f.categories) {
    if (savings.length >= 3) break;
    if (DISCRETIONARY.has(c.category) && c.previousSamePeriod > 0 && c.amount > c.previousSamePeriod) {
      savings.push(`Bringing ${c.category} back to last month's ${money(c.previousSamePeriod)} would save ${money(c.amount - c.previousSamePeriod)}.`);
    }
  }
  if (f.totals.savingsRatePct !== null && f.totals.savingsRatePct < 10 && spending.length > 0 && savings.length < 3) {
    const top = spending.find((c) => DISCRETIONARY.has(c.category));
    if (top) {
      savings.push(`Your savings rate is ${f.totals.savingsRatePct}%; cutting ${top.category} by a tenth would free up ${money(Math.round(top.amount * 10) / 100)}.`);
    }
  }

  return { observations, unusual: unusual.slice(0, 3), savings };
}

// ---- Trip summary input ---------------------------------------------------------------------

const MAX_TRIP_TRANSACTIONS = 80;

export function buildTripSummaryInput(
  trip: Trip,
  financials: TripFinancials,
  transactions: Transaction[],
  currency: { code: string; symbol: string },
): Record<string, unknown> {
  const own = transactions
    .filter((t) => t.tripId === trip.id)
    .sort((a, b) => `${a.date}${a.time ?? ''}`.localeCompare(`${b.date}${b.time ?? ''}`));

  // Keep every transaction with a memory or trip note, then the largest others.
  const withText = own.filter((t) => t.tripMemory || t.tripDescription);
  const rest = own.filter((t) => !t.tripMemory && !t.tripDescription).sort((a, b) => b.amount - a.amount);
  const chosen = new Set([...withText, ...rest].slice(0, MAX_TRIP_TRANSACTIONS).map((t) => t.id));

  return {
    currency,
    trip: {
      title: trip.title,
      description: trip.description ?? null,
      location: trip.location ?? null,
      startDate: formatTripDate(trip.startDate),
      endDate: trip.endDate ? formatTripDate(trip.endDate) : null,
      status: { active: 'still ongoing', upcoming: 'not started yet', completed: 'completed' }[tripLifecycle(trip)],
      days: financials.days,
      members: trip.members,
      memoryPoints: trip.memories.map((m) => m.text),
      itinerary: trip.roadmap.map((r) => ({ day: r.date ? formatTripDate(r.date) : null, stop: r.title, notes: r.notes ?? null })),
      otherDetails: trip.details ?? null,
    },
    transactions: own
      .filter((t) => chosen.has(t.id))
      .map((t) => ({
        date: t.date,
        type: t.type,
        category: t.category,
        amount: t.amount,
        paidWith: paymentAccount(t),
        // SMS-imported descriptions are built from the bank message (payee, VPA):
        // never sent to AI. The user's own trip note for it still is.
        description: t.source === 'sms' ? null : t.description,
        tripNote: t.tripDescription ?? null,
        memory: t.tripMemory ?? null,
      })),
    transactionsOmitted: own.length - chosen.size,
    spending: {
      totalExpenses: financials.totalExpenses,
      totalIncome: financials.totalIncome,
      cash: financials.cashSpending,
      online: financials.onlineSpending,
      paymentNotRecorded: financials.unspecifiedSpending,
      creditCard: financials.cardSpending,
      creditCardRefunds: financials.cardRefunds,
      averagePerDay: financials.averageDaily,
      highestDay: financials.highestDay,
      categories: financials.categories,
      daily: financials.daily.filter((d) => d.amount > 0),
    },
    balances: {
      initialCash: financials.initialCash,
      initialOnline: financials.initialOnline,
      currentOrFinalCash: financials.expectedCash,
      currentOrFinalOnline: financials.expectedOnline,
      transfersNote: 'Transfers between cash and online and balance adjustments are not spending.',
    },
  };
}

/** Wraps structured input as the single text block an extract task receives. */
export function asDataBlock(data: unknown): { type: 'text'; text: string } {
  const json = JSON.stringify(data);
  return { type: 'text', text: `<lifeos_data>\n${json.length > 38_000 ? json.slice(0, 38_000) : json}\n</lifeos_data>` };
}
