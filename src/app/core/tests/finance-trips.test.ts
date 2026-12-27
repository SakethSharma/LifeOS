/**
 * Credit card management and accounting (ordinary finance vs credit card
 * finance), and the date-based trip lifecycle (upcoming / active / completed).
 * Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Transaction } from '../models/transaction.model';
import type { CreditCard } from '../models/credit-card.model';
import type { Trip } from '../models/trip.model';
import {
  aggregateMonthly,
  buildCategoryBreakdown,
  buildSpendingInsight,
  calculateSummary,
  cumulativeMonthSpend,
} from '../utilities/analytics.util';
import {
  cardMonthly,
  cardPaymentHistory,
  cardPeriodTotals,
  cardRemovalPlan,
  creditCardAccounts,
  creditTotals,
  isCardPurchase,
  isOrdinaryExpense,
  outstandingBefore,
  totalOutstanding,
  validateCardInput,
} from '../utilities/credit-card.util';
import { buildMonthlyFacts, monthlyFactsFingerprint } from '../ai/insight-payloads';
import { buildFinancialContext } from '../ai/financial-context.builder';
import { buildBackup, parseBackup, transactionsCsv } from '../utilities/backup.util';
import { buildReceiptModel } from '../utilities/receipt.util';
import { computeTripFinancials, sortTripsForDisplay, tripLifecycle } from '../utilities/trip.util';
import { toDateString } from '../utilities/format.util';

let seq = 0;
function tx(partial: Partial<Transaction> & Pick<Transaction, 'amount'>): Transaction {
  seq += 1;
  return {
    id: `t${seq}`,
    type: 'expense',
    category: 'Food',
    date: '2026-12-10',
    description: 'item',
    createdAt: `2026-12-10T00:00:${String(seq).padStart(2, '0')}.000Z`,
    updatedAt: '',
    ...partial,
  } as Transaction;
}

function card(id: string, name: string, creditLimit: number, extra: Partial<CreditCard> = {}): CreditCard {
  return { id, name, creditLimit, createdAt: `2026-12-0${(seq % 9) + 1}T00:00:00.000Z`, updatedAt: '', ...extra };
}

const HDFC = card('hdfc', 'HDFC Millennia', 100_000);
const ICICI = card('icici', 'ICICI Amazon Pay', 50_000);

const salary = () => tx({ type: 'income', category: 'Salary', amount: 50_000, date: '2026-12-01', paymentMethod: 'Bank Transfer' });
const buy = (amount: number, c: CreditCard = HDFC, extra: Partial<Transaction> = {}) =>
  tx({ amount, paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: c.id, cardName: c.name, category: 'Shopping (Others)', ...extra });
const repay = (amount: number, c: CreditCard = HDFC, extra: Partial<Transaction> = {}) =>
  tx({ amount, paymentMethod: 'UPI', category: 'Credit Card Bills', cardEntry: 'bill_payment', cardId: c.id, cardName: c.name, ...extra });
const refund = (amount: number, c: CreditCard = HDFC, extra: Partial<Transaction> = {}) =>
  tx({ type: 'income', amount, paymentMethod: 'Credit Card', category: 'Refund', cardEntry: 'refund', cardId: c.id, cardName: c.name, ...extra });

function acct(cards: CreditCard[], list: Transaction[], id: string) {
  const a = creditCardAccounts(cards, list).cards.find((c) => c.key === id);
  assert.ok(a, `account ${id}`);
  return a;
}

// ---- Card management -----------------------------------------------------------------------

test('cards: adding needs a name and a limit above 0; outstanding is never asked for', () => {
  assert.deepEqual(validateCardInput({ name: 'HDFC Millennia', creditLimit: 100_000 }, []), {});
  assert.ok(validateCardInput({ name: '  ', creditLimit: 100_000 }, []).name);
  assert.ok(validateCardInput({ name: 'X', creditLimit: 0 }, []).creditLimit);
  assert.ok(validateCardInput({ name: 'X', creditLimit: null }, []).creditLimit);
  assert.ok(validateCardInput({ name: 'X', creditLimit: -5 }, []).creditLimit);
  assert.ok(validateCardInput({ name: 'X', creditLimit: Number.NaN }, []).creditLimit);
  // A new card has no figures until transactions are recorded: nothing owed is invented.
  const a = acct([HDFC], [], 'hdfc');
  assert.equal(a.outstanding, 0);
  assert.equal(a.availableCredit, 100_000);
  assert.equal(a.utilizationPct, 0);
});

test('cards: names are unique ignoring case and spacing; editing a card may keep its own name', () => {
  assert.match(validateCardInput({ name: 'hdfc   millennia', creditLimit: 1 }, [HDFC]).name ?? '', /already have a card/);
  assert.deepEqual(validateCardInput({ name: 'HDFC Millennia', creditLimit: 150_000 }, [HDFC, ICICI], 'hdfc'), {});
  assert.ok(validateCardInput({ name: 'ICICI Amazon Pay', creditLimit: 1 }, [HDFC, ICICI], 'hdfc').name, 'renaming onto another card');
  const archived = card('old', 'SBI SimplyClick', 10_000, { archived: true });
  assert.match(validateCardInput({ name: 'SBI SimplyClick', creditLimit: 1 }, [archived]).name ?? '', /archived card/);
});

test('cards: delete without history; with history the card is archived, never orphaning transactions', () => {
  assert.deepEqual(cardRemovalPlan('icici', [buy(500, HDFC)]), { action: 'delete' });
  assert.deepEqual(cardRemovalPlan('hdfc', [buy(500, HDFC), repay(200, HDFC), salary()]), { action: 'archive', transactionCount: 2 });
  // An archived card keeps its history and figures.
  const archived = { ...HDFC, archived: true };
  const a = acct([archived], [buy(500, archived)], 'hdfc');
  assert.equal(a.archived, true);
  assert.equal(a.outstanding, 500);
  assert.equal(creditCardAccounts([archived], [buy(500, archived)]).unassigned.length, 0);
});

test('cards: available credit and utilization; changing the limit updates both at once', () => {
  const list = [buy(10_000), buy(5_000)];
  let a = acct([HDFC], list, 'hdfc');
  assert.equal(a.outstanding, 15_000);
  assert.equal(a.availableCredit, 85_000);
  assert.equal(a.utilizationPct, 15);
  a = acct([{ ...HDFC, creditLimit: 60_000 }], list, 'hdfc');
  assert.equal(a.availableCredit, 45_000);
  assert.equal(a.utilizationPct, 25);
});

test('cards: multiple cards are kept separate, with totals over active cards', () => {
  const list = [buy(3_000, HDFC), buy(2_000, ICICI), buy(1_000, HDFC), repay(2_500, HDFC)];
  const accounts = creditCardAccounts([HDFC, ICICI], list);
  assert.equal(acct([HDFC, ICICI], list, 'hdfc').outstanding, 1_500);
  assert.equal(acct([HDFC, ICICI], list, 'icici').outstanding, 2_000, 'paying one card does not touch another');
  assert.equal(totalOutstanding(accounts), 3_500);
  assert.deepEqual(creditTotals(accounts), { limit: 150_000, outstanding: 3_500, available: 146_500, utilizationPct: 2.3 });
});

test('cards: entries are attributed by card id, not by the name saved with them', () => {
  // Saved when the card had another name: still the same card.
  const list = [buy(700, HDFC, { cardName: 'HDFC Old Name' }), buy(300, ICICI)];
  assert.equal(acct([HDFC, ICICI], list, 'hdfc').purchases, 700);
  assert.equal(acct([HDFC, ICICI], list, 'icici').purchases, 300);
});

// ---- Purchases, repayments, refunds ----------------------------------------------------------

test('purchase (spec example): bank stays 50,000, outstanding 10,000 → 15,000, available 85,000', () => {
  const list = [salary(), buy(10_000), buy(5_000)];
  const s = calculateSummary(list);
  assert.equal(s.netBalance, 50_000, 'bank/cash balance unchanged');
  assert.equal(s.totalExpenses, 0, 'not an ordinary expense');
  assert.equal(s.cardSpending, 15_000, 'recorded as credit card spending');
  const a = acct([HDFC], list, 'hdfc');
  assert.equal(a.outstanding, 15_000);
  assert.equal(a.availableCredit, 85_000);
});

test('partial repayment (spec example): outstanding 15,000 → 9,000, available +6,000, bank −6,000, spending unchanged', () => {
  const before = [salary(), buy(10_000), buy(5_000)];
  const after = [...before, repay(6_000)];
  assert.equal(acct([HDFC], after, 'hdfc').outstanding, 9_000);
  assert.equal((acct([HDFC], after, 'hdfc').availableCredit ?? 0) - (acct([HDFC], before, 'hdfc').availableCredit ?? 0), 6_000);
  assert.equal(calculateSummary(after).netBalance, 44_000);
  assert.equal(calculateSummary(after).totalExpenses, calculateSummary(before).totalExpenses, 'ordinary expenses');
  assert.equal(calculateSummary(after).cardSpending, calculateSummary(before).cardSpending, 'card spending');
  assert.equal(calculateSummary(after).cardBillPayments, 6_000);
});

test('full repayment and several repayments: outstanding reaches 0; each leaves the bank once', () => {
  const full = [salary(), buy(15_000), repay(15_000)];
  assert.equal(acct([HDFC], full, 'hdfc').outstanding, 0);
  assert.equal(acct([HDFC], full, 'hdfc').availableCredit, 100_000);
  assert.equal(calculateSummary(full).netBalance, 35_000);
  const several = [salary(), buy(15_000), repay(5_000), repay(4_000), repay(6_000)];
  const a = acct([HDFC], several, 'hdfc');
  assert.equal(a.repayments, 15_000);
  assert.equal(a.repaymentCount, 3);
  assert.equal(a.outstanding, 0);
  assert.equal(calculateSummary(several).netBalance, 35_000);
  assert.equal(calculateSummary(several).totalExpenses, 0, 'never a second expense');
});

test('refund credited to a card: lowers the outstanding, raises available credit, not bank/cash income', () => {
  const list = [salary(), buy(8_000), refund(3_000)];
  const a = acct([HDFC], list, 'hdfc');
  assert.equal(a.refunds, 3_000);
  assert.equal(a.outstanding, 5_000);
  assert.equal(a.availableCredit, 95_000);
  const s = calculateSummary(list);
  assert.equal(s.netBalance, 50_000, 'bank/cash balance unchanged');
  assert.equal(s.totalIncome, 50_000, 'not ordinary income');
  assert.equal(s.cardRefunds, 3_000);
});

test('excess repayment: caught before saving; if saved, shown as a credit balance, never negative or above the limit', () => {
  const list = [salary(), buy(1_000)];
  assert.equal(outstandingBefore({ cardId: 'hdfc' }, [HDFC], list), 1_000, 'the form compares the payment with this');
  const paid = [...list, repay(4_000)];
  // Editing the payment itself leaves it out of the comparison.
  assert.equal(outstandingBefore({ cardId: 'hdfc' }, [HDFC], paid, paid[2].id), 1_000);
  assert.equal(outstandingBefore({ cardId: 'hdfc' }, [HDFC], paid), 0);
  const a = acct([HDFC], paid, 'hdfc');
  assert.equal(a.outstanding, 0);
  assert.equal(a.creditBalance, 3_000);
  assert.equal(a.availableCredit, 100_000, 'never more than the limit');
  assert.equal(a.utilizationPct, 0);
  assert.equal(calculateSummary(paid).netBalance, 46_000, 'the whole payment left the bank');
});

test('over the limit: available credit is 0, the excess is reported, utilization above 100%', () => {
  const small = card('axis', 'Axis Neo', 10_000);
  const a = acct([small], [buy(12_500, small)], 'axis');
  assert.equal(a.availableCredit, 0);
  assert.equal(a.overLimit, 2_500);
  assert.equal(a.utilizationPct, 125);
});

// ---- Ordinary behaviour and older records --------------------------------------------------------

test('ordinary transactions keep their behaviour exactly (income − expenses)', () => {
  const list = [salary(), tx({ amount: 1_200.5, paymentMethod: 'UPI' }), tx({ amount: 300.25, paymentMethod: 'Cash', category: 'Snacks' }), tx({ amount: 99.99 })];
  const s = calculateSummary(list);
  const expenses = 1_200.5 + 300.25 + 99.99;
  assert.equal(s.totalIncome, 50_000);
  assert.equal(s.totalExpenses, Math.round(expenses * 100) / 100);
  assert.equal(s.netBalance, Math.round((50_000 - expenses) * 100) / 100);
  assert.equal(s.savingsRate, ((50_000 - expenses) / 50_000) * 100);
  assert.equal(s.cardSpending + s.cardBillPayments + s.cardRefunds, 0);
});

test('older records are never reinterpreted: Credit Card expenses and card bills without card details stay ordinary', () => {
  const legacyCard = tx({ amount: 5_000, paymentMethod: 'Credit Card' });
  const legacyBill = tx({ amount: 15_000, category: 'Credit Card Bills', paymentMethod: 'UPI' });
  const s = calculateSummary([salary(), legacyCard, legacyBill]);
  assert.equal(s.totalExpenses, 20_000);
  assert.equal(s.netBalance, 30_000);
  assert.ok(isOrdinaryExpense(legacyCard) && isOrdinaryExpense(legacyBill));
  assert.deepEqual(creditCardAccounts([HDFC], [legacyCard, legacyBill]).unassigned, []);
  // Incomplete or mismatched markers are not card entries either.
  assert.equal(calculateSummary([tx({ amount: 10, cardEntry: 'purchase' })]).netBalance, -10);
  assert.equal(calculateSummary([tx({ amount: 10, cardEntry: 'refund', cardId: 'hdfc' })]).totalExpenses, 10, 'a refund must be income');
});

test('card entries saved before cards were registered stay unassigned, even when a card has the same name', () => {
  // The previous version stored the card name only.
  const oldBuy = tx({ amount: 4_000, paymentMethod: 'Credit Card', cardEntry: 'purchase', cardName: 'HDFC Millennia' });
  const oldBill = tx({ amount: 1_000, paymentMethod: 'UPI', category: 'Credit Card Bills', cardEntry: 'bill_payment', cardName: 'hdfc millennia' });
  const accounts = creditCardAccounts([HDFC], [salary(), oldBuy, oldBill, buy(500)]);
  assert.equal(accounts.cards[0].outstanding, 500, 'not attached to the registered card automatically');
  assert.equal(accounts.unassigned.length, 1);
  assert.equal(accounts.unassigned[0].outstanding, 3_000);
  assert.equal(accounts.unassigned[0].creditLimit, null);
  assert.equal(totalOutstanding(accounts), 3_500);
  // Their accounting meaning is kept: the purchase is not taken from the bank, the bill is.
  assert.equal(calculateSummary([salary(), oldBuy, oldBill]).netBalance, 49_000);
});

// ---- Analytics: two separate sets of books --------------------------------------------------------

test('analytics: ordinary categories exclude card activity; card categories are purchases only', () => {
  const list = [
    salary(),
    tx({ amount: 2_000, paymentMethod: 'UPI', category: 'Food' }),
    buy(6_000, HDFC, { category: 'Shopping (Electronics)' }),
    repay(6_000, HDFC, { date: '2026-12-20' }),
  ];
  const ordinary = buildCategoryBreakdown(list, ['Food', 'Shopping (Electronics)', 'Credit Card Bills']);
  assert.equal(ordinary.find((r) => r.category === 'Food')?.percentage, 100);
  assert.equal(ordinary.find((r) => r.category === 'Shopping (Electronics)')?.amount, 0);
  assert.equal(ordinary.find((r) => r.category === 'Credit Card Bills')?.amount, 0, 'a repayment is never spending');
  const cards = buildCategoryBreakdown(list, ['Food', 'Shopping (Electronics)', 'Credit Card Bills'], isCardPurchase);
  assert.equal(cards.find((r) => r.category === 'Shopping (Electronics)')?.percentage, 100);
  assert.equal(cards.find((r) => r.category === 'Credit Card Bills')?.amount, 0);
  assert.equal(cumulativeMonthSpend(list, '2026-12', new Date(2026, 11, 31)).current.at(-1), 2_000);
  assert.deepEqual(cardPeriodTotals(list), { purchases: 6_000, repayments: 6_000, refunds: 0, purchaseCount: 1 });
  assert.match(buildSpendingInsight(list, '₹') ?? '', /You saved 84% of your income/, '50,000 − 2,000 − 6,000 bill');
});

test('analytics: monthly cash flow vs monthly card spending', () => {
  const now = new Date();
  const thisMonth = toDateString(new Date(now.getFullYear(), now.getMonth(), 5));
  const lastMonth = toDateString(new Date(now.getFullYear(), now.getMonth() - 1, 5));
  const list = [
    tx({ type: 'income', amount: 10_000, category: 'Salary', date: lastMonth }),
    tx({ amount: 1_000, paymentMethod: 'Cash', date: lastMonth }),
    buy(4_000, HDFC, { date: lastMonth }),
    repay(4_000, HDFC, { date: thisMonth }),
  ];
  const months = aggregateMonthly(list, 2);
  assert.deepEqual(months.map((m) => m.expenses), [1_000, 0], 'ordinary expenses only');
  assert.deepEqual(months.map((m) => m.cardBillPayments), [0, 4_000]);
  assert.deepEqual(months.map((m) => m.net), [9_000, -4_000], 'cash flow: the bill leaves the bank when paid');
  const keys = months.map((m) => m.month);
  assert.deepEqual(cardMonthly(list, keys).map((m) => m.purchases), [4_000, 0], 'card spending in the purchase month');
  assert.deepEqual(cardMonthly(list, keys).map((m) => m.repayments), [0, 4_000]);
});

test('analytics: payment history lists repayments and refunds, newest first', () => {
  const list = [buy(900), repay(100, HDFC, { date: '2026-12-11' }), refund(50, HDFC, { date: '2026-12-15' }), repay(70, ICICI, { date: '2026-12-02' })];
  assert.deepEqual(cardPaymentHistory(list).map((t) => [t.cardEntry, t.amount]), [['refund', 50], ['bill_payment', 100], ['bill_payment', 70]]);
});

test('AI facts: monthly expenses are ordinary; card activity reported separately; unchanged without cards', () => {
  const list = [salary(), tx({ amount: 2_000, paymentMethod: 'UPI' }), buy(15_000), repay(15_000, HDFC, { date: '2026-12-20' })];
  const facts = buildMonthlyFacts(list, '2026-12', { code: 'INR', symbol: '₹' }, new Date(2026, 11, 31));
  assert.equal(facts.totals.expenses, 2_000);
  assert.equal(facts.totals.expenseCount, 1);
  assert.equal(facts.totals.net, 33_000, '50,000 − 2,000 − 15,000 bill paid');
  assert.deepEqual(facts.creditCard, { purchases: 15_000, billPayments: 15_000, refunds: 0 });
  assert.ok(!facts.categories.some((c) => c.category === 'Credit Card Bills' || c.category === 'Shopping (Others)'));

  const plain = [salary(), tx({ amount: 2_000, paymentMethod: 'UPI' })];
  const plainFacts = buildMonthlyFacts(plain, '2026-12', { code: 'INR', symbol: '₹' }, new Date(2026, 11, 31));
  assert.equal('creditCard' in plainFacts, false, 'no card key, so saved analyses stay valid');
  assert.equal(monthlyFactsFingerprint(plainFacts), monthlyFactsFingerprint(buildMonthlyFacts(plain, '2026-12', { code: 'INR', symbol: '₹' }, new Date(2026, 11, 31))));
});

test('AI context: ordinary and card finance separate; cards numbered, never named', () => {
  const list = [salary(), tx({ amount: 2_000, paymentMethod: 'UPI' }), buy(15_000), repay(6_000)];
  const ctx = buildFinancialContext({ transactions: list, currencyCode: 'INR', currencySymbol: '₹', now: new Date(2026, 11, 26), creditCards: [HDFC] });
  const month = ctx['currentMonth'] as Record<string, unknown>;
  assert.equal(month['expenses'], 2_000);
  assert.equal(month['savings'], 42_000);
  assert.deepEqual((month['creditCard'] as Record<string, unknown>)['purchases'], 15_000);
  const cards = ctx['creditCards'] as { cards: Record<string, unknown>[]; totalOutstanding: number };
  assert.equal(cards.totalOutstanding, 9_000);
  assert.equal(cards.cards[0]['card'], 'Card 1');
  assert.equal(cards.cards[0]['availableCredit'], 91_000);
  assert.ok(!JSON.stringify(ctx).includes('HDFC'), 'card names never leave the device');
});

// ---- Backup, CSV, receipt ------------------------------------------------------------------------

test('backup: cards and card links survive a restore; invalid card details fall back to ordinary records', () => {
  const good = buy(500, ICICI);
  const back = refund(40, ICICI);
  const legacy = tx({ amount: 60, paymentMethod: 'Credit Card', cardEntry: 'purchase', cardName: 'Axis' });
  const noCard = tx({ amount: 10, cardEntry: 'purchase', cardName: '  ' });
  const badKind = tx({ amount: 20, cardEntry: 'loan' as never, cardId: 'icici' });
  const refundOnExpense = tx({ amount: 30, cardEntry: 'refund', cardId: 'icici' });
  const old = tx({ amount: 40, paymentMethod: 'Credit Card', notes: 'kept', tripId: 'goa' });
  const archived = card('sbi', 'SBI', 20_000, { archived: true });

  const file = buildBackup([good, back, legacy, noCard, badKind, refundOnExpense, old], [], [], null, new Date(), [ICICI, archived]);
  assert.equal(file.version, '3.0.0');
  const parsed = parseBackup(JSON.stringify(file));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.data.creditCards.map((c) => [c.id, c.name, c.creditLimit, !!c.archived]), [['icici', 'ICICI Amazon Pay', 50_000, false], ['sbi', 'SBI', 20_000, true]]);
  const byId = new Map(parsed.data.transactions.map((t) => [t.id, t]));
  assert.deepEqual([byId.get(good.id)?.cardEntry, byId.get(good.id)?.cardId], ['purchase', 'icici']);
  assert.deepEqual([byId.get(back.id)?.cardEntry, byId.get(back.id)?.type], ['refund', 'income']);
  assert.deepEqual([byId.get(legacy.id)?.cardEntry, byId.get(legacy.id)?.cardName, byId.get(legacy.id)?.cardId], ['purchase', 'Axis', undefined]);
  for (const t of [noCard, badKind, refundOnExpense]) {
    assert.equal(byId.get(t.id)?.cardEntry, undefined, t.id);
    assert.equal(byId.get(t.id)?.cardId, undefined, t.id);
  }
  assert.deepEqual([byId.get(old.id)?.notes, byId.get(old.id)?.tripId], ['kept', 'goa']);

  // Older files: v1 (no cards, no trips) and v2 (card name only) still load.
  const v1 = parseBackup(JSON.stringify({ version: '1.0.0', transactions: [old], settings: null }));
  assert.ok(v1.ok && v1.data.creditCards.length === 0 && v1.data.transactions[0].paymentMethod === 'Credit Card');
  const v2 = parseBackup(JSON.stringify({ version: '2.0.0', transactions: [legacy], trips: [], tripLedger: [], settings: null }));
  assert.ok(v2.ok && v2.data.transactions[0].cardName === 'Axis');
  // A card without a valid limit makes the file invalid (nothing is written).
  const bad = parseBackup(JSON.stringify({ ...file, creditCards: [{ id: 'x', name: 'X', creditLimit: 0 }] }));
  assert.ok(!bad.ok);
});

test('CSV: card name (current) and entry kind at the end; earlier columns keep their positions', () => {
  const renamed = { ...ICICI, name: 'ICICI Amazon' };
  const [header, a, b, c] = transactionsCsv([repay(900, ICICI), refund(50, ICICI), tx({ amount: 5 })], new Map(), new Map([['icici', renamed]])).split('\r\n');
  assert.deepEqual(header.split(',').slice(-3), ['Created At', 'Credit Card', 'Card Entry']);
  assert.deepEqual(a.split(',').slice(-2), ['ICICI Amazon', 'Card bill payment']);
  assert.deepEqual(b.split(',').slice(-2), ['ICICI Amazon', 'Card refund']);
  assert.deepEqual(c.split(',').slice(-2), ['', '']);
});

test('receipt: names the card and what each card entry means', () => {
  assert.match(buildReceiptModel(buy(500), null, '₹').rows.find((r) => r.label === 'Credit card')?.value ?? '', /^HDFC Millennia/);
  const pay = buildReceiptModel(repay(500), null, '₹');
  assert.equal(pay.rows.find((r) => r.label === 'Type')?.value, 'Credit card bill payment');
  const back = buildReceiptModel(refund(500), null, '₹', 'HDFC Renamed');
  assert.equal(back.rows.find((r) => r.label === 'Type')?.value, 'Credit card refund');
  assert.match(back.rows.find((r) => r.label === 'Card credited')?.value ?? '', /^HDFC Renamed/);
});

// ---- Trip analytics ------------------------------------------------------------------------------

function trip(partial: Partial<Trip> = {}): Trip {
  return {
    id: 'goa', title: 'Goa', startDate: '2026-12-20', endDate: '2026-12-24', status: 'active', initialCash: 5_000, initialOnline: 20_000,
    members: [], roadmap: [], memories: [], links: [], createdAt: '', updatedAt: '', ...partial,
  };
}

test('trip analytics: card purchases are trip spending but leave cash and online balances alone', () => {
  const list = [
    tx({ amount: 1_000, paymentMethod: 'Cash', tripId: 'goa', date: '2026-12-21' }),
    tx({ amount: 2_000, paymentMethod: 'UPI', tripId: 'goa', date: '2026-12-21' }),
    buy(6_000, HDFC, { tripId: 'goa', date: '2026-12-22', category: 'Room Rent' }),
    repay(3_000, HDFC, { tripId: 'goa', date: '2026-12-23' }),
    refund(500, HDFC, { tripId: 'goa', date: '2026-12-23' }),
  ];
  const f = computeTripFinancials(trip(), list, [], '2026-12-26');
  assert.equal(f.totalExpenses, 9_000, 'cash + online + card; the bill payment is not spending');
  assert.equal(f.cardSpending, 6_000);
  assert.equal(f.cardBillPayments, 3_000);
  assert.equal(f.cardRefunds, 500);
  assert.equal(f.totalIncome, 0, 'a card refund is not trip income');
  assert.equal(f.expectedCash, 4_000);
  assert.equal(f.expectedOnline, 15_000, '20,000 − 2,000 UPI − 3,000 bill paid by UPI');
  assert.ok(!f.categories.some((c) => c.category === 'Credit Card Bills'));
});

test('trip analytics: older Credit Card records still count against the online balance', () => {
  const f = computeTripFinancials(trip(), [tx({ amount: 2_500, paymentMethod: 'Credit Card', tripId: 'goa', date: '2026-12-21' })], [], '2026-12-26');
  assert.equal(f.onlineSpending, 2_500);
  assert.equal(f.expectedOnline, 17_500);
  assert.equal(f.cardSpending, 0);
});

// ---- Trip lifecycle ------------------------------------------------------------------------------

test('lifecycle: no end date → active once started, upcoming before', () => {
  assert.equal(tripLifecycle(trip({ endDate: undefined, startDate: '2026-12-01' }), '2026-12-26'), 'active');
  assert.equal(tripLifecycle(trip({ endDate: undefined, startDate: '2027-01-05' }), '2026-12-26'), 'upcoming');
});

test('lifecycle: a future end date is not completed early', () => {
  assert.equal(tripLifecycle(trip({ startDate: '2026-12-20', endDate: '2027-01-02' }), '2026-12-26'), 'active');
  assert.equal(tripLifecycle(trip({ startDate: '2027-02-01', endDate: '2027-02-05' }), '2026-12-26'), 'upcoming');
});

test('lifecycle: a trip ending today stays active all day, whatever its end time', () => {
  assert.equal(tripLifecycle(trip({ endDate: '2026-12-26', endTime: '08:00' }), '2026-12-26'), 'active');
  assert.equal(tripLifecycle(trip({ endDate: '2026-12-26' }), '2026-12-27'), 'completed', 'completed the next day');
});

test('lifecycle: a past end date is completed without anyone changing the status', () => {
  const t = trip({ endDate: '2026-12-24', status: 'active' });
  assert.equal(tripLifecycle(t, '2026-12-25'), 'completed');
  assert.equal(t.status, 'active', 'nothing is written to the trip');
});

test('lifecycle: ending a trip by hand still completes it, even before its planned end date', () => {
  assert.equal(tripLifecycle(trip({ status: 'completed', endDate: '2027-01-10' }), '2026-12-26'), 'completed');
});

test('lifecycle: uses the local calendar day (no UTC day shift)', () => {
  const original = process.env.TZ;
  // 2026-12-24 20:00 UTC: already the 25th in Kolkata, still the 24th in Los Angeles.
  const instant = new Date(Date.UTC(2026, 11, 24, 20, 0));
  const t = trip({ endDate: '2026-12-24' });
  try {
    process.env.TZ = 'Asia/Kolkata';
    assert.equal(toDateString(instant), '2026-12-25');
    assert.equal(tripLifecycle(t, toDateString(instant)), 'completed');
    process.env.TZ = 'America/Los_Angeles';
    assert.equal(toDateString(instant), '2026-12-24');
    assert.equal(tripLifecycle(t, toDateString(instant)), 'active');
    process.env.TZ = 'Pacific/Kiritimati';
    assert.equal(tripLifecycle(trip({ startDate: '2026-12-25', endDate: undefined }), toDateString(instant)), 'active');
    process.env.TZ = 'UTC';
    assert.equal(tripLifecycle(trip({ startDate: '2026-12-25', endDate: undefined }), toDateString(instant)), 'upcoming');
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test('lifecycle: completed trips stay listed, sorted after active and upcoming, with full analytics', () => {
  const today = '2026-12-26';
  const trips = [
    trip({ id: 'past', endDate: '2026-11-05', startDate: '2026-11-01' }),
    trip({ id: 'soon', startDate: '2027-01-10', endDate: '2027-01-12' }),
    trip({ id: 'now', startDate: '2026-12-24', endDate: undefined }),
    trip({ id: 'later', startDate: '2027-03-01', endDate: undefined }),
    trip({ id: 'ended', status: 'completed', startDate: '2026-12-01', endDate: '2026-12-03' }),
  ];
  assert.deepEqual(sortTripsForDisplay(trips, today).map((t) => t.id), ['now', 'soon', 'later', 'ended', 'past']);
  const past = trips[0];
  const f = computeTripFinancials(past, [tx({ amount: 700, paymentMethod: 'Cash', tripId: 'past', date: '2026-11-02' })], [], today);
  assert.equal(f.totalExpenses, 700);
  assert.equal(f.expectedCash, 4_300);
});
