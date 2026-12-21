import type { DenominationCount } from './transaction.model';

export type TripStatus = 'active' | 'completed';

/** The two independent trip balances. */
export type TripAccount = 'cash' | 'online';

export interface TripRoadmapItem {
  id: string;
  /** Optional day of the plan, "YYYY-MM-DD". */
  date?: string;
  title: string;
  notes?: string;
}

export interface TripMemoryPoint {
  id: string;
  text: string;
  createdAt: string;
}

export interface TripLink {
  id: string;
  label: string;
  url: string;
}

/**
 * A trip: a first-class entity with its own dates, balances, members and
 * memories. Its money movements are ordinary transactions that carry the
 * trip's id (never copies), plus balance entries in the trip ledger.
 *
 * Dates are stored as "YYYY-MM-DD" and times as "HH:mm" (local), the same
 * representation transactions use; they are only formatted for display.
 */
export interface Trip {
  id: string;
  title: string;
  description?: string;
  location?: string;
  startDate: string;
  /** Start time of day; absent = start of the day (00:00). */
  startTime?: string;
  /** Optional until the trip ends. */
  endDate?: string;
  /** End time of day; absent = end of the day (23:59). */
  endTime?: string;
  status: TripStatus;
  initialCash: number;
  initialOnline: number;
  /** Optional breakdown of the initial cash. Its total equals initialCash when present. */
  initialCashDenominations?: DenominationCount[];
  /** Balances the user counted when the trip ended (optional, for reconciliation). */
  finalCashActual?: number;
  finalOnlineActual?: number;
  members: string[];
  roadmap: TripRoadmapItem[];
  memories: TripMemoryPoint[];
  links: TripLink[];
  /** Any other details (stay, bookings, contacts…). */
  details?: string;
  aiSummary?: TripAiSummary;
  createdAt: string;
  updatedAt: string;
}

export type NewTrip = Omit<Trip, 'id' | 'createdAt' | 'updatedAt' | 'aiSummary'>;

/**
 * A movement between or into trip balances that is not spending:
 * - transfer: moves money from one balance to the other (e.g. ATM withdrawal);
 * - adjustment: adds to or removes from one balance (e.g. top-up, correction).
 * Never counted as income or expense anywhere.
 */
export interface TripBalanceEntry {
  id: string;
  tripId: string;
  kind: 'transfer' | 'adjustment';
  amount: number;
  /** transfer: source balance. */
  from?: TripAccount;
  /** transfer: destination balance. */
  to?: TripAccount;
  /** adjustment: which balance, and whether money is added or removed. */
  account?: TripAccount;
  direction?: 'add' | 'remove';
  date: string;
  time?: string;
  note?: string;
  cashDenominations?: DenominationCount[];
  createdAt: string;
}

export interface TripAiSummary {
  narrative: string;
  highlights: string[];
  financialAnalysis: string[];
  savingTips: string[];
  generatedAt: string;
  provider: string;
  /** Fingerprint of the trip data the summary was generated from. */
  dataFingerprint: string;
}

/** Generic cache row for AI results that depend on user data (e.g. monthly analysis). */
export interface AiCacheEntry {
  id: string;
  kind: 'monthly_analysis';
  fingerprint: string;
  payload: unknown;
  provider: string;
  generatedAt: string;
}
