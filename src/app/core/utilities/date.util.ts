import type { DateRange } from "../models/analytics.model";
import type { DateRangePreset } from "../models/settings.model";
import { parseDate, toDateString } from "./format.util";

/** Earliest/latest moments used for the "All" range (covers every stored date). */
const ALL_START = new Date(1900, 0, 1);
const ALL_END = new Date(9999, 11, 31, 23, 59, 59, 999);

function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

function endOfMonth(year: number, month: number): Date {
  return new Date(year, month + 1, 0, 23, 59, 59, 999);
}

/**
 * Date range for a preset. All bounds are local-time and inclusive: the start
 * is 00:00:00.000 of the first day and the end 23:59:59.999 of the last day.
 * Custom dates are "YYYY-MM-DD" strings parsed as local dates (parsing them
 * with `new Date("YYYY-MM-DD")` would read them as UTC and, east of UTC, drop
 * the transactions of the first day).
 */
export function getDateRange(
  preset: DateRangePreset,
  customStart?: string,
  customEnd?: string,
  now: Date = new Date(),
): DateRange {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const y = today.getFullYear();
  const m = today.getMonth();

  switch (preset) {
    case "today":
      return { start: today, end: endOfDay(today), label: "Today" };
    case "previous_month":
      return { start: new Date(y, m - 1, 1), end: endOfMonth(y, m - 1), label: "Previous Month" };
    case "last_3_months":
      return { start: new Date(y, m - 2, 1), end: endOfMonth(y, m), label: "Last 3 Months" };
    case "last_6_months":
      return { start: new Date(y, m - 5, 1), end: endOfMonth(y, m), label: "Last 6 Months" };
    case "this_year":
      return { start: new Date(y, 0, 1), end: new Date(y, 11, 31, 23, 59, 59, 999), label: "This Year" };
    case "all":
      return { start: ALL_START, end: ALL_END, label: "All Time" };
    case "custom": {
      let start = isDateString(customStart) ? parseDate(customStart) : today;
      let end = isDateString(customEnd) ? parseDate(customEnd) : today;
      if (start > end) [start, end] = [end, start];
      return { start, end: endOfDay(end), label: formatRangeLabel(start, end) };
    }
    case "this_month":
    default:
      return { start: new Date(y, m, 1), end: endOfMonth(y, m), label: "This Month" };
  }
}

function isDateString(value: string | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "DD-MON-YYYY" for a local date. */
export function formatDayMonYearDate(d: Date): string {
  return `${String(d.getDate()).padStart(2, "0")}-${MON[d.getMonth()]}-${d.getFullYear()}`;
}

/** Custom range label: "01-DEC-2026 --> 21-DEC-2026". */
export function formatRangeLabel(start: Date, end: Date): string {
  return `${formatDayMonYearDate(start)} --> ${formatDayMonYearDate(end)}`;
}

/** First and last day of a "YYYY-MM" month, or null for invalid input. */
export function monthBounds(month: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return null;
  return { from: toDateString(new Date(year, monthIndex, 1)), to: toDateString(new Date(year, monthIndex + 1, 0)) };
}

export function getPreviousDateRange(range: DateRange): DateRange {
  const duration = range.end.getTime() - range.start.getTime();
  const end = new Date(range.start.getTime() - 1);
  const start = new Date(end.getTime() - duration);
  return { start, end, label: `Previous ${range.label}` };
}

export function getMonthLabel(date: Date): string {
  return date.toLocaleString("en-US", { month: "short", year: "numeric" });
}

/** Full month name, e.g. "December". */
export function getMonthName(date: Date): string {
  return date.toLocaleString("en-US", { month: "long" });
}

export function getMonthKey(date: Date): string {
  return `${date.getFullYear()}-${(date.getMonth() + 1).toString().padStart(2, "0")}`;
}

export function getDayLabel(date: Date): string {
  return date.toLocaleString("en-US", { day: "numeric", month: "short" });
}

/** Inclusive on both ends; the stored "YYYY-MM-DD" is read as a local date. */
export function isInRange(dateStr: string, start: Date, end: Date): boolean {
  const d = parseDate(dateStr);
  return d >= start && d <= end;
}

export function toRangeString(range: DateRange): string {
  return `${toDateString(range.start)} - ${toDateString(range.end)}`;
}
