/**
 * Design tokens for the Personal Financial Health Report, in a light and a
 * dark version. The on-screen report (as CSS custom properties), its charts
 * (SVG) and the downloaded PDF all take their colours from here, so the three
 * always match and follow the theme selected in LifeOS (ThemeService).
 *
 * Every text colour is chosen to reach at least 4.5:1 contrast on every
 * background colour of the same palette (checked by the tests), so no text
 * can blend into a card, a table row, a note or the page.
 *
 * Chart series use the validated categorical slots (light and dark steps of
 * the same hues, in the same fixed order), assigned by entity, never by rank.
 */

export type ReportThemeMode = 'light' | 'dark';

export interface ReportSeriesColors {
  income: string;
  expenses: string;
  cardPurchases: string;
  cardRepayments: string;
  net: string;
  previous: string;
}

export interface ReportPalette {
  mode: ReportThemeMode;
  // Backgrounds.
  page: string;
  surface: string;
  surfaceAlt: string;
  head: string;
  brandSoft: string;
  positiveSoft: string;
  negativeSoft: string;
  warningSoft: string;
  // Lines.
  border: string;
  grid: string;
  axis: string;
  track: string;
  // Text (and the matching marks).
  ink: string;
  muted: string;
  brand: string;
  positive: string;
  negative: string;
  warning: string;
  card: string;
  /** Text on a brand-coloured fill. */
  onBrand: string;
  series: ReportSeriesColors;
}

export const REPORT_PALETTES: Record<ReportThemeMode, ReportPalette> = {
  light: {
    mode: 'light',
    page: '#f4f6fa',
    surface: '#ffffff',
    surfaceAlt: '#f1f4f9',
    head: '#e7ecf4',
    brandSoft: '#e8f0fe',
    positiveSoft: '#e4f5ec',
    negativeSoft: '#fdecec',
    warningSoft: '#fdf3dd',
    border: '#d5dce7',
    grid: '#e4e9f0',
    axis: '#b8c2d1',
    track: '#e1e7ef',
    ink: '#0f1e36',
    muted: '#46536a',
    brand: '#1d4ed8',
    positive: '#03704c',
    negative: '#b42318',
    warning: '#8a4b00',
    card: '#0b6b62',
    onBrand: '#ffffff',
    series: {
      income: '#257de0',
      expenses: '#f47230',
      cardPurchases: '#00b894',
      cardRepayments: '#f2a600',
      net: '#6a4ce2',
      previous: '#9ba6b8',
    },
  },
  dark: {
    mode: 'dark',
    page: '#0a1324',
    surface: '#111d33',
    surfaceAlt: '#15233d',
    head: '#1b2b48',
    brandSoft: '#16294b',
    positiveSoft: '#0f2c2a',
    negativeSoft: '#341b25',
    warningSoft: '#30260f',
    border: '#2a3b5b',
    grid: '#22324f',
    axis: '#3b4f74',
    track: '#24365a',
    ink: '#e8eef8',
    muted: '#a9b6cb',
    brand: '#8db4ff',
    positive: '#5fd39f',
    negative: '#ff9d9d',
    warning: '#f3c15f',
    card: '#4fd6c8',
    onBrand: '#0a1324',
    series: {
      income: '#338ced',
      expenses: '#e76624',
      cardPurchases: '#00a888',
      cardRepayments: '#d28e05',
      net: '#9887ef',
      previous: '#62718c',
    },
  },
};

export function reportPalette(mode: ReportThemeMode): ReportPalette {
  return REPORT_PALETTES[mode];
}

/** Every background colour text can sit on. */
export function backgroundTokens(p: ReportPalette): string[] {
  return [p.page, p.surface, p.surfaceAlt, p.head, p.brandSoft, p.positiveSoft, p.negativeSoft, p.warningSoft];
}

/** Every colour used for text. */
export function textTokens(p: ReportPalette): string[] {
  return [p.ink, p.muted, p.brand, p.positive, p.negative, p.warning, p.card];
}

/** CSS custom properties for the on-screen report. */
export function reportCssVars(p: ReportPalette): Record<string, string> {
  return {
    '--r-page': p.page,
    '--r-surface': p.surface,
    '--r-surface-alt': p.surfaceAlt,
    '--r-head': p.head,
    '--r-brand-soft': p.brandSoft,
    '--r-positive-soft': p.positiveSoft,
    '--r-negative-soft': p.negativeSoft,
    '--r-warning-soft': p.warningSoft,
    '--r-border': p.border,
    '--r-track': p.track,
    '--r-ink': p.ink,
    '--r-muted': p.muted,
    '--r-brand': p.brand,
    '--r-positive': p.positive,
    '--r-negative': p.negative,
    '--r-warning': p.warning,
    '--r-card': p.card,
    '--r-on-brand': p.onBrand,
    '--r-income': p.series.income,
    '--r-expenses': p.series.expenses,
    '--r-card-purchases': p.series.cardPurchases,
    '--r-card-repayments': p.series.cardRepayments,
    '--r-net': p.series.net,
    '--r-previous': p.series.previous,
    'color-scheme': p.mode,
  };
}

// ---- Contrast (WCAG 2.x) ----------------------------------------------------------------

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
