/**
 * Financial Reports: reporting periods, report figures (with the shared
 * credit card accounting), the transaction statement, and the generated PDF.
 * Run with: npm run test:app
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import type { Transaction } from '../models/transaction.model';
import type { CreditCard } from '../models/credit-card.model';
import type { Trip, TripBalanceEntry } from '../models/trip.model';
import { calculateSummary } from '../utilities/analytics.util';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { formatDateDisplay, toDateString } from '../utilities/format.util';
import {
  daysBetween,
  defaultReportSelection,
  inReportPeriod,
  monthsBetween,
  previousReportPeriod,
  reportYearOptions,
  resolveReportPeriod,
  type ReportPeriod,
  type ReportPeriodSelection,
} from '../utilities/report-period';
import { buildFinancialReport, compareChronological, ledgerKind, type FinancialReport } from '../utilities/financial-report';
import { COMPACT_CHART_WIDTH, LEDGER_ROW_CHARS, PDF_CHART_WIDTH, REPORT_TITLE, buildReportDocument, ledgerView, reportMoney, splitLongText, type ReportBlock, type ReportDocument } from '../utilities/report-document';
import { buildReportPdf, type PdfDocDefinition, type PdfNode } from '../utilities/report-pdf';
import { DONUT_SIDE_BY_SIDE_MIN, barList, chartTextColors, columnChart, compactMoney, donutChart, escapeXml, lineChart, niceTicks } from '../utilities/report-charts';
import { REPORT_PALETTES, backgroundTokens, contrastRatio, reportCssVars, textTokens, type ReportThemeMode } from '../utilities/report-theme';
import { pdfPageContents, pdfPageTexts } from './pdf-text';

// ---- Fixtures --------------------------------------------------------------------------

let seq = 0;
function tx(p: Partial<Transaction> & Pick<Transaction, 'amount' | 'date'>): Transaction {
  seq += 1;
  return {
    id: `t-${String(seq).padStart(5, '0')}`,
    type: 'expense',
    category: 'Food',
    description: `Item ${seq}`,
    createdAt: `2026-01-01T00:00:00.${String(seq % 1000).padStart(3, '0')}Z`,
    updatedAt: '2026-01-01T00:00:00Z',
    ...p,
  };
}

function sel(p: Partial<ReportPeriodSelection>): ReportPeriodSelection {
  return { kind: 'monthly', year: 2026, month: 1, quarter: 1, half: 1, customStart: '', customEnd: '', ...p };
}

function period(p: Partial<ReportPeriodSelection>): ReportPeriod {
  const r = resolveReportPeriod(sel(p));
  if (!r.ok) throw new Error(r.error);
  return r.period;
}

const fmt = { money: (n: number) => reportMoney(n, '₹'), date: (d: string) => formatDateDisplay(d, true) };
const NOW = new Date(2026, 11, 26, 13, 5);

const HDFC: CreditCard = { id: 'card-hdfc', name: 'HDFC Millennia', creditLimit: 100000, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' };
const ICICI: CreditCard = { id: 'card-icici', name: 'ICICI Amazon Pay', creditLimit: 50000, createdAt: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z' };

const GOA: Trip = {
  id: 'trip-goa', title: 'Goa with the team', location: 'Goa', startDate: '2026-11-20', endDate: '2026-11-24', status: 'completed',
  initialCash: 5000, initialOnline: 20000, members: [], roadmap: [], memories: [], links: [], createdAt: '', updatedAt: '',
};
const TRANSFER: TripBalanceEntry = { id: 'l-1', tripId: 'trip-goa', kind: 'transfer', amount: 2000, from: 'online', to: 'cash', date: '2026-11-21', note: 'ATM withdrawal', createdAt: '2026-11-21T10:00:00Z' };

/** November 2026 with every kind of record, plus October for comparisons and card history. */
function dataset(): Transaction[] {
  return [
    // October (previous period, card history).
    tx({ type: 'income', category: 'Salary', amount: 80000, date: '2026-10-01', paymentMethod: 'Bank Transfer' }),
    tx({ amount: 20000, category: 'Room Rent', date: '2026-10-03', paymentMethod: 'UPI' }),
    tx({ amount: 10000, category: 'Shopping (Electronics)', date: '2026-10-10', paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: HDFC.id, cardName: HDFC.name }),
    // November (the report period).
    tx({ type: 'income', category: 'Salary', amount: 85000, date: '2026-11-01', time: '09:00', paymentMethod: 'Bank Transfer', merchant: 'Acme Corp' }),
    tx({ type: 'income', category: 'Freelance', amount: 12000, date: '2026-11-15', paymentMethod: 'UPI' }),
    tx({ amount: 18000, category: 'Room Rent', date: '2026-11-03', time: '10:30', paymentMethod: 'UPI', merchant: 'Landlord' }),
    tx({ amount: 450.5, category: 'Food', date: '2026-11-05', time: '20:15', paymentMethod: 'UPI', merchant: 'Swiggy' }),
    tx({ amount: 300, category: 'Food', date: '2026-11-06', paymentMethod: 'Cash', merchant: 'swiggy ' }),
    // A legacy "Credit Card" expense with no card entry stays an ordinary expense.
    tx({ amount: 999, category: 'Others', date: '2026-11-07', paymentMethod: 'Credit Card', description: 'Old card record' }),
    tx({ amount: 5000, category: 'Shopping (Clothes)', date: '2026-11-12', time: '19:45', paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: HDFC.id, cardName: HDFC.name, merchant: 'Myntra' }),
    tx({ amount: 2200, category: 'Food', date: '2026-11-20', paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: ICICI.id, cardName: ICICI.name, merchant: 'Barbeque Nation' }),
    tx({ amount: 6000, category: 'Credit Card Bills', date: '2026-11-25', paymentMethod: 'UPI', cardEntry: 'bill_payment', cardId: HDFC.id, cardName: HDFC.name, description: 'HDFC Millennia bill payment' }),
    tx({ type: 'income', amount: 700, category: 'Refund', date: '2026-11-14', paymentMethod: 'Credit Card', cardEntry: 'refund', cardId: HDFC.id, cardName: HDFC.name }),
    // Trip spending: cash, and a card purchase (not taken from the trip's balances).
    tx({ amount: 1800, category: 'Food', date: '2026-11-21', paymentMethod: 'Cash', tripId: GOA.id, tripDescription: 'Beach shack', merchant: 'Curlies' }),
    tx({ amount: 6400, category: 'Transportation', date: '2026-11-20', paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: HDFC.id, cardName: HDFC.name, tripId: GOA.id, merchant: 'IndiGo' }),
    // Boundaries: last minute of the period is in, the next day is out.
    tx({ amount: 100, category: 'Snacks', date: '2026-11-30', time: '23:59', paymentMethod: 'UPI', description: '' }),
    tx({ amount: 77, category: 'Snacks', date: '2026-12-01', time: '00:00', paymentMethod: 'UPI' }),
  ];
}

function november(transactions = dataset()): FinancialReport {
  return buildFinancialReport(
    { period: period({ kind: 'monthly', month: 11 }), transactions, cards: [HDFC, ICICI], trips: [GOA], tripLedger: [TRANSFER], currencySymbol: '₹', generatedAt: NOW },
    fmt,
  );
}

function blocksOf(doc: ReportDocument, id: string): ReportBlock[] {
  return doc.sections.find((s) => s.id === id)!.blocks;
}

// ---- Periods ---------------------------------------------------------------------------

test('monthly periods are calendar months, including February in leap and common years', () => {
  const feb24 = period({ kind: 'monthly', year: 2024, month: 2 });
  assert.deepEqual([feb24.from, feb24.to, feb24.days, feb24.label], ['2024-02-01', '2024-02-29', 29, 'February 2024']);
  const feb26 = period({ kind: 'monthly', year: 2026, month: 2 });
  assert.deepEqual([feb26.to, feb26.days], ['2026-02-28', 28]);
  assert.equal(period({ kind: 'monthly', year: 2000, month: 2 }).to, '2000-02-29');
  assert.equal(period({ kind: 'monthly', year: 1900, month: 2 }).to, '1900-02-28');
  const dec = period({ kind: 'monthly', year: 2026, month: 12 });
  assert.deepEqual([dec.from, dec.to, dec.rangeLabel], ['2026-12-01', '2026-12-31', '01-Dec-2026 to 31-Dec-2026']);
});

test('quarters, halves and years follow the calendar', () => {
  const q = [1, 2, 3, 4].map((quarter) => period({ kind: 'quarterly', year: 2026, quarter }));
  assert.deepEqual(q.map((p) => [p.from, p.to]), [
    ['2026-01-01', '2026-03-31'], ['2026-04-01', '2026-06-30'], ['2026-07-01', '2026-09-30'], ['2026-10-01', '2026-12-31'],
  ]);
  assert.equal(q[3].label, 'Q4 2026 (Oct–Dec)');
  assert.equal(period({ kind: 'quarterly', year: 2024, quarter: 1 }).days, 91);
  assert.equal(q[0].days, 90);
  const h1 = period({ kind: 'semiannual', year: 2026, half: 1 });
  const h2 = period({ kind: 'semiannual', year: 2026, half: 2 });
  assert.deepEqual([h1.from, h1.to, h2.from, h2.to], ['2026-01-01', '2026-06-30', '2026-07-01', '2026-12-31']);
  assert.deepEqual(h1.months, ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
  assert.equal(period({ kind: 'annual', year: 2024 }).days, 366);
  assert.equal(period({ kind: 'annual', year: 2026 }).days, 365);
  assert.equal(period({ kind: 'annual', year: 2026 }).months.length, 12);
});

test('previous equivalent periods cross year boundaries correctly', () => {
  const prev = (p: Partial<ReportPeriodSelection>) => {
    const x = previousReportPeriod(period(p));
    return [x.from, x.to];
  };
  assert.deepEqual(prev({ kind: 'monthly', year: 2027, month: 1 }), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(prev({ kind: 'monthly', year: 2024, month: 3 }), ['2024-02-01', '2024-02-29']);
  assert.deepEqual(prev({ kind: 'quarterly', year: 2027, quarter: 1 }), ['2026-10-01', '2026-12-31']);
  assert.deepEqual(prev({ kind: 'quarterly', year: 2026, quarter: 3 }), ['2026-04-01', '2026-06-30']);
  assert.deepEqual(prev({ kind: 'semiannual', year: 2027, half: 1 }), ['2026-07-01', '2026-12-31']);
  assert.deepEqual(prev({ kind: 'semiannual', year: 2026, half: 2 }), ['2026-01-01', '2026-06-30']);
  assert.deepEqual(prev({ kind: 'annual', year: 2025 }), ['2024-01-01', '2024-12-31']);
  // Custom: the same number of days, ending the day before.
  assert.deepEqual(prev({ kind: 'custom', customStart: '2026-01-01', customEnd: '2026-01-10' }), ['2025-12-22', '2025-12-31']);
  assert.deepEqual(prev({ kind: 'custom', customStart: '2024-03-01', customEnd: '2024-03-01' }), ['2024-02-29', '2024-02-29']);
});

test('custom ranges are validated', () => {
  const r = (a: string, b: string) => resolveReportPeriod(sel({ kind: 'custom', customStart: a, customEnd: b }));
  const ok = r('2026-11-10', '2026-12-05');
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.period.days, 26);
    assert.deepEqual(ok.period.months, ['2026-11', '2026-12']);
    assert.equal(ok.period.label, '10-Nov-2026 to 05-Dec-2026');
  }
  assert.deepEqual(r('2026-12-05', '2026-11-10'), { ok: false, error: 'The start date must be on or before the end date.' });
  assert.equal(r('', '2026-11-10').ok, false);
  assert.equal(r('2026-02-30', '2026-03-01').ok, false, 'an impossible date is refused');
  assert.equal(r('2010-01-01', '2026-01-01').ok, false, 'more than 10 years is refused');
  assert.equal(r('2024-02-29', '2024-02-29').ok, true, 'a single leap day is a valid range');
  assert.equal(resolveReportPeriod(sel({ kind: 'monthly', month: 13 })).ok, false);
  assert.equal(resolveReportPeriod(sel({ kind: 'quarterly', quarter: 5 })).ok, false);
});

test('period dates do not shift with the device time zone (including daylight saving)', () => {
  // The zone in use before the test (restored explicitly: deleting TZ does not reset Node's zone).
  const original = process.env['TZ'] ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    const results: string[] = [];
    for (const tz of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      process.env['TZ'] = tz;
      const march = period({ kind: 'monthly', year: 2026, month: 3 });
      const custom = period({ kind: 'custom', customStart: '2026-03-07', customEnd: '2026-03-10' });
      const r = november();
      results.push(JSON.stringify([march.from, march.to, march.days, custom.days, previousReportPeriod(custom).from, r.transactionCount, r.ledger.rows.at(-1)?.date, defaultReportSelection(new Date(2026, 0, 1, 0, 30)).month]));
      assert.equal(daysBetween('2026-03-01', '2026-03-31'), 31, `${tz}: DST change inside March`);
      assert.equal(daysBetween('2026-10-25', '2026-11-02'), 9, `${tz}: DST change in autumn`);
    }
    assert.equal(new Set(results).size, 1, results.join('\n'));
  } finally {
    process.env['TZ'] = original;
  }
  assert.equal(toDateString(NOW), '2026-12-26', 'time zone restored');
});

test('period helpers: inclusive filtering, month lists and year options', () => {
  const p = period({ kind: 'monthly', year: 2026, month: 11 });
  assert.ok(inReportPeriod('2026-11-01', p));
  assert.ok(inReportPeriod('2026-11-30', p));
  assert.ok(!inReportPeriod('2026-10-31', p));
  assert.ok(!inReportPeriod('2026-12-01', p));
  assert.deepEqual(monthsBetween('2025-11-15', '2026-02-01'), ['2025-11', '2025-12', '2026-01', '2026-02']);
  const years = reportYearOptions('2015-06-01', NOW);
  assert.equal(years[0], 2027);
  assert.equal(years.at(-1), 2015);
  assert.equal(reportYearOptions(null, NOW).at(-1), 2021);
  const d = defaultReportSelection(NOW);
  assert.deepEqual([d.kind, d.year, d.month, d.quarter, d.half, d.customStart, d.customEnd], ['monthly', 2026, 12, 4, 2, '2026-12-01', '2026-12-26']);
});

// ---- Financial figures -----------------------------------------------------------------

test('income, ordinary expenses and cash flow use the shared accounting (bills and card purchases kept out)', () => {
  const r = november();
  const s = r.summary;
  assert.equal(s.totalIncome, 97000, 'salary + freelance; the card refund is not income');
  assert.equal(s.totalExpenses, 18000 + 450.5 + 300 + 999 + 1800 + 100, 'ordinary expenses only, legacy card record included');
  assert.equal(s.cardSpending, 5000 + 2200 + 6400);
  assert.equal(s.cardBillPayments, 6000);
  assert.equal(s.cardRefunds, 700);
  assert.equal(s.netBalance, 97000 - 21649.5 - 6000, 'net cash flow = income − expenses − card repayments');
  assert.equal(r.cashFlow.net, s.netBalance);
  assert.equal(r.cashFlow.savingsRate, Math.round(((97000 - 27649.5) / 97000) * 1000) / 10);
  // Same as the dashboard's calculation for the same records.
  const nov = dataset().filter((t) => t.date >= '2026-11-01' && t.date <= '2026-11-30');
  assert.deepEqual(s, calculateSummary(nov));
  // The bill payment never appears as a category expense.
  assert.equal(r.expenses.breakdown.find((c) => c.category === 'Credit Card Bills')?.amount, 0);
  assert.equal(r.expenses.breakdown.reduce((a, c) => a + c.amount, 0), s.totalExpenses);
  assert.equal(r.income.byCategory.map((c) => c.category).join(), 'Salary,Freelance');
  assert.equal(r.income.highest?.amount, 85000);
  assert.equal(r.expenses.highest?.amount, 18000);
  assert.equal(r.expenses.dailyAverage, Math.round((21649.5 / 30) * 100) / 100, 'a past month counts all 30 days');
  assert.equal(r.income.averagePerMonth, null, 'a single month has no monthly average');
});

test('comparisons with the previous period', () => {
  const r = november();
  assert.equal(r.previous.label, 'October 2026');
  assert.deepEqual(r.income.comparison, { current: 97000, previous: 80000, change: 17000, changePct: 21.3 });
  assert.equal(r.expenses.comparison.previous, 20000);
  assert.equal(r.cards.previousTotals.purchases, 10000);
  assert.equal(r.cards.purchasesComparison.change, 3600);
  const empty = buildFinancialReport({ period: period({ kind: 'monthly', year: 2026, month: 9 }), transactions: dataset(), cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(empty.transactionCount, 0);
  assert.equal(empty.income.comparison.changePct, null, 'no percentage against a zero previous value');
  assert.equal(empty.cashFlow.savingsRate, null, 'no savings rate without income');
});

test('credit card section: period activity, recorded position at period end, utilization change', () => {
  const r = november();
  const c = r.cards;
  assert.deepEqual(c.totals, { purchases: 13600, repayments: 6000, refunds: 700, purchaseCount: 3 });
  assert.equal(c.asOf, '2026-11-30');
  const hdfc = c.positions.find((p) => p.key === HDFC.id)!;
  // October purchase 10,000 + November purchases 11,400 − repayment 6,000 − refund 700.
  assert.equal(hdfc.outstanding, 14700);
  assert.equal(hdfc.availableCredit, 85300);
  assert.equal(hdfc.utilizationPct, 14.7);
  const icici = c.positions.find((p) => p.key === ICICI.id)!;
  assert.equal(icici.outstanding, 2200);
  assert.equal(c.totalOutstanding, 16900);
  assert.equal(c.utilizationPct, Math.round((16900 / 150000) * 1000) / 10);
  assert.equal(c.previousUtilizationPct, Math.round((10000 / 150000) * 1000) / 10);
  // Activity in the period is per card, and excludes October.
  assert.deepEqual(c.activity.map((a) => [a.name, a.purchases, a.repayments, a.refunds]), [
    ['HDFC Millennia', 11400, 6000, 700],
    ['ICICI Amazon Pay', 2200, 0, 0],
  ]);
  assert.deepEqual(c.history.map((h) => [h.kind, h.transaction.amount]), [['repayment', 6000], ['refund', 700]]);
  assert.deepEqual(c.categories.map((x) => x.category), ['Transportation', 'Shopping (Clothes)', 'Food']);
  // A report of a past period does not use later records for its position.
  const oct = buildFinancialReport({ period: period({ kind: 'monthly', month: 10 }), transactions: dataset(), cards: [HDFC, ICICI], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(oct.cards.totalOutstanding, 10000);
  // The current month: position as of today, not the end of the month.
  const dec = buildFinancialReport({ period: period({ kind: 'monthly', month: 12 }), transactions: dataset(), cards: [HDFC, ICICI], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(dec.cards.asOf, '2026-12-26');
});

test('no cards and no card records: the card section says so instead of showing figures', () => {
  const plain = dataset().filter((t) => !t.cardEntry);
  const r = buildFinancialReport({ period: period({ kind: 'monthly', month: 11 }), transactions: plain, cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(r.cards.hasCards, false);
  const blocks = blocksOf(buildReportDocument(r), 'cards');
  assert.ok(blocks.some((b) => b.type === 'note' && b.text.startsWith('No credit cards are registered')));
  assert.ok(!blocks.some((b) => b.type === 'kpis'));
});

test('merchants: only recorded merchants, grouped ignoring case and spacing; nothing invented', () => {
  const m = november().merchants;
  assert.equal(m.spendingCount, 9, 'six ordinary expenses and three card purchases; the bill payment is not spending');
  assert.equal(m.withMerchant, 7);
  assert.equal(m.withoutMerchant, 2);
  const swiggy = m.byAmount.find((x) => x.name.toLowerCase().trim() === 'swiggy')!;
  assert.equal(swiggy.count, 2);
  assert.equal(swiggy.total, 750.5);
  assert.equal(m.byAmount[0].name, 'Landlord');
  assert.equal(m.byFrequency[0].count, 2);
  assert.equal(m.byAmount.find((x) => x.name === 'IndiGo')?.onCard, 6400);
  assert.ok(!m.byAmount.some((x) => /bill/i.test(x.name)));
});

test('trips: overlap, payment split and transfers follow the trip accounting rules', () => {
  const t = november().trips;
  assert.equal(t.rows.length, 1);
  const goa = t.rows[0];
  assert.equal(goa.periodSpending, 8200, 'cash dinner + card flight');
  assert.equal(goa.periodCash, 1800);
  assert.equal(goa.periodCard, 6400, 'card purchases count as trip spending');
  assert.equal(goa.periodOnline, 0, 'the card purchase does not reduce the online balance');
  assert.equal(goa.days, 5);
  assert.equal(goa.lifecycle, 'completed');
  assert.equal(t.highest?.trip.id, GOA.id);
  // The ATM transfer is a balance movement, never spending.
  assert.equal(t.movements.length, 1);
  assert.equal(t.movements[0].description, 'Transfer from online to cash');
  // Trips outside the period are left out.
  const oct = buildFinancialReport({ period: period({ kind: 'monthly', month: 10 }), transactions: dataset(), cards: [], trips: [GOA], tripLedger: [TRANSFER], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(oct.trips.rows.length, 0);
  assert.equal(oct.trips.movements.length, 0);
});

test('habit insights are plain, factual sentences and explain missing data', () => {
  const r = november();
  const habit = (id: string) => r.insights.habits.find((o) => o.id === id)!;
  assert.equal(habit('average-daily').title, 'Your average daily spending was ₹721.65.');
  assert.match(habit('highest-day').title, /^You spent the most on 03-Nov-2026 \(Tue\): ₹18,000\.$/);
  assert.match(habit('frequent-spending-category').title, /^Food was where you spent most often: 3 times\.$/);
  assert.match(habit('income-days').title, /^You received income on 2 different days\.$/);
  assert.equal(habit('income-consistency').tone, 'unavailable', 'a single month cannot show how regularly money came in');
  assert.match(habit('income-consistency').detail, /at least three months/);
  assert.equal(habit('largest').title, 'Your largest single payment was ₹18,000.');
  assert.equal(habit('busiest-weekday').tone, 'neutral', 'November has every weekday at least four times');
  // The existing unusual-expense rule: at least 20 earlier expenses, 3× their average.
  assert.equal(habit('unusual').tone, 'unavailable');
  assert.match(habit('unusual').detail, /at least 20 earlier expenses to know what is usual for you; 1 is recorded before this period\./);
  const history = Array.from({ length: 30 }, (_, i) => tx({ amount: 500, date: `2026-09-${String((i % 28) + 1).padStart(2, '0')}`, paymentMethod: 'UPI' }));
  const big = buildFinancialReport({ period: period({ kind: 'monthly', month: 11 }), transactions: [...history, ...dataset()], cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  const unusual = big.insights.habits.find((o) => o.id === 'unusual')!;
  assert.equal(unusual.tone, 'attention');
  assert.match(unusual.title, /^One expense was much larger than your usual spending\.$/);
  assert.match(unusual.detail, /at least 3 times your earlier average/);
  // 19 earlier expenses are not enough.
  const short = buildFinancialReport({ period: period({ kind: 'monthly', month: 11 }), transactions: [...history.slice(0, 17), ...dataset()], cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(short.insights.habits.find((o) => o.id === 'unusual')!.tone, 'unavailable');
  // A short period cannot compare weekdays.
  const tenDays = buildFinancialReport({ period: period({ kind: 'custom', customStart: '2026-11-01', customEnd: '2026-11-10' }), transactions: dataset(), cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(tenDays.insights.habits.find((o) => o.id === 'busiest-weekday')!.tone, 'unavailable');
  // An empty period says so instead of inventing habits.
  const empty = buildFinancialReport({ period: period({ kind: 'monthly', month: 3 }), transactions: [], cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.deepEqual(empty.insights.habits.map((o) => o.id), ['no-transactions']);
  assert.deepEqual(empty.insights.changes.map((o) => o.id), ['no-previous']);
  assert.deepEqual(empty.insights.cards, [], 'no cards, no card insights');
});

test('change insights compare with the previous period, without misleading percentages', () => {
  const r = november();
  const change = (id: string) => r.insights.changes.find((o) => o.id === id)!;
  assert.equal(change('change-income').title, 'Your income increased by ₹17,000 (+21%).');
  assert.equal(change('change-income').tone, 'positive');
  assert.equal(change('change-expenses').title, 'You spent ₹1,649.50 more than in October 2026 (+8.2%).');
  assert.equal(change('change-expenses').direction, 'up');
  assert.match(change('change-net').title, /more money was left over than in October 2026/);
  assert.match(change('change-daily').title, /^Your average daily spending increased from ₹645\.16 to ₹721\.65\.$/);
  // Category movers: Room Rent fell 20,000 → 18,000 (−10%); Food rose from nothing.
  assert.equal(r.expenses.categoryChanges[0].category, 'Food');
  assert.equal(r.expenses.categoryChanges[0].changePct, null, 'no percentage when nothing was spent before');
  assert.ok(r.insights.changes.some((o) => o.title === 'You spent ₹2,550.50 on Food, which you did not spend on in October 2026.'));
  assert.ok(r.insights.changes.some((o) => o.title === 'Your Room Rent expenses decreased by 10%.'));
  // Custom periods name the previous period by its length.
  const custom = buildFinancialReport({ period: period({ kind: 'custom', customStart: '2026-11-01', customEnd: '2026-11-30' }), transactions: dataset(), cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(custom.insights.changes.find((o) => o.id === 'change-expenses')!.title, 'You spent ₹1,649.50 more than in the previous 30 days (+8.2%).');
  // A previous period without any records: nothing is compared.
  const tenDays = buildFinancialReport({ period: period({ kind: 'custom', customStart: '2026-11-01', customEnd: '2026-11-10' }), transactions: dataset(), cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.deepEqual(tenDays.insights.changes.map((o) => [o.id, o.title]), [['no-previous', 'Nothing to compare with in the previous 10 days.']]);
  // Previous period with income but zero in a measure: an amount, never a percentage.
  const noPrevIncome = buildFinancialReport({ period: period({ kind: 'monthly', month: 11 }), transactions: dataset().filter((t) => !(t.date < '2026-11-01' && t.type === 'income')), cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  const inc = noPrevIncome.insights.changes.find((o) => o.id === 'change-income')!;
  assert.equal(inc.title, 'Your income was ₹97,000.');
  assert.ok(!/%/.test(inc.title + inc.detail));
});

// ---- Statement -------------------------------------------------------------------------

test('statement: every transaction of the period, oldest first, classified with the shared rules', () => {
  const data = dataset();
  const r = november(data);
  const rows = r.ledger.rows;
  const expected = data.filter((t) => t.date >= '2026-11-01' && t.date <= '2026-11-30');
  assert.equal(rows.length, expected.length);
  assert.deepEqual(new Set(rows.map((x) => x.id)), new Set(expected.map((t) => t.id)));
  assert.ok(!rows.some((x) => x.date === '2026-12-01' || x.date < '2026-11-01'), 'nothing outside the period');
  assert.deepEqual(rows.map((x) => x.serial), rows.map((_, i) => i + 1));
  for (let i = 1; i < rows.length; i++) assert.ok(`${rows[i - 1].date}${rows[i - 1].time ?? ''}` <= `${rows[i].date}${rows[i].time ?? ''}`, 'chronological');
  const kinds = Object.fromEntries(rows.map((x) => [x.description, x.kind]));
  assert.equal(kinds['HDFC Millennia bill payment'], 'card_repayment');
  assert.equal(kinds['Old card record'], 'expense', 'a legacy card record is not reinterpreted');
  assert.equal(rows.find((x) => x.amount === 700)?.kind, 'card_refund');
  assert.equal(rows.find((x) => x.amount === 6400)?.cardName, 'HDFC Millennia');
  assert.equal(rows.find((x) => x.amount === 6400)?.tripTitle, 'Goa with the team');
  assert.equal(rows.find((x) => x.amount === 1800)?.tripDescription, 'Beach shack');
  // Missing description: a fallback, never invented text.
  const blank = rows.find((x) => x.amount === 100)!;
  assert.equal(blank.hasDescription, false);
  assert.equal(blank.description, 'No description recorded');
  assert.equal(blank.time, '23:59');
  assert.equal(rows.find((x) => x.amount === 12000)?.time, null);
});

test('statement totals reconcile with the report figures', () => {
  const r = november();
  const sub = Object.fromEntries(r.ledger.subtotals.map((s) => [s.kind, [s.count, s.amount]]));
  assert.deepEqual(sub, {
    income: [2, 97000],
    expense: [6, 21649.5],
    card_purchase: [3, 13600],
    card_repayment: [1, 6000],
    card_refund: [1, 700],
  });
  assert.ok(r.ledger.allMatch);
  assert.deepEqual(r.ledger.reconciliation.map((l) => [l.label, l.ledger, l.report, l.matches]), [
    ['Number of transactions', 13, 13, true],
    ['Income', 97000, 97000, true],
    ['Ordinary expenses', 21649.5, 21649.5, true],
    ['Credit card purchases', 13600, 13600, true],
    ['Card bill repayments', 6000, 6000, true],
    ['Refunds to cards', 700, 700, true],
    ['Money left over (income − expenses − card bills)', 69350.5, 69350.5, true],
  ]);
});

test('statement handles missing fields and very long descriptions and notes without losing text', () => {
  const longNote = Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
  const longDescription = 'D'.repeat(1500);
  const records = [
    tx({ amount: 10, date: '2026-11-02', description: longDescription, notes: longNote, specialNotes: 'Keep the bill', paymentMethod: undefined, category: '' }),
    tx({ amount: 20, date: '2026-11-02', notes: 'NOTES_NEEDED', importDetails: { reference: 'UTR998877', counterparty: 'RAJU STORES', counterpartyRole: 'recipient' }, paymentMethod: 'UPI' }),
    tx({ type: 'income', amount: 30, date: '2026-11-03', importDetails: { counterparty: 'Mom', counterpartyRole: 'sender' } }),
  ];
  const r = buildFinancialReport({ period: period({ kind: 'monthly', month: 11 }), transactions: records, cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  const [a, b, c] = r.ledger.rows;
  assert.equal(a.category, 'Uncategorised');
  assert.equal(a.paymentMethod, null);
  assert.equal(b.notesPending, true);
  assert.equal(b.notes, null);
  assert.equal(b.reference, 'UTR998877');
  assert.deepEqual([b.counterparty, b.counterpartyLabel], ['RAJU STORES', 'Paid to']);
  assert.deepEqual([c.counterparty, c.counterpartyLabel], ['Mom', 'From']);

  const view = ledgerView(r.ledger.rows, fmt.money);
  const rowsOfA = view.filter((v) => v.id === a.id);
  assert.ok(rowsOfA.length > 1, 'a very long record continues on extra rows');
  assert.equal(rowsOfA.filter((v) => !v.continuation).length, 1);
  assert.equal(rowsOfA[0].serial, '1');
  assert.ok(rowsOfA.slice(1).every((v) => v.continuation && v.serial === ''));
  for (const v of rowsOfA) {
    const size = v.description.length + v.details.reduce((s, d) => s + d.label.length + d.value.length + 2, 0);
    assert.ok(size <= LEDGER_ROW_CHARS + 120, `row of ${size} characters fits on a page`);
  }
  // Every word of the note and the whole description are kept.
  const noteText = rowsOfA.flatMap((v) => v.details.filter((d) => d.label.startsWith('Notes')).map((d) => d.value)).join(' ');
  assert.equal(noteText.replace(/\s+/g, ' '), longNote);
  assert.equal(rowsOfA.map((v) => v.description).filter((d) => /^D+$/.test(d)).join(''), longDescription);
  assert.ok(rowsOfA.some((v) => v.details.some((d) => d.label === 'Special notes' && d.value === 'Keep the bill')));
  assert.ok(view.some((v) => v.id === b.id && v.details.some((d) => d.label === 'Notes' && /not added yet/.test(d.value))));
  assert.ok(view.find((v) => v.id === a.id)!.method === 'Method not recorded');
  assert.deepEqual(splitLongText('aaa bbb ccc', 5), ['aaa', 'bbb', 'ccc']);
  assert.deepEqual(splitLongText('x'.repeat(12), 5), ['xxxxx', 'xxxxx', 'xx']);
});

test('chronological order breaks ties by time, creation time and id', () => {
  const a = tx({ amount: 1, date: '2026-11-02', createdAt: '2026-11-02T10:00:00Z' });
  const b = tx({ amount: 1, date: '2026-11-02', time: '08:00', createdAt: '2026-11-01T10:00:00Z' });
  const c = tx({ amount: 1, date: '2026-11-01', time: '23:00' });
  assert.deepEqual([b, a, c].sort(compareChronological).map((t) => t.id), [c.id, a.id, b.id]);
  assert.equal(ledgerKind(tx({ amount: 1, date: '2026-11-01', type: 'income' })), 'income');
});

// ---- Charts and document ---------------------------------------------------------------

test('charts are self-contained SVG with escaped text', () => {
  const col = columnChart({ labels: ['Jan <x>', 'Feb'], series: [{ name: 'A & B', color: '#257de0', values: [1000, -500] }, { name: 'C', color: '#f47230', values: [200, 300] }], symbol: '₹' });
  assert.match(col.svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.ok(col.svg.includes('Jan &lt;x&gt;'));
  assert.ok(col.svg.includes('A &amp; B'));
  assert.ok(!col.svg.includes('<script'));
  assert.equal(escapeXml(`"'<>&`), '&quot;&#39;&lt;&gt;&amp;');
  const donut = donutChart({ slices: Array.from({ length: 10 }, (_, i) => ({ label: `C${i}`, value: 10 - i, color: '#000' })), symbol: '₹', centerLabel: 'x', centerValue: 'y', money: fmt.money });
  assert.ok(donut.svg.includes('>Other<'), 'more than 7 slices fold into Other');
  assert.ok(lineChart({ labels: ['a'], series: [{ name: 's', color: '#000', values: [0] }], symbol: '₹' }).svg.length > 0);
  assert.equal(compactMoney(150000, '₹'), '₹1.5L');
  assert.equal(compactMoney(25000000, '₹'), '₹2.5Cr');
  assert.equal(compactMoney(1500, '$'), '$1.5K');
  assert.equal(compactMoney(-2000000, '$'), '−$2M');
  assert.deepEqual(niceTicks(-500, 1000), [-500, 0, 500, 1000]);
});

test('report document: charts are PDF width by default and phone width on request, with the same figures', () => {
  const charts = (doc: ReportDocument) => doc.sections.flatMap((s) => s.blocks).flatMap((b) => (b.type === 'chart' ? [b] : []));
  const wide = charts(buildReportDocument(november()));
  const narrow = charts(buildReportDocument(november(), 'dark', { chartWidth: COMPACT_CHART_WIDTH }));
  assert.ok(wide.length >= 6);
  assert.equal(narrow.length, wide.length);
  assert.ok(wide.every((c) => c.chart.width === PDF_CHART_WIDTH));
  assert.ok(narrow.every((c) => c.chart.width === COMPACT_CHART_WIDTH));
  assert.deepEqual(narrow.map((c) => c.title), wide.map((c) => c.title));
  assert.deepEqual(narrow.map((c) => c.alt), wide.map((c) => c.alt), 'the same figures are described');
});

test('charts: a narrow donut stacks its legend under the ring and keeps every label inside the chart', () => {
  const slices = ['Room Rent', 'Food', 'Mobile Recharge', 'Health Care', 'Shopping (Clothes)'].map((label, i) => ({ label, value: 1000 * (5 - i), color: '#338ced' }));
  const money = (v: number) => reportMoney(v, '₹');
  const side = donutChart({ slices, symbol: '₹', centerLabel: 'Spent', centerValue: '₹15,000', money });
  const stacked = donutChart({ slices, symbol: '₹', centerLabel: 'Spent', centerValue: '₹15,000', money, width: COMPACT_CHART_WIDTH });
  assert.ok(COMPACT_CHART_WIDTH < DONUT_SIDE_BY_SIDE_MIN);
  assert.ok(stacked.height > side.height, 'legend moved below the ring');
  for (const c of [side, stacked]) {
    const xs = [...c.svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
    assert.ok(xs.length >= slices.length * 3);
    for (const [x, y] of xs) assert.ok(x >= 0 && x <= c.width && y >= 0 && y <= c.height, `text at ${x},${y} inside ${c.width}x${c.height}`);
    for (const s of slices) assert.ok(c.svg.includes(escapeXml(s.label)), s.label);
  }
  const bars = barList({ rows: [{ label: 'Landlord', value: 255000 }, { label: 'Swiggy', value: 32426 }], money, color: '#338ced', width: COMPACT_CHART_WIDTH });
  assert.ok(bars.svg.includes('₹2,55,000') && bars.width === COMPACT_CHART_WIDTH);
});

test('report document: the seven sections in order, plain wording, and the statement as an appendix', () => {
  const doc = buildReportDocument(november());
  assert.equal(doc.title, REPORT_TITLE);
  assert.equal(doc.title, 'Personal Financial Health Report');
  assert.deepEqual(doc.sections.map((s) => [s.number, s.title]), [
    [1, 'Your Money at a Glance'],
    [2, 'Where Did Your Money Go?'],
    [3, 'Credit Card Health'],
    [4, 'Your Financial Habits'],
    [5, 'Trips and Travel Spending'],
    [6, 'What Changed Compared With Last Period?'],
    [7, 'Your Complete Transaction Statement'],
  ]);
  assert.deepEqual(doc.sections.filter((s) => s.appendix).map((s) => s.id), ['statement']);
  const charts = doc.sections.flatMap((s) => s.blocks).filter((b) => b.type === 'chart');
  assert.ok(charts.length >= 6, `${charts.length} charts`);
  for (const title of ['Which categories took the most money?', 'What did you buy with your cards?', 'Did you repay as much as you bought?', 'How much did you spend each day?', 'Where your money came from']) {
    assert.ok(charts.some((b) => b.type === 'chart' && b.title === title), title);
  }

  // Section 1: the six headline cards, each explained, and a plain summary.
  const [kpis, summary, flow, note] = blocksOf(doc, 'glance');
  assert.equal(kpis.type, 'kpis');
  if (kpis.type === 'kpis') {
    assert.deepEqual(kpis.items.map((k) => [k.label, k.value]), [
      ['Total Income', '₹97,000'],
      ['Ordinary Expenses', '₹21,649.50'],
      ['Money Left Over', '+₹69,350.50'],
      ['Savings Rate', '72%'],
      ['Credit Card Purchases', '₹13,600'],
      ['Credit Card Outstanding', '₹16,900'],
    ]);
    assert.ok(kpis.items.every((k) => k.explain.length > 10), 'every number is explained');
    assert.match(kpis.items[2].explain, /Not your bank balance/);
    assert.equal(kpis.items[2].valueTone, 'positive');
    assert.deepEqual(kpis.items[0].trend, { direction: 'up', text: '₹17,000 more than October 2026', tone: 'positive' });
    assert.equal(kpis.items[1].trend?.tone, 'negative', 'spending more is shown as a negative change');
    assert.equal(kpis.items[5].trend?.tone, 'neutral', 'a change in what is owed is not judged');
  }
  assert.equal(summary.type, 'summary');
  if (summary.type === 'summary') {
    assert.equal(summary.lines[0], 'You received ₹97,000 and spent ₹21,649.50 on ordinary expenses.');
    assert.equal(summary.lines[1], 'You also paid ₹6,000 towards credit card bills.');
    assert.equal(summary.lines[2], 'That left you with ₹69,350.50, 72% of your income.');
  }
  assert.equal(flow.type, 'flow');
  if (flow.type === 'flow') {
    assert.deepEqual(flow.rows.map((r) => [r.op, r.amount]), [['+', '₹97,000'], ['−', '₹21,649.50'], ['−', '₹6,000'], ['=', '+₹69,350.50']]);
    assert.match(flow.footnote ?? '', /card purchases \(₹13,600\) are paid later.*refunds to cards \(₹700\) lower what you owe but are not income/);
  }
  assert.match(note.type === 'note' ? note.text : '', /not your bank balance, savings or net worth/);

  // Section 2: plain lead sentence and merchants.
  const spending = blocksOf(doc, 'spending');
  assert.ok(spending.some((b) => b.type === 'lead' && b.text === 'Room Rent was your highest spending category: ₹18,000, or 83% of your ordinary expenses.'));
  assert.ok(spending.some((b) => b.type === 'lead' && b.text === 'Landlord received the most money: ₹18,000 over 1 payment.'));
  assert.ok(spending.some((b) => b.type === 'note' && /2 of 9 spending transactions have no merchant recorded/.test(b.text)));

  // Section 3: the limitations are disclosed.
  const cards = blocksOf(doc, 'cards');
  const warn = cards.find((b) => b.type === 'note' && b.tone === 'warn');
  assert.match(warn && warn.type === 'note' ? warn.text : '', /not from your bank\. No opening balance is assumed.*current limit, because earlier limits are not stored/);

  // Section 7: totals and the check that everything matches.
  const statement = blocksOf(doc, 'statement');
  const check = statement.find((b) => b.type === 'table' && b.title === 'Checking whether all totals match');
  assert.ok(check && check.type === 'table');
  if (check && check.type === 'table') {
    assert.ok(check.rows.every((r) => typeof r[3] !== 'string' && r[3].text === 'Matches'));
    assert.deepEqual(check.rows.at(-1)!.slice(1, 3), ['+₹69,350.50', '+₹69,350.50']);
  }
});

test('report money uses Indian grouping, no needless decimals and a true minus sign', () => {
  assert.equal(reportMoney(125000, '₹'), '₹1,25,000');
  assert.equal(reportMoney(12345678.9, '₹'), '₹1,23,45,678.90');
  assert.equal(reportMoney(21649.5, '₹'), '₹21,649.50');
  assert.equal(reportMoney(-500, '₹'), '−₹500');
  assert.equal(reportMoney(-0.001, '₹'), '₹0');
  assert.equal(reportMoney(0, '₹'), '₹0');
});

// ---- Credit cards ----------------------------------------------------------------------

const AXIS: CreditCard = { id: 'card-axis', name: 'Axis Neo', creditLimit: 30000, createdAt: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z' };

function cardReport(transactions: Transaction[], month = 11, cards: CreditCard[] = [HDFC, ICICI, AXIS]): FinancialReport {
  return buildFinancialReport({ period: period({ kind: 'monthly', month }), transactions, cards, trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
}

test('card health: every registered card, its activity, position and previous period', () => {
  const r = cardReport(dataset());
  const h = Object.fromEntries(r.cards.health.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(h), ['HDFC Millennia', 'ICICI Amazon Pay', 'Axis Neo']);
  // HDFC: Oct purchase 10,000; Nov purchases 11,400, repayment 6,000, refund 700.
  assert.deepEqual([h['HDFC Millennia'].purchases, h['HDFC Millennia'].repayments, h['HDFC Millennia'].refunds, h['HDFC Millennia'].purchaseCount], [11400, 6000, 700, 2]);
  assert.deepEqual([h['HDFC Millennia'].outstanding, h['HDFC Millennia'].availableCredit, h['HDFC Millennia'].utilizationPct], [14700, 85300, 14.7]);
  assert.deepEqual([h['HDFC Millennia'].hasPreviousData, h['HDFC Millennia'].previousOutstanding, h['HDFC Millennia'].previousUtilizationPct, h['HDFC Millennia'].previousPurchases], [true, 10000, 10, 10000]);
  assert.equal(h['ICICI Amazon Pay'].hasPreviousData, false, 'no ICICI records before November');
  // A registered card with no transactions: shown, nothing owed, its whole limit available.
  assert.deepEqual([h['Axis Neo'].outstanding, h['Axis Neo'].availableCredit, h['Axis Neo'].utilizationPct, h['Axis Neo'].purchases], [0, 30000, 0, 0]);
  // Totals across cards.
  assert.equal(r.cards.totalLimit, 180000);
  assert.equal(r.cards.totalOutstanding, 16900);
  assert.equal(r.cards.totalAvailable, 180000 - 16900);
  assert.equal(r.cards.previousTotalOutstanding, 10000);
  assert.deepEqual(r.cards.outstandingComparison, { current: 16900, previous: 10000, change: 6900, changePct: 69 });
  assert.equal(r.cards.repaymentsComparison.change, 6000);

  const ins = (id: string) => r.insights.cards.find((o) => o.id === id)!;
  assert.equal(ins('card-most-used').title, 'You used HDFC Millennia most often: 2 purchases.');
  assert.equal(ins('card-highest-utilization').title, "You used 15% of your HDFC Millennia card's credit limit.");
  assert.equal(ins('card-highest-outstanding').title, 'HDFC Millennia has the most still owed: ₹14,700.');
  assert.equal(ins('card-outstanding-change').title, 'Your recorded card outstanding increased by ₹6,900 compared with October 2026.');
  assert.equal(ins('card-outstanding-change').tone, 'neutral', 'an increase is not automatically labelled bad');
  assert.equal(ins('card-purchases-vs-repayments').title, 'Your repayments were lower than your purchases during this period.');
  assert.match(ins('card-purchases-vs-repayments').detail, /The ₹7,600 difference adds to what you owe\./);
  assert.equal(ins('card-usage-change').title, 'You spent ₹3,600 more on cards than in October 2026 (+36%).');
});

test('card accounting is unchanged: no double counting, refunds are not income, legacy records stay expenses', () => {
  const r = cardReport(dataset());
  const s = r.summary;
  // The bill payment and the card purchases are not ordinary expenses; the bill reduces cash flow once.
  assert.equal(s.totalExpenses, 21649.5);
  assert.equal(s.netBalance, s.totalIncome - s.totalExpenses - s.cardBillPayments);
  assert.equal(s.totalIncome, 97000, 'the 700 refund is not income');
  assert.ok(r.ledger.rows.some((x) => x.description === 'Old card record' && x.kind === 'expense'));
  assert.equal(r.cards.totals.purchases, 13600, 'the legacy record is not a card purchase');
  // Outstanding = purchases − repayments − refunds over every record up to the period end.
  assert.equal(r.cards.totalOutstanding, 10000 + 13600 - 6000 - 700);
});

test('card edge cases: refund-only, repayment-only and overpaid periods never show negative amounts', () => {
  const base = [tx({ amount: 5000, category: 'Shopping (Clothes)', date: '2026-10-05', paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: HDFC.id, cardName: HDFC.name })];
  // Refund only in November.
  const refundOnly = cardReport([...base, tx({ type: 'income', amount: 800, category: 'Refund', date: '2026-11-04', paymentMethod: 'Credit Card', cardEntry: 'refund', cardId: HDFC.id, cardName: HDFC.name })]);
  assert.deepEqual(refundOnly.cards.totals, { purchases: 0, repayments: 0, refunds: 800, purchaseCount: 0 });
  assert.equal(refundOnly.summary.totalIncome, 0, 'a refund to a card is not income');
  assert.equal(refundOnly.summary.netBalance, 0, 'and does not change money left over');
  assert.equal(refundOnly.cards.totalOutstanding, 4200);
  assert.match(refundOnly.insights.cards.find((o) => o.id === 'card-purchases-vs-repayments')!.detail, /Only refunds were recorded: ₹800/);
  // Repayment only in November.
  const repayOnly = cardReport([...base, tx({ amount: 3000, category: 'Credit Card Bills', date: '2026-11-10', paymentMethod: 'UPI', cardEntry: 'bill_payment', cardId: HDFC.id, cardName: HDFC.name })]);
  assert.equal(repayOnly.summary.totalExpenses, 0, 'a repayment is not an ordinary expense');
  assert.equal(repayOnly.summary.netBalance, -3000, 'it reduces money left over once');
  assert.equal(repayOnly.cards.totalOutstanding, 2000);
  assert.equal(repayOnly.insights.cards.find((o) => o.id === 'card-purchases-vs-repayments')!.title, 'Your repayments were higher than your purchases during this period.');
  // Overpaid: more repaid than owed. Outstanding stops at zero; the extra is a credit balance.
  const over = cardReport([...base, tx({ amount: 7000, category: 'Credit Card Bills', date: '2026-11-10', paymentMethod: 'UPI', cardEntry: 'bill_payment', cardId: HDFC.id, cardName: HDFC.name })]);
  const hdfc = over.cards.health.find((x) => x.key === HDFC.id)!;
  assert.deepEqual([hdfc.outstanding, hdfc.creditBalance, hdfc.availableCredit], [0, 2000, 100000]);
  for (const x of over.cards.health) {
    assert.ok(x.outstanding >= 0 && (x.availableCredit ?? 0) >= 0 && x.availableCredit! <= (x.creditLimit ?? Infinity), x.name);
  }
  const doc = buildReportDocument(over);
  const tiles = blocksOf(doc, 'cards').find((b) => b.type === 'cards');
  const tile = tiles && tiles.type === 'cards' ? tiles.items.find((t) => t.name === HDFC.name)! : null;
  assert.match(tile?.status ?? '', /Credit balance ₹2,000/);
  assert.ok(!JSON.stringify(doc.sections.find((s) => s.id === 'cards')).includes('−₹'), 'no negative amount in the card section');
  // Over the limit: flagged for attention, with the amount.
  const maxed = cardReport([tx({ amount: 35000, category: 'Travel', date: '2026-11-02', paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: AXIS.id, cardName: AXIS.name })]);
  const util = maxed.insights.cards.find((o) => o.id === 'card-highest-utilization')!;
  assert.equal(util.tone, 'attention');
  assert.equal(util.title, 'Axis Neo is over its credit limit by ₹5,000.');
});

test('historical card position uses only records up to the period end, with current limits disclosed', () => {
  const r = cardReport(dataset(), 10);
  assert.equal(r.cards.asOf, '2026-10-31');
  assert.equal(r.cards.totalOutstanding, 10000, 'November records are not counted in October');
  assert.equal(r.cards.utilizationPct, Math.round((10000 / 180000) * 1000) / 10, 'with the current limits');
  assert.equal(r.cards.hasPreviousCardData, false);
  assert.equal(r.insights.cards.find((o) => o.id === 'card-outstanding-change')!.tone, 'unavailable');
});

// ---- Trips -----------------------------------------------------------------------------

test('trips: overlapping the period, starting before it, ending after it, and whole-trip totals', () => {
  const LONG: Trip = { ...GOA, id: 'trip-long', title: 'Long Himalaya trek', startDate: '2026-10-28', endDate: '2026-12-04' };
  const ADJUST: TripBalanceEntry = { id: 'l-2', tripId: LONG.id, kind: 'adjustment', amount: 500, account: 'cash', direction: 'add', date: '2026-11-05', note: 'Found cash', createdAt: '2026-11-05T10:00:00Z' };
  const trek = [
    tx({ amount: 3000, category: 'Transportation', date: '2026-10-29', paymentMethod: 'UPI', tripId: LONG.id }),
    tx({ amount: 1200, category: 'Food', date: '2026-11-03', paymentMethod: 'Cash', tripId: LONG.id }),
    tx({ amount: 2500, category: 'Accommodation', date: '2026-11-04', paymentMethod: 'Credit Card', cardEntry: 'purchase', cardId: HDFC.id, cardName: HDFC.name, tripId: LONG.id }),
    tx({ amount: 900, category: 'Food', date: '2026-12-02', paymentMethod: 'UPI', tripId: LONG.id }),
  ];
  const r = buildFinancialReport({ period: period({ kind: 'monthly', month: 11 }), transactions: [...dataset(), ...trek], cards: [HDFC, ICICI], trips: [GOA, LONG], tripLedger: [TRANSFER, ADJUST], currencySymbol: '₹', generatedAt: NOW }, fmt);
  const t = Object.fromEntries(r.trips.rows.map((x) => [x.trip.id, x]));
  assert.deepEqual(Object.keys(t).sort(), ['trip-goa', 'trip-long'], 'a trip that starts before and ends after the period is included');
  assert.equal(t['trip-long'].periodSpending, 3700, 'only November trip spending is in the period');
  assert.equal(t['trip-long'].totalSpending, 7600, 'whole-trip spending covers October to December');
  assert.deepEqual([t['trip-long'].periodCash, t['trip-long'].periodCard, t['trip-long'].periodOnline], [1200, 2500, 0]);
  // Transfers and adjustments are movements, never income or spending.
  assert.deepEqual(r.trips.movements.map((m) => m.description), ['Added to cash balance', 'Transfer from online to cash']);
  assert.equal(r.summary.totalIncome, 97000);
  assert.equal(r.summary.totalExpenses, 21649.5 + 1200, 'the trek cash expense counts; adjustments do not');
  // The document distinguishes period and whole-trip spending.
  const trips = blocksOf(buildReportDocument(r), 'trips');
  const table = trips.find((b) => b.type === 'table' && b.title === 'Trips in this period');
  assert.ok(table && table.type === 'table' && table.columns.map((c) => c.label).join() === 'Trip,Dates,In this period,Whole trip');
  assert.ok(trips.some((b) => b.type === 'table' && b.title === 'Money moved within trips (not income or spending)'));
});

// ---- Theme -----------------------------------------------------------------------------

const MODES: ReportThemeMode[] = ['light', 'dark'];

test('theme palettes: every text colour is readable on every background (WCAG AA, 4.5:1)', () => {
  for (const mode of MODES) {
    const p = REPORT_PALETTES[mode];
    for (const t of textTokens(p)) {
      for (const b of backgroundTokens(p)) {
        assert.ok(contrastRatio(t, b) >= 4.5, `${mode}: ${t} on ${b} is ${contrastRatio(t, b).toFixed(2)}:1`);
      }
    }
    assert.ok(contrastRatio(p.onBrand, p.brand) >= 4.5, `${mode}: section numbers on the brand colour`);
  }
  // The two themes really differ: a dark page and light text, and the reverse.
  assert.ok(contrastRatio(REPORT_PALETTES.dark.page, '#000000') < 2 && contrastRatio(REPORT_PALETTES.light.page, '#ffffff') < 1.2);
  assert.equal(reportCssVars(REPORT_PALETTES.dark)['--r-page'], REPORT_PALETTES.dark.page);
  assert.equal(reportCssVars(REPORT_PALETTES.dark)['color-scheme'], 'dark');
});

test('theme: every chart in both themes uses the palette background and readable text', () => {
  for (const mode of MODES) {
    const p = REPORT_PALETTES[mode];
    const doc = buildReportDocument(november(), mode);
    assert.equal(doc.mode, mode);
    const charts = doc.sections.flatMap((s) => s.blocks).flatMap((b) => (b.type === 'chart' ? [b.chart] : b.type === 'kpis' ? b.items.flatMap((k) => (k.meter ? [k.meter.chart] : [])) : b.type === 'cards' ? b.items.flatMap((c) => (c.utilization.chart ? [c.utilization.chart] : [])) : []));
    assert.ok(charts.length >= 8);
    for (const c of charts) {
      const { background, text } = chartTextColors(c.svg);
      if (text.length === 0) continue; // meters have no text
      assert.equal(background, p.surface, `${mode}: chart background`);
      for (const t of text) assert.ok(contrastRatio(t, p.surface) >= 4.5, `${mode}: chart text ${t} on ${p.surface}`);
    }
    // Meters draw their track in the palette's track colour.
    const meters = charts.filter((c) => chartTextColors(c.svg).text.length === 0);
    assert.ok(meters.length > 0 && meters.every((m) => m.svg.includes(p.track)));
    // Nothing from the other theme leaks in.
    const other = REPORT_PALETTES[mode === 'light' ? 'dark' : 'light'];
    for (const c of charts) assert.ok(!c.svg.includes(`fill="${other.surface}"`) && !c.svg.includes(`fill="${other.ink}"`), `${mode}: no ${other.mode} colours`);
  }
});

function pdfColors(def: PdfDocDefinition): { text: Set<string>; fills: Set<string> } {
  const text = new Set<string>();
  const fills = new Set<string>();
  walk(def.content, (n) => {
    if (typeof n['type'] === 'string') return; // canvas shapes are marks, not text
    if (typeof n['color'] === 'string') text.add(n['color']);
    if (typeof n['fillColor'] === 'string') fills.add(n['fillColor']);
    const layout = n['layout'] as { fillColor?: (row: number, node: unknown, col: number) => string | null } | undefined;
    const tableBody = (n['table'] as { body?: unknown[] } | undefined)?.body;
    if (layout && typeof layout.fillColor === 'function' && tableBody) {
      for (let row = 0; row < tableBody.length; row++) {
        const f = layout.fillColor(row, n, 0);
        if (f) fills.add(f);
      }
    }
  });
  return { text, fills };
}

test('theme: the PDF uses only the selected palette, with readable text on every fill', () => {
  for (const mode of MODES) {
    const p = REPORT_PALETTES[mode];
    const def = buildReportPdf(buildReportDocument(november(), mode));
    const { text, fills } = pdfColors(def);
    for (const c of text) assert.ok(textTokens(p).includes(c), `${mode}: text colour ${c} is a palette text colour`);
    for (const f of fills) assert.ok(backgroundTokens(p).includes(f), `${mode}: fill ${f} is a palette background`);
    assert.equal(def.defaultStyle['color'], p.ink);
    const bg = def.background(1, { width: 595.28, height: 841.89 }) as { canvas: { color: string; w: number; h: number }[] };
    assert.deepEqual([bg.canvas[0].color, bg.canvas[0].w, bg.canvas[0].h], [p.page, 595.28, 841.89], 'the whole page is painted in the theme colour');
    const footer = def.footer(2, 9) as { columns: { color: string }[] };
    assert.ok(footer.columns.every((c) => c.color === p.muted));
  }
});

test('theme: the report stylesheet uses only palette variables (no hard-coded colours)', () => {
  const scss = readFileSync(fileURLToPath(new URL('../../features/reports/reports.component.scss', import.meta.url)), 'utf8');
  const report = scss.slice(scss.indexOf('===== The report ====='));
  assert.ok(report.length > 1000, 'report styles found');
  const hard = report.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|\b(white|black)\b(?!-)/g) ?? [];
  assert.deepEqual(hard, [], 'every report colour comes from a --r-* variable');
  const used = new Set([...report.matchAll(/var\((--r-[a-z-]+)\)/g)].map((m) => m[1]));
  const defined = new Set(Object.keys(reportCssVars(REPORT_PALETTES.light)));
  for (const v of used) assert.ok(defined.has(v), `${v} is defined by the palette`);
});

test('report page: Generate is the only primary action, there is no separate preview, and loading is announced', () => {
  const html = readFileSync(fileURLToPath(new URL('../../features/reports/reports.component.html', import.meta.url)), 'utf8');
  assert.ok(!/Preview Report|preview\(\)/.test(html), 'no Preview Report action');
  assert.match(html, /@else \{\s*Generate Report\s*\}/, 'the Generate Report button label');
  assert.equal((html.match(/class="btn generate-btn"/g) ?? []).length, 1, 'one primary button');
  assert.ok((html.match(/Download PDF/g) ?? []).length >= 1);
  assert.match(html, /Preparing your financial report…/);
  assert.match(html, /role="status"/);
  assert.match(html, /\[disabled\]="!period\(\) \|\| busy\(\) !== null"/, 'disabled while working');
  assert.match(html, /\[style\]="cssVars\(\)"/, 'the report takes the theme palette');
});

// ---- PDF -------------------------------------------------------------------------------

const require = createRequire(import.meta.url);
const pdfmake = require('pdfmake') as {
  setFonts(f: object): void;
  setUrlAccessPolicy(cb: (url: string) => boolean): void;
  setLocalAccessPolicy(cb: (path: string) => boolean): void;
  createPdf(def: object): { getBuffer(): Promise<Buffer> };
};
const fontDir = join(dirname(require.resolve('pdfmake/package.json')), 'fonts', 'Roboto');
pdfmake.setFonts({
  Roboto: {
    normal: join(fontDir, 'Roboto-Regular.ttf'),
    bold: join(fontDir, 'Roboto-Medium.ttf'),
    italics: join(fontDir, 'Roboto-Italic.ttf'),
    bolditalics: join(fontDir, 'Roboto-MediumItalic.ttf'),
  },
});
pdfmake.setUrlAccessPolicy(() => false);
pdfmake.setLocalAccessPolicy((p) => p.startsWith(fontDir));

async function renderPdf(doc: ReportDocument): Promise<{ buffer: Buffer; pages: string[]; flat: string[] }> {
  const buffer = await pdfmake.createPdf(buildReportPdf(doc)).getBuffer();
  const pages = pdfPageTexts(buffer);
  return { buffer, pages, flat: pages.map((p) => p.replace(/\s+/g, '')) };
}

function walk(node: PdfNode, visit: (n: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) node.forEach((n) => walk(n, visit));
  else if (node && typeof node === 'object') {
    visit(node);
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v as PdfNode, visit);
  }
}

test('PDF: a real multi-page PDF with charts, headers, footers and every transaction', async () => {
  const data = dataset();
  const report = november(data);
  const doc = buildReportDocument(report);
  const def = buildReportPdf(doc);
  let svgs = 0;
  walk(def.content, (n) => {
    if (typeof n['svg'] === 'string') svgs += 1;
  });
  const charts = doc.sections.flatMap((s) => s.blocks).filter((b) => b.type === 'chart').length;
  assert.ok(svgs >= charts, 'every chart is drawn in the PDF');

  const { buffer, pages, flat } = await renderPdf(doc);
  assert.equal(buffer.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(buffer.subarray(-8).toString('latin1').includes('%%EOF'));
  assert.ok(pages.length >= 9, `${pages.length} pages`);
  pages.forEach((_, i) => {
    assert.ok(flat[i].includes(`Page${i + 1}of${pages.length}`), `footer on page ${i + 1}`);
    if (i > 0) assert.ok(flat[i].includes('LifeOSPersonalFinancialHealthReportNovember2026·01-Nov-2026to30-Nov-2026'), `header on page ${i + 1}`);
  });
  assert.ok(flat[0].includes('PersonalFinancialHealthReport') && flat[0].includes('November2026'));
  const all = flat.join('');
  for (const label of ['SECTION1', 'YourMoneyataGlance', 'SECTION2', 'WhereDidYourMoneyGo?', 'SECTION3', 'CreditCardHealth', 'SECTION4', 'YourFinancialHabits', 'SECTION5', 'TripsandTravelSpending', 'SECTION6', 'WhatChangedComparedWithLastPeriod?', 'APPENDIX·SECTION7', 'YourCompleteTransactionStatement', 'Whichcategoriestookthemostmoney?', '₹97,000', '₹21,649.50', 'notfromyourbank', 'Checkingwhetheralltotalsmatch']) assert.ok(all.includes(label), label);
  // Chart text (axis labels, legends) is in the PDF, so the charts were drawn.
  assert.ok(all.includes('RoomRent') && /₹\d+(\.\d)?K/.test(all), 'chart labels rendered');
  // Every transaction of the period appears, by its id.
  for (const row of report.ledger.rows) assert.ok(all.includes(row.id), `transaction ${row.id} in the PDF`);
  assert.ok(!all.includes(data.find((t) => t.date === '2026-12-01')!.id), 'December records are not in a November report');
});

test('PDF: a long statement paginates with a repeated header and no omitted or split rows', async () => {
  const many: Transaction[] = [];
  for (let i = 0; i < 400; i++) {
    const day = String((i % 31) + 1).padStart(2, '0');
    many.push(tx({
      id: `stmt-${String(i).padStart(4, '0')}`,
      amount: 100 + i,
      date: `2026-12-${day}`,
      time: `${String(i % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
      paymentMethod: i % 3 === 0 ? 'Cash' : 'UPI',
      description: i % 50 === 0 ? `Long description ${'x '.repeat(200)}` : `Purchase ${i}`,
      notes: i % 7 === 0 ? `Note ${i} ${'detail '.repeat(30)}` : undefined,
      type: i % 25 === 0 ? 'income' : 'expense',
      category: i % 25 === 0 ? 'Salary' : 'Food',
    }));
  }
  const report = buildFinancialReport({ period: period({ kind: 'monthly', month: 12 }), transactions: many, cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  assert.equal(report.ledger.rows.length, 400);
  const doc = buildReportDocument(report);
  const def = buildReportPdf(doc);
  let ledgerTable: Record<string, unknown> | null = null;
  walk(def.content, (n) => {
    const t = n['table'] as { body?: unknown[][]; headerRows?: number; dontBreakRows?: boolean } | undefined;
    if (t?.body && JSON.stringify(t.body[0]).includes('Transaction details')) ledgerTable = t as Record<string, unknown>;
  });
  assert.ok(ledgerTable, 'statement table present');
  const lt = ledgerTable as unknown as { body: unknown[][]; headerRows: number; dontBreakRows: boolean };
  assert.equal(lt.headerRows, 1, 'header repeats on every page');
  assert.equal(lt.dontBreakRows, true, 'rows are never split across pages');
  assert.ok(lt.body.length - 1 >= 400);

  const { pages, flat } = await renderPdf(doc);
  const all = flat.join('');
  for (const row of report.ledger.rows) assert.ok(all.includes(row.id), `transaction ${row.id} in the PDF`);
  // Each id appears on exactly one page (no row printed twice or cut in two).
  for (const row of report.ledger.rows) assert.equal(flat.filter((p) => p.includes(row.id)).length, 1, row.id);
  const statementPages = flat.map((p, i) => (p.includes('stmt-') ? i : -1)).filter((i) => i >= 0);
  assert.ok(statementPages.length >= 5, `${statementPages.length} statement pages`);
  for (const i of statementPages) assert.ok(flat[i].includes('#Date&timeTransactiondetailsType&methodAmount'), `statement header on page ${i + 1}`);
  assert.equal(pages.length, flat.length);
});

test('PDF: an empty period still produces a complete report', async () => {
  const report = buildFinancialReport({ period: period({ kind: 'annual', year: 2019 }), transactions: dataset(), cards: [], trips: [], tripLedger: [], currencySymbol: '₹', generatedAt: NOW }, fmt);
  const doc = buildReportDocument(report);
  assert.equal(doc.hasData, false);
  const { pages, flat } = await renderPdf(doc);
  assert.ok(pages.length >= 2);
  assert.ok(flat.join('').includes('NotransactionsarerecordedinLifeOSforYear2019'));
});

test('PDF: every rendered page is filled with the selected theme colour', async () => {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  for (const mode of MODES) {
    const p = REPORT_PALETTES[mode];
    const buffer = await pdfmake.createPdf(buildReportPdf(buildReportDocument(november(), mode))).getBuffer();
    const contents = pdfPageContents(buffer);
    assert.ok(contents.length >= 9);
    contents.forEach((c, i) => {
      const m = c.match(/^[\s\S]*?0 0 ([\d.]+) ([\d.]+) re\s*\/DeviceRGB cs\s*([\d.]+) ([\d.]+) ([\d.]+) scn/);
      assert.ok(m, `${mode}: page ${i + 1} starts with a full-page fill`);
      assert.deepEqual([Number(m[1]), Number(m[2])], [595.28, 841.89], `${mode}: page ${i + 1} fill covers A4`);
      const want = rgb(p.page);
      [m[3], m[4], m[5]].forEach((v, k) => assert.ok(Math.abs(Number(v) - want[k]) < 0.002, `${mode}: page ${i + 1} fill is ${p.page}`));
    });
  }
});

test('generation date is local', () => {
  const r = november();
  assert.equal(r.today, toDateString(NOW));
  assert.match(buildReportDocument(r).generatedLabel, /^26-Dec-2026, 01:05 PM$/);
});
