/**
 * Canonical date utilities for the whole system — the ONE implementation.
 *
 * Display convention: Day/Month/Year (DD/MM/YYYY).
 * Storage/API convention: ISO calendar date "YYYY-MM-DD" (no time).
 *
 * Pure functions, zero dependencies (housing uses date-fns v3, portal uses
 * v4 — hand-rolled getters avoid cross-version conflicts entirely).
 */

export const SYSTEM_DATE_FORMAT = "dd/MM/yyyy";
export const SYSTEM_DATE_TIME_FORMAT = "dd/MM/yyyy HH:mm";
export const ISO_DATE_FORMAT = "yyyy-MM-dd";
/** The clock every hotel runs on, as in the server's reports. */
const HOTEL_TIME_ZONE = "Africa/Cairo";

export type DateInput = Date | string | number | null | undefined;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function isRealDate(d: unknown): d is Date {
  return d instanceof Date && !isNaN(d.getTime()) && isFinite(d.getTime());
}

// "YYYY-MM-DD", then maybe a time, then maybe its zone (Z, +00, +00:00).
const ISO_DATE_TIME =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(:\d{2})?(?:\.\d+)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;

/** The moment an ISO text names; null for a plain date or a time with no zone. */
function zonedMoment(text: string): Date | null {
  const m = ISO_DATE_TIME.exec(text);
  if (!m?.[4]) return null;
  const zone = /^z$/i.test(m[4])
    ? "Z"
    : `${m[4].slice(0, 3)}:${m[4].slice(3).replace(":", "") || "00"}`;
  const d = new Date(`${m[1]}T${m[2]}${m[3] ?? ":00"}${zone}`);
  return isRealDate(d) ? d : null;
}

let hotelClock: Intl.DateTimeFormat | undefined;

/** The day ("YYYY-MM-DD") and time ("HH:mm") of a moment at the hotels. */
function clockOf(moment: Date): { day: string; time: string } {
  hotelClock ??= new Intl.DateTimeFormat("en-GB", {
    timeZone: HOTEL_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const p = Object.fromEntries(
    hotelClock.formatToParts(moment).map((x) => [x.type, x.value]),
  );
  return {
    day: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
}

export function toAsciiDigits(str: string): string {
  return (str ?? "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

/**
 * Parse Date | ISO/datetime string | timestamp → Date at local time (null when
 * invalid). A string that names a moment (a time with its zone) gives the day
 * it falls on for the hotels, not the UTC day it is stored under.
 */
export function toDate(value: DateInput): Date | null {
  if (value == null) return null;
  if (value instanceof Date) return isRealDate(value) ? value : null;
  if (typeof value === "number") {
    const d = new Date(value);
    return isRealDate(d) ? d : null;
  }
  const trimmed = toAsciiDigits(String(value)).trim();
  if (!trimmed) return null;
  const moment = zonedMoment(trimmed);
  if (moment) return isoToDate(clockOf(moment).day);
  // Strict ISO calendar prefix first (avoids TZ-shift surprises for date-only strings).
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (
      isRealDate(d) &&
      d.getFullYear() === Number(m[1]) &&
      d.getMonth() === Number(m[2]) - 1 &&
      d.getDate() === Number(m[3])
    ) {
      return d;
    }
    return null;
  }
  // DMY calendar format: DD/MM/YYYY or DD-MM-YYYY (Egyptian / UK standard)
  const dmy = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})/.exec(trimmed);
  if (dmy) {
    const d = new Date(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1]));
    if (
      isRealDate(d) &&
      d.getFullYear() === Number(dmy[3]) &&
      d.getMonth() === Number(dmy[2]) - 1 &&
      d.getDate() === Number(dmy[1])
    ) {
      return d;
    }
    return null;
  }
  const d = new Date(trimmed);
  return isRealDate(d) ? d : null;
}

/**
 * The day a value falls on for the hotels, as "YYYY-MM-DD" (null when
 * invalid). A moment (a Date, a timestamp, a time with its zone) is read on
 * the hotels' clock, so 00:30 belongs to the day that has just begun there and
 * not to the UTC day before. A plain date is that date, whatever the zone: a
 * date, and a date saved as midnight UTC, never move.
 */
export function hotelDay(value: DateInput): string | null {
  const d = toDate(value);
  if (!d) return null;
  // Local midnight is a day picked on a calendar, as is every parsed string.
  const isDay =
    typeof value === "string" ||
    (!d.getHours() &&
      !d.getMinutes() &&
      !d.getSeconds() &&
      !d.getMilliseconds());
  return isDay ? toISODate(d) : clockOf(d).day;
}

/** Format any date value as "DD/MM/YYYY" (fallback when empty/invalid). */
export function formatDMY(value: DateInput, fallback: string = "—"): string {
  const day = hotelDay(value);
  return day ? day.split("-").reverse().join("/") : fallback;
}

/**
 * Format a moment as "DD/MM/YYYY HH:mm" on the hotels' clock (fallback when
 * empty/invalid). A value that holds no time shows its date alone, and a time
 * written without a zone is shown as it stands.
 */
export function formatDMYTime(
  value: DateInput,
  fallback: string = "—",
): string {
  const text =
    typeof value === "string" ? toAsciiDigits(value).trim() : undefined;
  const moment = text === undefined ? toDate(value) : zonedMoment(text);
  if (moment) {
    const { day, time } = clockOf(moment);
    return `${formatDMY(day)} ${time}`;
  }
  const time = text && toDate(text) && ISO_DATE_TIME.exec(text)?.[2];
  return formatDMY(value, fallback) + (time ? ` ${time}` : "");
}

/** Local calendar date → "YYYY-MM-DD" (no UTC day-shift). */
export function toISODate(date: Date): string {
  if (!isRealDate(date)) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Today's date at the hotels as "YYYY-MM-DD". */
export function todayISO(now: Date = new Date()): string {
  return clockOf(now).day;
}

/** The first and last moment of a "YYYY-MM-DD" day at the hotels, to filter by. */
export function hotelDayRange(day: string): { start: Date; end: Date } {
  const begins = (utcMidnight: number) => {
    // Three hours ahead of UTC in summer, two in winter.
    const summer = new Date(utcMidnight - 3 * 3_600_000);
    return clockOf(summer).day === toUtcDay(utcMidnight)
      ? summer
      : new Date(utcMidnight - 2 * 3_600_000);
  };
  const at = Date.parse(`${day}T00:00:00Z`);
  return {
    start: begins(at),
    end: new Date(begins(at + 86_400_000).getTime() - 1),
  };
}

/** "YYYY-MM-DD" moved by a number of days. */
export function addDaysISO(day: string, days: number): string {
  return toUtcDay(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000);
}

function toUtcDay(utcMidnight: number): string {
  return new Date(utcMidnight).toISOString().slice(0, 10);
}

/**
 * Calendar days from `from` to `to`, whatever the time of day: tomorrow is 1,
 * today 0, yesterday -1. Null when either is missing or invalid.
 */
export function calendarDaysBetween(
  from: DateInput,
  to: DateInput,
): number | null {
  const a = hotelDay(from);
  const b = hotelDay(to);
  if (!a || !b) return null;
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

/** "YYYY-MM-DD" → Date at local midnight (null when invalid). */
export function isoToDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (
    !isRealDate(d) ||
    d.getFullYear() !== Number(m[1]) ||
    d.getMonth() !== Number(m[2]) - 1 ||
    d.getDate() !== Number(m[3])
  ) {
    return null;
  }
  return d;
}

/**
 * Parse user-typed "DD/MM/YYYY" (also accepts dots/dashes or 8 digits)
 * into "YYYY-MM-DD". Returns null when invalid or outside [min, max].
 */
export function parseDMY(
  input: string,
  min?: string,
  max?: string,
): string | null {
  const trimmed = toAsciiDigits(input ?? "").trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/\D/g, "");
  let day: number;
  let month: number;
  let year: number;
  if (/^\d{8}$/.test(digits)) {
    day = Number(digits.slice(0, 2));
    month = Number(digits.slice(2, 4));
    year = Number(digits.slice(4, 8));
  } else {
    const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/.exec(trimmed);
    if (!m) return null;
    day = Number(m[1]);
    month = Number(m[2]);
    year = Number(m[3]);
    if (year < 100) year += 2000;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day);
  if (
    !isRealDate(d) ||
    d.getDate() !== day ||
    d.getMonth() !== month - 1 ||
    d.getFullYear() !== year
  ) {
    return null;
  }
  const iso = toISODate(d);
  if (min && iso < min) return null;
  if (max && iso > max) return null;
  return iso;
}
