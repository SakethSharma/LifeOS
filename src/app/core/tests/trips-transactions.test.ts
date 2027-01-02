/**
 * Framework-free tests for transactions (categories, migration, search,
 * filters, pagination) and trips (dates, tagging, balances, analytics).
 * Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Transaction } from '../models/transaction.model';
import { EXPENSE_CATEGORIES, INCOME_CATEGORIES, normalizeExpenseCategory } from '../models/transaction.model';
import type { Trip, TripBalanceEntry } from '../models/trip.model';
import { migrateTransactionToV3, normalizeImportedTransaction, transactionSortKey } from '../repositories/transaction-migration';
import {
  PAYMENT_NOT_SET,
  activeFilterCount,
  emptyTransactionQuery,
  matchesTransactionQuery,
  pageInMemory,
} from '../utilities/transaction-query';
import type { TransactionQuery } from '../utilities/transaction-query';
import {
  computeTripFinancials,
  formatTripDate,
  manualTripDefaults,
  resolveAutoTrip,
  sortTripsForDisplay,
  tripContains,
  tripDataFingerprint,
  validateTransfer,
} from '../utilities/trip.util';
import { denominationMismatch, denominationTotal } from '../utilities/denomination.util';
import { roundMoney, sumMoney } from '../utilities/money.util';

// ---- helpers -----------------------------------------------------------------

let seq = 0;
function tx(partial: Partial<Transaction>): Transaction {
  seq++;
  const t: Transaction = {
    id: partial.id ?? `t${String(seq).padStart(3, '0')}`,
    type: 'expense',
    amount: 100,
    category: 'Food',
    date: '2026-12-10',
    description: `Item ${seq}`,
    createdAt: `2026-12-10T10:00:${String(seq % 60).padStart(2, '0')}.000Z`,
    updatedAt: '2026-12-10T10:00:00.000Z',
    ...partial,
  };
  t.sortKey = transactionSortKey(t);
  return t;
}

function trip(partial: Partial<Trip>): Trip {
  return {
    id: 'trip-1',
    title: 'Goa',
    startDate: '2026-12-15',
    status: 'active',
    initialCash: 5000,
    initialOnline: 10000,
    members: [],
    roadmap: [],
    memories: [],
    links: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...partial,
  };
}

function q(partial: Partial<TransactionQuery> = {}): TransactionQuery {
  return { ...emptyTransactionQuery(), ...partial };
}

function allPages(list: Transaction[], query: TransactionQuery, size: number): Transaction[][] {
  const pages: Transaction[][] = [];
  let cursor = null;
  for (let guard = 0; guard < 100; guard++) {
    const page = pageInMemory(list, query, cursor, size);
    pages.push(page.items);
    if (!page.next) break;
    cursor = page.next;
  }
  return pages;
}

// ---- categories & migration ------------------------------------------------------

test('expense categories are the final list, alphabetical, with "Hospital Bills" spelled correctly', () => {
  assert.equal(EXPENSE_CATEGORIES.length, 17);
  assert.deepEqual([...EXPENSE_CATEGORIES], [...EXPENSE_CATEGORIES].sort((a, b) => a.localeCompare(b)));
  assert.ok(EXPENSE_CATEGORIES.includes('Hospital Bills'));
  assert.deepEqual([...INCOME_CATEGORIES], [...INCOME_CATEGORIES].sort((a, b) => a.localeCompare(b)));
});

test('old categories map to the new list; misspellings and case variants are fixed', () => {
  assert.deepEqual(normalizeExpenseCategory('Housing'), { category: 'Room Rent', changed: true });
  assert.deepEqual(normalizeExpenseCategory('Shopping'), { category: 'Shopping (Others)', changed: true });
  assert.deepEqual(normalizeExpenseCategory('Health'), { category: 'Health Care', changed: true });
  assert.deepEqual(normalizeExpenseCategory('Other'), { category: 'Others', changed: true });
  assert.deepEqual(normalizeExpenseCategory('Hospital Bils'), { category: 'Hospital Bills', changed: true });
  assert.deepEqual(normalizeExpenseCategory('hospital bills'), { category: 'Hospital Bills', changed: true });
  assert.deepEqual(normalizeExpenseCategory('Food'), { category: 'Food', changed: false });
  assert.deepEqual(normalizeExpenseCategory('Something custom'), { category: 'Others', changed: true });
});

test('v3 migration keeps every user field, records the old category, and adds the sort key', () => {
  const old = {
    id: 'x1', type: 'expense', amount: 1200.5, category: 'Bills', date: '2026-03-04', time: '09:15',
    description: 'Phone bill', notes: 'family plan', createdAt: '2026-03-04T03:45:00.000Z', updatedAt: '2026-03-04T03:45:00.000Z',
  } as Transaction;
  const before = { ...old };

  assert.equal(migrateTransactionToV3(old), true);
  assert.equal(old.category, 'Others');
  assert.equal(old.legacyCategory, 'Bills');
  assert.equal(old.sortKey, '2026-03-04T09:15|2026-03-04T03:45:00.000Z|x1');
  for (const key of ['id', 'amount', 'date', 'time', 'description', 'notes', 'createdAt'] as const) {
    assert.equal(old[key], before[key], key);
  }
  // Idempotent: running it again changes nothing.
  assert.equal(migrateTransactionToV3(old), false);
});

test('income categories are never remapped; backups from older versions are normalized on import', () => {
  const income = tx({ type: 'income', category: 'Salary' });
  delete income.sortKey;
  migrateTransactionToV3(income);
  assert.equal(income.category, 'Salary');
  assert.equal(income.legacyCategory, undefined);

  const imported = normalizeImportedTransaction({ ...tx({ category: 'Entertainment' }), sortKey: undefined });
  assert.equal(imported.category, 'Others');
  assert.equal(imported.legacyCategory, 'Entertainment');
  assert.ok(imported.sortKey);
});

// ---- search & filters --------------------------------------------------------------

test('search is partial and case-insensitive across every supported field', () => {
  const t = tx({
    description: 'Dinner',
    amount: 1250,
    notes: 'with Ravi',
    specialNotes: 'Reimburse later',
    tripDescription: 'Beach shack',
    tripMemory: 'Sunset over Baga',
    merchant: 'Britto’s',
    tripId: 'trip-1',
  });
  const titles = new Map([['trip-1', 'Goa Winter']]);

  for (const term of ['dinn', 'RAVI', 'reimburse', 'shack', 'sunset', 'britto', '1250', '1,250', '₹1,250', '125', 'goa w', 'food']) {
    assert.ok(matchesTransactionQuery(t, q({ search: term }), titles), term);
  }
  assert.ok(!matchesTransactionQuery(t, q({ search: 'lunch' }), titles));
  assert.ok(!matchesTransactionQuery(t, q({ search: '999' }), titles));
});

test('multi-select filters combine with each other and with search', () => {
  const list = [
    tx({ id: 'a', category: 'Food', paymentMethod: 'Cash', description: 'Pizza' }),
    tx({ id: 'b', category: 'Snacks', paymentMethod: 'UPI', description: 'Pizza slice' }),
    tx({ id: 'c', category: 'Food', paymentMethod: 'UPI', description: 'Pasta' }),
    tx({ id: 'd', category: 'Transportation', description: 'Pizza delivery bike' }),
    tx({ id: 'e', type: 'income', category: 'Salary', paymentMethod: 'Bank Transfer', description: 'Salary' }),
  ];
  const run = (query: TransactionQuery) => list.filter((t) => matchesTransactionQuery(t, query)).map((t) => t.id);

  assert.deepEqual(run(q({ categories: ['Food', 'Snacks'] })), ['a', 'b', 'c']);
  assert.deepEqual(run(q({ categories: ['Food', 'Snacks'], paymentMethods: ['UPI'] })), ['b', 'c']);
  assert.deepEqual(run(q({ categories: ['Food', 'Snacks'], paymentMethods: ['UPI'], search: 'pizza' })), ['b']);
  assert.deepEqual(run(q({ paymentMethods: [PAYMENT_NOT_SET] })), ['d']);
  assert.deepEqual(run(q({ types: ['income'] })), ['e']);
  assert.deepEqual(run(q({ types: ['income', 'expense'] })).length, 5);
});

test('date range filter is inclusive on both ends', () => {
  const list = [tx({ id: 'a', date: '2026-12-01' }), tx({ id: 'b', date: '2026-12-31' }), tx({ id: 'c', date: '2027-01-01' }), tx({ id: 'd', date: '2026-11-30' })];
  const ids = list.filter((t) => matchesTransactionQuery(t, q({ dateFrom: '2026-12-01', dateTo: '2026-12-31' }))).map((t) => t.id);
  assert.deepEqual(ids, ['a', 'b']);
});

test('trip filter: on = every trip transaction (All trips), or only the chosen trip; off = untagged show too', () => {
  const list = [tx({ id: 'a', tripId: 'goa' }), tx({ id: 'b', tripId: 'ooty' }), tx({ id: 'c' })];
  const run = (query: TransactionQuery) => list.filter((t) => matchesTransactionQuery(t, query)).map((t) => t.id);

  assert.deepEqual(run(q()), ['a', 'b', 'c']);
  assert.deepEqual(run(q({ tripFilterEnabled: false, tripIds: ['goa'] })), ['a', 'b', 'c'], 'ignored while off');
  assert.deepEqual(run(q({ tripFilterEnabled: true, tripIds: [] })), ['a', 'b'], 'All trips: every trip transaction, none without a trip');
  assert.deepEqual(run(q({ tripFilterEnabled: true, tripIds: ['goa'] })), ['a']);
  assert.deepEqual(run(q({ tripFilterEnabled: true, tripIds: ['goa', 'ooty'] })), ['a', 'b']);
});

test('active filter count reflects drawer filters only', () => {
  assert.equal(activeFilterCount(q({ search: 'x' })), 0);
  assert.equal(activeFilterCount(q({ categories: ['Food'], paymentMethods: ['UPI'], dateFrom: '2026-01-01' })), 3);
  assert.equal(activeFilterCount(q({ tripFilterEnabled: true, tripIds: [] })), 1, 'All trips is a filter');
  assert.equal(activeFilterCount(q({ sort: 'amount-asc' })), 1);
});

// ---- pagination ----------------------------------------------------------------------

function bigList(): Transaction[] {
  const list: Transaction[] = [];
  for (let i = 0; i < 47; i++) {
    const day = String(1 + (i % 28)).padStart(2, '0');
    list.push(
      tx({
        id: `p${String(i).padStart(2, '0')}`,
        date: `2026-${i % 2 ? '11' : '12'}-${day}`,
        time: i % 3 === 0 ? undefined : `${String(8 + (i % 10)).padStart(2, '0')}:30`,
        amount: 100 + (i % 7) * 50,
        category: i % 4 === 0 ? 'Snacks' : 'Food',
        paymentMethod: i % 5 === 0 ? 'Cash' : 'UPI',
        tripId: i % 6 === 0 ? 'goa' : undefined,
        description: i % 2 ? 'tea' : 'coffee',
      }),
    );
  }
  return list;
}

test('pages of ten: first page has ten, no duplicates or gaps, ends with the remainder', () => {
  const list = bigList();
  const pages = allPages(list, q(), 10);

  assert.deepEqual(pages.map((p) => p.length), [10, 10, 10, 10, 7]);
  const ids = pages.flat().map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length, 'no duplicates');
  assert.equal(ids.length, list.length, 'every transaction reached');
});

test('newest-first order matches date, then time (untimed last within a day), then creation', () => {
  const list = bigList();
  const flat = allPages(list, q(), 10).flat();
  for (let i = 1; i < flat.length; i++) {
    const a = flat[i - 1];
    const b = flat[i];
    assert.ok(a.date > b.date || (a.date === b.date && (a.time ?? '') >= (b.time ?? '')), `${a.id} before ${b.id}`);
  }
});

test('pagination works with every filter combined, and in every sort order', () => {
  const list = bigList();
  const query = q({ search: 'tea', categories: ['Food', 'Snacks'], paymentMethods: ['UPI'], dateFrom: '2026-11-01', dateTo: '2026-11-30' });
  const expected = list.filter((t) => matchesTransactionQuery(t, query)).map((t) => t.id).sort();

  for (const sort of ['date-desc', 'date-asc', 'amount-desc', 'amount-asc'] as const) {
    const pages = allPages(list, { ...query, sort }, 3);
    const ids = pages.flat().map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length, `${sort}: no duplicates`);
    assert.deepEqual([...ids].sort(), expected, `${sort}: same set`);
  }

  const amountsDesc = allPages(list, { ...query, sort: 'amount-desc' }, 4).flat().map((t) => t.amount);
  assert.deepEqual(amountsDesc, [...amountsDesc].sort((a, b) => b - a));

  const tripOnly = allPages(list, q({ tripFilterEnabled: true, tripIds: ['goa'] }), 10).flat();
  assert.ok(tripOnly.length > 0 && tripOnly.every((t) => t.tripId === 'goa'));
});

test('changing filters restarts from the first page (no cursor carried over)', () => {
  const list = bigList();
  const first = pageInMemory(list, q(), null, 10);
  const filteredFromStart = pageInMemory(list, q({ categories: ['Snacks'] }), null, 10);
  assert.ok(filteredFromStart.items.every((t) => t.category === 'Snacks'));
  // A cursor from another query would skip rows: the list component always resets it.
  const withStaleCursor = pageInMemory(list, q({ categories: ['Snacks'] }), first.next, 10);
  assert.ok(withStaleCursor.items.length <= filteredFromStart.items.length);
});

test('empty result has no next page', () => {
  const page = pageInMemory(bigList(), q({ search: 'nothing matches this' }), null, 10);
  assert.deepEqual(page, { items: [], next: null });
});

// ---- trip dates & tagging ---------------------------------------------------------------

test('trip dates display as DD-MON-YYYY DAY', () => {
  assert.equal(formatTripDate('2026-12-17'), '17-DEC-2026 THURSDAY');
  assert.equal(formatTripDate('2027-01-01'), '01-JAN-2027 FRIDAY');
  assert.equal(formatTripDate(''), '');
});

test('trip interval boundaries are inclusive and use the trip times', () => {
  const t = trip({ startDate: '2026-12-15', startTime: '08:00', endDate: '2026-12-18', endTime: '20:00' });
  assert.ok(!tripContains(t, '2026-12-15', '07:59'));
  assert.ok(tripContains(t, '2026-12-15', '08:00'));
  assert.ok(tripContains(t, '2026-12-18', '20:00'));
  assert.ok(!tripContains(t, '2026-12-18', '20:01'));
  // No time on the transaction: any overlap with that day counts.
  assert.ok(tripContains(t, '2026-12-15'));
  assert.ok(!tripContains(t, '2026-12-19'));

  const open = trip({ startDate: '2026-12-15' });
  assert.ok(tripContains(open, '2027-03-01', '10:00'), 'open-ended trip has no end');
  assert.ok(tripContains(trip({ startDate: '2026-12-15', endDate: '2026-12-18' }), '2026-12-18', '23:59'));
});

test('automatic tagging: one active trip is assigned; overlaps ask; completed and outside trips are ignored', () => {
  const goa = trip({ id: 'goa', title: 'Goa', startDate: '2026-12-15', endDate: '2026-12-20' });
  const office = trip({ id: 'off', title: 'Offsite', startDate: '2026-12-18', endDate: '2026-12-19' });
  const old = trip({ id: 'old', title: 'Ooty', startDate: '2026-12-01', endDate: '2026-12-31', status: 'completed' });

  assert.deepEqual(resolveAutoTrip([goa, office, old], '2026-12-16', '10:00'), { kind: 'single', trip: goa });
  const both = resolveAutoTrip([goa, office, old], '2026-12-18', '10:00');
  assert.equal(both.kind, 'ambiguous');
  assert.deepEqual(both.kind === 'ambiguous' && both.trips.map((t) => t.id), ['goa', 'off']);
  assert.deepEqual(resolveAutoTrip([goa, office, old], '2026-12-25', '10:00'), { kind: 'none' });
  assert.deepEqual(resolveAutoTrip([old], '2026-12-10', '10:00'), { kind: 'none' }, 'completed trips never auto-tag');
});

test('manual tagging defaults to the trip start date at 06:00 AM', () => {
  assert.deepEqual(manualTripDefaults(trip({ startDate: '2026-12-15' })), { date: '2026-12-15', time: '06:00' });
});

test('trips list: active first (latest start), then completed (latest end)', () => {
  const list = sortTripsForDisplay([
    trip({ id: 'c1', status: 'completed', startDate: '2026-01-01', endDate: '2026-01-05' }),
    trip({ id: 'a1', status: 'active', startDate: '2026-11-01' }),
    trip({ id: 'c2', status: 'completed', startDate: '2026-06-01', endDate: '2026-06-03' }),
    trip({ id: 'a2', status: 'active', startDate: '2026-12-01' }),
  ]);
  assert.deepEqual(list.map((t) => t.id), ['a2', 'a1', 'c2', 'c1']);
});

// ---- trip balances & analytics -------------------------------------------------------------

test('trip balances: cash and online move independently; transfers and adjustments are not spending', () => {
  const t = trip({ startDate: '2026-12-15', endDate: '2026-12-18', initialCash: 5000, initialOnline: 10000, finalCashActual: 2900, finalOnlineActual: 7350 });
  const txs = [
    tx({ id: 'e1', tripId: 'trip-1', amount: 1200, paymentMethod: 'Cash', category: 'Food', date: '2026-12-15' }),
    tx({ id: 'e2', tripId: 'trip-1', amount: 2500.5, paymentMethod: 'UPI', category: 'Transportation', date: '2026-12-16' }),
    tx({ id: 'e3', tripId: 'trip-1', amount: 300, category: 'Snacks', date: '2026-12-16' }),
    tx({ id: 'i1', tripId: 'trip-1', type: 'income', category: 'Refund', amount: 150.5, paymentMethod: 'UPI', date: '2026-12-17' }),
    tx({ id: 'other', tripId: 'trip-2', amount: 9999, paymentMethod: 'Cash' }),
    tx({ id: 'none', amount: 777, paymentMethod: 'Cash' }),
  ];
  const ledger: TripBalanceEntry[] = [
    { id: 'l1', tripId: 'trip-1', kind: 'transfer', amount: 1000, from: 'online', to: 'cash', date: '2026-12-16', createdAt: '' },
    { id: 'l2', tripId: 'trip-1', kind: 'adjustment', amount: 200, account: 'cash', direction: 'remove', date: '2026-12-17', createdAt: '' },
    { id: 'l3', tripId: 'trip-2', kind: 'transfer', amount: 5000, from: 'cash', to: 'online', date: '2026-12-16', createdAt: '' },
  ];

  const f = computeTripFinancials(t, txs, ledger, '2026-12-21');

  assert.equal(f.totalExpenses, 4000.5, 'only this trip’s expenses; transfers/adjustments excluded');
  assert.equal(f.cashSpending, 1200);
  assert.equal(f.onlineSpending, 2500.5);
  assert.equal(f.unspecifiedSpending, 300);
  assert.equal(f.totalIncome, 150.5);
  assert.equal(f.expectedCash, 5000 - 1200 + 1000 - 200);
  assert.equal(f.expectedOnline, 10000 - 2500.5 + 150.5 - 1000);
  assert.deepEqual(f.reconciliation, { cash: 2900 - 4600, online: 7350 - 6650 });
  assert.equal(f.transactionCount, 4);
  assert.equal(f.days, 4);
  assert.equal(f.averageDaily, 1000.13);
  assert.deepEqual(f.daily.map((d) => [d.date, d.amount]), [
    ['2026-12-15', 1200], ['2026-12-16', 2800.5], ['2026-12-17', 0], ['2026-12-18', 0],
  ]);
  assert.equal(f.categories[0].category, 'Transportation');
  assert.equal(sumMoney(f.categories.map((c) => c.amount)), f.totalExpenses);
  assert.equal(f.highestDay?.date, '2026-12-16');
});

test('each transaction is counted once even if passed twice; retagging moves it between trips', () => {
  const t1 = trip({ id: 'trip-1' });
  const t2 = trip({ id: 'trip-2' });
  const e = tx({ id: 'same', tripId: 'trip-1', amount: 500, paymentMethod: 'Cash' });
  assert.equal(computeTripFinancials(t1, [e, e], [], '2026-12-21').totalExpenses, 500);

  const moved = { ...e, tripId: 'trip-2' };
  assert.equal(computeTripFinancials(t1, [moved], [], '2026-12-21').totalExpenses, 0);
  assert.equal(computeTripFinancials(t2, [moved], [], '2026-12-21').totalExpenses, 500);
});

test('transfers cannot move more than the source balance holds', () => {
  const f = computeTripFinancials(trip({ initialCash: 1000, initialOnline: 0 }), [], [], '2026-12-21');
  assert.equal(validateTransfer(f, 'cash', 1000), null);
  assert.match(validateTransfer(f, 'cash', 1000.01) ?? '', /Only/);
  assert.match(validateTransfer(f, 'online', 1) ?? '', /Only/);
  assert.match(validateTransfer(f, 'cash', 0) ?? '', /greater than 0/);
});

test('cash denominations are optional, and must add up to the amount when given', () => {
  assert.equal(denominationTotal([{ value: 500, count: 3 }, { value: 100, count: 2 }, { value: 10, count: 0 }]), 1700);
  assert.equal(denominationMismatch([], 1234), null, 'no breakdown is fine');
  assert.equal(denominationMismatch(undefined, 1234), null);
  assert.equal(denominationMismatch([{ value: 500, count: 2 }], 1000), null);
  assert.match(denominationMismatch([{ value: 500, count: 2 }], 1200) ?? '', /add up to/);
});

test('trip data fingerprint changes when trip transactions change (summary becomes stale)', () => {
  const t = trip({});
  const a = tx({ id: 'f1', tripId: 'trip-1', amount: 100 });
  const base = tripDataFingerprint(t, [a], []);
  assert.equal(tripDataFingerprint(t, [a, tx({ id: 'unrelated' })], []), base, 'other trips’ data is irrelevant');
  assert.notEqual(tripDataFingerprint(t, [{ ...a, amount: 101 }], []), base);
  assert.notEqual(tripDataFingerprint({ ...t, memories: [{ id: 'm', text: 'Sunset', createdAt: '' }] }, [a], []), base);
});

test('money helpers keep two-decimal precision', () => {
  assert.equal(sumMoney([0.1, 0.2]), 0.3);
  assert.equal(roundMoney(1.005 * 1000) / 1000, 1.005);
  assert.equal(sumMoney([1999.99, 0.01]), 2000);
});
