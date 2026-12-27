import type { DenominationCount } from '../models/transaction.model';
import { fromMinor, toMinor } from './money.util';

/** Notes and coins offered for the optional cash breakdown, largest first. */
const DENOMINATIONS: Record<string, number[]> = {
  INR: [2000, 500, 200, 100, 50, 20, 10, 5, 2, 1],
  USD: [100, 50, 20, 10, 5, 2, 1],
  EUR: [500, 200, 100, 50, 20, 10, 5, 2, 1],
  GBP: [50, 20, 10, 5, 2, 1],
  JPY: [10000, 5000, 2000, 1000, 500, 100, 50, 10, 5, 1],
  AUD: [100, 50, 20, 10, 5, 2, 1],
  CAD: [100, 50, 20, 10, 5, 2, 1],
};

export function denominationsFor(currencyCode: string): number[] {
  return DENOMINATIONS[currencyCode] ?? DENOMINATIONS['INR'];
}

export function denominationTotal(list: DenominationCount[] | undefined | null): number {
  let minor = 0;
  for (const d of list ?? []) {
    if (d.count > 0 && d.value > 0) minor += toMinor(d.value) * Math.floor(d.count);
  }
  return fromMinor(minor);
}

/** Keeps only rows with a positive whole count, largest value first. */
export function cleanDenominations(list: DenominationCount[] | undefined | null): DenominationCount[] {
  return (list ?? [])
    .filter((d) => d.value > 0 && Number.isFinite(d.count) && d.count > 0)
    .map((d) => ({ value: d.value, count: Math.floor(d.count) }))
    .filter((d) => d.count > 0)
    .sort((a, b) => b.value - a.value);
}

/**
 * The breakdown is optional. When one is given, its total must equal the
 * amount it describes; returns an error message, or null when consistent.
 */
export function denominationMismatch(
  list: DenominationCount[] | undefined | null,
  amount: number,
): string | null {
  const cleaned = cleanDenominations(list);
  if (cleaned.length === 0) return null;
  const total = denominationTotal(cleaned);
  return toMinor(total) === toMinor(amount)
    ? null
    : `Notes and coins add up to ${total.toLocaleString('en-IN')}, but the amount is ${amount.toLocaleString('en-IN')}.`;
}
