import type { Transaction } from '../models/transaction.model';
import { isCashPayment } from '../models/transaction.model';
import type { Trip, TripAccount, TripBalanceEntry } from '../models/trip.model';
import { fingerprint, fromMinor, percentOf, toMinor } from './money.util';
import { parseDate, toDateString } from './format.util';

// ---- Dates ---------------------------------------------------------------------

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const WEEKDAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

/** "2026-12-17" → "17-DEC-2026" (empty for invalid input). */
export function formatDayMonYear(date: string | undefined | null): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const d = parseDate(date);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;
}

/** Trip date display: "2026-12-17" → "17-DEC-2026 THURSDAY". */
export function formatTripDate(date: string | undefined | null): string {
  const base = formatDayMonYear(date);
  return base ? `${base} ${WEEKDAYS[parseDate(date as string).getDay()]}` : '';
}

/** Local time (ms) of a "YYYY-MM-DD" date at "HH:mm" (start of the day when no valid time). */
export function localDateTimeMs(date: string, time?: string): number {
  const [h, m] = (time && /^\d{1,2}:\d{2}$/.test(time) ? time : '00:00').split(':').map(Number);
  const d = parseDate(date);
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

/** Last millisecond of a local "YYYY-MM-DD" day. */
export function endOfDayMs(date: string): number {
  const d = parseDate(date);
  d.setHours(23, 59, 59, 999);
  return d.getTime();
}

/**
 * The trip's time interval, bounds inclusive. Without a start time the trip
 * starts at 00:00; without an end time it ends at 23:59:59.999 of the end day.
 * `end` is null while an open-ended trip is still running.
 */
export function tripInterval(trip: Pick<Trip, 'startDate' | 'startTime' | 'endDate' | 'endTime'>): { start: number; end: number | null } {
  return {
    start: localDateTimeMs(trip.startDate, trip.startTime),
    end: trip.endDate ? (trip.endTime ? localDateTimeMs(trip.endDate, trip.endTime) : endOfDayMs(trip.endDate)) : null,
  };
}

/**
 * Whether a moment falls inside the trip (bounds inclusive). A transaction
 * without a time counts if its day overlaps the trip at all.
 */
export function tripContains(trip: Trip, date: string, time?: string): boolean {
  const { start, end } = tripInterval(trip);

  if (time) {
    const at = localDateTimeMs(date, time);
    return at >= start && (end === null || at <= end);
  }

  return endOfDayMs(date) >= start && (end === null || localDateTimeMs(date) <= end);
}

export type AutoTripResult =
  | { kind: 'none' }
  | { kind: 'single'; trip: Trip }
  | { kind: 'ambiguous'; trips: Trip[] };

/**
 * Automatic tagging for a newly recorded transaction: only active trips whose
 * interval contains the transaction's date/time are eligible. One match is
 * assigned; several overlapping matches are returned for the user to choose
 * (never guessed).
 */
export function resolveAutoTrip(trips: Trip[], date: string, time?: string): AutoTripResult {
  if (!date) return { kind: 'none' };
  const matches = trips.filter((t) => t.status === 'active' && tripContains(t, date, time));
  if (matches.length === 0) return { kind: 'none' };
  if (matches.length === 1) return { kind: 'single', trip: matches[0] };
  return { kind: 'ambiguous', trips: [...matches].sort((a, b) => a.title.localeCompare(b.title)) };
}

/** Default moment for a manually tagged trip transaction with no date/time given. */
export const MANUAL_TRIP_DEFAULT_TIME = '06:00';

export function manualTripDefaults(trip: Trip): { date: string; time: string } {
  return { date: trip.startDate, time: MANUAL_TRIP_DEFAULT_TIME };
}

/** Inclusive number of calendar days between two "YYYY-MM-DD" dates (min 1). */
export function daySpan(from: string, to: string): number {
  const ms = parseDate(to).getTime() - parseDate(from).getTime();
  return Math.max(1, Math.round(ms / 86_400_000) + 1);
}

/** Active trips first (latest start first), then completed ones (latest end first). */
export function sortTripsForDisplay(trips: Trip[]): Trip[] {
  return [...trips].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
    const aKey = a.status === 'active' ? a.startDate : (a.endDate ?? a.startDate);
    const bKey = b.status === 'active' ? b.startDate : (b.endDate ?? b.startDate);
    return bKey.localeCompare(aKey) || b.updatedAt.localeCompare(a.updatedAt);
  });
}

// ---- Balances & analytics -----------------------------------------------------------

export type PaymentAccount = TripAccount | 'unspecified';

export function paymentAccount(t: Pick<Transaction, 'paymentMethod'>): PaymentAccount {
  if (!t.paymentMethod?.trim()) return 'unspecified';
  return isCashPayment(t.paymentMethod) ? 'cash' : 'online';
}

export interface TripCategorySpend {
  category: string;
  amount: number;
  percentage: number;
  count: number;
}

export interface TripDailySpend {
  date: string;
  amount: number;
}

export interface TripFinancials {
  initialCash: number;
  initialOnline: number;
  /** Balances LifeOS expects now (or at the end), from every recorded movement. */
  expectedCash: number;
  expectedOnline: number;
  totalExpenses: number;
  totalIncome: number;
  cashSpending: number;
  onlineSpending: number;
  /** Expenses with no payment method: counted as spending, not taken from either balance. */
  unspecifiedSpending: number;
  transfersToCash: number;
  transfersToOnline: number;
  adjustmentsNet: { cash: number; online: number };
  categories: TripCategorySpend[];
  daily: TripDailySpend[];
  days: number;
  averageDaily: number;
  highestDay: TripDailySpend | null;
  largestExpense: Transaction | null;
  transactionCount: number;
  /** Counted minus expected, when the user entered counted balances. */
  reconciliation: { cash: number | null; online: number | null };
}

/**
 * Everything about a trip's money, from the trip, its tagged transactions and
 * its balance entries. Transfers and adjustments move balances but are never
 * spending. Each transaction is counted once.
 */
export function computeTripFinancials(
  trip: Trip,
  transactions: Transaction[],
  ledger: TripBalanceEntry[],
  today: string = toDateString(new Date()),
): TripFinancials {
  const own = dedupeById(transactions.filter((t) => t.tripId === trip.id));
  const entries = ledger.filter((e) => e.tripId === trip.id);

  const minor = {
    cash: toMinor(trip.initialCash),
    online: toMinor(trip.initialOnline),
    cashSpend: 0,
    onlineSpend: 0,
    unspecifiedSpend: 0,
    income: 0,
    toCash: 0,
    toOnline: 0,
    adjCash: 0,
    adjOnline: 0,
  };

  const byCategory = new Map<string, { amount: number; count: number }>();
  const byDay = new Map<string, number>();
  let largestExpense: Transaction | null = null;

  for (const t of own) {
    const amount = toMinor(t.amount);
    const account = paymentAccount(t);

    if (t.type === 'expense') {
      if (account === 'cash') {
        minor.cashSpend += amount;
        minor.cash -= amount;
      } else if (account === 'online') {
        minor.onlineSpend += amount;
        minor.online -= amount;
      } else {
        minor.unspecifiedSpend += amount;
      }

      const cat = byCategory.get(t.category) ?? { amount: 0, count: 0 };
      cat.amount += amount;
      cat.count += 1;
      byCategory.set(t.category, cat);
      byDay.set(t.date, (byDay.get(t.date) ?? 0) + amount);

      if (!largestExpense || t.amount > largestExpense.amount) largestExpense = t;
    } else {
      minor.income += amount;
      if (account === 'cash') minor.cash += amount;
      else if (account === 'online') minor.online += amount;
    }
  }

  for (const e of entries) {
    const amount = toMinor(e.amount);

    if (e.kind === 'transfer' && e.from && e.to && e.from !== e.to) {
      minor[e.from] -= amount;
      minor[e.to] += amount;
      if (e.to === 'cash') minor.toCash += amount;
      else minor.toOnline += amount;
    } else if (e.kind === 'adjustment' && e.account) {
      const signed = e.direction === 'remove' ? -amount : amount;
      minor[e.account] += signed;
      if (e.account === 'cash') minor.adjCash += signed;
      else minor.adjOnline += signed;
    }
  }

  const totalSpendMinor = minor.cashSpend + minor.onlineSpend + minor.unspecifiedSpend;
  const totalExpenses = fromMinor(totalSpendMinor);

  const categories = [...byCategory.entries()]
    .map(([category, v]) => ({
      category,
      amount: fromMinor(v.amount),
      percentage: percentOf(v.amount, totalSpendMinor),
      count: v.count,
    }))
    .sort((a, b) => b.amount - a.amount || a.category.localeCompare(b.category));

  // Daily series over the whole trip (days without spending show as 0).
  const lastActivity = own.map((t) => t.date).sort().pop();
  const endDay = trip.endDate ?? maxDate(today < trip.startDate ? trip.startDate : today, lastActivity);
  const firstDay = minDate(trip.startDate, own.map((t) => t.date).sort()[0]);
  const daily: TripDailySpend[] = [];
  const cursor = parseDate(firstDay);
  const last = parseDate(maxDate(endDay, lastActivity));
  while (cursor <= last && daily.length < 366) {
    const key = toDateString(cursor);
    daily.push({ date: key, amount: fromMinor(byDay.get(key) ?? 0) });
    cursor.setDate(cursor.getDate() + 1);
  }

  const days = daySpan(trip.startDate, endDay < trip.startDate ? trip.startDate : endDay);
  const highestDay = daily.reduce<TripDailySpend | null>(
    (best, d) => (d.amount > 0 && (!best || d.amount > best.amount) ? d : best),
    null,
  );

  const expectedCash = fromMinor(minor.cash);
  const expectedOnline = fromMinor(minor.online);

  return {
    initialCash: fromMinor(toMinor(trip.initialCash)),
    initialOnline: fromMinor(toMinor(trip.initialOnline)),
    expectedCash,
    expectedOnline,
    totalExpenses,
    totalIncome: fromMinor(minor.income),
    cashSpending: fromMinor(minor.cashSpend),
    onlineSpending: fromMinor(minor.onlineSpend),
    unspecifiedSpending: fromMinor(minor.unspecifiedSpend),
    transfersToCash: fromMinor(minor.toCash),
    transfersToOnline: fromMinor(minor.toOnline),
    adjustmentsNet: { cash: fromMinor(minor.adjCash), online: fromMinor(minor.adjOnline) },
    categories,
    daily,
    days,
    averageDaily: fromMinor(Math.round(totalSpendMinor / days)),
    highestDay,
    largestExpense,
    transactionCount: own.length,
    reconciliation: {
      cash: trip.finalCashActual != null ? fromMinor(toMinor(trip.finalCashActual) - minor.cash) : null,
      online: trip.finalOnlineActual != null ? fromMinor(toMinor(trip.finalOnlineActual) - minor.online) : null,
    },
  };
}

/**
 * Checks a transfer against the source balance; returns an error message or
 * null. Transfers can't move more than the source currently holds.
 */
export function validateTransfer(f: TripFinancials, from: TripAccount, amount: number): string | null {
  if (!(amount > 0)) return 'Enter an amount greater than 0.';
  const available = from === 'cash' ? f.expectedCash : f.expectedOnline;
  return toMinor(amount) > toMinor(available)
    ? `Only ${available.toLocaleString('en-IN')} is available in ${from === 'cash' ? 'cash' : 'online/UPI'}.`
    : null;
}

/**
 * Fingerprint of everything an AI trip summary is based on. When it changes,
 * the saved summary is out of date and can be regenerated.
 */
export function tripDataFingerprint(trip: Trip, transactions: Transaction[], ledger: TripBalanceEntry[]): string {
  const own = transactions
    .filter((t) => t.tripId === trip.id)
    .map((t) => [t.id, t.type, t.amount, t.category, t.date, t.time ?? '', t.paymentMethod ?? '', t.description, t.tripDescription ?? '', t.tripMemory ?? ''])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const entries = ledger
    .filter((e) => e.tripId === trip.id)
    .map((e) => [e.id, e.kind, e.amount, e.from ?? '', e.to ?? '', e.account ?? '', e.direction ?? ''])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  return fingerprint({
    t: [trip.title, trip.description ?? '', trip.location ?? '', trip.startDate, trip.endDate ?? '', trip.status, trip.initialCash, trip.initialOnline, trip.members, trip.memories.map((m) => m.text), trip.roadmap.map((r) => [r.date ?? '', r.title, r.notes ?? ''])],
    own,
    entries,
  });
}

function dedupeById(list: Transaction[]): Transaction[] {
  const seen = new Set<string>();
  return list.filter((t) => !seen.has(t.id) && !!seen.add(t.id));
}

function maxDate(a: string, b: string | undefined): string {
  return b && b > a ? b : a;
}

function minDate(a: string, b: string | undefined): string {
  return b && b < a ? b : a;
}
