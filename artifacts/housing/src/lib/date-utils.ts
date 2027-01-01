import {
  addDaysISO,
  calendarDaysBetween,
  formatDMY,
  formatDMYTime,
  hotelDay,
  todayISO,
  type DateInput,
} from "@workspace/dates";

export {
  SYSTEM_DATE_FORMAT,
  SYSTEM_DATE_TIME_FORMAT,
  ISO_DATE_FORMAT,
  toISODate,
  todayISO,
  hotelDay,
  addDaysISO,
  parseDMY,
  isoToDate,
  calendarDaysBetween,
} from "@workspace/dates";

/**
 * Standard Day/Month/Year display across the entire system: DD/MM/YYYY.
 * Thin alias over the canonical `@workspace/dates` implementation.
 */
export function formatDate(date: DateInput, fallback: string = "—"): string {
  return formatDMY(date, fallback);
}

export function formatDateTime(
  date: DateInput,
  fallback: string = "—",
): string {
  return formatDMYTime(date, fallback);
}

/** Length of a stay in days, never below 0; null while a date is missing. */
export function stayDays(
  checkIn: DateInput,
  checkOut: DateInput,
): number | null {
  const days = calendarDaysBetween(checkIn, checkOut);
  return days === null ? null : Math.max(0, days);
}

/**
 * New check-out day when a stay is extended by `days`: counted from its
 * expected check-out, or from today once that has passed or is not set.
 */
export function extendFrom(expectedCheckOut: DateInput, days: number): string {
  const expected = hotelDay(expectedCheckOut);
  const today = todayISO();
  return addDaysISO(expected && expected > today ? expected : today, days);
}

/**
 * Standard system export filename with Day-Month-Year format (DD-MM-YYYY)
 */
export function getExportFileName(
  prefix: string,
  extension: "xlsx" | "pdf" | "csv" = "xlsx",
): string {
  const d = new Date();
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  const cleanPrefix = prefix.replace(/[\s/\\:]+/g, "_");
  return `${cleanPrefix}_${day}-${month}-${year}.${extension}`;
}
