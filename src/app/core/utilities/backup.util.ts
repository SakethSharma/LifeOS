/**
 * LifeOS backup files: building, validating and reading them, plus CSV
 * export. Framework-free so it can be tested directly.
 *
 * Format history:
 * - 1.0.0: { version, exportedAt, transactions, settings }
 * - 2.0.0: adds trips and tripLedger (balance transfers / adjustments).
 * - 3.0.0: adds creditCards (registered cards: name and credit limit).
 * All are accepted on import; older files simply have no trips or cards.
 */
import type { Transaction } from '../models/transaction.model';
import type { CreditCard } from '../models/credit-card.model';
import { CARD_ENTRY_LABELS, cardLabel, normalizeCardName } from './credit-card.util';
import type { Trip, TripBalanceEntry } from '../models/trip.model';
import { normalizeImportedTransaction } from '../repositories/transaction-migration';
import { roundMoney } from './money.util';

export const BACKUP_VERSION = '3.0.0';
/** Larger files are refused before parsing (protects the page from freezing). */
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

export interface BackupFile {
  version: string;
  exportedAt: string;
  app: 'LifeOS';
  transactions: Transaction[];
  trips: Trip[];
  tripLedger: TripBalanceEntry[];
  creditCards: CreditCard[];
  settings: Record<string, unknown> | null;
}

export interface ParsedBackup {
  version: string;
  transactions: Transaction[];
  trips: Trip[];
  tripLedger: TripBalanceEntry[];
  creditCards: CreditCard[];
}

export type BackupParseResult = { ok: true; data: ParsedBackup } | { ok: false; error: string };

export function buildBackup(
  transactions: Transaction[],
  trips: Trip[],
  tripLedger: TripBalanceEntry[],
  settings: Record<string, unknown> | null,
  now: Date = new Date(),
  creditCards: CreditCard[] = [],
): BackupFile {
  return { version: BACKUP_VERSION, exportedAt: now.toISOString(), app: 'LifeOS', transactions, trips, tripLedger, creditCards, settings };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isMoney = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * Validates a backup file and returns records ready to store. Every record is
 * checked before anything is written, so a bad file changes nothing. Records
 * are normalized the same way stored ones were upgraded (categories, sort key).
 */
export function parseBackup(text: string): BackupParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "This file isn't valid JSON. Choose a LifeOS backup (.json)." };
  }

  if (!isObj(parsed) || !isStr(parsed['version']) || !Array.isArray(parsed['transactions'])) {
    return { ok: false, error: "This doesn't look like a LifeOS backup (no version or transactions)." };
  }

  const major = Number(String(parsed['version']).split('.')[0]);
  if (!(major >= 1 && major <= 3)) {
    return { ok: false, error: `Backup version ${parsed['version']} isn't supported by this version of LifeOS.` };
  }

  const transactions: Transaction[] = [];
  const nowIso = new Date().toISOString();
  for (const [i, raw] of (parsed['transactions'] as unknown[]).entries()) {
    if (!isObj(raw) || !isStr(raw['id']) || (raw['type'] !== 'income' && raw['type'] !== 'expense')) {
      return { ok: false, error: `Transaction ${i + 1} is missing its id or type.` };
    }
    if (!isMoney(raw['amount']) || !isStr(raw['category']) || !isStr(raw['date']) || !DATE.test(raw['date'])) {
      return { ok: false, error: `Transaction ${i + 1} has an invalid amount, category or date.` };
    }
    if (raw['time'] !== undefined && raw['time'] !== '' && !(typeof raw['time'] === 'string' && TIME.test(raw['time']))) {
      return { ok: false, error: `Transaction ${i + 1} has an invalid time.` };
    }
    const tx = {
      ...raw,
      amount: roundMoney(raw['amount']),
      description: typeof raw['description'] === 'string' ? raw['description'] : '',
      isDemo: raw['isDemo'] === true,
      createdAt: isStr(raw['createdAt']) ? raw['createdAt'] : nowIso,
      updatedAt: isStr(raw['updatedAt']) ? raw['updatedAt'] : nowIso,
    } as Transaction;
    if (!tx.time) delete tx.time;
    transactions.push(normalizeImportedTransaction(tx));
  }

  const trips: Trip[] = [];
  const rawTrips = parsed['trips'] ?? [];
  if (!Array.isArray(rawTrips)) return { ok: false, error: 'The trips in this backup are unreadable.' };
  for (const [i, raw] of rawTrips.entries()) {
    if (!isObj(raw) || !isStr(raw['id']) || !isStr(raw['title']) || !isStr(raw['startDate']) || !DATE.test(raw['startDate'])) {
      return { ok: false, error: `Trip ${i + 1} is missing its id, title or start date.` };
    }
    if (raw['endDate'] !== undefined && !(isStr(raw['endDate']) && DATE.test(raw['endDate']))) {
      return { ok: false, error: `Trip ${i + 1} has an invalid end date.` };
    }
    trips.push({
      ...raw,
      status: raw['status'] === 'completed' ? 'completed' : 'active',
      initialCash: isMoney(raw['initialCash']) ? roundMoney(raw['initialCash']) : 0,
      initialOnline: isMoney(raw['initialOnline']) ? roundMoney(raw['initialOnline']) : 0,
      members: Array.isArray(raw['members']) ? raw['members'].filter((m): m is string => typeof m === 'string') : [],
      roadmap: Array.isArray(raw['roadmap']) ? raw['roadmap'].filter(isObj) : [],
      memories: Array.isArray(raw['memories']) ? raw['memories'].filter(isObj) : [],
      links: Array.isArray(raw['links']) ? raw['links'].filter(isObj) : [],
      createdAt: isStr(raw['createdAt']) ? raw['createdAt'] : nowIso,
      updatedAt: isStr(raw['updatedAt']) ? raw['updatedAt'] : nowIso,
    } as unknown as Trip);
  }

  const tripLedger: TripBalanceEntry[] = [];
  const rawLedger = parsed['tripLedger'] ?? [];
  if (!Array.isArray(rawLedger)) return { ok: false, error: 'The trip balance history in this backup is unreadable.' };
  for (const [i, raw] of rawLedger.entries()) {
    if (
      !isObj(raw) ||
      !isStr(raw['id']) ||
      !isStr(raw['tripId']) ||
      (raw['kind'] !== 'transfer' && raw['kind'] !== 'adjustment') ||
      !isMoney(raw['amount']) ||
      !isStr(raw['date'])
    ) {
      return { ok: false, error: `Trip balance entry ${i + 1} is incomplete.` };
    }
    tripLedger.push({ ...raw, amount: roundMoney(raw['amount']), createdAt: isStr(raw['createdAt']) ? raw['createdAt'] : nowIso } as unknown as TripBalanceEntry);
  }

  const creditCards: CreditCard[] = [];
  const rawCards = parsed['creditCards'] ?? [];
  if (!Array.isArray(rawCards)) return { ok: false, error: 'The credit cards in this backup are unreadable.' };
  for (const [i, raw] of rawCards.entries()) {
    const name = isObj(raw) && typeof raw['name'] === 'string' ? normalizeCardName(raw['name']) : '';
    if (!isObj(raw) || !isStr(raw['id']) || !name || !isMoney(raw['creditLimit']) || raw['creditLimit'] <= 0) {
      return { ok: false, error: `Credit card ${i + 1} is missing its id, name or credit limit.` };
    }
    const card: CreditCard = {
      id: raw['id'],
      name,
      creditLimit: roundMoney(raw['creditLimit']),
      createdAt: isStr(raw['createdAt']) ? raw['createdAt'] : nowIso,
      updatedAt: isStr(raw['updatedAt']) ? raw['updatedAt'] : nowIso,
    };
    if (raw['archived'] === true) card.archived = true;
    creditCards.push(card);
  }

  return { ok: true, data: { version: String(parsed['version']), transactions, trips, tripLedger, creditCards } };
}

// ---- CSV ---------------------------------------------------------------------------------

const CSV_HEADERS = [
  'ID', 'Type', 'Amount', 'Category', 'Date', 'Time', 'Description', 'Payment Method', 'Merchant',
  'Notes', 'Special Notes', 'Trip', 'Trip Note', 'Trip Memory', 'Created At',
  // Added with credit card tracking; at the end so earlier columns keep their positions.
  'Credit Card', 'Card Entry',
];

/**
 * RFC 4180 CSV; cells that spreadsheets would run as formulas are prefixed
 * with '. The card column shows the registered card's current name, or the
 * name saved with the entry when it isn't linked to a registered card.
 */
export function transactionsCsv(
  transactions: Transaction[],
  tripTitles: ReadonlyMap<string, string>,
  cardsById: ReadonlyMap<string, CreditCard> = new Map(),
): string {
  const rows = transactions.map((t) => [
    t.id,
    t.type,
    t.amount.toFixed(2),
    t.category,
    t.date,
    t.time ?? '',
    t.description,
    t.paymentMethod ?? '',
    t.merchant ?? '',
    t.notes ?? '',
    t.specialNotes ?? '',
    t.tripId ? (tripTitles.get(t.tripId) ?? '') : '',
    t.tripDescription ?? '',
    t.tripMemory ?? '',
    t.createdAt,
    t.cardEntry ? cardLabel(t, cardsById) : '',
    t.cardEntry ? (CARD_ENTRY_LABELS[t.cardEntry] ?? '') : '',
  ]);
  return [CSV_HEADERS, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

export function csvCell(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
