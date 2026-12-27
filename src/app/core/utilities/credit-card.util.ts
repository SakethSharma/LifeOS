/**
 * Credit card accounting: the one place that decides what a transaction
 * means for ordinary finance (bank, UPI and cash) and for credit card
 * finance. Framework-free so it can be tested directly.
 *
 * LifeOS has no account records and no opening balances: every figure is
 * derived from recorded transactions. A transaction is a card entry only when
 * it carries a valid `cardEntry` and a card (`cardId`, or for entries saved
 * before cards were registered, `cardName`). Records saved before card
 * tracking carry neither and keep their original meaning.
 *
 *                       ordinary income  ordinary expense  bank/cash balance  card outstanding
 *   ordinary income        +amount          –                 +amount            –
 *   ordinary expense       –                +amount           −amount            –
 *   card purchase          –                –                 –                  +amount (card spending)
 *   card bill payment      –                –                 −amount            −amount
 *   card refund            –                –                 –                  −amount
 *
 * Outstanding = purchases − repayments − refunds (recorded in LifeOS).
 * Available credit = credit limit − outstanding, never below 0.
 */
import type { CardEntry, Transaction } from '../models/transaction.model';
import { CARD_ENTRIES, PAYMENT_METHODS } from '../models/transaction.model';
import type { CreditCard, CreditCardInput } from '../models/credit-card.model';
import { fromMinor, toMinor } from './money.util';

export const CREDIT_CARD_METHOD = 'Credit Card';
export const CARD_BILL_CATEGORY = 'Credit Card Bills';
export const CARD_REFUND_CATEGORY = 'Refund';

/** Where a card bill can be paid from: every payment method except a credit card. */
export const BILL_SOURCE_METHODS: readonly string[] = PAYMENT_METHODS.filter((m) => m !== CREDIT_CARD_METHOD);

export const CARD_ENTRY_LABELS: Record<CardEntry, string> = {
  purchase: 'Card purchase',
  bill_payment: 'Card bill payment',
  refund: 'Card refund',
};

type CardFields = Pick<Transaction, 'type' | 'cardEntry' | 'cardId' | 'cardName'>;

/** The transaction type each card entry is stored as. */
export function cardEntryType(entry: CardEntry): Transaction['type'] {
  return entry === 'refund' ? 'income' : 'expense';
}

function hasCard(t: Pick<Transaction, 'cardId' | 'cardName'>): boolean {
  return !!t.cardId?.trim() || !!t.cardName?.trim();
}

function isEntry(t: CardFields, entry: CardEntry): boolean {
  return t.cardEntry === entry && t.type === cardEntryType(entry) && hasCard(t);
}

/** Charged to a credit card: card spending, owed on the card, not taken from the bank/cash balance. */
export function isCardPurchase(t: CardFields): boolean {
  return isEntry(t, 'purchase');
}

/** Paid to a credit card from the bank, UPI or cash: lowers the balance and the outstanding; never spending. */
export function isCardBillPayment(t: CardFields): boolean {
  return isEntry(t, 'bill_payment');
}

/** Credited back to a credit card: lowers the outstanding; not bank/cash income. */
export function isCardRefund(t: CardFields): boolean {
  return isEntry(t, 'refund');
}

/** Any credit card purchase, bill payment or refund. */
export function isCardEntry(t: CardFields): boolean {
  return isCardPurchase(t) || isCardBillPayment(t) || isCardRefund(t);
}

/** Ordinary finance: an expense paid from the bank, UPI or cash (not a card purchase or a card bill). */
export function isOrdinaryExpense(t: CardFields): boolean {
  return t.type === 'expense' && !isCardEntry(t);
}

/** Ordinary finance: income received into the bank, UPI or cash (not a refund credited to a card). */
export function isOrdinaryIncome(t: CardFields): boolean {
  return t.type === 'income' && !isCardEntry(t);
}

/** Change to the bank/cash balance, in minor units (paise). */
export function balanceEffectMinor(t: CardFields & Pick<Transaction, 'amount'>): number {
  if (isCardPurchase(t) || isCardRefund(t)) return 0;
  const amount = toMinor(t.amount);
  return t.type === 'income' ? amount : -amount;
}

/** Trims and collapses spaces in a card name ("" when empty). */
export function normalizeCardName(name: string | null | undefined): string {
  return (name ?? '').trim().replace(/\s+/g, ' ');
}

/** Cards are matched by name ignoring case and spacing ("HDFC  Millennia" = "hdfc millennia"). */
export function cardKey(name: string | null | undefined): string {
  return normalizeCardName(name).toLowerCase();
}

// ---- Card registry ---------------------------------------------------------------------

export const MAX_CARD_NAME = 60;
export const MAX_CREDIT_LIMIT = 1e12;

export interface CardInputErrors {
  name?: string;
  creditLimit?: string;
}

/**
 * Checks a card's name and limit before it is added or edited. Names must be
 * unique (case and spacing ignored) among the user's cards, archived ones
 * included, so history is never split between two cards with the same name.
 */
export function validateCardInput(
  input: CreditCardInput,
  cards: readonly CreditCard[],
  editingId: string | null = null,
): CardInputErrors {
  const errors: CardInputErrors = {};
  const name = normalizeCardName(input.name);
  if (!name) errors.name = 'Enter the card name, e.g. HDFC Millennia.';
  else if (name.length > MAX_CARD_NAME) errors.name = `Use at most ${MAX_CARD_NAME} characters.`;
  else {
    const clash = cards.find((c) => c.id !== editingId && cardKey(c.name) === cardKey(name));
    if (clash) errors.name = clash.archived ? `"${clash.name}" is an archived card. Restore it instead of adding it again.` : `You already have a card called "${clash.name}".`;
  }
  const limit = Number(input.creditLimit);
  if (input.creditLimit === null || !Number.isFinite(limit) || limit <= 0) errors.creditLimit = 'Enter the credit limit (greater than 0).';
  else if (limit > MAX_CREDIT_LIMIT) errors.creditLimit = 'That limit is too large.';
  return errors;
}

/**
 * Deleting a card: a card with no transactions is deleted; a card with
 * history is archived instead, so its transactions are never orphaned or
 * deleted and its figures stay correct.
 */
export function cardRemovalPlan(cardId: string, transactions: readonly Transaction[]): { action: 'delete' } | { action: 'archive'; transactionCount: number } {
  const count = transactions.filter((t) => t.cardId === cardId).length;
  return count === 0 ? { action: 'delete' } : { action: 'archive', transactionCount: count };
}

// ---- Balances per card -------------------------------------------------------------------

export interface CreditCardAccount {
  /** The card id, or "unassigned:<name>" for history not linked to a registered card. */
  key: string;
  /** The registered card, or null for unassigned history. */
  card: CreditCard | null;
  name: string;
  creditLimit: number | null;
  archived: boolean;
  purchases: number;
  repayments: number;
  refunds: number;
  purchaseCount: number;
  repaymentCount: number;
  refundCount: number;
  /** Purchases − repayments − refunds (negative when more was paid or refunded than the purchases recorded). */
  net: number;
  /** What is owed: net, never below 0. */
  outstanding: number;
  /** Paid or refunded beyond the recorded purchases (shown as a credit balance, never as money owed). */
  creditBalance: number;
  /** Credit limit − outstanding, never below 0 and never above the limit. Null without a limit. */
  availableCredit: number | null;
  /** How far the outstanding is above the limit (0 when within it). */
  overLimit: number;
  /** Outstanding as a share of the limit, one decimal (above 100 when over the limit). */
  utilizationPct: number | null;
}

/** Which account a card entry belongs to: its registered card, or an unassigned group by name. */
export function cardAccountKey(t: Pick<Transaction, 'cardId' | 'cardName'>, registered: ReadonlySet<string>): string {
  if (t.cardId && registered.has(t.cardId)) return t.cardId;
  const name = cardKey(t.cardName);
  return name ? `unassigned:${name}` : `unassigned:#${t.cardId ?? ''}`;
}

export interface CreditCardAccounts {
  /** Registered cards, archived ones last, in the order they were added. */
  cards: CreditCardAccount[];
  /**
   * Card history not linked to a registered card (entries saved before cards
   * were registered, or whose card isn't on this device). It is never
   * attached to a card automatically.
   */
  unassigned: CreditCardAccount[];
}

/** Outstanding, available credit and utilization for every card, from the recorded card transactions. */
export function creditCardAccounts(cards: readonly CreditCard[], transactions: readonly Transaction[]): CreditCardAccounts {
  const registered = new Set(cards.map((c) => c.id));
  const totals = new Map<string, Totals & { name: string; latest: string }>();

  for (const t of transactions) {
    if (!isCardEntry(t)) continue;
    const key = cardAccountKey(t, registered);
    const row = totals.get(key) ?? { ...emptyTotals(), name: normalizeCardName(t.cardName) || 'Unknown card', latest: '' };
    const stamp = `${t.date}${t.time ?? ''}${t.createdAt}`;
    if (stamp >= row.latest && normalizeCardName(t.cardName)) {
      row.latest = stamp;
      row.name = normalizeCardName(t.cardName);
    }
    const amount = toMinor(t.amount);
    if (isCardPurchase(t)) {
      row.p += amount;
      row.pc += 1;
    } else if (isCardBillPayment(t)) {
      row.r += amount;
      row.rc += 1;
    } else {
      row.f += amount;
      row.fc += 1;
    }
    totals.set(key, row);
  }

  const registeredAccounts = [...cards]
    .sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || a.createdAt.localeCompare(b.createdAt) || a.name.localeCompare(b.name))
    .map((card) => account(card.id, card, card.name, card.creditLimit, !!card.archived, totals.get(card.id) ?? emptyTotals()));

  const unassigned = [...totals.entries()]
    .filter(([key]) => !registered.has(key))
    .map(([key, row]) => account(key, null, row.name, null, false, row))
    .sort((a, b) => b.outstanding - a.outstanding || a.name.localeCompare(b.name));

  return { cards: registeredAccounts, unassigned };
}

interface Totals {
  p: number;
  r: number;
  f: number;
  pc: number;
  rc: number;
  fc: number;
}

function emptyTotals(): Totals {
  return { p: 0, r: 0, f: 0, pc: 0, rc: 0, fc: 0 };
}

function account(key: string, card: CreditCard | null, name: string, limit: number | null, archived: boolean, row: Totals): CreditCardAccount {
  const netMinor = row.p - row.r - row.f;
  const owedMinor = Math.max(0, netMinor);
  const limitMinor = limit === null ? null : toMinor(limit);
  return {
    key,
    card,
    name,
    creditLimit: limit,
    archived,
    purchases: fromMinor(row.p),
    repayments: fromMinor(row.r),
    refunds: fromMinor(row.f),
    purchaseCount: row.pc,
    repaymentCount: row.rc,
    refundCount: row.fc,
    net: fromMinor(netMinor),
    outstanding: fromMinor(owedMinor),
    creditBalance: fromMinor(Math.max(0, -netMinor)),
    availableCredit: limitMinor === null ? null : fromMinor(Math.max(0, limitMinor - owedMinor)),
    overLimit: limitMinor === null ? 0 : fromMinor(Math.max(0, owedMinor - limitMinor)),
    utilizationPct: limitMinor ? Math.round((owedMinor / limitMinor) * 1000) / 10 : null,
  };
}

/** Total owed across all cards and unassigned card history (credit balances count as 0). */
export function totalOutstanding(accounts: CreditCardAccounts): number {
  return fromMinor([...accounts.cards, ...accounts.unassigned].reduce((s, a) => s + toMinor(a.outstanding), 0));
}

/** Total limit, outstanding, available credit and utilization over registered cards that aren't archived. */
export function creditTotals(accounts: CreditCardAccounts): { limit: number; outstanding: number; available: number; utilizationPct: number | null } {
  let limit = 0;
  let owed = 0;
  let available = 0;
  for (const a of accounts.cards) {
    if (a.archived || a.creditLimit === null) continue;
    limit += toMinor(a.creditLimit);
    owed += toMinor(a.outstanding);
    available += toMinor(a.availableCredit ?? 0);
  }
  return {
    limit: fromMinor(limit),
    outstanding: fromMinor(owed),
    available: fromMinor(available),
    utilizationPct: limit > 0 ? Math.round((owed / limit) * 1000) / 10 : null,
  };
}

/**
 * What is owed on one card, leaving out the record being edited, so the form
 * can catch a bill payment above the outstanding before it is saved.
 */
export function outstandingBefore(
  card: { cardId?: string; cardName?: string },
  cards: readonly CreditCard[],
  transactions: readonly Transaction[],
  excludeId: string | null = null,
): number {
  const registered = new Set(cards.map((c) => c.id));
  const key = cardAccountKey(card, registered);
  let minor = 0;
  for (const t of transactions) {
    if (t.id === excludeId || !isCardEntry(t) || cardAccountKey(t, registered) !== key) continue;
    minor += isCardPurchase(t) ? toMinor(t.amount) : -toMinor(t.amount);
  }
  return fromMinor(Math.max(0, minor));
}

// ---- Card finance analytics --------------------------------------------------------------

export interface CardPeriodTotals {
  purchases: number;
  repayments: number;
  refunds: number;
  purchaseCount: number;
}

/** Credit card purchases, repayments and refunds in a set of transactions (already filtered by date). */
export function cardPeriodTotals(transactions: readonly Transaction[]): CardPeriodTotals {
  let p = 0;
  let r = 0;
  let f = 0;
  let pc = 0;
  for (const t of transactions) {
    if (isCardPurchase(t)) {
      p += toMinor(t.amount);
      pc += 1;
    } else if (isCardBillPayment(t)) r += toMinor(t.amount);
    else if (isCardRefund(t)) f += toMinor(t.amount);
  }
  return { purchases: fromMinor(p), repayments: fromMinor(r), refunds: fromMinor(f), purchaseCount: pc };
}

export interface CardMonth {
  /** "YYYY-MM". */
  month: string;
  purchases: number;
  repayments: number;
  refunds: number;
}

/** Card purchases, repayments and refunds per month, for the given months ("YYYY-MM", oldest first). */
export function cardMonthly(transactions: readonly Transaction[], months: readonly string[]): CardMonth[] {
  const rows = new Map(months.map((m) => [m, { p: 0, r: 0, f: 0 }]));
  for (const t of transactions) {
    const row = rows.get(t.date.slice(0, 7));
    if (!row) continue;
    if (isCardPurchase(t)) row.p += toMinor(t.amount);
    else if (isCardBillPayment(t)) row.r += toMinor(t.amount);
    else if (isCardRefund(t)) row.f += toMinor(t.amount);
  }
  return months.map((month) => {
    const row = rows.get(month)!;
    return { month, purchases: fromMinor(row.p), repayments: fromMinor(row.r), refunds: fromMinor(row.f) };
  });
}

/** Bill payments and refunds, newest first: the card payment history. */
export function cardPaymentHistory(transactions: readonly Transaction[], limit = 20): Transaction[] {
  return transactions
    .filter((t) => isCardBillPayment(t) || isCardRefund(t))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.time ?? '').localeCompare(a.time ?? '') || b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** The card's current name for a transaction: its registered card, else the name saved with it. */
export function cardLabel(t: Pick<Transaction, 'cardId' | 'cardName'>, cardsById: ReadonlyMap<string, CreditCard>): string {
  return (t.cardId ? cardsById.get(t.cardId)?.name : undefined) ?? normalizeCardName(t.cardName);
}

// ---- Stored shape ------------------------------------------------------------------------

/**
 * Keeps a record's card fields only when they describe a valid card entry
 * (known kind, matching type, a card id or name); otherwise removes them so
 * the record keeps its ordinary meaning. Used for backups being restored.
 */
export function sanitizeCardFields<T extends Partial<Transaction>>(t: T): T {
  const copy = { ...t };
  const name = typeof copy.cardName === 'string' ? normalizeCardName(copy.cardName) : '';
  const id = typeof copy.cardId === 'string' ? copy.cardId.trim() : '';
  const entry = copy.cardEntry;
  const valid = !!entry && CARD_ENTRIES.includes(entry) && copy.type === cardEntryType(entry) && (!!id || !!name);
  if (valid) {
    if (name) copy.cardName = name;
    else delete copy.cardName;
    if (id) copy.cardId = id;
    else delete copy.cardId;
  } else {
    delete copy.cardEntry;
    delete copy.cardId;
    delete copy.cardName;
  }
  return copy;
}
