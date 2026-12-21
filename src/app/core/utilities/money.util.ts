/**
 * Money arithmetic at a fixed two-decimal precision. Amounts are summed in
 * integer minor units (paise/cents) so totals never pick up floating-point
 * noise like 0.1 + 0.2 = 0.30000000000000004.
 */
export function toMinor(amount: number): number {
  return Math.round((Number.isFinite(amount) ? amount : 0) * 100);
}

export function fromMinor(minor: number): number {
  return minor / 100;
}

export function roundMoney(amount: number): number {
  return fromMinor(toMinor(amount));
}

export function sumMoney(amounts: Iterable<number>): number {
  let total = 0;
  for (const a of amounts) total += toMinor(a);
  return fromMinor(total);
}

/** Percentage of `part` in `whole`, 0 when whole is 0, rounded to one decimal. */
export function percentOf(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;
}

/** Small stable string hash (FNV-1a, 32-bit) used to fingerprint data for caches. */
export function fingerprint(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0') + text.length.toString(16);
}
