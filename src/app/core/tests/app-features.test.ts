/**
 * Tests for date ranges, the category breakdown, receipts, backups and CSV,
 * and the Home spending chart. Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Transaction } from '../models/transaction.model';
import { EXPENSE_CATEGORIES } from '../models/transaction.model';
import type { Trip } from '../models/trip.model';
import { formatRangeLabel, getDateRange, isInRange, monthBounds } from '../utilities/date.util';
import { buildCategoryBreakdown, cumulativeMonthSpend, filterByDateRange } from '../utilities/analytics.util';
import { buildReceiptModel, receiptFileName, wrapText } from '../utilities/receipt.util';
import { BACKUP_VERSION, buildBackup, csvCell, parseBackup, transactionsCsv } from '../utilities/backup.util';

function tx(partial: Partial<Transaction> & Pick<Transaction, 'id' | 'amount' | 'date'>): Transaction {
  return {
    type: 'expense',
    category: 'Food',
    description: 'item',
    isDemo: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  } as Transaction;
}

const NOW = new Date(2026, 11, 21, 15, 30);

// ---- Date ranges ----------------------------------------------------------------------

test('dates: custom range includes both end days, in local time, whatever order they were picked', () => {
  const r = getDateRange('custom', '2026-12-01', '2026-12-21', NOW);
  assert.equal(r.start.getTime(), new Date(2026, 11, 1).getTime());
  assert.equal(r.end.getTime(), new Date(2026, 11, 21, 23, 59, 59, 999).getTime());
  assert.equal(r.label, '01-DEC-2026 --> 21-DEC-2026');

  const swapped = getDateRange('custom', '2026-12-21', '2026-12-01', NOW);
  assert.equal(swapped.label, r.label);

  const list = [tx({ id: 'a', amount: 1, date: '2026-12-01' }), tx({ id: 'b', amount: 1, date: '2026-12-21' }), tx({ id: 'c', amount: 1, date: '2026-11-30' }), tx({ id: 'd', amount: 1, date: '2026-12-22' })];
  assert.deepEqual(filterByDateRange(list, r).map((t) => t.id), ['a', 'b']);
  assert.ok(isInRange('2026-12-21', r.start, r.end));
});

test('dates: Today, This Month and All', () => {
  const today = getDateRange('today', undefined, undefined, NOW);
  assert.equal(today.start.getTime(), new Date(2026, 11, 21).getTime());
  assert.equal(today.end.getTime(), new Date(2026, 11, 21, 23, 59, 59, 999).getTime());

  const month = getDateRange('this_month', undefined, undefined, NOW);
  assert.equal(month.start.getTime(), new Date(2026, 11, 1).getTime());
  assert.equal(month.end.getDate(), 31);

  const all = getDateRange('all', undefined, undefined, NOW);
  const list = [tx({ id: 'old', amount: 1, date: '1999-01-01' }), tx({ id: 'future', amount: 1, date: '2030-06-30' })];
  assert.equal(filterByDateRange(list, all).length, 2);
});

test('dates: monthBounds and the range label', () => {
  assert.deepEqual(monthBounds('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(monthBounds('2024-02'), { from: '2024-02-01', to: '2024-02-29' });
  assert.equal(monthBounds('2026-13'), null);
  assert.equal(monthBounds('bad'), null);
  assert.equal(formatRangeLabel(new Date(2026, 0, 5), new Date(2026, 1, 9)), '05-JAN-2026 --> 09-FEB-2026');
});

// ---- Category breakdown ---------------------------------------------------------------------

test('category breakdown: every configured category, zero rows included, sorted by amount then name', () => {
  const rows = buildCategoryBreakdown(
    [
      tx({ id: '1', amount: 300, date: '2026-12-01', category: 'Food' }),
      tx({ id: '2', amount: 300, date: '2026-12-01', category: 'Transportation' }),
      tx({ id: '3', amount: 400, date: '2026-12-01', category: 'Room Rent' }),
      tx({ id: '4', amount: 999, date: '2026-12-01', type: 'income', category: 'Salary' }),
      tx({ id: '5', amount: 0.1, date: '2026-12-01', category: 'Legacy Thing' }),
    ],
    EXPENSE_CATEGORIES,
  );
  assert.equal(rows.length, EXPENSE_CATEGORIES.length + 1, 'configured + one unknown category, no income');
  assert.deepEqual(rows.slice(0, 3).map((r) => r.category), ['Room Rent', 'Food', 'Transportation']);
  assert.equal(rows[0].percentage, 40);
  const zeros = rows.filter((r) => r.amount === 0);
  assert.deepEqual(zeros.map((r) => r.category), [...zeros.map((r) => r.category)].sort((a, b) => a.localeCompare(b)));
  assert.ok(rows.every((r) => r.category !== 'Salary'));
});

// ---- Receipts -----------------------------------------------------------------------------------

test('receipt: model shows what was recorded, and trip notes only with a trip', () => {
  const trip = { id: 't', title: 'Goa' } as Trip;
  const t = tx({ id: 'abc', amount: 250, date: '2026-12-21', time: '09:05', paymentMethod: 'Cash', cashDenominations: [{ value: 100, count: 2 }, { value: 50, count: 1 }], notes: ' n ', tripMemory: 'sunset' });
  const m = buildReceiptModel(t, trip, '₹');
  assert.equal(m.amountText.startsWith('-'), true);
  assert.ok(m.rows.some((r) => r.label === 'Trip' && r.value === 'Goa'));
  assert.ok(m.rows.some((r) => r.label === 'Cash breakdown' && r.value.includes('× 2')));
  assert.ok(m.rows.some((r) => r.label.startsWith('Merchant') && r.value === 'Not recorded'));
  assert.deepEqual(m.notes.map((n) => n.label), ['Description', 'Notes', 'Trip memory']);
  assert.ok(!buildReceiptModel(t, null, '₹').notes.some((n) => n.label === 'Trip memory'));
});

test('receipt: file name is lifeos_<id>_<date-time>.png with safe characters', () => {
  assert.equal(receiptFileName({ id: 'abc-123', date: '2026-12-21', time: '09:05' }), 'lifeos_abc-123_20261221-0905.png');
  assert.equal(receiptFileName({ id: 'a/b\\c:d', date: '2026-12-21' }), 'lifeos_abcd_20261221-0000.png');
});

test('receipt: wrapText fits lines and breaks over-long words', () => {
  const measure = (s: string) => s.length;
  assert.deepEqual(wrapText('one two three four', 9, measure), ['one two', 'three', 'four']);
  const long = wrapText('abcdefghijklmnop', 5, measure);
  assert.ok(long.every((l) => l.length <= 5));
  assert.equal(long.join(''), 'abcdefghijklmnop');
});

// ---- Backups and CSV --------------------------------------------------------------------------------

const TRIP: Trip = {
  id: 't1', title: 'Goa', startDate: '2026-12-10', status: 'active', initialCash: 1000, initialOnline: 2000,
  members: [], roadmap: [], memories: [], links: [], createdAt: 'x', updatedAt: 'x',
};

test('backup: a v2 backup round-trips transactions, trips and balance history', () => {
  const list = [tx({ id: 'a', amount: 10.5, date: '2026-12-11', tripId: 't1', time: '10:00' })];
  const ledger = [{ id: 'l1', tripId: 't1', kind: 'transfer' as const, amount: 500, from: 'online' as const, to: 'cash' as const, date: '2026-12-11', createdAt: 'x' }];
  const file = JSON.stringify(buildBackup(list, [TRIP], ledger, { currency: 'INR' }));
  const parsed = parseBackup(file);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.equal(parsed.data.version, BACKUP_VERSION);
  assert.equal(parsed.data.transactions[0].amount, 10.5);
  assert.ok(parsed.data.transactions[0].sortKey, 'sort key filled in');
  assert.equal(parsed.data.trips[0].title, 'Goa');
  assert.equal(parsed.data.tripLedger[0].amount, 500);
});

test('backup: v1 files import, and old categories are mapped with the original kept', () => {
  const v1 = JSON.stringify({ version: '1.0.0', exportedAt: 'x', transactions: [{ id: 'a', type: 'expense', amount: 5, category: 'Bills', date: '2025-01-02' }], settings: null });
  const parsed = parseBackup(v1);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.equal(parsed.data.transactions[0].category, 'Others');
  assert.equal(parsed.data.transactions[0].legacyCategory, 'Bills');
  assert.deepEqual(parsed.data.trips, []);
});

test('backup: invalid files are refused with a clear reason and nothing partial', () => {
  const cases: [string, RegExp][] = [
    ['not json', /valid JSON/],
    ['{"transactions":[]}', /LifeOS backup/],
    ['{"version":"9.0.0","transactions":[]}', /isn't supported/],
    ['{"version":"2.0.0","transactions":[{"id":"a","type":"gift","amount":1,"category":"x","date":"2026-01-01"}]}', /Transaction 1/],
    ['{"version":"2.0.0","transactions":[{"id":"a","type":"expense","amount":-1,"category":"x","date":"2026-01-01"}]}', /invalid amount/],
    ['{"version":"2.0.0","transactions":[{"id":"a","type":"expense","amount":1,"category":"x","date":"01/02/2026"}]}', /date/],
    ['{"version":"2.0.0","transactions":[],"trips":[{"id":"t","title":"x"}]}', /Trip 1/],
    ['{"version":"2.0.0","transactions":[],"tripLedger":[{"id":"l","tripId":"t","kind":"gift","amount":1,"date":"2026-01-01"}]}', /balance entry 1/],
  ];
  for (const [text, reason] of cases) {
    const r = parseBackup(text);
    assert.equal(r.ok, false, text);
    if (!r.ok) assert.match(r.error, reason);
  }
});

test('csv: quoted where needed, formulas neutralised, trip titles included', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('-12.5'), '-12.5');
  const csv = transactionsCsv([tx({ id: 'a', amount: 3, date: '2026-12-11', tripId: 't1', description: 'Tea, snacks' })], new Map([['t1', 'Goa']]));
  const [header, row] = csv.split('\r\n');
  assert.ok(header.startsWith('ID,Type,Amount'));
  assert.ok(row.includes('"Tea, snacks"') && row.includes(',Goa,') && row.includes(',3.00,'));
});

// ---- Home: cumulative spending ---------------------------------------------------------------------

test('home chart: running totals for this month (to today) and last month, compared on the same day', () => {
  const s = cumulativeMonthSpend(
    [
      tx({ id: '1', amount: 100, date: '2026-12-01' }),
      tx({ id: '2', amount: 50, date: '2026-12-03' }),
      tx({ id: '3', amount: 999, date: '2026-12-25' }),
      tx({ id: '4', amount: 70, date: '2026-11-02' }),
      tx({ id: '5', amount: 30, date: '2026-11-30' }),
      tx({ id: '6', amount: 500, date: '2026-12-02', type: 'income' }),
    ],
    '2026-12',
    NOW,
  );
  assert.equal(s.daysInMonth, 31);
  assert.equal(s.dayReached, 21);
  assert.equal(s.current.length, 21);
  assert.deepEqual(s.current.slice(0, 3), [100, 100, 150]);
  assert.equal(s.current[20], 150, 'future-dated expenses are not counted yet');
  assert.equal(s.previous.length, 30);
  assert.equal(s.previous[29], 100);
  assert.equal(s.previousAtSameDay, 70);

  const jan = cumulativeMonthSpend([tx({ id: 'd', amount: 10, date: '2025-12-31' })], '2026-01', new Date(2026, 0, 15));
  assert.equal(jan.previous[30], 10, 'January compares with the previous December');
});
