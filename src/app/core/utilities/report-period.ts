/**
 * Reporting periods for Financial Reports. Everything works on local
 * calendar dates as "YYYY-MM-DD" strings, the same form transactions are
 * stored in, so no UTC conversion can move a transaction into another day.
 */
import { formatDateDisplay, parseDate, toDateString } from './format.util';

export type ReportPeriodKind = 'monthly' | 'quarterly' | 'semiannual' | 'annual' | 'custom';

export const REPORT_PERIOD_KINDS: readonly { value: ReportPeriodKind; label: string }[] = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'semiannual', label: 'Semi-Annual' },
  { value: 'annual', label: 'Annual' },
  { value: 'custom', label: 'Custom Date Range' },
];

export interface ReportPeriodSelection {
  kind: ReportPeriodKind;
  year: number;
  /** 1–12 (monthly). */
  month: number;
  /** 1–4 (quarterly). */
  quarter: number;
  /** 1 = Jan–Jun, 2 = Jul–Dec (semi-annual). */
  half: number;
  /** "YYYY-MM-DD" (custom). */
  customStart: string;
  /** "YYYY-MM-DD" (custom). */
  customEnd: string;
}

export interface ReportPeriod {
  kind: ReportPeriodKind;
  /** First day, inclusive, "YYYY-MM-DD". */
  from: string;
  /** Last day, inclusive, "YYYY-MM-DD". */
  to: string;
  /** e.g. "December 2026", "Q4 2026 (Oct–Dec)", "H1 2026 (Jan–Jun)", "Year 2026". */
  label: string;
  /** "01-Dec-2026 to 31-Dec-2026". */
  rangeLabel: string;
  /** Calendar days in the period, inclusive. */
  days: number;
  /** Calendar months the period touches, oldest first ("YYYY-MM"). */
  months: string[];
}

const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Longest custom range accepted (about 10 years), so a typo can't ask for centuries of months. */
export const MAX_CUSTOM_DAYS = 3660;

export function monthName(month: number): string {
  return MONTHS_LONG[month - 1] ?? '';
}

export function monthShortName(month: number): string {
  return MONTHS_SHORT[month - 1] ?? '';
}

/** Default selection: the current month, quarter, half and year; custom = this month so far. */
export function defaultReportSelection(now: Date = new Date()): ReportPeriodSelection {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  return {
    kind: 'monthly',
    year,
    month,
    quarter: Math.ceil(month / 3),
    half: month <= 6 ? 1 : 2,
    customStart: toDateString(new Date(year, month - 1, 1)),
    customEnd: toDateString(now),
  };
}

function isDateString(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = parseDate(value);
  return toDateString(d) === value;
}

function lastDayOfMonth(year: number, month: number): string {
  // Day 0 of the next month is the last day of this one (29 Feb in leap years).
  return toDateString(new Date(year, month, 0));
}

function firstDay(year: number, month: number): string {
  return toDateString(new Date(year, month - 1, 1));
}

/** Inclusive number of calendar days from one local date to another. */
export function daysBetween(from: string, to: string): number {
  const a = parseDate(from);
  const b = parseDate(to);
  // Date.UTC removes daylight-saving differences between the two local dates.
  const ms = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  return Math.round(ms / 86_400_000) + 1;
}

/** "YYYY-MM" for every month from one date to another, oldest first. */
export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  const endKey = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    months.push(key);
    if (key >= endKey) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return months;
}

/** Adds days to a local "YYYY-MM-DD" date. */
export function addDays(date: string, days: number): string {
  const d = parseDate(date);
  return toDateString(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days));
}

function build(kind: ReportPeriodKind, from: string, to: string, label: string): ReportPeriod {
  return {
    kind,
    from,
    to,
    label,
    rangeLabel: `${formatDateDisplay(from, false)} to ${formatDateDisplay(to, false)}`,
    days: daysBetween(from, to),
    months: monthsBetween(from, to),
  };
}

export type ReportPeriodResult = { ok: true; period: ReportPeriod } | { ok: false; error: string };

/** The exact first and last day of the selected period, or why it can't be used. */
export function resolveReportPeriod(sel: ReportPeriodSelection): ReportPeriodResult {
  const year = Math.trunc(sel.year);
  if (sel.kind !== 'custom' && (!Number.isFinite(year) || year < 1900 || year > 9999)) {
    return { ok: false, error: 'Choose a year between 1900 and 9999.' };
  }

  switch (sel.kind) {
    case 'monthly': {
      const m = Math.trunc(sel.month);
      if (!(m >= 1 && m <= 12)) return { ok: false, error: 'Choose a month.' };
      return { ok: true, period: build('monthly', firstDay(year, m), lastDayOfMonth(year, m), `${monthName(m)} ${year}`) };
    }
    case 'quarterly': {
      const q = Math.trunc(sel.quarter);
      if (!(q >= 1 && q <= 4)) return { ok: false, error: 'Choose a quarter.' };
      const startMonth = (q - 1) * 3 + 1;
      const endMonth = startMonth + 2;
      const label = `Q${q} ${year} (${monthShortName(startMonth)}–${monthShortName(endMonth)})`;
      return { ok: true, period: build('quarterly', firstDay(year, startMonth), lastDayOfMonth(year, endMonth), label) };
    }
    case 'semiannual': {
      const h = Math.trunc(sel.half);
      if (h !== 1 && h !== 2) return { ok: false, error: 'Choose the first or second half of the year.' };
      const startMonth = h === 1 ? 1 : 7;
      const endMonth = h === 1 ? 6 : 12;
      const label = `H${h} ${year} (${monthShortName(startMonth)}–${monthShortName(endMonth)})`;
      return { ok: true, period: build('semiannual', firstDay(year, startMonth), lastDayOfMonth(year, endMonth), label) };
    }
    case 'annual':
      return { ok: true, period: build('annual', firstDay(year, 1), lastDayOfMonth(year, 12), `Year ${year}`) };
    case 'custom': {
      if (!sel.customStart || !sel.customEnd) return { ok: false, error: 'Choose both a start date and an end date.' };
      if (!isDateString(sel.customStart) || !isDateString(sel.customEnd)) return { ok: false, error: 'Enter valid dates.' };
      if (sel.customStart > sel.customEnd) return { ok: false, error: 'The start date must be on or before the end date.' };
      if (daysBetween(sel.customStart, sel.customEnd) > MAX_CUSTOM_DAYS) {
        return { ok: false, error: 'Choose a range of at most 10 years.' };
      }
      const label = `${formatDateDisplay(sel.customStart, false)} to ${formatDateDisplay(sel.customEnd, false)}`;
      return { ok: true, period: build('custom', sel.customStart, sel.customEnd, label) };
    }
    default:
      return { ok: false, error: 'Choose a report period.' };
  }
}

/**
 * The equivalent period just before: the previous month, quarter, half or
 * year; for a custom range, the same number of days ending the day before.
 */
export function previousReportPeriod(period: ReportPeriod): ReportPeriod {
  const y = Number(period.from.slice(0, 4));
  const m = Number(period.from.slice(5, 7));
  switch (period.kind) {
    case 'monthly': {
      const py = m === 1 ? y - 1 : y;
      const pm = m === 1 ? 12 : m - 1;
      return build('monthly', firstDay(py, pm), lastDayOfMonth(py, pm), `${monthName(pm)} ${py}`);
    }
    case 'quarterly': {
      const q = Math.ceil(m / 3);
      const pq = q === 1 ? 4 : q - 1;
      const py = q === 1 ? y - 1 : y;
      return resolveOrThrow({ ...EMPTY, kind: 'quarterly', year: py, quarter: pq });
    }
    case 'semiannual': {
      const h = m <= 6 ? 1 : 2;
      return resolveOrThrow({ ...EMPTY, kind: 'semiannual', year: h === 1 ? y - 1 : y, half: h === 1 ? 2 : 1 });
    }
    case 'annual':
      return resolveOrThrow({ ...EMPTY, kind: 'annual', year: y - 1 });
    case 'custom':
    default: {
      const to = addDays(period.from, -1);
      const from = addDays(to, -(period.days - 1));
      return build('custom', from, to, `${formatDateDisplay(from, false)} to ${formatDateDisplay(to, false)}`);
    }
  }
}

const EMPTY: ReportPeriodSelection = { kind: 'monthly', year: 2000, month: 1, quarter: 1, half: 1, customStart: '', customEnd: '' };

function resolveOrThrow(sel: ReportPeriodSelection): ReportPeriod {
  const result = resolveReportPeriod(sel);
  if (!result.ok) throw new Error(result.error);
  return result.period;
}

/** Whether a stored "YYYY-MM-DD" date falls inside the period (inclusive). */
export function inReportPeriod(date: string, period: Pick<ReportPeriod, 'from' | 'to'>): boolean {
  return date >= period.from && date <= period.to;
}

/** Years offered in the picker: from the oldest record (or 5 years back) to next year. */
export function reportYearOptions(oldestDate: string | null, now: Date = new Date()): number[] {
  const current = now.getFullYear();
  const oldest = oldestDate && /^\d{4}/.test(oldestDate) ? Math.min(Number(oldestDate.slice(0, 4)), current - 5) : current - 5;
  const years: number[] = [];
  for (let y = current + 1; y >= Math.max(1900, oldest); y--) years.push(y);
  return years;
}
