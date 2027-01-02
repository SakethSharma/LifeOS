import type { Transaction } from '../models/transaction.model';
import { isCashPayment } from '../models/transaction.model';
import type { Trip, TripAccount, TripBalanceEntry } from '../models/trip.model';
import { fingerprint, fromMinor, percentOf, toMinor } from './money.util';
import { formatDateDisplay, formatTime12, parseDate, toDateString } from './format.util';
import { isCardBillPayment, isCardPurchase, isCardRefund } from './credit-card.util';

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

// ---- No overlapping trips ------------------------------------------------------------

export type TripDates = Pick<Trip, 'startDate' | 'startTime' | 'endDate' | 'endTime'>;

/**
 * The boundary rule: trips may never share a moment. Each trip covers its
 * tripInterval — bounds inclusive, a whole day at either end when no time is
 * set, and no end at all while it has no end date. So the next trip must
 * start after the previous one ends: on the following day, or later on the
 * same day when both times are set (ends 10:00, next starts 10:01). Trips
 * that merely touch (one ends the moment the next starts) overlap.
 */
export function tripsOverlap(a: TripDates, b: TripDates): boolean {
  const x = tripInterval(a);
  const y = tripInterval(b);
  return x.start <= (y.end ?? Infinity) && y.start <= (x.end ?? Infinity);
}

/** Existing trips the given dates would overlap (the trip being edited excluded), earliest first. */
export function findOverlappingTrips(trips: readonly Trip[], dates: TripDates, excludeId?: string): Trip[] {
  return trips
    .filter((t) => t.id !== excludeId && tripsOverlap(dates, t))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title));
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-17" → "17-Dec-26" (empty for invalid input). */
export function formatDayMonShortYear(date: string | undefined | null): string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const d = parseDate(date);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}-${SHORT_MONTHS[d.getMonth()]}-${String(d.getFullYear() % 100).padStart(2, '0')}`;
}

/** "17-Dec-26 → 20-Dec-26", or "17-Dec-26 → Present" for a trip with no end date. */
export function formatTripRange(trip: Pick<Trip, 'startDate' | 'endDate'>): string {
  return `${formatDayMonShortYear(trip.startDate)} → ${trip.endDate ? formatDayMonShortYear(trip.endDate) : 'Present'}`;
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

// ---- Itinerary dates ------------------------------------------------------------

/**
 * Dates an itinerary stop may use: on or after the start date, and on or
 * before the end date when there is one (no artificial end otherwise).
 * Empty strings mean "no bound". An end date before the start is ignored
 * here (the trip form reports that error separately).
 */
export function itineraryDateBounds(startDate: string, endDate?: string | null): { min: string; max: string } {
  const valid = (d: string | null | undefined) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const min = valid(startDate) ? startDate : '';
  const max = valid(endDate) && (!min || (endDate as string) >= min) ? (endDate as string) : '';
  return { min, max };
}

/** Whether a "YYYY-MM-DD" itinerary date is allowed by the trip dates (undated stops always are). */
export function itineraryDateAllowed(date: string | undefined, startDate: string, endDate?: string | null): boolean {
  if (!date) return true;
  const { min, max } = itineraryDateBounds(startDate, endDate);
  return (!min || date >= min) && (!max || date <= max);
}

/** Itinerary stops whose date falls outside the trip dates (never removed automatically). */
export function itineraryOutOfRange<T extends { date?: string }>(items: readonly T[], startDate: string, endDate?: string | null): T[] {
  return items.filter((item) => !itineraryDateAllowed(item.date, startDate, endDate));
}

// ---- Manual trip assignment ------------------------------------------------------

/** Time used when a transaction is moved to the start of a trip that has no start time: 12:00 AM. */
export const TRIP_START_FALLBACK_TIME = '00:00';

export type TripAssignmentCheck =
  | { mismatch: false }
  | {
      mismatch: true;
      /** The transaction's current date/time (time may be absent). */
      current: { date: string; time?: string };
      /** What it becomes if the user confirms: the trip start. */
      proposed: { date: string; time: string };
    };

/**
 * Manually assigning an existing transaction to a trip: when its date/time
 * lies outside the trip (bounds inclusive; open-ended trips only have a
 * start), the user must confirm moving it to the trip start
 * (trip start time, or 12:00 AM when the trip has none). Dates are compared
 * as local calendar values — no UTC conversion, so no day shifts.
 */
export function checkTripAssignment(
  trip: Trip,
  tx: Pick<Transaction, 'date' | 'time'>,
): TripAssignmentCheck {
  if (tx.date && tripContains(trip, tx.date, tx.time || undefined)) return { mismatch: false };
  return {
    mismatch: true,
    current: { date: tx.date, ...(tx.time ? { time: tx.time } : {}) },
    proposed: { date: trip.startDate, time: trip.startTime || TRIP_START_FALLBACK_TIME },
  };
}

/** "20-Dec-2026 at 06:00 AM" (date only when there is no time). */
export function formatDateAtTime(date: string, time?: string): string {
  const d = date ? formatDateDisplay(date, false) : 'no date';
  const t = formatTime12(time);
  return t ? `${d} at ${t}` : d;
}

/** Text of the "Transaction Date Doesn't Match Trip Dates" confirmation. */
export function tripMismatchCopy(
  trip: Pick<Trip, 'startDate' | 'endDate'>,
  items: readonly { description: string; current: { date: string; time?: string }; proposed: { date: string; time: string } }[],
): { title: string; range: string; lines: string[]; outcome: string } {
  const range = trip.endDate
    ? `${formatDateDisplay(trip.startDate, false)} to ${formatDateDisplay(trip.endDate, false)}`
    : `${formatDateDisplay(trip.startDate, false)} onwards (no end date yet)`;
  const proposed = items[0] ? formatDateAtTime(items[0].proposed.date, items[0].proposed.time) : '';
  if (items.length === 1) {
    return {
      title: "Transaction Date Doesn't Match Trip Dates",
      range,
      lines: [`However, this transaction is currently dated ${formatDateAtTime(items[0].current.date, items[0].current.time)}.`],
      outcome: `If you continue, the transaction's date and time will be changed to ${proposed}.`,
    };
  }
  return {
    title: "Transaction Dates Don't Match Trip Dates",
    range,
    lines: items.map((i) => `${i.description || 'Transaction'}: ${formatDateAtTime(i.current.date, i.current.time)}`),
    outcome: `If you continue, these ${items.length} transactions will be moved to ${proposed}. Transactions already within the trip dates keep their dates.`,
  };
}

/** Inclusive number of calendar days between two "YYYY-MM-DD" dates (min 1). */
export function daySpan(from: string, to: string): number {
  const ms = parseDate(to).getTime() - parseDate(from).getTime();
  return Math.max(1, Math.round(ms / 86_400_000) + 1);
}

// ---- Lifecycle ----------------------------------------------------------------------

/** Where a trip is in its life, worked out from its dates every time (never stored). */
export type TripLifecycle = 'upcoming' | 'active' | 'completed';

export const TRIP_LIFECYCLE_LABELS: Record<TripLifecycle, string> = {
  upcoming: 'Upcoming',
  active: 'Active',
  completed: 'Completed',
};

/**
 * - completed: ended with "End Trip" (the existing manual rule), or its end
 *   date is before today. A trip ending today stays active until that local
 *   day is over, whatever its end time.
 * - upcoming: starts after today.
 * - active: everything else, including trips with no end date that have started.
 *
 * Dates are compared as local "YYYY-MM-DD" calendar days (`today` comes from
 * toDateString, which reads the device's local date), so there is no UTC shift.
 * Nothing is written to the trip: completed trips stay editable and countable.
 */
export function tripLifecycle(
  trip: Pick<Trip, 'status' | 'startDate' | 'endDate'>,
  today: string = toDateString(new Date()),
): TripLifecycle {
  if (trip.status === 'completed') return 'completed';
  if (trip.endDate && trip.endDate < today) return 'completed';
  if (trip.startDate > today) return 'upcoming';
  return 'active';
}

const LIFECYCLE_ORDER: Record<TripLifecycle, number> = { active: 0, upcoming: 1, completed: 2 };

/**
 * Active trips first (latest start first), then upcoming ones (soonest start
 * first), then completed ones (latest end first).
 */
export function sortTripsForDisplay(trips: Trip[], today: string = toDateString(new Date())): Trip[] {
  const phase = new Map(trips.map((t) => [t.id, tripLifecycle(t, today)]));
  return [...trips].sort((a, b) => {
    const pa = phase.get(a.id) as TripLifecycle;
    const pb = phase.get(b.id) as TripLifecycle;
    if (pa !== pb) return LIFECYCLE_ORDER[pa] - LIFECYCLE_ORDER[pb];
    if (pa === 'upcoming') return a.startDate.localeCompare(b.startDate) || b.updatedAt.localeCompare(a.updatedAt);
    const aKey = pa === 'active' ? a.startDate : (a.endDate ?? a.startDate);
    const bKey = pb === 'active' ? b.startDate : (b.endDate ?? b.startDate);
    return bKey.localeCompare(aKey) || b.updatedAt.localeCompare(a.updatedAt);
  });
}

// ---- Balances & analytics -----------------------------------------------------------

export type PaymentAccount = TripAccount | 'card' | 'unspecified';

/**
 * Which trip balance a transaction uses. A credit card purchase or a refund
 * credited to a card uses neither (they change what is owed on the card);
 * older card records without card details count as online, as they always have.
 */
export function paymentAccount(t: Pick<Transaction, 'paymentMethod' | 'type' | 'cardEntry' | 'cardId' | 'cardName'>): PaymentAccount {
  if (isCardPurchase(t) || isCardRefund(t)) return 'card';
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
  /** Credit card purchases: counted as spending, owed on the card, not taken from either balance. */
  cardSpending: number;
  /** Credit card bills paid during the trip: taken from a balance, never counted as spending. */
  cardBillPayments: number;
  /** Refunds credited to a credit card: lower what is owed on the card; not trip income, not in either balance. */
  cardRefunds: number;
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
    cardSpend: 0,
    billPayments: 0,
    cardRefunds: 0,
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

    if (isCardBillPayment(t)) {
      // Pays for purchases already counted: leaves the balance it was paid from, not spending.
      minor.billPayments += amount;
      if (account === 'cash') minor.cash -= amount;
      else if (account === 'online') minor.online -= amount;
    } else if (isCardRefund(t)) {
      minor.cardRefunds += amount;
    } else if (t.type === 'expense') {
      if (account === 'card') {
        minor.cardSpend += amount;
      } else if (account === 'cash') {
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

  const totalSpendMinor = minor.cashSpend + minor.onlineSpend + minor.unspecifiedSpend + minor.cardSpend;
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
    cardSpending: fromMinor(minor.cardSpend),
    cardBillPayments: fromMinor(minor.billPayments),
    cardRefunds: fromMinor(minor.cardRefunds),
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
    .map((t) => [t.id, t.type, t.amount, t.category, t.date, t.time ?? '', t.paymentMethod ?? '', t.description, t.tripDescription ?? '', t.tripMemory ?? '', ...(t.cardEntry ? [t.cardEntry] : [])]) // card detail only when present, so older summaries stay current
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
