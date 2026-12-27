import { isCardBillPayment, isCardPurchase, isCardRefund, normalizeCardName } from './credit-card.util';
import type { Transaction } from '../models/transaction.model';
import { needsNotes } from '../models/transaction.model';
import type { Trip } from '../models/trip.model';
import { formatCurrency, formatDateDisplay, formatTime12 } from './format.util';
import { denominationTotal } from './denomination.util';

export interface ReceiptRow {
  label: string;
  value: string;
}

/** Everything shown on a receipt, in display order. Shared by the screen and the PNG. */
export interface ReceiptModel {
  typeLabel: string;
  amountText: string;
  isIncome: boolean;
  /** Big line under the amount: who was paid / who paid, else the category. */
  headline: string;
  /** The transaction's own description, also shown as the labelled "Description" block. */
  description: string;
  dateTime: string;
  rows: ReceiptRow[];
  notes: ReceiptRow[];
  reference: string;
}

function receiptType(tx: Transaction): string {
  if (isCardPurchase(tx)) return 'Credit card purchase';
  if (isCardBillPayment(tx)) return 'Credit card bill payment';
  if (isCardRefund(tx)) return 'Credit card refund';
  return tx.type === 'income' ? 'Income' : 'Expense';
}

/** `cardName`: the registered card's current name, when the caller has it (else the name saved with the record). */
export function buildReceiptModel(tx: Transaction, trip: Trip | null | undefined, symbol: string, cardName?: string): ReceiptModel {
  const isIncome = tx.type === 'income';
  const time = formatTime12(tx.time);
  const rows: ReceiptRow[] = [
    { label: 'Type', value: receiptType(tx) },
    { label: 'Category', value: tx.category },
    { label: 'Payment mode', value: tx.paymentMethod?.trim() || 'Not recorded' },
    { label: isIncome ? 'Received from' : 'Merchant / Recipient', value: tx.merchant?.trim() || 'Not recorded' },
  ];

  const card = normalizeCardName(cardName ?? tx.cardName) || 'Credit card';
  if (isCardPurchase(tx)) {
    rows.push({ label: 'Credit card', value: `${card} (owed on the card until its bill is paid; not taken from your bank or cash balance)` });
  } else if (isCardBillPayment(tx)) {
    rows.push({ label: 'Card paid', value: `${card} (not counted as spending again)` });
  } else if (isCardRefund(tx)) {
    rows.push({ label: 'Card credited', value: `${card} (lowers the card's outstanding; not added to your bank or cash balance)` });
  }
  if (trip) {
    rows.push({ label: 'Trip', value: trip.title });
  }
  if (tx.cashDenominations?.length) {
    rows.push({
      label: 'Cash breakdown',
      value: tx.cashDenominations.map((d) => `${formatCurrency(d.value, symbol)} × ${d.count}`).join(', ') +
        ` (${formatCurrency(denominationTotal(tx.cashDenominations), symbol)})`,
    });
  }
  if (tx.legacyCategory) {
    rows.push({ label: 'Earlier category', value: tx.legacyCategory });
  }
  if (tx.source === 'sms') {
    const d = tx.importDetails ?? {};
    rows.push({ label: 'Source', value: 'Imported from bank SMS' });
    if (d.mode && d.mode !== tx.paymentMethod) rows.push({ label: 'Transfer type', value: d.mode });
    if (d.bank) rows.push({ label: 'Bank', value: d.bank });
    if (d.accountSuffix) rows.push({ label: 'Account / card', value: `••${d.accountSuffix}` });
    if (d.reference) rows.push({ label: 'Bank reference', value: d.reference });
    if (d.receivedAt && Number.isFinite(d.receivedAt)) {
      const received = new Date(d.receivedAt);
      const ymd = `${received.getFullYear()}-${String(received.getMonth() + 1).padStart(2, '0')}-${String(received.getDate()).padStart(2, '0')}`;
      const hm = `${String(received.getHours()).padStart(2, '0')}:${String(received.getMinutes()).padStart(2, '0')}`;
      rows.push({
        label: d.timeSource === 'received' ? 'SMS received (used as the time)' : 'SMS received',
        value: `${formatDateDisplay(ymd)} · ${formatTime12(hm)}`,
      });
    }
  }

  const description = tx.description?.trim() ?? '';
  const notes: ReceiptRow[] = [{ label: 'Description', value: description || 'No description' }];
  if (needsNotes(tx)) notes.push({ label: 'Notes', value: 'Not added yet — edit this transaction to add a note' });
  else if (tx.notes?.trim()) notes.push({ label: 'Notes', value: tx.notes.trim() });
  if (tx.specialNotes?.trim()) notes.push({ label: 'Special notes', value: tx.specialNotes.trim() });
  if (trip && tx.tripDescription?.trim()) notes.push({ label: 'Trip description', value: tx.tripDescription.trim() });
  if (trip && tx.tripMemory?.trim()) notes.push({ label: 'Trip memory', value: tx.tripMemory.trim() });

  return {
    typeLabel: isIncome ? 'Money received' : 'Payment',
    amountText: `${isIncome ? '+' : '-'}${formatCurrency(tx.amount, symbol)}`,
    isIncome,
    headline: tx.merchant?.trim() || tx.category || description || (isIncome ? 'Income' : 'Expense'),
    description,
    dateTime: `${formatDateDisplay(tx.date)}${time ? ` · ${time}` : ''}`,
    rows,
    notes,
    reference: tx.id,
  };
}

/**
 * Download name: lifeos_<TRANSACTION_ID>_<DATETIME>.png, where DATETIME is the
 * transaction's own date and time as YYYYMMDD-HHmm (0000 when no time was
 * recorded). Only filesystem-safe characters are used.
 */
export function receiptFileName(tx: Pick<Transaction, 'id' | 'date' | 'time'>): string {
  const id = tx.id.replace(/[^A-Za-z0-9-]/g, '').slice(0, 64) || 'transaction';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(tx.date) ? tx.date.replace(/-/g, '') : '00000000';
  const time = tx.time && /^\d{2}:\d{2}$/.test(tx.time) ? tx.time.replace(':', '') : '0000';
  return `lifeos_${id}_${date}-${time}.png`;
}

/** Splits text into lines that fit `maxWidth`, measured with `measure`. Long words are broken. */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      // A single word wider than the line is broken into pieces.
      let rest = word;
      while (measure(rest) > maxWidth && rest.length > 1) {
        let cut = rest.length - 1;
        while (cut > 1 && measure(rest.slice(0, cut)) > maxWidth) cut--;
        lines.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
      candidate = '';
    }
    lines.push(line);
  }
  return lines;
}
