export type TransactionType = 'income' | 'expense';

/** One note/coin value and how many of it, for optional cash breakdowns. */
export interface DenominationCount {
  value: number;
  count: number;
}

export interface Transaction {
  id: string;
  type: TransactionType;
  amount: number;
  category: string;
  date: string;
  /** Local time of day as "HH:mm" (24h). Optional: older records have none. */
  time?: string;
  description: string;
  paymentMethod?: string;
  notes?: string;
  /** Important notes kept apart from everyday notes (shown highlighted on the receipt). */
  specialNotes?: string;
  /** Merchant or recipient (who was paid, or who paid). */
  merchant?: string;
  /** Trip this transaction belongs to. Absent = not part of any trip. */
  tripId?: string;
  /** Trip-specific description, e.g. "Dinner at the beach shack". */
  tripDescription?: string;
  /** A memory attached to this spend, used by the trip summary. */
  tripMemory?: string;
  /** Optional notes/coins used for a cash payment. Never required. */
  cashDenominations?: DenominationCount[];
  /**
   * Credit card accounting (see credit-card.util.ts). Absent on records saved
   * before it existed: those keep their original meaning (every expense is
   * spending and is taken from the balance).
   */
  cardEntry?: CardEntry;
  /** The registered card (Settings → Credit Cards) this entry belongs to. */
  cardId?: string;
  /**
   * The card's name when the entry was saved (kept in step when the card is
   * renamed). Entries saved before cards were registered have only this:
   * they stay "unassigned" until the user links them to a registered card.
   */
  cardName?: string;
  /**
   * The category this record had before the v3 category update, when it was
   * renamed or merged (e.g. "Bills" → "Others"). Kept so nothing is lost.
   */
  legacyCategory?: string;
  /**
   * Derived ordering key (date, time, creation time, id) used by the indexed,
   * paginated transaction list. Maintained by the repository; never shown.
   */
  sortKey?: string;
  isDemo?: boolean;
  /** Where the record came from. Absent = entered by the user (or older records). */
  source?: TransactionSource;
  /**
   * Stable duplicate-check key for imported records (bank reference or a
   * fingerprint of normalized fields). Never contains raw message text.
   */
  importKey?: string;
  /** Details extracted from an imported bank/UPI SMS. Never the message text. */
  importDetails?: ImportDetails;
  createdAt: string;
  updatedAt: string;
}

export type TransactionSource = 'sms';

/**
 * - purchase (an expense): charged to a credit card. Credit card spending,
 *   owed on the card; not taken from the bank/cash balance and not an
 *   ordinary expense.
 * - bill_payment (an expense): paid from the bank, UPI or cash to a card.
 *   Lowers the bank/cash balance and the card's outstanding; never spending
 *   (the purchases it pays for were already counted).
 * - refund (an income): credited back to a card. Lowers the card's
 *   outstanding; not added to the bank/cash balance and not ordinary income.
 */
export type CardEntry = 'purchase' | 'bill_payment' | 'refund';

export const CARD_ENTRIES: readonly CardEntry[] = ['purchase', 'bill_payment', 'refund'];

/**
 * Notes value given to imported transactions: the user still has to add a
 * note. The Transactions filter "Needs notes" finds them; screens show it as
 * a prompt, not as literal text.
 */
export const NOTES_NEEDED = 'NOTES_NEEDED';

export function needsNotes(t: Pick<Transaction, 'notes'>): boolean {
  return t.notes?.trim() === NOTES_NEEDED;
}

/** Fields read from a transaction SMS. All optional: nothing is invented. */
export interface ImportDetails {
  /** UPI, IMPS, NEFT, RTGS, Debit Card, Credit Card, ATM, Net Banking, Bank Transfer. */
  mode?: string;
  bank?: string;
  /** Last 4 digits of the account or card. */
  accountSuffix?: string;
  /** UPI ref / UTR / RRN. */
  reference?: string;
  /** Recipient (money out) or sender (money in). */
  counterparty?: string;
  counterpartyRole?: 'recipient' | 'sender';
  /** When the phone received the SMS (epoch ms). */
  receivedAt?: number;
  /** Whether date/time were written in the SMS or taken from its receive time. */
  timeSource?: 'message' | 'received';
}

export interface NewTransaction {
  type: TransactionType;
  amount: number;
  category: string;
  date: string;
  time?: string;
  description: string;
  paymentMethod?: string;
  notes?: string;
  specialNotes?: string;
  merchant?: string;
  tripId?: string;
  tripDescription?: string;
  tripMemory?: string;
  cashDenominations?: DenominationCount[];
  cardEntry?: CardEntry;
  cardId?: string;
  cardName?: string;
  source?: TransactionSource;
  importKey?: string;
  importDetails?: ImportDetails;
}

/** Final expense category list, alphabetical. */
export const EXPENSE_CATEGORIES = [
  'Credit Card Bills',
  'Education',
  'Electricity Bills',
  'EMIs',
  'Family Care',
  'Food',
  'Health Care',
  'Hospital Bills',
  'Mobile Recharge',
  'Others',
  'Room Rent',
  'Shopping (Accessories)',
  'Shopping (Clothes)',
  'Shopping (Electronics)',
  'Shopping (Others)',
  'Snacks',
  'Transportation',
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

/** Income categories, alphabetical. */
export const INCOME_CATEGORIES = [
  'Business',
  'Freelance',
  'Gift',
  'Other',
  /** Refunds and reversals of earlier spending (e.g. imported from bank SMS). */
  'Refund',
  'Salary',
] as const;

export const PAYMENT_METHODS = [
  'Cash',
  'Credit Card',
  'Debit Card',
  'Bank Transfer',
  'UPI',
  'Digital Wallet',
  'Other',
] as const;

/**
 * Old expense categories (before the v3 update) and their new names. Matching
 * is case-insensitive and ignores spacing; see normalizeExpenseCategory.
 */
export const LEGACY_EXPENSE_CATEGORY_MAP: Record<string, ExpenseCategory> = {
  food: 'Food',
  transportation: 'Transportation',
  transport: 'Transportation',
  education: 'Education',
  housing: 'Room Rent',
  rent: 'Room Rent',
  shopping: 'Shopping (Others)',
  bills: 'Others',
  health: 'Health Care',
  healthcare: 'Health Care',
  entertainment: 'Others',
  other: 'Others',
  // Common misspellings of "Hospital Bills".
  hospitalbils: 'Hospital Bills',
  hospitalsbills: 'Hospital Bills',
  hospitalbill: 'Hospital Bills',
  hospitalsbill: 'Hospital Bills',
  emi: 'EMIs',
  creditcardbill: 'Credit Card Bills',
  electricitybill: 'Electricity Bills',
};

function categoryKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, '');
}

const CANONICAL_BY_KEY = new Map<string, ExpenseCategory>(
  EXPENSE_CATEGORIES.map((c) => [categoryKey(c), c]),
);

/**
 * Maps any stored expense category to the final list. Exact and
 * case/spacing variants of a current category are kept; known old names are
 * renamed; anything else becomes "Others". `changed` tells the caller whether
 * the original value should be kept as `legacyCategory`.
 */
export function normalizeExpenseCategory(category: string | undefined | null): {
  category: ExpenseCategory;
  changed: boolean;
} {
  const raw = (category ?? '').trim();
  const key = categoryKey(raw);
  const canonical = CANONICAL_BY_KEY.get(key) ?? LEGACY_EXPENSE_CATEGORY_MAP[key] ?? 'Others';

  return { category: canonical, changed: canonical !== raw };
}

/** True when a payment method draws from cash (everything else is online/UPI/card). */
export function isCashPayment(paymentMethod: string | undefined | null): boolean {
  return (paymentMethod ?? '').trim().toLowerCase() === 'cash';
}
