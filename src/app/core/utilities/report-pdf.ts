/**
 * Turns the report document into a pdfmake document definition: A4
 * portrait, the report's theme palette on every page (background, cards,
 * text, tables, charts), a running header with the report period (from page
 * 2), "Page X of Y" in every footer, charts as vector SVG, and a statement
 * table whose header repeats on every page and whose rows are never split.
 *
 * Pure: it only builds a plain object. The PDF itself is produced locally by
 * pdfmake (see report-pdf.renderer.ts); nothing is uploaded anywhere.
 */
import type { Cell, CardTile, CellTone, FlowRow, KpiItem, LedgerViewRow, ReportBlock, ReportDocument, ReportSection, TableColumn } from './report-document';
import { ledgerLines } from './report-document';
import type { Direction, Insight } from './financial-report';
import type { ReportPalette } from './report-theme';

/** A pdfmake content node (kept loose: pdfmake accepts plain objects). */
export type PdfNode = Record<string, unknown> | string | PdfNode[];

export interface PdfDocDefinition {
  pageSize: 'A4';
  pageOrientation: 'portrait';
  pageMargins: [number, number, number, number];
  info: Record<string, string>;
  defaultStyle: Record<string, unknown>;
  styles: Record<string, Record<string, unknown>>;
  background: (currentPage: number, pageSize: { width: number; height: number }) => PdfNode;
  header: (currentPage: number, pageCount: number) => PdfNode | null;
  footer: (currentPage: number, pageCount: number) => PdfNode;
  pageBreakBefore: (node: PdfNodeInfo, nodes: { getFollowingNodesOnPage: () => PdfNodeInfo[] }) => boolean;
  content: PdfNode[];
}

export interface PdfNodeInfo {
  id?: string;
  headlineLevel?: number;
  pageNumbers?: number[];
}

export const PDF_PAGE_WIDTH = 595.28;
export const PDF_PAGE_HEIGHT = 841.89;
export const PDF_MARGIN_X = 40;
export const PDF_CONTENT_WIDTH = PDF_PAGE_WIDTH - PDF_MARGIN_X * 2;

type Layout = Record<string, unknown>;

function toneColor(p: ReportPalette, tone: CellTone | undefined): string | undefined {
  switch (tone) {
    case 'positive':
      return p.positive;
    case 'negative':
      return p.negative;
    case 'muted':
      return p.muted;
    case 'card':
      return p.card;
    case 'warning':
      return p.warning;
    default:
      return undefined;
  }
}

function kindColor(p: ReportPalette, kind: LedgerViewRow['kind']): string {
  return kind === 'income' ? p.positive : kind === 'expense' ? p.negative : kind === 'card_repayment' ? p.warning : p.card;
}

function insightColor(p: ReportPalette, tone: Insight['tone']): string {
  return tone === 'positive' ? p.positive : tone === 'negative' ? p.negative : tone === 'attention' ? p.warning : tone === 'unavailable' ? p.muted : p.brand;
}

/** A small up / down triangle (or a flat bar): Roboto has no arrow glyphs, so it is drawn. */
function marker(direction: Direction, color: string, size = 7): PdfNode {
  const w = size;
  const h = size * 0.85;
  if (direction === 'flat') return { canvas: [{ type: 'rect', x: 0, y: h / 2 - 1, w, h: 2, color }], width: w };
  const pts = direction === 'up'
    ? [{ x: 0, y: h }, { x: w / 2, y: 0 }, { x: w, y: h }]
    : [{ x: 0, y: 0 }, { x: w / 2, y: h }, { x: w, y: 0 }];
  return { canvas: [{ type: 'polyline', points: pts, closePath: true, color, lineColor: color }], width: w };
}

/** Text with a direction marker before it. */
function withMarker(direction: Direction | undefined, color: string | undefined, text: PdfNode, align: 'left' | 'right' | 'center', markerColor: string): PdfNode {
  if (!direction) return text;
  const textNode = typeof text === 'string' ? { text, color } : text;
  const cols: PdfNode[] = [{ ...marker(direction, markerColor) as Record<string, unknown>, margin: [0, 2.5, 0, 0] }, { ...(textNode as Record<string, unknown>), width: 'auto' }];
  if (align === 'right') cols.unshift({ text: '', width: '*' });
  return { columns: cols, columnGap: 3 };
}

function cell(p: ReportPalette, c: Cell, align: TableColumn['align'] = 'left'): PdfNode {
  if (typeof c === 'string') return { text: c, alignment: align, color: p.ink };
  const color = toneColor(p, c.tone) ?? p.ink;
  const main: Record<string, unknown> = { text: c.text, alignment: align, bold: !!c.bold, color };
  const top = withMarker(c.direction, color, main, align ?? 'left', c.tone && c.tone !== 'muted' ? color : p.muted);
  if (!c.sub) return top;
  return { stack: [top, { text: c.sub, fontSize: 7, color: p.muted, alignment: align }] };
}

function zebra(p: ReportPalette): Layout {
  return {
    hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0 : 0.6),
    vLineWidth: () => 0,
    hLineColor: () => p.border,
    fillColor: (row: number) => (row === 0 ? p.head : row % 2 === 0 ? p.surfaceAlt : p.surface),
    paddingLeft: () => 6,
    paddingRight: () => 6,
    paddingTop: () => 4.5,
    paddingBottom: () => 4.5,
  };
}

/** A single-cell table used as a card: filled, padded, no borders. */
function box(content: PdfNode, fill: string, opts: { pad?: number; accent?: string; margin?: number[]; unbreakable?: boolean } = {}): PdfNode {
  const pad = opts.pad ?? 10;
  return {
    table: { widths: ['*'], body: [[{ stack: Array.isArray(content) ? content : [content], fillColor: fill }]] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i: number) => (opts.accent && i === 0 ? 3 : 0),
      vLineColor: () => opts.accent ?? fill,
      paddingLeft: () => pad,
      paddingRight: () => pad,
      paddingTop: () => pad * 0.8,
      paddingBottom: () => pad * 0.8,
    },
    margin: opts.margin ?? [0, 0, 0, 10],
    ...(opts.unbreakable === false ? {} : { unbreakable: true }),
  };
}

function table(p: ReportPalette, block: Extract<ReportBlock, { type: 'table' }>): PdfNode {
  const head = block.columns.map((col) => ({ text: col.label, bold: true, fontSize: 8, color: p.ink, alignment: col.align ?? 'left' }));
  const body: PdfNode[][] = [head];
  if (block.rows.length === 0) {
    body.push([{ text: block.empty ?? 'Nothing to show.', colSpan: block.columns.length, color: p.muted, italics: true }, ...block.columns.slice(1).map(() => '')]);
  } else {
    for (const row of block.rows) body.push(row.map((c, i) => cell(p, c, block.columns[i]?.align)));
    if (block.footer) body.push(block.footer.map((c, i) => cell(p, c, block.columns[i]?.align)));
  }
  const node: PdfNode = {
    table: { headerRows: 1, dontBreakRows: true, keepWithHeaderRows: 1, widths: block.columns.map((c) => c.width ?? '*'), body },
    layout: zebra(p),
    fontSize: 8.5,
    margin: [0, 0, 0, 12],
  };
  return block.title ? [{ text: block.title, style: 'h3', headlineLevel: 2 }, node] : node;
}

function kpiCard(p: ReportPalette, k: KpiItem): PdfNode {
  const accent = k.accent === 'income' ? p.series.income : k.accent === 'expense' ? p.series.expenses : k.accent === 'card' ? p.series.cardPurchases : k.accent === 'net' ? p.series.net : p.series.previous;
  const valueColor = k.valueTone === 'positive' ? p.positive : k.valueTone === 'negative' ? p.negative : p.ink;
  const trendColor = k.trend ? (k.trend.tone === 'positive' ? p.positive : k.trend.tone === 'negative' ? p.negative : p.muted) : p.muted;
  return {
    stack: [
          { canvas: [{ type: 'rect', x: 0, y: 0, w: 24, h: 3, r: 1.5, color: accent }], margin: [0, 0, 0, 5] },
          { text: k.label, fontSize: 7.5, bold: true, color: p.muted },
          { text: k.value, fontSize: 15, bold: true, color: valueColor, margin: [0, 2, 0, 2] },
          ...(k.meter ? [{ svg: k.meter.chart.svg, width: 100, height: (k.meter.chart.height * 100) / k.meter.chart.width, margin: [0, 1, 0, 3] }] : []),
          { text: k.explain, fontSize: 7.5, color: p.muted, lineHeight: 1.2 },
          ...(k.trend ? [{ ...(withMarker(k.trend.direction, trendColor, { text: k.trend.text, fontSize: 7.5, color: trendColor, bold: true }, 'left', trendColor) as Record<string, unknown>), margin: [0, 4, 0, 0] }] : []),
    ],
  };
}

/**
 * A row of tiles as one table, so every tile in the row has the same height.
 * The gaps between tiles are vertical lines in the page colour.
 */
function tileRow(p: ReportPalette, tiles: PdfNode[], perRow: number, pad: number): PdfNode {
  const cells: PdfNode[] = tiles.map((t) => ({ ...(t as Record<string, unknown>), fillColor: p.surface }));
  while (cells.length < perRow) cells.push({ text: '', fillColor: p.page });
  return {
    table: { widths: Array.from({ length: perRow }, () => '*'), body: [cells] },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i: number) => (i === 0 || i === perRow ? 0 : 8),
      vLineColor: () => p.page,
      paddingLeft: () => pad,
      paddingRight: () => pad,
      paddingTop: () => pad,
      paddingBottom: () => pad,
    },
    margin: [0, 0, 0, 8],
    unbreakable: true,
  };
}

function kpis(p: ReportPalette, items: KpiItem[], perRow: number): PdfNode {
  const rows: PdfNode[] = [];
  for (let i = 0; i < items.length; i += perRow) {
    rows.push(tileRow(p, items.slice(i, i + perRow).map((k) => kpiCard(p, k)), perRow, 9));
  }
  return { stack: rows, margin: [0, 0, 0, 4] };
}

function summary(p: ReportPalette, lines: string[]): PdfNode {
  return box({ text: lines.join(' '), fontSize: 10, color: p.ink, lineHeight: 1.35 }, p.brandSoft, { accent: p.brand, pad: 11, margin: [0, 2, 0, 12] });
}

function flow(p: ReportPalette, b: { title: string; rows: FlowRow[]; footnote?: string }): PdfNode {
  const body = b.rows.map((r) => [
    { text: r.op, bold: true, fontSize: 11, color: r.total ? p.ink : p.muted, alignment: 'center' },
    { stack: [{ text: r.label, bold: !!r.total, fontSize: 9, color: p.ink }, ...(r.explain ? [{ text: r.explain, fontSize: 7.5, color: p.muted }] : [])] },
    { text: r.amount, bold: true, fontSize: r.total ? 11 : 9.5, color: p.ink, alignment: 'right' },
  ]);
  return {
    stack: [
      { text: b.title, style: 'h3' },
      {
        table: { widths: [16, '*', 'auto'], body },
        layout: {
          hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === node.table.body.length - 1 ? 1 : 0),
          vLineWidth: () => 0,
          hLineColor: () => p.border,
          fillColor: () => p.surface,
          paddingLeft: () => 8,
          paddingRight: () => 8,
          paddingTop: () => 5,
          paddingBottom: () => 5,
        },
      },
      ...(b.footnote ? [{ text: b.footnote, fontSize: 7.5, color: p.muted, margin: [0, 4, 0, 0] }] : []),
    ],
    unbreakable: true,
    margin: [0, 0, 0, 12],
  };
}

function note(p: ReportPalette, text: string, tone: 'info' | 'warn'): PdfNode {
  return box({ text, fontSize: 8, color: p.ink, lineHeight: 1.25 }, tone === 'warn' ? p.warningSoft : p.brandSoft, { accent: tone === 'warn' ? p.warning : p.brand, pad: 9, margin: [0, 0, 0, 12] });
}

function insights(p: ReportPalette, items: Insight[]): PdfNode {
  if (items.length === 0) return { text: 'Nothing to report here for this period.', color: p.muted, margin: [0, 0, 0, 10] };
  return {
    table: {
      widths: [12, '*'],
      dontBreakRows: true,
      body: items.map((o) => {
        const color = insightColor(p, o.tone);
        const mark = o.direction && o.direction !== 'flat'
          ? { ...(marker(o.direction, color, 8) as Record<string, unknown>), margin: [0, 3, 0, 0] }
          : { canvas: [{ type: 'ellipse', x: 4, y: 4, r1: 3.5, r2: 3.5, color: o.tone === 'unavailable' ? p.surface : color, lineColor: color, lineWidth: 1.2 }], margin: [0, 3, 0, 0] };
        return [
          mark,
          { stack: [{ text: o.title, bold: true, fontSize: 9.5, color: p.ink }, { text: o.detail, fontSize: 8, color: p.muted, margin: [0, 1.5, 0, 0], lineHeight: 1.2 }] },
        ];
      }),
    },
    layout: {
      hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0 : 0.6),
      hLineColor: () => p.border,
      vLineWidth: () => 0,
      fillColor: () => p.surface,
      paddingLeft: (i: number) => (i === 0 ? 10 : 4),
      paddingRight: () => 10,
      paddingTop: () => 7,
      paddingBottom: () => 7,
    },
    margin: [0, 0, 0, 12],
  };
}

function chart(p: ReportPalette, block: Extract<ReportBlock, { type: 'chart' }>): PdfNode {
  const inner = PDF_CONTENT_WIDTH - 20;
  const width = Math.min(inner, block.chart.width);
  return box(
    [
      { text: block.title, fontSize: 10.5, bold: true, color: p.ink, margin: [0, 0, 0, 4] },
      { svg: block.chart.svg, width, height: (block.chart.height * width) / block.chart.width },
      ...(block.caption ? [{ text: block.caption, fontSize: 7.5, color: p.muted, margin: [0, 3, 0, 0] }] : []),
    ],
    p.surface,
    { pad: 10, margin: [0, 0, 0, 12] },
  );
}

function cardTile(p: ReportPalette, c: CardTile): PdfNode {
  return {
    stack: [
          { text: c.name, fontSize: 10.5, bold: true, color: p.ink },
          ...(c.status ? [{ text: c.status, fontSize: 7.5, color: p.muted }] : []),
          {
            columns: c.metrics.map((m) => ({ stack: [{ text: m.label, fontSize: 7, color: p.muted }, { text: m.value, fontSize: 9.5, bold: true, color: toneColor(p, m.tone) ?? p.ink }] })),
            columnGap: 6,
            margin: [0, 6, 0, 5],
          },
          ...(c.utilization.chart ? [{ svg: c.utilization.chart.svg, width: 220, height: (c.utilization.chart.height * 220) / c.utilization.chart.width }] : []),
          { text: c.utilization.text, fontSize: 8, bold: true, color: c.utilization.over ? p.negative : p.ink, margin: [0, 3, 0, 5] },
          { text: c.activity.flatMap((a, i) => [...(i > 0 ? [{ text: '   ' }] : []), { text: `${a.label} `, color: p.muted }, { text: a.value, bold: true, color: p.ink }]), fontSize: 8 },
          { text: c.comparison, fontSize: 7.5, color: p.muted, margin: [0, 4, 0, 0] },
    ],
  };
}

function cardTiles(p: ReportPalette, items: CardTile[]): PdfNode {
  const rows: PdfNode[] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(tileRow(p, items.slice(i, i + 2).map((c) => cardTile(p, c)), 2, 10));
  }
  return { stack: rows, margin: [0, 0, 0, 6] };
}

/** The statement table: header repeated on every page, no row split across pages. */
export function ledgerTable(p: ReportPalette, rows: readonly LedgerViewRow[]): PdfNode {
  const head = ['#', 'Date & time', 'Transaction details', 'Type & method', 'Amount'].map((label, i) => ({
    text: label,
    bold: true,
    fontSize: 8,
    color: p.ink,
    alignment: i === 4 ? 'right' : 'left',
  }));
  const body: PdfNode[][] = [head];
  rows.forEach((r, index) => {
    const details: PdfNode[] = [
      r.continuation && !r.description
        ? ''
        : { text: r.description, bold: r.hasDescription, italics: !r.hasDescription, color: r.hasDescription ? p.ink : p.muted, fontSize: 8.5 },
      ...ledgerLines(r.details).map((line) => ({
        text: line.flatMap((d, i) => [
          ...(i > 0 ? [{ text: '  ·  ', color: p.muted }] : []),
          { text: `${d.label}: `, bold: true, color: p.muted },
          { text: d.value, color: d.emphasis === 'muted' ? p.muted : d.emphasis === 'special' ? p.warning : p.ink, italics: d.emphasis === 'note' },
        ]),
        fontSize: 7.5,
        margin: [0, 1.5, 0, 0],
      })),
    ];
    const kc = kindColor(p, r.kind);
    body.push([
      { text: r.serial, fontSize: 7.5, color: p.muted, id: `ledger-${index}` },
      r.continuation
        ? { text: 'continued', fontSize: 7, color: p.muted, italics: true }
        : { stack: [{ text: r.dateText, fontSize: 8, color: p.ink }, { text: r.timeText, fontSize: 7.5, color: p.muted }] },
      { stack: details },
      r.continuation
        ? ''
        : {
            stack: [
              { text: r.kindLabel, bold: true, fontSize: 8, color: kc },
              { text: r.method, fontSize: 7.5, color: p.ink },
              ...(r.card ? [{ text: `Card: ${r.card}`, fontSize: 7.5, color: p.ink }] : []),
            ],
          },
      r.continuation
        ? ''
        : {
            stack: [
              { text: r.amountText, bold: true, fontSize: 9, color: kc, alignment: 'right' },
              { text: r.effect, fontSize: 6.5, color: p.muted, alignment: 'right' },
            ],
          },
    ]);
  });

  let shade = false;
  const fills: string[] = [p.head];
  rows.forEach((r) => {
    if (!r.continuation) shade = !shade;
    fills.push(shade ? p.surface : p.surfaceAlt);
  });

  return {
    table: { headerRows: 1, dontBreakRows: true, widths: [20, 62, '*', 92, 80], body },
    layout: {
      hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0 : i === 1 ? 0.8 : rows[i - 1]?.continuation ? 0 : 0.5),
      vLineWidth: () => 0,
      hLineColor: () => p.border,
      fillColor: (row: number) => fills[row] ?? p.surface,
      paddingLeft: () => 4,
      paddingRight: () => 4,
      paddingTop: () => 4,
      paddingBottom: () => 4,
    },
    margin: [0, 4, 0, 8],
  };
}

function block(p: ReportPalette, b: ReportBlock): PdfNode {
  switch (b.type) {
    case 'kpis':
      return kpis(p, b.items, b.perRow);
    case 'summary':
      return summary(p, b.lines);
    case 'lead':
      return { text: b.text, fontSize: 10.5, bold: true, color: p.ink, margin: [0, 0, 0, 10], lineHeight: 1.25 };
    case 'flow':
      return flow(p, b);
    case 'subheading':
      return { text: b.text, fontSize: 12.5, bold: true, color: p.ink, margin: [0, 6, 0, 8], headlineLevel: 2 };
    case 'paragraph':
      return { text: b.text, fontSize: 9, color: p.ink, margin: [0, 0, 0, 10], lineHeight: 1.3 };
    case 'note':
      return note(p, b.text, b.tone);
    case 'chart':
      return chart(p, b);
    case 'table':
      return table(p, b);
    case 'insights':
      return insights(p, b.items);
    case 'cards':
      return cardTiles(p, b.items);
    case 'ledger':
      return [{ text: 'All transactions', style: 'h3', headlineLevel: 2 }, ledgerTable(p, b.rows)];
  }
}

function sectionHeading(p: ReportPalette, s: ReportSection, first: boolean): PdfNode {
  return {
    stack: [
      { text: s.appendix ? `APPENDIX · SECTION ${s.number}` : `SECTION ${s.number}`, fontSize: 7.5, bold: true, color: p.brand, characterSpacing: 1.2 },
      { text: s.title, fontSize: 18, bold: true, color: p.ink, margin: [0, 1, 0, 1] },
      { text: s.question, fontSize: 9.5, color: p.muted, margin: [0, 0, 0, 5] },
      { canvas: [{ type: 'rect', x: 0, y: 0, w: PDF_CONTENT_WIDTH, h: 1.2, color: p.border }] },
      ...(s.intro ? [{ text: s.intro, fontSize: 8.5, color: p.muted, margin: [0, 6, 0, 0], lineHeight: 1.25 }] : []),
    ],
    margin: [0, first ? 0 : 14, 0, 12],
    headlineLevel: 1,
    unbreakable: true,
    ...(s.appendix ? { pageBreak: 'before' } : {}),
  };
}

function titleBlock(p: ReportPalette, doc: ReportDocument): PdfNode {
  return box(
    [
      {
        columns: [
          { text: [{ text: 'Life', color: p.ink }, { text: 'OS', color: p.brand }], fontSize: 13, bold: true, width: '*' },
          { text: `Generated ${doc.generatedLabel}`, fontSize: 7.5, color: p.muted, alignment: 'right', width: 'auto', margin: [0, 3, 0, 0] },
        ],
      },
      { canvas: [{ type: 'rect', x: 0, y: 0, w: 40, h: 3, r: 1.5, color: p.brand }], margin: [0, 8, 0, 8] },
      { text: doc.title, fontSize: 21, bold: true, color: p.ink },
      { text: doc.periodLabel, fontSize: 13, bold: true, color: p.brand, margin: [0, 3, 0, 1] },
      { text: `${doc.rangeLabel}  ·  ${doc.transactionCount} transaction${doc.transactionCount === 1 ? '' : 's'} recorded`, fontSize: 8.5, color: p.muted },
    ],
    p.surface,
    { pad: 16, margin: [0, 0, 0, 14] },
  );
}

export function buildReportPdf(doc: ReportDocument): PdfDocDefinition {
  const p = doc.palette;
  const content: PdfNode[] = [titleBlock(p, doc)];
  doc.sections.forEach((s, i) => {
    content.push(sectionHeading(p, s, i === 0));
    for (const b of s.blocks) content.push(block(p, b));
  });

  const headerText = `${doc.periodLabel}  ·  ${doc.rangeLabel}`;
  return {
    pageSize: 'A4',
    pageOrientation: 'portrait',
    pageMargins: [PDF_MARGIN_X, 56, PDF_MARGIN_X, 48],
    info: {
      title: `LifeOS ${doc.title} - ${doc.periodLabel}`,
      author: 'LifeOS',
      subject: `${doc.title} for ${doc.rangeLabel}`,
      creator: 'LifeOS',
      producer: 'LifeOS',
    },
    defaultStyle: { font: 'Roboto', fontSize: 9, color: p.ink, lineHeight: 1.2 },
    styles: {
      h3: { fontSize: 10.5, bold: true, color: p.ink, margin: [0, 4, 0, 6] },
    },
    // The theme's page colour on every page, so a dark report is dark everywhere (not white margins).
    background: (_page: number, size: { width: number; height: number }) => ({
      canvas: [{ type: 'rect', x: 0, y: 0, w: size?.width ?? PDF_PAGE_WIDTH, h: size?.height ?? PDF_PAGE_HEIGHT, color: p.page }],
    }),
    header: (currentPage: number) =>
      currentPage === 1
        ? null
        : {
            margin: [PDF_MARGIN_X, 22, PDF_MARGIN_X, 0],
            stack: [
              {
                columns: [
                  { text: [{ text: 'LifeOS', bold: true, color: p.brand }, { text: `  ${doc.title}`, color: p.muted }], fontSize: 8 },
                  { text: headerText, fontSize: 8, color: p.muted, alignment: 'right' },
                ],
              },
              { canvas: [{ type: 'line', x1: 0, y1: 4, x2: PDF_CONTENT_WIDTH, y2: 4, lineWidth: 0.6, lineColor: p.border }] },
            ],
          },
    footer: (currentPage: number, pageCount: number) => ({
      margin: [PDF_MARGIN_X, 16, PDF_MARGIN_X, 0],
      columns: [
        { text: `Generated ${doc.generatedLabel} · From transactions recorded in LifeOS`, fontSize: 7, color: p.muted },
        { text: `Page ${currentPage} of ${pageCount}`, fontSize: 7.5, color: p.muted, alignment: 'right', width: 80 },
      ],
    }),
    // Keeps a heading with the content after it instead of leaving it alone at the foot of a page.
    pageBreakBefore: (node, nodes) => !!node.headlineLevel && nodes.getFollowingNodesOnPage().length === 0,
    content,
  };
}
