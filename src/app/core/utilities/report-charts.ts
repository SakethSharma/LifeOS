/**
 * Static SVG charts for the Personal Financial Health Report. The same SVG
 * string is drawn on screen (as an image) and in the PDF (as vector
 * graphics), so the two match. Only basic SVG is used (rect, path, line,
 * circle, text with explicit positions) so every renderer draws it the same.
 *
 * Every chart is drawn for one theme palette (report-theme.ts): background,
 * grid, axis and text colours come from it, so charts follow the selected
 * light or dark theme. Text always uses the palette's text inks, never a
 * series colour; series colours are assigned by entity in a fixed order.
 * Values are printed next to bars, so no figure depends on colour alone.
 */
import { REPORT_PALETTES, type ReportPalette } from './report-theme';

const FONT = 'Roboto, Helvetica, Arial, sans-serif';

export interface ChartSeries {
  name: string;
  color: string;
  values: number[];
}

export interface ChartSvg {
  svg: string;
  width: number;
  height: number;
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Rough text width for Roboto at a size (used only to fit and shorten labels). */
export function textWidth(text: string, size: number): number {
  return text.length * size * 0.56;
}

/** Shortens text to fit a width, ending with "…". */
export function fitText(text: string, size: number, maxWidth: number): string {
  if (textWidth(text, size) <= maxWidth) return text;
  const chars = Math.max(1, Math.floor(maxWidth / (size * 0.56)) - 1);
  return `${text.slice(0, chars).trimEnd()}…`;
}

const n = (v: number) => (Math.round(v * 100) / 100).toString();

interface TextOpts {
  size?: number;
  anchor?: 'start' | 'middle' | 'end';
  color: string;
  weight?: 'normal' | 'bold';
}

function text(x: number, y: number, value: string, opts: TextOpts): string {
  const size = opts.size ?? 10;
  return `<text x="${n(x)}" y="${n(y)}" font-family="${FONT}" font-size="${size}" fill="${opts.color}" text-anchor="${opts.anchor ?? 'start'}"${opts.weight === 'bold' ? ' font-weight="bold"' : ''}>${escapeXml(value)}</text>`;
}

function line(x1: number, y1: number, x2: number, y2: number, color: string, width = 1): string {
  return `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="${color}" stroke-width="${width}"/>`;
}

/** A bar with its data end rounded (4px) and the baseline end square. */
function bar(x: number, yTop: number, w: number, h: number, color: string, down = false): string {
  if (h <= 0 || w <= 0) return '';
  const r = Math.min(4, w / 2, h);
  const y = yTop;
  if (!down) {
    return `<path d="M${n(x)} ${n(y + h)} L${n(x)} ${n(y + r)} Q${n(x)} ${n(y)} ${n(x + r)} ${n(y)} L${n(x + w - r)} ${n(y)} Q${n(x + w)} ${n(y)} ${n(x + w)} ${n(y + r)} L${n(x + w)} ${n(y + h)} Z" fill="${color}"/>`;
  }
  return `<path d="M${n(x)} ${n(y)} L${n(x + w)} ${n(y)} L${n(x + w)} ${n(y + h - r)} Q${n(x + w)} ${n(y + h)} ${n(x + w - r)} ${n(y + h)} L${n(x + r)} ${n(y + h)} Q${n(x)} ${n(y + h)} ${n(x)} ${n(y + h - r)} Z" fill="${color}"/>`;
}

function wrap(width: number, height: number, body: string, p: ReportPalette): ChartSvg {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect x="0" y="0" width="${width}" height="${height}" fill="${p.surface}"/>${body}</svg>`;
  return { svg, width, height };
}

/** Compact money for axes and bar labels: Indian lakh/crore for ₹, K/M/B otherwise. */
export function compactMoney(value: number, symbol: string): string {
  const sign = value < 0 ? '−' : '';
  const abs = Math.abs(value);
  const fmt = (v: number, unit: string) => `${sign}${symbol}${Number(v.toFixed(v >= 100 ? 0 : 1))}${unit}`;
  if (symbol === '₹') {
    if (abs >= 1e7) return fmt(abs / 1e7, 'Cr');
    if (abs >= 1e5) return fmt(abs / 1e5, 'L');
  } else {
    if (abs >= 1e9) return fmt(abs / 1e9, 'B');
    if (abs >= 1e6) return fmt(abs / 1e6, 'M');
  }
  if (abs >= 1e3) return fmt(abs / 1e3, 'K');
  return `${sign}${symbol}${Number(abs.toFixed(abs >= 100 ? 0 : 2))}`;
}

/** Evenly spaced "nice" axis ticks covering [min, max] (min ≤ 0 ≤ max). */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (max <= min) return [0, 1];
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v < max + step * 0.999; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return ticks;
}

function legend(series: { name: string; color: string }[], x: number, y: number, maxWidth: number, p: ReportPalette): { svg: string; height: number } {
  let cx = x;
  let cy = y;
  let out = '';
  for (const s of series) {
    const w = 16 + textWidth(s.name, 10) + 16;
    if (cx + w > x + maxWidth && cx > x) {
      cx = x;
      cy += 16;
    }
    out += `<rect x="${n(cx)}" y="${n(cy - 9)}" width="10" height="10" rx="2" fill="${s.color}"/>`;
    out += text(cx + 15, cy, s.name, { size: 10, color: p.ink });
    cx += w;
  }
  return { svg: out, height: cy - y + 16 };
}

export interface ColumnChartOptions {
  labels: string[];
  series: ChartSeries[];
  symbol: string;
  palette?: ReportPalette;
  width?: number;
  height?: number;
  /** Print each bar's value above it (only when there is room). Default true. */
  valueLabels?: boolean;
}

/**
 * Grouped columns over categories (months, weekdays, measures). Handles
 * negative values (e.g. a month where more went out than came in) below the zero line.
 */
export function columnChart(o: ColumnChartOptions): ChartSvg {
  const p = o.palette ?? REPORT_PALETTES.light;
  const width = o.width ?? 515;
  const height = o.height ?? 200;
  const leg = o.series.length >= 2 ? legend(o.series, 50, 14, width - 60, p) : { svg: '', height: 0 };
  const top = 18 + leg.height + 4;
  const bottom = height - 26;
  const left = 50;
  const right = width - 8;

  const all = o.series.flatMap((s) => s.values);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all, 0) || 1);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);

  let body = leg.svg;
  for (const t of ticks) {
    body += line(left, y(t), right, y(t), t === 0 ? p.axis : p.grid, 1);
    body += text(left - 6, y(t) + 3.5, compactMoney(t, o.symbol), { size: 9, anchor: 'end', color: p.muted });
  }

  const groups = Math.max(1, o.labels.length);
  const slot = (right - left) / groups;
  const k = o.series.length;
  const gap = 2;
  const groupWidth = Math.min(slot * 0.72, k * 34);
  const barWidth = Math.max(1, (groupWidth - gap * (k - 1)) / k);
  const every = Math.max(1, Math.ceil((textWidth('Mmm 0000', 9) + 6) / slot));
  const showValues = (o.valueLabels ?? true) && barWidth >= textWidth('₹00.0K', 8.5) - 2;

  o.labels.forEach((label, i) => {
    const gx = left + slot * i + (slot - groupWidth) / 2;
    o.series.forEach((s, j) => {
      const v = s.values[i] ?? 0;
      if (v === 0) return;
      const x = gx + j * (barWidth + gap);
      body += v > 0 ? bar(x, y(v), barWidth, y(0) - y(v), s.color) : bar(x, y(0), barWidth, y(v) - y(0), s.color, true);
      if (showValues) {
        const ty = v > 0 ? y(v) - 4 : y(v) + 11;
        body += text(x + barWidth / 2, ty, compactMoney(v, o.symbol), { size: 8.5, anchor: 'middle', color: p.ink });
      }
    });
    if (i % every === 0) body += text(left + slot * i + slot / 2, height - 9, fitText(label, 9, slot * every - 4), { size: 9, anchor: 'middle', color: p.muted });
  });

  return wrap(width, height, body, p);
}

export interface LineChartOptions {
  labels: string[];
  series: ChartSeries[];
  symbol: string;
  palette?: ReportPalette;
  width?: number;
  height?: number;
  /** Fill under the first series. */
  area?: boolean;
}

/** Lines over an ordered axis (days). */
export function lineChart(o: LineChartOptions): ChartSvg {
  const p = o.palette ?? REPORT_PALETTES.light;
  const width = o.width ?? 515;
  const height = o.height ?? 175;
  const leg = o.series.length >= 2 ? legend(o.series, 50, 14, width - 60, p) : { svg: '', height: 0 };
  const top = 14 + leg.height;
  const bottom = height - 26;
  const left = 50;
  const right = width - 10;
  const all = o.series.flatMap((s) => s.values);
  const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all) || 1);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const count = Math.max(1, o.labels.length);
  const x = (i: number) => (count === 1 ? (left + right) / 2 : left + ((right - left) * i) / (count - 1));
  const y = (v: number) => bottom - ((v - lo) / (hi - lo)) * (bottom - top);

  let body = leg.svg;
  for (const t of ticks) {
    body += line(left, y(t), right, y(t), t === 0 ? p.axis : p.grid);
    body += text(left - 6, y(t) + 3.5, compactMoney(t, o.symbol), { size: 9, anchor: 'end', color: p.muted });
  }

  o.series.forEach((s, si) => {
    const pts = s.values.map((v, i) => `${n(x(i))} ${n(y(v))}`);
    if (pts.length === 0) return;
    if (o.area && si === 0 && pts.length > 1) {
      body += `<path d="M${n(x(0))} ${n(y(0))} L${pts.join(' L')} L${n(x(pts.length - 1))} ${n(y(0))} Z" fill="${s.color}" fill-opacity="${p.mode === 'dark' ? 0.22 : 0.14}"/>`;
    }
    if (pts.length > 1) body += `<path d="M${pts.join(' L')}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (s.values.length <= 35) {
      s.values.forEach((v, i) => {
        body += `<circle cx="${n(x(i))}" cy="${n(y(v))}" r="${s.values.length <= 14 ? 4 : 3}" fill="${s.color}" stroke="${p.surface}" stroke-width="1.5"/>`;
      });
    }
  });

  const step = (right - left) / Math.max(1, count - 1);
  const every = Math.max(1, Math.ceil((textWidth(o.labels[0] ?? '00 Mmm', 9) + 10) / Math.max(step, 0.001)));
  o.labels.forEach((label, i) => {
    if (i % every === 0 || (i === count - 1 && (count - 1) % every >= every / 2)) {
      body += text(x(i), height - 9, label, { size: 9, anchor: count === 1 ? 'middle' : i === 0 ? 'start' : i === count - 1 ? 'end' : 'middle', color: p.muted });
    }
  });

  return wrap(width, height, body, p);
}

export interface DonutSlice {
  label: string;
  value: number;
  color: string;
}

export interface DonutChartOptions {
  slices: DonutSlice[];
  symbol: string;
  centerLabel: string;
  centerValue: string;
  palette?: ReportPalette;
  /** Show at most this many slices; the rest fold into "Other". */
  maxSlices?: number;
  width?: number;
  height?: number;
  money: (v: number) => string;
}

/** Below this width a donut's legend goes under the ring. */
export const DONUT_SIDE_BY_SIDE_MIN = 420;

/** Share of a whole, with a legend listing every slice, its amount and share. */
export function donutChart(o: DonutChartOptions): ChartSvg {
  const p = o.palette ?? REPORT_PALETTES.light;
  const width = o.width ?? 515;
  const positive = o.slices.filter((s) => s.value > 0).sort((a, b) => b.value - a.value);
  const max = o.maxSlices ?? 7;
  let slices = positive;
  if (positive.length > max) {
    const rest = positive.slice(max - 1).reduce((s, x) => s + x.value, 0);
    slices = [...positive.slice(0, max - 1), { label: 'Other', value: rest, color: p.series.previous }];
  }
  const total = slices.reduce((s, x) => s + x.value, 0);
  const rowH = 20;
  const R = 76;
  const r = 50;
  // Narrow (phone) charts put the legend under the ring instead of beside it.
  const stacked = width < DONUT_SIDE_BY_SIDE_MIN;
  const ringH = 2 * R + 16;
  const height = o.height ?? (stacked ? ringH + slices.length * rowH + 10 : Math.max(180, 34 + slices.length * rowH));
  const cx = stacked ? width / 2 : 90;
  const cy = stacked ? ringH / 2 : height / 2;

  let body = '';
  if (total <= 0) {
    body += `<circle cx="${cx}" cy="${n(cy)}" r="${(R + r) / 2}" fill="none" stroke="${p.track}" stroke-width="${R - r}"/>`;
  } else if (slices.length === 1) {
    body += `<circle cx="${cx}" cy="${n(cy)}" r="${(R + r) / 2}" fill="none" stroke="${slices[0].color}" stroke-width="${R - r}"/>`;
  } else {
    let angle = -Math.PI / 2;
    for (const s of slices) {
      const sweep = (s.value / total) * Math.PI * 2;
      const a0 = angle;
      const a1 = angle + sweep;
      angle = a1;
      const large = sweep > Math.PI ? 1 : 0;
      const pt = (rad: number, radius: number) => `${n(cx + radius * Math.cos(rad))} ${n(cy + radius * Math.sin(rad))}`;
      body += `<path d="M${pt(a0, R)} A${R} ${R} 0 ${large} 1 ${pt(a1, R)} L${pt(a1, r)} A${r} ${r} 0 ${large} 0 ${pt(a0, r)} Z" fill="${s.color}" stroke="${p.surface}" stroke-width="2" stroke-linejoin="round"/>`;
    }
  }
  body += text(cx, cy - 5, o.centerLabel, { size: 9, anchor: 'middle', color: p.muted });
  body += text(cx, cy + 12, o.centerValue, { size: 12, anchor: 'middle', color: p.ink, weight: 'bold' });

  const lx = stacked ? 8 : 196;
  const ly = stacked ? ringH + 14 : cy - (slices.length * rowH) / 2 + 14;
  slices.forEach((s, i) => {
    const yy = ly + i * rowH;
    const share = total > 0 ? `${Math.round((s.value / total) * 100)}%` : '0%';
    body += `<rect x="${lx}" y="${n(yy - 9)}" width="10" height="10" rx="2" fill="${s.color}"/>`;
    body += text(lx + 16, yy, fitText(s.label, 10, width - lx - 16 - 140), { size: 10, color: p.ink });
    body += text(width - 48, yy, o.money(s.value), { size: 10, anchor: 'end', color: p.ink });
    body += text(width - 6, yy, share, { size: 10, anchor: 'end', color: p.muted });
  });

  return wrap(width, height, body, p);
}

export interface BarListOptions {
  rows: { label: string; value: number; color?: string; note?: string }[];
  money: (v: number) => string;
  color: string;
  palette?: ReportPalette;
  width?: number;
}

/** Ranked horizontal bars with the label on the left and the amount on the right. */
export function barList(o: BarListOptions): ChartSvg {
  const p = o.palette ?? REPORT_PALETTES.light;
  const width = o.width ?? 515;
  const rowH = 24;
  const height = Math.max(32, o.rows.length * rowH + 8);
  const labelW = Math.min(150, Math.round(width * 0.3));
  const valueW = Math.min(100, Math.round(width * 0.25));
  const x0 = labelW + 10;
  const x1 = width - valueW - 6;
  const max = Math.max(...o.rows.map((r) => r.value), 0) || 1;
  let body = '';
  o.rows.forEach((row, i) => {
    const yy = 4 + i * rowH;
    body += text(labelW, yy + 15, fitText(row.label, 10, labelW - 4), { size: 10, anchor: 'end', color: p.ink });
    body += `<rect x="${n(x0)}" y="${n(yy + 5)}" width="${n(x1 - x0)}" height="14" rx="4" fill="${p.track}"/>`;
    const w = Math.max(row.value > 0 ? 3 : 0, ((x1 - x0) * row.value) / max);
    if (w > 0) {
      const r = Math.min(4, w / 2);
      body += `<path d="M${n(x0)} ${n(yy + 5)} L${n(x0 + w - r)} ${n(yy + 5)} Q${n(x0 + w)} ${n(yy + 5)} ${n(x0 + w)} ${n(yy + 5 + r)} L${n(x0 + w)} ${n(yy + 19 - r)} Q${n(x0 + w)} ${n(yy + 19)} ${n(x0 + w - r)} ${n(yy + 19)} L${n(x0)} ${n(yy + 19)} Z" fill="${row.color ?? o.color}"/>`;
    }
    body += text(width - 6, yy + 15, o.money(row.value) + (row.note ? ` ${row.note}` : ''), { size: 10, anchor: 'end', color: p.ink, weight: 'bold' });
  });
  return wrap(width, height, body, p);
}

/** A horizontal meter (e.g. how much of a credit limit is used): filled share on a track. */
export function meter(pct: number, color: string, palette: ReportPalette = REPORT_PALETTES.light, width = 240, height = 10): ChartSvg {
  const capped = Math.max(0, Math.min(100, pct));
  const fill = (width * capped) / 100;
  const body = `<rect x="0" y="0" width="${width}" height="${height}" rx="${height / 2}" fill="${palette.track}"/>${fill > 0 ? `<rect x="0" y="0" width="${n(Math.max(fill, height))}" height="${height}" rx="${height / 2}" fill="${color}"/>` : ''}`;
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`, width, height };
}

/** Colours of every <text> element and the background of a chart (for contrast checks). */
export function chartTextColors(svg: string): { background: string | null; text: string[] } {
  const bg = /<rect x="0" y="0" width="[\d.]+" height="[\d.]+" fill="(#[0-9a-fA-F]{6})"\/>/.exec(svg)?.[1] ?? null;
  const textColors = [...svg.matchAll(/<text [^>]*fill="(#[0-9a-fA-F]{6})"/g)].map((m) => m[1]);
  return { background: bg, text: [...new Set(textColors)] };
}
