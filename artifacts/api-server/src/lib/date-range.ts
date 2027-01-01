import { hotelDay } from "@workspace/dates";
/**
 * Calendar-day helpers for stays, reservations and vacations. Dates in this
 * app are stored as text: "YYYY-MM-DD" or a full ISO timestamp. Only the day
 * matters here, so both are reduced to "YYYY-MM-DD".
 */

/** The "YYYY-MM-DD" day of a stored date, or null when it isn't a date. */
export function toDay(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  // A full timestamp belongs to the day it falls on at the hotels.
  if (m) return (s.length > 10 && hotelDay(s)) || `${m[1]}-${m[2]}-${m[3]}`;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  return hotelDay(new Date(t));
}

/** The day after a "YYYY-MM-DD" day. */
export function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Whether `a` falls on an earlier day than `b`; false when either is unreadable. */
export function isBeforeDay(a: unknown, b: unknown): boolean {
  const x = toDay(a);
  const y = toDay(b);
  return !!x && !!y && x < y;
}

/**
 * True unless both dates are readable and the end is before the start. A
 * one-day range (end == start) is valid.
 */
export function endNotBeforeStart(start: unknown, end: unknown): boolean {
  const s = toDay(start);
  const e = toDay(end);
  if (!s || !e) return true;
  return e >= s;
}

/**
 * The nights a booking holds, as [start, end) days. A booking with no
 * readable check-out (or one not after its check-in) holds its arrival
 * night only, which is what the old same-arrival-day check compared.
 */
export function stayNights(
  checkIn: unknown,
  checkOut: unknown,
): { start: string; end: string } | null {
  const start = toDay(checkIn);
  if (!start) return null;
  const out = toDay(checkOut);
  return { start, end: out && out > start ? out : nextDay(start) };
}

/**
 * Whether two bookings share at least one night. Leaving on the day the
 * other one arrives is not an overlap.
 */
export function staysOverlap(
  a: { checkIn: unknown; checkOut: unknown },
  b: { checkIn: unknown; checkOut: unknown },
): boolean {
  const x = stayNights(a.checkIn, a.checkOut);
  const y = stayNights(b.checkIn, b.checkOut);
  if (!x || !y) return false;
  return x.start < y.end && y.start < x.end;
}

/**
 * The bed a reservation holds: the bed_number column when set, else the
 * "[سرير رقم: N]" tag that reservation create writes into the notes (that
 * tag is what check-in reads). Null when no single bed is named.
 */
export function reservationBed(r: {
  bedNumber?: string | null;
  notes?: string | null;
}): string | null {
  const col = String(r.bedNumber ?? "").trim();
  if (col && col !== "ALL") return col;
  const m = /\[سرير رقم:?\s*(\d+)\]/.exec(r.notes ?? "");
  return m ? m[1] : null;
}
