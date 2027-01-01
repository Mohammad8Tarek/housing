// Changing a guest hosting's dates or room (POST /hostings/:id/extend and
// PATCH /hostings/:id): the date rules, and who else holds the room in the
// nights the change adds.
import { pool } from "@workspace/db";
import { sql } from "drizzle-orm";
import { stayNights, staysOverlap, toDay } from "./date-range.js";
import {
  pickLinkedRequest,
  type LinkedRequestRow,
} from "./hosting-host-fallback.js";

/** Hosting statuses whose end date can still be pushed back. */
export const EXTENDABLE_STATUSES = ["APPROVED", "ACTIVE", "CHECKED_IN"];

/** Hosting statuses that no longer hold a room. */
const CLOSED_STATUSES = [
  "CANCELLED",
  "CANCELED",
  "REJECTED",
  "CHECKED_OUT",
  "COMPLETED",
  "LEFT",
];

/** Whether a hosting in this status still holds its room. */
export function holdsRoom(status: string | null | undefined): boolean {
  return !CLOSED_STATUSES.includes(String(status ?? "").toUpperCase());
}

/** A typed year like 2062 is a mistake, not a stay. */
export const MAX_EXTENSION_DAYS = 366;

const DAY_MS = 86_400_000;

export interface BilingualText {
  ar: string;
  en: string;
}

/** Something that holds a room for some nights. */
export interface RoomBooking {
  who: BilingualText;
  from: unknown;
  to: unknown;
  /** People it brings; Infinity when it takes the whole room. */
  people: number;
}

/** Nights between two "YYYY-MM-DD" days (negative when `to` is earlier). */
export function nightsBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

/** "2026-12-25" as "25/12/2026". */
export function dmy(day: string): string {
  return day.split("-").reverse().join("/");
}

/** Why `newEnd` cannot be the new end date, or null when it can. */
export function extensionDateIssue(
  currentEnd: string,
  newEnd: string,
  today: string,
): BilingualText | null {
  if (newEnd <= currentEnd)
    return {
      ar: `تاريخ النهاية الجديد لازم يكون بعد ${dmy(currentEnd)}`,
      en: `The new end date must be after ${dmy(currentEnd)}`,
    };
  if (newEnd < today)
    return {
      ar: "تاريخ النهاية الجديد مينفعش يكون تاريخ فات",
      en: "The new end date cannot be in the past",
    };
  if (
    nightsBetween(currentEnd > today ? currentEnd : today, newEnd) >
    MAX_EXTENSION_DAYS
  )
    return {
      ar: "التمديد مينفعش يزيد عن سنة",
      en: "A hosting cannot be extended by more than a year",
    };
  return null;
}

/**
 * The first booking that shares a night with the extension, or null. Only the
 * nights still to come count: a hosting extended after its end date is not
 * held up by a booking that has already passed. Someone arriving on the day
 * the guests now leave is not a clash.
 */
export function bookingInExtraNights(
  bookings: readonly RoomBooking[],
  currentEnd: string,
  newEnd: string,
  today: string,
): RoomBooking | null {
  const checkIn = currentEnd > today ? currentEnd : today;
  if (checkIn >= newEnd) return null;
  return (
    bookings.find((b) =>
      staysOverlap(
        { checkIn: b.from, checkOut: b.to },
        { checkIn, checkOut: newEnd },
      ),
    ) ?? null
  );
}

/** Nights as [start, end) days. */
export interface Nights {
  start: string;
  end: string;
}

/**
 * The nights still to come that a changed stay holds and the stay before the
 * change did not. `before` is null when the stay is new to the room.
 */
export function addedNights(
  before: { from: unknown; to: unknown } | null,
  after: { from: unknown; to: unknown },
  today: string,
): Nights[] {
  const next = stayNights(after.from, after.to);
  if (!next) return [];
  const start = next.start > today ? next.start : today;
  const { end } = next;
  const held = before && stayNights(before.from, before.to);
  const added = held
    ? [
        { start, end: end < held.start ? end : held.start },
        { start: start > held.end ? start : held.end, end },
      ]
    : [{ start, end }];
  return added.filter((n) => n.start < n.end);
}

/**
 * The booking that stops the room from taking a hosting on `nights`, or null.
 * A hosting with a room of its own needs the room free. Guests staying in the
 * host's own room (SAME_ROOM) share it, so there a booking only stops them
 * when everyone together would not fit.
 */
export function clashOnNights(
  bookings: readonly RoomBooking[],
  nights: readonly Nights[],
  stay: {
    hostingType: string;
    guestsCount: number;
    /** Residents living in the room now. */
    residents: number;
    capacity: number;
  },
): RoomBooking | null {
  const clashes = bookings.filter((b) =>
    nights.some((n) =>
      staysOverlap(
        { checkIn: b.from, checkOut: b.to },
        { checkIn: n.start, checkOut: n.end },
      ),
    ),
  );
  const clash = clashes[0] ?? null;
  if (!clash || stay.hostingType !== "SAME_ROOM") return clash;
  const incoming = clashes.reduce((sum, b) => sum + b.people, 0);
  return stay.residents + stay.guestsCount + incoming > stay.capacity
    ? clash
    : null;
}

/** The booking that stops the room from taking an extension, or null. */
export function roomClash(
  bookings: readonly RoomBooking[],
  stay: {
    currentEnd: string;
    newEnd: string;
    today: string;
  } & Parameters<typeof clashOnNights>[2],
): RoomBooking | null {
  const start = stay.currentEnd > stay.today ? stay.currentEnd : stay.today;
  if (start >= stay.newEnd) return null;
  return clashOnNights(bookings, [{ start, end: stay.newEnd }], stay);
}

/** "من 20/12/2026 إلى 25/12/2026" for a booking's nights. */
export function bookingPeriod(b: RoomBooking): BilingualText {
  const from = toDay(b.from);
  const to = toDay(b.to);
  return {
    ar: `من ${from ? dmy(from) : "؟"}${to ? ` إلى ${dmy(to)}` : ""}`,
    en: `from ${from ? dmy(from) : "?"}${to ? ` to ${dmy(to)}` : ""}`,
  };
}

const OPEN_HOSTING = sql`UPPER(h.status) NOT IN (${sql.join(
  CLOSED_STATUSES.map((s) => sql`${s}`),
  sql`, `,
)})`;

function hostingBooking(r: any): RoomBooking {
  const host = [r.first_name, r.last_name].filter(Boolean).join(" ").trim();
  return {
    who: {
      ar: `استضافة #${r.id}${host ? ` (${host})` : ""}`,
      en: `hosting #${r.id}${host ? ` (${host})` : ""}`,
    },
    from: r.expected_from,
    to: r.expected_to,
    people: Math.max(1, Number(r.guests_count) || 1),
  };
}

/**
 * Everything that holds a room of `propertyId`, apart from the hosting being
 * changed: other hostings, open reservations, and hosting requests that
 * picked the room but have no hosting yet (still being signed), apart from
 * the request being changed.
 */
export async function loadRoomBookings(
  tenantDb: any,
  propertyId: number,
  roomId: number,
  exceptHostingId: number | null,
  exceptRequestId?: number,
): Promise<RoomBooking[]> {
  const hostings = await tenantDb.execute(sql`
    SELECT h.id, h.expected_from, h.expected_to, h.guests_count,
           p.first_name, p.last_name
      FROM hostings h
      LEFT JOIN profiles p ON p.id = h.profile_id
     WHERE h.room_id = ${roomId}
       AND h.id <> ${exceptHostingId ?? 0}
       AND ${OPEN_HOSTING}
     ORDER BY h.expected_from, h.id`);
  const reservations = await tenantDb.execute(sql`
    SELECT id, first_name, last_name, check_in_date, check_out_date,
           (bed_number = 'ALL' OR notes LIKE '%[حجز الغرفة بالكامل]%') AS whole_room
      FROM reservations
     WHERE room_id = ${roomId}
       AND status IN ('UPCOMING','CONFIRMED','PENDING')
     ORDER BY check_in_date, id`);
  const requests = await tenantDb.execute(sql`
    SELECT request_number, profile_name, from_date::text AS from_date,
           to_date::text AS to_date, family_members_count
      FROM public.hosting_requests
     WHERE assigned_room_id = ${roomId}
       AND COALESCE(NULLIF(visit_hotel_id, 0), property_id) = ${propertyId}
       AND guest_hosting_id IS NULL
       AND id <> ${exceptRequestId ?? 0}
       AND status IN ('in_signing','pending','approved')
     ORDER BY from_date, id`);
  return [
    ...hostings.rows.map(hostingBooking),
    ...reservations.rows.map((r: any): RoomBooking => {
      const name = `${r.first_name ?? ""} ${r.last_name ?? ""}`.trim();
      return {
        who: { ar: `حجز ${name}`, en: `reservation of ${name}` },
        from: r.check_in_date,
        to: r.check_out_date,
        people: r.whole_room ? Infinity : 1,
      };
    }),
    ...requests.rows.map(
      (r: any): RoomBooking => ({
        who: {
          ar: `طلب استضافة ${r.request_number} (${r.profile_name})`,
          en: `hosting request ${r.request_number} (${r.profile_name})`,
        },
        from: r.from_date,
        to: r.to_date,
        people: Math.max(1, Number(r.family_members_count) || 1),
      }),
    ),
  ];
}

/** The host's other open hostings in this property. */
export async function loadHostHostings(
  tenantDb: any,
  profileId: number,
  exceptHostingId: number,
): Promise<RoomBooking[]> {
  const res = await tenantDb.execute(sql`
    SELECT h.id, h.expected_from, h.expected_to, h.guests_count
      FROM hostings h
     WHERE h.profile_id = ${profileId}
       AND h.id <> ${exceptHostingId}
       AND ${OPEN_HOSTING}
     ORDER BY h.expected_from, h.id`);
  return res.rows.map(hostingBooking);
}

/** The hosting request a hosting was created from, if there is one. */
export async function linkedHostingRequest(
  propertyId: number,
  hosting: { id: number; expectedFrom: string | null },
): Promise<LinkedRequestRow | null> {
  const res = await pool.query(
    `SELECT id, request_number, property_id, visit_hotel_id, guest_hosting_id,
            profile_name, clock_number, department, "position",
            assigned_room_id, from_date
       FROM public.hosting_requests
      WHERE guest_hosting_id = $1
        AND (property_id = $2 OR visit_hotel_id = $2)`,
    [hosting.id, propertyId],
  );
  return pickLinkedRequest(hosting, res.rows as LinkedRequestRow[], propertyId);
}
