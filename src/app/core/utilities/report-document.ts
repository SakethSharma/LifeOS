/**
 * The Personal Financial Health Report as an ordered list of sections and
 * content blocks (summary cards, insights, charts, tables, card tiles, the
 * transaction statement). The on-screen report and the PDF are both drawn
 * from this one document, so they show the same words, numbers and charts in
 * the same order, in the same theme palette.
 *
 * Only presentation happens here: every figure comes from the
 * FinancialReport (financial-report.ts), which uses the shared LifeOS
 * accounting rules. Wording is kept plain: short sentences that say what a
 * number means.
 */
import type { Transaction } from '../models/transaction.model';
import { categoryColor } from './category-colors';
import { formatDateDisplay, formatTime12 } from './format.util';
import {
  LEDGER_EFFECT_LABELS,
  LEDGER_KIND_LABELS,
  percentText,
  previousName,
  signedMoney,
  type Comparison,
  type Direction,
  type FinancialReport,
  type Insight,
  type LedgerKind,
  type LedgerRow,
} from './financial-report';
import { TRIP_LIFECYCLE_LABELS } from './trip.util';
import { barList, columnChart, donutChart, lineChart, meter, type ChartSvg } from './report-charts';
import { REPORT_PALETTES, type ReportPalette, type ReportThemeMode } from './report-theme';

// ---- Shapes ----------------------------------------------------------------------------

/** Colour of a value: good, bad, a plain fact, or a card figure. */
export type CellTone = 'positive' | 'negative' | 'muted' | 'card' | 'warning';

export interface RichCell {
  text: string;
  bold?: boolean;
  tone?: CellTone;
  /** Smaller second line under the text. */
  sub?: string;
  /** Draws an up/down marker before the text. */
  direction?: Direction;
}

export type Cell = string | RichCell;

export interface TableColumn {
  label: string;
  align?: 'left' | 'right' | 'center';
  /** PDF width in points, or '*' to share the remaining width. */
  width?: number | '*' | 'auto';
}

/** The entity a summary card is about (its accent colour). */
export type KpiAccent = 'income' | 'expense' | 'net' | 'card' | 'neutral';

export interface KpiTrend {
  direction: Direction;
  text: string;
  tone: 'positive' | 'negative' | 'neutral';
}

export interface KpiItem {
  label: string;
  value: string;
  /** One short sentence saying what the number means. */
  explain: string;
  accent: KpiAccent;
  valueTone?: 'positive' | 'negative';
  trend?: KpiTrend;
  meter?: { pct: number; chart: ChartSvg };
}

export interface FlowRow {
  op: '+' | '−' | '=';
  label: string;
  explain?: string;
  amount: string;
  total?: boolean;
}

export interface CardTile {
  name: string;
  status?: string;
  metrics: { label: string; value: string; tone?: CellTone }[];
  utilization: { pct: number | null; text: string; chart: ChartSvg | null; over: boolean };
  activity: { label: string; value: string }[];
  comparison: string;
}

export type ReportBlock =
  | { type: 'kpis'; items: KpiItem[]; perRow: 2 | 3 | 4 }
  | { type: 'summary'; lines: string[] }
  | { type: 'lead'; text: string }
  | { type: 'flow'; title: string; rows: FlowRow[]; footnote?: string }
  | { type: 'subheading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'note'; text: string; tone: 'info' | 'warn' }
  | { type: 'chart'; title: string; caption?: string; chart: ChartSvg; alt: string }
  | { type: 'table'; title?: string; columns: TableColumn[]; rows: Cell[][]; footer?: Cell[]; empty?: string }
  | { type: 'insights'; items: Insight[] }
  | { type: 'cards'; items: CardTile[] }
  | { type: 'ledger'; rows: LedgerViewRow[] };

export interface ReportSection {
  id: 'glance' | 'spending' | 'cards' | 'habits' | 'trips' | 'changes' | 'statement';
  /** 1 … 7. */
  number: number;
  title: string;
  /** The question the section answers, in the user's words. */
  question: string;
  intro?: string;
  /** The statement is an appendix: it starts on its own page in the PDF. */
  appendix?: boolean;
  blocks: ReportBlock[];
}

export interface LedgerDetail {
  label: string;
  value: string;
  /** Notes and special notes are set apart in the statement. */
  emphasis?: 'note' | 'special' | 'muted';
  /** Shown on the same line as the detail before it (separated by " · "). */
  inline?: boolean;
}

/** Groups a row's details into display lines (inline details join the line before them). */
export function ledgerLines(details: readonly LedgerDetail[]): LedgerDetail[][] {
  const lines: LedgerDetail[][] = [];
  for (const d of details) {
    if (d.inline && lines.length > 0) lines[lines.length - 1].push(d);
    else lines.push([d]);
  }
  return lines;
}

export interface LedgerViewRow {
  /** Serial number; empty on continuation rows of a very long record. */
  serial: string;
  id: string;
  continuation: boolean;
  dateText: string;
  timeText: string;
  description: string;
  hasDescription: boolean;
  details: LedgerDetail[];
  kind: LedgerKind;
  kindLabel: string;
  method: string;
  card: string;
  amountText: string;
  effect: string;
}

export interface ReportDocument {
  brand: string;
  title: string;
  periodLabel: string;
  rangeLabel: string;
  generatedLabel: string;
  currencySymbol: string;
  transactionCount: number;
  hasData: boolean;
  mode: ReportThemeMode;
  palette: ReportPalette;
  sections: ReportSection[];
}

export const REPORT_TITLE = 'Personal Financial Health Report';

// ---- Formatting ------------------------------------------------------------------------

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Money for the report: Indian digit grouping (₹1,25,000), no decimals for
 * whole amounts and exactly two when there are paise, and a true minus sign.
 */
export function reportMoney(value: number, symbol: string): string {
  const abs = Math.abs(value);
  const whole = Math.round(abs * 100) % 100 === 0;
  const digits = whole ? 0 : 2;
  const text = abs.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${value < 0 && Math.round(abs * 100) > 0 ? '−' : ''}${symbol}${text}`;
}

function generatedText(d: Date): string {
  const time = formatTime12(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
  return `${formatDateDisplay(d, false)}, ${time}`;
}

function shortDay(date: string): string {
  return `${date.slice(8, 10)} ${MON[Number(date.slice(5, 7)) - 1]}`;
}

/** Splits text into pieces of at most `max` characters, at spaces where possible. */
export function splitLongText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.6) cut = max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Longest text kept in one statement row; longer records continue on the next row(s). */
export const LEDGER_ROW_CHARS = 900;

/** Charts in the PDF fill the A4 text column. */
export const PDF_CHART_WIDTH = 515;
/** Charts on a phone screen are drawn narrower, so their text stays readable instead of being scaled down. */
export const COMPACT_CHART_WIDTH = 300;

export interface ReportDocumentOptions {
  /** Width the charts are drawn at (default: the PDF width). */
  chartWidth?: number;
}

export function buildReportDocument(report: FinancialReport, mode: ReportThemeMode = 'light', options: ReportDocumentOptions = {}): ReportDocument {
  const p = REPORT_PALETTES[mode];
  const chartWidth = options.chartWidth ?? PDF_CHART_WIDTH;
  const dark = mode === 'dark';
  const symbol = report.currencySymbol;
  const money = (v: number) => reportMoney(v, symbol);
  const signed = (v: number) => signedMoney(v, money);
  const rate = (v: number | null) => (v === null ? '—' : `${v < 0 ? '−' : ''}${percentText(v)}`);
  const day = (d: string) => formatDateDisplay(d, true);
  const dayShort = (d: string) => formatDateDisplay(d, false);
  const { period, previous, summary } = report;
  const cf = report.cashFlow;
  const cc = report.cards;
  const ex = report.expenses;
  const inc = report.income;
  const prevName = previousName(period, previous);
  const hasPrev = report.previousTransactionCount > 0;
  const multiMonth = period.months.length >= 2;
  const hasData = report.transactionCount > 0;
  const sections: ReportSection[] = [];

  const trend = (c: Comparison, goodWhenUp: boolean | null): KpiTrend | undefined => {
    if (!hasPrev) return undefined;
    if (c.change === 0) return { direction: 'flat', text: `Same as ${prevName}`, tone: 'neutral' };
    return {
      direction: c.change > 0 ? 'up' : 'down',
      text: `${money(Math.abs(c.change))} ${c.change > 0 ? 'more' : 'less'} than ${prevName}`,
      tone: goodWhenUp === null ? 'neutral' : (c.change > 0) === goodWhenUp ? 'positive' : 'negative',
    };
  };
  /** "+₹500 (+12%)" with an arrow, for comparison tables. */
  const changeCell = (c: Comparison, goodWhenUp: boolean | null, fmt: (v: number) => string = money): Cell => {
    if (c.change === 0) return { text: 'No change', tone: 'muted', direction: 'flat' };
    const tone: CellTone | undefined = goodWhenUp === null ? undefined : (c.change > 0) === goodWhenUp ? 'positive' : 'negative';
    return {
      text: `${c.change > 0 ? '+' : '−'}${fmt(Math.abs(c.change))}`,
      sub: c.changePct === null ? 'Nothing before' : `${c.change > 0 ? '+' : '−'}${percentText(c.changePct)}`,
      tone,
      direction: c.change > 0 ? 'up' : 'down',
    };
  };
  const pointsCell = (now: number | null, before: number | null): Cell => {
    if (now === null || before === null) return { text: '—', tone: 'muted' };
    const d = Math.round((now - before) * 10) / 10;
    if (d === 0) return { text: 'No change', tone: 'muted', direction: 'flat' };
    return { text: `${d > 0 ? '+' : '−'}${Number(Math.abs(d).toFixed(1))} points`, direction: d > 0 ? 'up' : 'down' };
  };
  const describeTx = (t: Transaction) => `${t.description?.trim() || t.category} · ${dayShort(t.date)}`;

  // ---- 1. Your money at a glance -------------------------------------------------------
  {
    const savings = cf.savingsRate;
    const kpis: KpiItem[] = [
      { label: 'Total Income', value: money(summary.totalIncome), explain: 'Money that came in to your bank, UPI or cash.', accent: 'income', trend: trend(cf.incomeComparison, true) },
      { label: 'Ordinary Expenses', value: money(summary.totalExpenses), explain: 'Spent from bank, UPI or cash. Card purchases are not included.', accent: 'expense', trend: trend(cf.expensesComparison, false) },
      {
        label: 'Money Left Over',
        value: signed(summary.netBalance),
        explain: summary.cardBillPayments > 0 ? 'Income minus expenses and card bill payments. Not your bank balance.' : 'Income minus expenses. Not your bank balance.',
        accent: 'net',
        valueTone: summary.netBalance > 0 ? 'positive' : summary.netBalance < 0 ? 'negative' : undefined,
        trend: trend(cf.netComparison, true),
      },
      {
        label: 'Savings Rate',
        value: rate(savings),
        explain: savings === null ? 'Not available: no income was recorded.' : savings < 0 ? 'You spent more than you received.' : `Of every ${symbol}100 received, about ${symbol}${Math.round(savings)} was left over.`,
        accent: 'net',
        valueTone: savings === null ? undefined : savings > 0 ? 'positive' : savings < 0 ? 'negative' : undefined,
      },
      { label: 'Credit Card Purchases', value: money(cc.totals.purchases), explain: 'Bought on credit cards and paid later through card bills.', accent: 'card', trend: cc.hasCards ? trend(cc.purchasesComparison, null) : undefined },
      {
        label: 'Credit Card Outstanding',
        value: money(cc.totalOutstanding),
        explain: cc.hasCards ? `Still owed on your cards, as recorded in LifeOS on ${dayShort(cc.asOf)}.` : 'No credit cards are recorded in LifeOS.',
        accent: 'card',
        trend: cc.hasPreviousCardData && hasPrev ? trend(cc.outstandingComparison, null) : undefined,
      },
    ];

    const lines: string[] = [];
    if (!hasData) {
      lines.push(`No transactions are recorded in LifeOS for ${period.label}.`, 'Add transactions, or choose a different period.');
    } else {
      lines.push(`You received ${money(summary.totalIncome)} and spent ${money(summary.totalExpenses)} on ordinary expenses.`);
      if (summary.cardBillPayments > 0) lines.push(`You also paid ${money(summary.cardBillPayments)} towards credit card bills.`);
      lines.push(summary.netBalance >= 0
        ? `That left you with ${money(summary.netBalance)}${savings !== null && savings > 0 ? `, ${percentText(savings)} of your income` : ''}.`
        : `That means ${money(-summary.netBalance)} more went out than came in.`);
      if (cc.totals.purchases > 0) lines.push(`Separately, you bought ${money(cc.totals.purchases)} on credit cards, which is paid later through card bills.`);
      if (cc.totalOutstanding > 0) lines.push(`${money(cc.totalOutstanding)} is still owed on your cards in LifeOS records.`);
    }

    const extras: string[] = [];
    if (cc.totals.purchases > 0) extras.push(`card purchases (${money(cc.totals.purchases)}) are paid later through card bills`);
    if (cc.totals.refunds > 0) extras.push(`refunds to cards (${money(cc.totals.refunds)}) lower what you owe but are not income`);

    const blocks: ReportBlock[] = [
      { type: 'kpis', items: kpis, perRow: 3 },
      { type: 'summary', lines },
      {
        type: 'flow',
        title: 'How "money left over" is worked out',
        rows: [
          { op: '+', label: 'Income received', amount: money(summary.totalIncome) },
          { op: '−', label: 'Ordinary expenses', amount: money(summary.totalExpenses) },
          { op: '−', label: 'Credit card bill payments', explain: 'Paying a card bill moves money out of your bank.', amount: money(summary.cardBillPayments) },
          { op: '=', label: 'Money left over', amount: signed(summary.netBalance), total: true },
        ],
        footnote: extras.length > 0 ? `Not part of this sum: ${extras.join('; ')}.` : undefined,
      },
      {
        type: 'note',
        tone: 'info',
        text: 'This report uses only the transactions recorded in LifeOS. Money left over is not your bank balance, savings or net worth: LifeOS does not know how much you had before.',
      },
    ];
    if (inc.total > 0) {
      blocks.push({
        type: 'chart',
        title: 'Where your money came from',
        chart: barList({ rows: inc.byCategory.slice(0, 6).map((c) => ({ label: c.category, value: c.amount })), money, color: p.series.income, palette: p, width: chartWidth }),
        alt: inc.byCategory.map((c) => `${c.category}: ${money(c.amount)}`).join('; '),
      });
    }
    sections.push({ id: 'glance', number: 1, title: 'Your Money at a Glance', question: 'How much came in, how much went out, and what was left?', blocks });
  }

  // ---- 2. Where did your money go? -----------------------------------------------------
  {
    const m = report.merchants;
    const blocks: ReportBlock[] = [];
    if (ex.total === 0) {
      blocks.push({ type: 'note', tone: 'info', text: 'No ordinary expenses are recorded in this period.' });
    } else {
      const withSpend = ex.breakdown.filter((c) => c.amount > 0);
      const [top] = ex.top;
      blocks.push({ type: 'lead', text: `${top.category} was your highest spending category: ${money(top.amount)}, or ${percentText(top.percentage)} of your ordinary expenses.` });
      blocks.push({
        type: 'kpis',
        perRow: 4,
        items: [
          { label: 'Ordinary Expenses', value: money(ex.total), explain: `${ex.count} payment${ex.count === 1 ? '' : 's'} from bank, UPI or cash.`, accent: 'expense' },
          { label: 'Average per Day', value: ex.dailyAverage === null ? '—' : money(ex.dailyAverage), explain: ex.dailyAverage === null ? 'No day of this period has passed yet.' : `Over ${ex.elapsedDays} day${ex.elapsedDays === 1 ? '' : 's'}${ex.elapsedDays < period.days ? ' so far' : ''}.`, accent: 'neutral' },
          { label: 'Highest Single Expense', value: ex.highest ? money(ex.highest.amount) : '—', explain: ex.highest ? describeTx(ex.highest) : 'No expenses.', accent: 'expense' },
          { label: 'Most Frequent Category', value: ex.mostFrequent?.category ?? '—', explain: ex.mostFrequent ? `${ex.mostFrequent.count} payment${ex.mostFrequent.count === 1 ? '' : 's'}, ${money(ex.mostFrequent.amount)} in total.` : '', accent: 'neutral' },
        ],
      });
      blocks.push({
        type: 'chart',
        title: 'Which categories took the most money?',
        chart: donutChart({ slices: withSpend.map((c) => ({ label: c.category, value: c.amount, color: categoryColor(c.category, dark) })), symbol, centerLabel: 'Spent', centerValue: money(ex.total), money, palette: p, width: chartWidth }),
        alt: withSpend.map((c) => `${c.category}: ${money(c.amount)} (${percentText(c.percentage)})`).join('; '),
      });
      blocks.push({
        type: 'table',
        title: 'Your top 5 spending categories',
        columns: [{ label: '#', width: 22 }, { label: 'Category', width: '*' }, { label: 'Payments', align: 'right', width: 60 }, { label: 'Amount', align: 'right', width: 90 }, { label: 'Share', align: 'right', width: 50 }],
        rows: ex.top.map((c, i) => [String(i + 1), { text: c.category, bold: true }, String(c.count), money(c.amount), percentText(c.percentage)]),
      });
      if (withSpend.length > ex.top.length) {
        blocks.push({
          type: 'table',
          title: 'Every category you spent on',
          columns: [{ label: 'Category', width: '*' }, { label: 'Payments', align: 'right', width: 60 }, { label: 'Amount', align: 'right', width: 90 }, { label: 'Share', align: 'right', width: 50 }],
          rows: withSpend.map((c) => [c.category, String(c.count), money(c.amount), percentText(c.percentage)]),
          footer: [{ text: 'Total', bold: true }, { text: String(ex.count), bold: true }, { text: money(ex.total), bold: true }, { text: '100%', bold: true }],
        });
      }
    }

    blocks.push({ type: 'subheading', text: 'Where you spent' });
    if (m.byAmount.length > 0) {
      const topShop = m.byAmount[0];
      blocks.push({ type: 'lead', text: `${topShop.name} received the most money: ${money(topShop.total)} over ${topShop.count} payment${topShop.count === 1 ? '' : 's'}.` });
      blocks.push({
        type: 'chart',
        title: 'Which merchants got the most money?',
        chart: barList({ rows: m.byAmount.slice(0, 5).map((r) => ({ label: r.name, value: r.total })), money, color: p.series.expenses, palette: p, width: chartWidth }),
        alt: m.byAmount.slice(0, 5).map((r) => `${r.name}: ${money(r.total)}`).join('; '),
      });
      blocks.push({
        type: 'table',
        title: 'Merchants you used most often',
        columns: [{ label: 'Merchant', width: '*' }, { label: 'Times', align: 'right', width: 50 }, { label: 'Total', align: 'right', width: 90 }, { label: 'Last used', align: 'right', width: 72 }],
        rows: m.byFrequency.slice(0, 5).map((r) => [{ text: r.name, sub: r.onCard > 0 ? `${money(r.onCard)} by credit card` : undefined }, String(r.count), money(r.total), dayShort(r.lastDate)]),
      });
    }
    if (m.spendingCount === 0) {
      blocks.push({ type: 'note', tone: 'info', text: 'No spending was recorded, so there are no merchants to show.' });
    } else if (m.byAmount.length === 0) {
      blocks.push({ type: 'note', tone: 'info', text: `None of your ${m.spendingCount} spending transactions has a merchant recorded, so merchant lists are not available. Nothing is guessed.` });
    } else {
      blocks.push({
        type: 'note',
        tone: 'info',
        text: m.withoutMerchant > 0
          ? `Merchant lists include card purchases. ${m.withoutMerchant} of ${m.spendingCount} spending transactions have no merchant recorded, so they are left out of these lists. Nothing is guessed.`
          : 'Merchant lists include card purchases. Every spending transaction in this period has a merchant recorded.',
      });
    }
    sections.push({
      id: 'spending',
      number: 2,
      title: 'Where Did Your Money Go?',
      question: 'What did you spend on, and where?',
      intro: 'Ordinary expenses are what you paid from bank, UPI or cash. Credit card purchases are covered in Section 3.',
      blocks,
    });
  }

  // ---- 3. Credit card health -----------------------------------------------------------
  {
    const blocks: ReportBlock[] = [];
    if (!cc.hasCards) {
      blocks.push({ type: 'note', tone: 'info', text: 'No credit cards are registered and no card transactions are recorded, so there is nothing to show here. You can add cards in Settings.' });
    } else {
      const limitSet = cc.totalLimit > 0;
      const util = cc.utilizationPct;
      blocks.push({
        type: 'kpis',
        perRow: 4,
        items: [
          { label: 'Card Purchases', value: money(cc.totals.purchases), explain: `${cc.totals.purchaseCount} purchase${cc.totals.purchaseCount === 1 ? '' : 's'} in this period.`, accent: 'card' },
          { label: 'Card Bill Repayments', value: money(cc.totals.repayments), explain: 'Paid towards card bills. Not counted again as spending.', accent: 'card' },
          { label: 'Refunds to Cards', value: money(cc.totals.refunds), explain: 'Returned to your cards. Lowers what you owe; not income.', accent: 'card' },
          { label: 'Still Owed (Outstanding)', value: money(cc.totalOutstanding), explain: `As recorded in LifeOS on ${dayShort(cc.asOf)}.`, accent: 'card' },
          { label: 'Total Credit Limit', value: limitSet ? money(cc.totalLimit) : '—', explain: limitSet ? 'Across your active cards.' : 'Add card limits in Settings to see this.', accent: 'neutral' },
          { label: 'Credit Still Available', value: limitSet ? money(cc.totalAvailable) : '—', explain: limitSet ? 'The part of your limits not yet used.' : 'Needs a credit limit.', accent: 'neutral' },
          {
            label: 'Limit Used',
            value: util === null ? '—' : percentText(util),
            explain: util === null ? 'Needs a credit limit.' : 'How much of your total credit limit you used.',
            accent: 'neutral',
            meter: util === null ? undefined : { pct: util, chart: meter(util, util > 100 ? p.negative : p.series.cardPurchases, p, 240, 8) },
          },
        ],
      });
      blocks.push({ type: 'insights', items: report.insights.cards });

      if (cc.health.length > 0) {
        blocks.push({ type: 'subheading', text: 'Each card' });
        blocks.push({
          type: 'cards',
          items: cc.health.map((h): CardTile => {
            const status = [h.unassigned ? 'Not linked to a registered card' : h.archived ? 'Archived card' : '', h.creditBalance > 0 ? `Credit balance ${money(h.creditBalance)} (paid more than owed)` : '']
              .filter(Boolean).join(' · ');
            return {
              name: h.name,
              status: status || undefined,
              metrics: [
                { label: 'Credit limit', value: h.creditLimit === null ? 'Not set' : money(h.creditLimit) },
                { label: 'Still owed', value: money(h.outstanding), tone: h.overLimit > 0 ? 'negative' : undefined },
                { label: 'Available', value: h.availableCredit === null ? '—' : money(h.availableCredit) },
              ],
              utilization: {
                pct: h.utilizationPct,
                text: h.utilizationPct === null ? 'Limit used: not available without a credit limit' : h.overLimit > 0 ? `${percentText(h.utilizationPct)} of limit used · over the limit by ${money(h.overLimit)}` : `${percentText(h.utilizationPct)} of limit used`,
                chart: h.utilizationPct === null ? null : meter(h.utilizationPct, h.overLimit > 0 ? p.negative : p.series.cardPurchases, p, 240, 8),
                over: h.overLimit > 0,
              },
              activity: [
                { label: 'Purchases', value: `${money(h.purchases)}${h.purchaseCount ? ` (${h.purchaseCount})` : ''}` },
                { label: 'Repayments', value: money(h.repayments) },
                { label: 'Refunds', value: money(h.refunds) },
              ],
              comparison: h.hasPreviousData
                ? `End of ${prevName}: ${money(h.previousOutstanding)} owed${h.previousUtilizationPct !== null ? ` (${percentText(h.previousUtilizationPct)} used)` : ''}. Purchases then: ${money(h.previousPurchases)}.`
                : 'No earlier records for this card, so there is nothing to compare with.',
            };
          }),
        });
      }

      if (multiMonth && cc.monthly.some((m) => m.purchases > 0 || m.repayments > 0)) {
        blocks.push({
          type: 'chart',
          title: 'Did you repay as much as you bought each month?',
          chart: columnChart({
            labels: cc.monthly.map((m) => cf.months.find((x) => x.month === m.month)?.label ?? m.month),
            series: [
              { name: 'Card purchases', color: p.series.cardPurchases, values: cc.monthly.map((m) => m.purchases) },
              { name: 'Card repayments', color: p.series.cardRepayments, values: cc.monthly.map((m) => m.repayments) },
            ],
            symbol,
            palette: p,
            width: chartWidth,
          }),
          alt: cc.monthly.map((m) => `${m.month}: purchases ${money(m.purchases)}, repayments ${money(m.repayments)}`).join('; '),
        });
      } else if (cc.totals.purchases > 0 || cc.totals.repayments > 0) {
        blocks.push({
          type: 'chart',
          title: 'Did you repay as much as you bought?',
          chart: barList({
            rows: [
              { label: 'Card purchases', value: cc.totals.purchases, color: p.series.cardPurchases },
              { label: 'Card repayments', value: cc.totals.repayments, color: p.series.cardRepayments },
              ...(cc.totals.refunds > 0 ? [{ label: 'Refunds to cards', value: cc.totals.refunds, color: p.series.previous }] : []),
            ],
            money,
            color: p.series.cardPurchases,
            palette: p,
            width: chartWidth,
          }),
          alt: `Purchases ${money(cc.totals.purchases)}; repayments ${money(cc.totals.repayments)}; refunds ${money(cc.totals.refunds)}`,
        });
      }
      if (cc.categories.length >= 2) {
        blocks.push({
          type: 'chart',
          title: 'What did you buy with your cards?',
          chart: donutChart({ slices: cc.categories.map((c) => ({ label: c.category, value: c.amount, color: categoryColor(c.category, dark) })), symbol, centerLabel: 'On cards', centerValue: money(cc.totals.purchases), money, palette: p, width: chartWidth }),
          alt: cc.categories.map((c) => `${c.category}: ${money(c.amount)}`).join('; '),
        });
      }
      if (cc.history.length > 0) {
        blocks.push({
          type: 'table',
          title: 'Card bill payments and refunds',
          columns: [{ label: 'Date', width: 74 }, { label: 'Card', width: 110 }, { label: 'What happened', width: '*' }, { label: 'Amount', align: 'right', width: 80 }],
          rows: cc.history.map((h) => [
            dayShort(h.transaction.date),
            h.card,
            h.kind === 'repayment'
              ? { text: 'Bill payment', sub: `Paid from ${h.transaction.paymentMethod?.trim() || 'an unrecorded method'}` }
              : { text: 'Refund to card', sub: 'Lowers what you owe' },
            money(h.transaction.amount),
          ]),
        });
      }
      blocks.push({
        type: 'note',
        tone: 'warn',
        text: 'Card figures come only from transactions recorded in LifeOS, not from your bank. No opening balance is assumed, so dues from before you started recording are not included. Limits used in the past are worked out with each card’s current limit, because earlier limits are not stored.',
      });
    }
    sections.push({
      id: 'cards',
      number: 3,
      title: 'Credit Card Health',
      question: 'How much did you use your cards, repay, and still owe?',
      intro: 'Card purchases are paid later through card bills, so they are kept apart from ordinary expenses. Paying a card bill lowers what you owe and is never counted as a second expense.',
      blocks,
    });
  }

  // ---- 4. Your financial habits --------------------------------------------------------
  {
    const blocks: ReportBlock[] = [{ type: 'insights', items: report.insights.habits }];
    if (ex.total > 0 && period.days <= 92) {
      blocks.push({
        type: 'chart',
        title: 'How much did you spend each day?',
        caption: 'Ordinary expenses on each day of the period.',
        chart: lineChart({ labels: ex.daily.map((d) => shortDay(d.date)), series: [{ name: 'Ordinary expenses', color: p.series.expenses, values: ex.daily.map((d) => d.amount) }], symbol, area: true, palette: p, width: chartWidth }),
        alt: ex.daily.filter((d) => d.amount > 0).map((d) => `${dayShort(d.date)}: ${money(d.amount)}`).join('; ') || 'No spending',
      });
    }
    if (ex.total > 0 && period.days >= 14) {
      blocks.push({
        type: 'chart',
        title: 'Which days of the week cost the most?',
        chart: columnChart({ labels: ex.weekdays.map((w) => w.label.slice(0, 3)), series: [{ name: 'Ordinary expenses', color: p.series.expenses, values: ex.weekdays.map((w) => w.amount) }], symbol, height: 180, palette: p, width: chartWidth }),
        alt: ex.weekdays.map((w) => `${w.label}: ${money(w.amount)} (${w.count})`).join('; '),
      });
    }
    if (multiMonth && hasData) {
      blocks.push({
        type: 'chart',
        title: 'Money in and money out, month by month',
        chart: columnChart({
          labels: cf.months.map((m) => m.label),
          series: [
            { name: 'Income', color: p.series.income, values: cf.months.map((m) => m.income) },
            { name: 'Ordinary expenses', color: p.series.expenses, values: cf.months.map((m) => m.expenses) },
            { name: 'Card bill payments', color: p.series.cardRepayments, values: cf.months.map((m) => m.cardBillPayments) },
          ],
          symbol,
          palette: p,
          width: chartWidth,
          valueLabels: cf.months.length <= 4,
        }),
        alt: cf.months.map((m) => `${m.label}: income ${money(m.income)}, expenses ${money(m.expenses)}, card bills ${money(m.cardBillPayments)}`).join('; '),
      });
      blocks.push({
        type: 'chart',
        title: 'How much was left over each month?',
        chart: columnChart({ labels: cf.months.map((m) => m.label), series: [{ name: 'Money left over', color: p.series.net, values: cf.months.map((m) => m.net) }], symbol, palette: p, width: chartWidth }),
        alt: cf.months.map((m) => `${m.label}: ${signed(m.net)}`).join('; '),
      });
      blocks.push({
        type: 'table',
        title: 'Month by month',
        columns: [{ label: 'Month', width: '*' }, { label: 'Income', align: 'right', width: 76 }, { label: 'Spent', align: 'right', width: 76 }, { label: 'Card bills', align: 'right', width: 70 }, { label: 'Left over', align: 'right', width: 80 }],
        rows: cf.months.map((m) => [
          m.complete ? m.label : { text: m.label, sub: 'Part of the month' },
          money(m.income),
          money(m.expenses),
          money(m.cardBillPayments),
          { text: signed(m.net), tone: m.net < 0 ? 'negative' : m.net > 0 ? 'positive' : undefined, bold: true },
        ]),
        footer: [{ text: 'Total', bold: true }, { text: money(cf.income), bold: true }, { text: money(cf.expenses), bold: true }, { text: money(cf.cardBillPayments), bold: true }, { text: signed(cf.net), bold: true }],
      });
    }
    sections.push({
      id: 'habits',
      number: 4,
      title: 'Your Financial Habits',
      question: 'When and how often do you spend, and how regularly does money come in?',
      blocks,
    });
  }

  // ---- 5. Trips ------------------------------------------------------------------------
  {
    const tr = report.trips;
    const blocks: ReportBlock[] = [];
    if (tr.rows.length === 0) {
      blocks.push({ type: 'note', tone: 'info', text: 'No trips overlap this period.' });
    } else {
      if (tr.highest) {
        const h = tr.highest;
        blocks.push({ type: 'lead', text: `${h.trip.title} cost the most in this period: ${money(h.periodSpending)}${h.topCategory ? `, mostly on ${h.topCategory.category} (${money(h.topCategory.amount)})` : ''}.` });
      }
      blocks.push({
        type: 'table',
        title: 'Trips in this period',
        columns: [{ label: 'Trip', width: '*' }, { label: 'Dates', width: 112 }, { label: 'In this period', align: 'right', width: 80 }, { label: 'Whole trip', align: 'right', width: 80 }],
        rows: tr.rows.map((r) => [
          { text: r.trip.title, bold: true, sub: [r.trip.location?.trim(), TRIP_LIFECYCLE_LABELS[r.lifecycle]].filter(Boolean).join(' · ') },
          { text: `${dayShort(r.trip.startDate)} –`, sub: r.trip.endDate ? `${dayShort(r.trip.endDate)} (${r.days} day${r.days === 1 ? '' : 's'})` : 'No end date yet' },
          money(r.periodSpending),
          { text: money(r.totalSpending), sub: `${money(r.averageDaily)} a day` },
        ]),
      });
      blocks.push({
        type: 'table',
        title: 'How trip spending in this period was paid',
        columns: [{ label: 'Trip', width: '*' }, { label: 'Cash', align: 'right', width: 70 }, { label: 'Online', align: 'right', width: 70 }, { label: 'Credit card', align: 'right', width: 70 }, { label: 'Not specified', align: 'right', width: 66 }],
        rows: tr.rows.map((r) => [r.trip.title, money(r.periodCash), money(r.periodOnline), money(r.periodCard), money(r.periodUnspecified)]),
      });
      if (tr.rows.filter((r) => r.periodSpending > 0).length >= 2) {
        blocks.push({
          type: 'chart',
          title: 'Which trip cost the most in this period?',
          chart: barList({ rows: tr.rows.map((r) => ({ label: r.trip.title, value: r.periodSpending })), money, color: p.series.net, palette: p, width: chartWidth }),
          alt: tr.rows.map((r) => `${r.trip.title}: ${money(r.periodSpending)}`).join('; '),
        });
      }
      const withCats = tr.rows.filter((x) => x.categories.length > 0);
      if (withCats.length > 0) {
        blocks.push({
          type: 'table',
          title: 'What trip money was spent on',
          columns: [{ label: 'Trip', width: 130 }, { label: 'Category', width: '*' }, { label: 'Amount', align: 'right', width: 86 }, { label: 'Share', align: 'right', width: 50 }],
          rows: withCats.flatMap((r) => r.categories.map((c, i): Cell[] => [i === 0 ? { text: r.trip.title, bold: true } : '', c.category, money(c.amount), percentText(c.percentage)])),
        });
      }
      if (tr.movements.length > 0) {
        blocks.push({
          type: 'table',
          title: 'Money moved within trips (not income or spending)',
          columns: [{ label: 'Date', width: 74 }, { label: 'Trip', width: 110 }, { label: 'What happened', width: '*' }, { label: 'Amount', align: 'right', width: 76 }],
          rows: tr.movements.map((mv) => [dayShort(mv.entry.date), mv.tripTitle, { text: mv.description, sub: mv.entry.note?.trim() || undefined }, money(mv.entry.amount)]),
        });
      }
    }
    sections.push({
      id: 'trips',
      number: 5,
      title: 'Trips and Travel Spending',
      question: 'How much did your trips cost?',
      intro: '"In this period" counts trip spending dated inside this report. "Whole trip" counts every expense of the trip. Card purchases count as trip spending; moving money between a trip’s cash and online balance is not spending.',
      blocks,
    });
  }

  // ---- 6. What changed -----------------------------------------------------------------
  {
    const blocks: ReportBlock[] = [{ type: 'insights', items: report.insights.changes }];
    if (hasPrev) {
      const rows: Cell[][] = [
        ['Income', money(cf.incomeComparison.previous), money(cf.income), changeCell(cf.incomeComparison, true)],
        ['Ordinary expenses', money(cf.expensesComparison.previous), money(cf.expenses), changeCell(cf.expensesComparison, false)],
        ['Money left over', signed(cf.netComparison.previous), signed(cf.net), changeCell(cf.netComparison, true)],
        ['Savings rate', rate(cf.previousSavingsRate), rate(cf.savingsRate), pointsCell(cf.savingsRate, cf.previousSavingsRate)],
      ];
      if (ex.dailyAverage !== null && ex.previousDailyAverage !== null) {
        const d = { current: ex.dailyAverage, previous: ex.previousDailyAverage, change: Math.round((ex.dailyAverage - ex.previousDailyAverage) * 100) / 100, changePct: ex.previousDailyAverage ? Math.round(((ex.dailyAverage - ex.previousDailyAverage) / ex.previousDailyAverage) * 1000) / 10 : null };
        rows.push(['Average daily spending', money(d.previous), money(d.current), changeCell(d, false)]);
      }
      if (cc.hasCards) {
        rows.push(['Card purchases', money(cc.purchasesComparison.previous), money(cc.purchasesComparison.current), changeCell(cc.purchasesComparison, null)]);
        rows.push(['Card bill repayments', money(cc.repaymentsComparison.previous), money(cc.repaymentsComparison.current), changeCell(cc.repaymentsComparison, null)]);
        if (cc.hasPreviousCardData) {
          rows.push([{ text: 'Card outstanding', sub: 'At the end of each period' }, money(cc.outstandingComparison.previous), money(cc.outstandingComparison.current), changeCell(cc.outstandingComparison, null)]);
          if (cc.utilizationPct !== null || cc.previousUtilizationPct !== null) {
            rows.push([{ text: 'Credit limit used', sub: 'With current limits' }, rate(cc.previousUtilizationPct), rate(cc.utilizationPct), pointsCell(cc.utilizationPct, cc.previousUtilizationPct)]);
          }
        }
      }
      blocks.push({
        type: 'table',
        title: 'Side by side',
        columns: [{ label: 'Measure', width: '*' }, { label: previous.kind === 'custom' ? 'Before' : previous.label, align: 'right', width: 86 }, { label: period.kind === 'custom' ? 'This period' : period.label, align: 'right', width: 86 }, { label: 'Difference', align: 'right', width: 96 }],
        rows,
      });
      blocks.push({
        type: 'chart',
        title: `This period next to ${prevName}`,
        chart: columnChart({
          labels: ['Income', 'Ordinary expenses', 'Card bills', 'Card purchases'],
          series: [
            { name: previous.kind === 'custom' ? 'Previous period' : previous.label, color: p.series.previous, values: [cf.incomeComparison.previous, cf.expensesComparison.previous, cc.repaymentsComparison.previous, cc.purchasesComparison.previous] },
            { name: period.kind === 'custom' ? 'This period' : period.label, color: p.series.income, values: [cf.income, cf.expenses, cf.cardBillPayments, cc.totals.purchases] },
          ],
          symbol,
          palette: p,
          width: chartWidth,
        }),
        alt: `Income ${money(cf.income)} (before ${money(cf.incomeComparison.previous)}); ordinary expenses ${money(cf.expenses)} (before ${money(cf.expensesComparison.previous)}); card bills ${money(cf.cardBillPayments)} (before ${money(cc.repaymentsComparison.previous)}); card purchases ${money(cc.totals.purchases)} (before ${money(cc.purchasesComparison.previous)})`,
      });
      const cats = ex.categoryChanges.slice(0, 8);
      if (cats.length > 0) {
        blocks.push({
          type: 'table',
          title: 'Spending by category: then and now',
          columns: [{ label: 'Category', width: '*' }, { label: 'Before', align: 'right', width: 86 }, { label: 'Now', align: 'right', width: 86 }, { label: 'Difference', align: 'right', width: 96 }],
          rows: cats.map((c) => [c.category, money(c.previous), money(c.current), changeCell(c, false)]),
        });
      }
    }
    sections.push({
      id: 'changes',
      number: 6,
      title: 'What Changed Compared With Last Period?',
      question: `How does ${period.label} compare with ${prevName}?`,
      intro: `Compared with ${previous.label}${previous.kind === 'custom' || period.kind === 'custom' ? '' : ` (${previous.rangeLabel})`}. Percentages are shown only when there was something to compare with.`,
      blocks,
    });
  }

  // ---- 7. Statement --------------------------------------------------------------------
  {
    const ld = report.ledger;
    const blocks: ReportBlock[] = [
      {
        type: 'table',
        title: 'Totals by type',
        columns: [{ label: 'Type', width: 120 }, { label: 'What it means', width: '*' }, { label: 'Count', align: 'right', width: 40 }, { label: 'Amount', align: 'right', width: 86 }],
        rows: ld.subtotals.map((s) => [{ text: s.label, bold: true }, { text: LEDGER_EFFECT_LABELS[s.kind], tone: 'muted' }, String(s.count), money(s.amount)]),
        footer: [{ text: 'All transactions', bold: true }, '', { text: String(ld.rows.length), bold: true }, ''],
      },
      {
        type: 'table',
        title: 'Checking whether all totals match',
        columns: [{ label: 'Figure', width: '*' }, { label: 'Statement', align: 'right', width: 86 }, { label: 'Report', align: 'right', width: 86 }, { label: 'Check', align: 'center', width: 58 }],
        rows: ld.reconciliation.map((l) => [
          l.label,
          l.isCount ? String(l.ledger) : l.signed ? signed(l.ledger) : money(l.ledger),
          l.isCount ? String(l.report) : l.signed ? signed(l.report) : money(l.report),
          { text: l.matches ? 'Matches' : 'Differs', tone: l.matches ? 'positive' : 'negative', bold: true },
        ]),
      },
    ];
    if (ld.rows.length === 0) {
      blocks.push({ type: 'note', tone: 'info', text: 'No transactions are recorded in this period.' });
    } else {
      blocks.push({ type: 'ledger', rows: ledgerView(ld.rows, money) });
    }
    if (report.trips.movements.length > 0) {
      blocks.push({ type: 'note', tone: 'info', text: `${report.trips.movements.length} movement${report.trips.movements.length === 1 ? '' : 's'} of money within trips (between a trip's cash and online balance) ${report.trips.movements.length === 1 ? 'is' : 'are'} listed in Section 5. They are not transactions and are not income or spending.` });
    }
    sections.push({
      id: 'statement',
      number: 7,
      title: 'Your Complete Transaction Statement',
      question: 'Every transaction in this period',
      intro: `All ${ld.rows.length} transaction${ld.rows.length === 1 ? '' : 's'} recorded for ${period.label} (${period.rangeLabel}), oldest first. + means money came in and − means money went out of your bank, UPI or cash. Card purchases and refunds change only what you owe on the card.`,
      appendix: true,
      blocks,
    });
  }

  return {
    brand: 'LifeOS',
    title: REPORT_TITLE,
    periodLabel: period.label,
    rangeLabel: period.rangeLabel,
    generatedLabel: generatedText(report.generatedAt),
    currencySymbol: symbol,
    transactionCount: report.transactionCount,
    hasData,
    mode,
    palette: p,
    sections,
  };
}

/** Statement rows ready to draw. Very long records continue on extra rows so no row is taller than a page. */
export function ledgerView(rows: readonly LedgerRow[], money: (v: number) => string): LedgerViewRow[] {
  const out: LedgerViewRow[] = [];
  for (const r of rows) {
    const details: LedgerDetail[] = [];
    if (r.counterparty) details.push({ label: r.counterpartyLabel, value: r.counterparty });
    details.push({ label: 'Category', value: r.category, inline: details.length > 0 });
    if (r.tripTitle) details.push({ label: 'Trip', value: r.tripDescription ? `${r.tripTitle} (${r.tripDescription})` : r.tripTitle, inline: true });
    if (r.notes) details.push({ label: 'Notes', value: r.notes, emphasis: 'note' });
    if (r.specialNotes) details.push({ label: 'Special notes', value: r.specialNotes, emphasis: 'special' });
    if (!r.notes) details.push({ label: 'Notes', value: r.notesPending ? 'not added yet (imported record)' : 'none recorded', emphasis: 'muted' });
    if (r.reference) details.push({ label: 'Ref', value: r.reference, emphasis: 'muted', inline: !r.notes });
    details.push({ label: 'ID', value: r.id, emphasis: 'muted', inline: !r.notes || !!r.reference });

    const amountText = r.kind === 'income' ? `+${money(r.amount)}` : r.kind === 'expense' || r.kind === 'card_repayment' ? `−${money(r.amount)}` : money(r.amount);
    const base: Omit<LedgerViewRow, 'serial' | 'continuation' | 'description' | 'details'> = {
      id: r.id,
      dateText: formatDateDisplay(r.date, true),
      timeText: r.time ? formatTime12(r.time) : 'Time not recorded',
      hasDescription: r.hasDescription,
      kind: r.kind,
      kindLabel: LEDGER_KIND_LABELS[r.kind],
      method: r.paymentMethod ? (r.kind === 'card_repayment' ? `Paid from ${r.paymentMethod}` : r.paymentMethod) : 'Method not recorded',
      card: r.cardName ?? '',
      amountText,
      effect: LEDGER_EFFECT_LABELS[r.kind],
    };

    // Pack the description and details into rows of at most LEDGER_ROW_CHARS characters.
    const pieces: LedgerDetail[] = [];
    for (const d of details) {
      const parts = splitLongText(d.value, LEDGER_ROW_CHARS - 40);
      parts.forEach((p, i) => pieces.push({ ...d, label: i === 0 ? d.label : `${d.label} (continued)`, value: p, inline: i === 0 ? d.inline : false }));
    }
    const descParts = splitLongText(r.description, LEDGER_ROW_CHARS - 100);
    const chunks: { description: string; details: LedgerDetail[] }[] = descParts.map((d) => ({ description: d, details: [] }));
    let current = chunks[chunks.length - 1];
    let used = current.description.length;
    for (const p of pieces) {
      const size = p.label.length + p.value.length + 2;
      if (used + size > LEDGER_ROW_CHARS && current.details.length > 0) {
        current = { description: '', details: [] };
        chunks.push(current);
        used = 0;
      }
      current.details.push(current.details.length === 0 ? { ...p, inline: false } : p);
      used += size;
    }
    chunks.forEach((c, i) => {
      out.push({
        ...base,
        serial: i === 0 ? String(r.serial) : '',
        continuation: i > 0,
        description: i === 0 ? c.description : c.description || `${r.description.slice(0, 60)}${r.description.length > 60 ? '…' : ''} (continued)`,
        details: c.details,
      });
    });
  }
  return out;
}

