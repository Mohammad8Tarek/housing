// What stops a family visit: another request of the same employee, the
// hotel's visit limits, or the chosen room. Creating and editing a request
// both use these, so an edit cannot save what a new request would refuse.
import { pool, withTenant, settingsTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import {
  bookingPeriod,
  loadRoomBookings,
  nightsBetween,
  type BilingualText,
  type RoomBooking,
} from "../../lib/hosting-extension.js";
import { staysOverlap } from "../../lib/date-range.js";

export interface VisitIssue {
  status: 400 | 409;
  code: string;
  message: string;
}

const issue = (
  status: VisitIssue["status"],
  code: string,
  text: BilingualText,
): VisitIssue => ({ status, code, message: `${text.ar} / ${text.en}` });

/** The visit limits of a hotel; 0 means no limit. */
async function visitLimits(propertyId: number) {
  let row: any;
  try {
    row = await withTenant(propertyId, async (tdb) => {
      const [settings] = await tdb.select().from(settingsTable).limit(1);
      return settings;
    });
  } catch {
    // No settings row / lookup failure: treat as unlimited.
  }
  return {
    maxNights: Number(row?.visitMaxNights ?? 0) || 0,
    maxVisitsPerYear: Number(row?.visitMaxVisitsPerYear ?? 0) || 0,
    cooldownDays: Number(row?.visitCooldownDays ?? 0) || 0,
  };
}

/**
 * Why this employee cannot visit on these days, or null when they can.
 * `exceptRequestId` is the request being edited, which never counts against
 * itself.
 */
export async function visitDatesIssue(visit: {
  clockNumber: string;
  propertyId: number;
  fromDate: string;
  toDate: string;
  exceptRequestId?: number;
}): Promise<VisitIssue | null> {
  const { clockNumber, propertyId, fromDate, toDate } = visit;
  const except = visit.exceptRequestId ?? 0;

  const duplicate = await pool.query(
    `SELECT request_number
       FROM public.hosting_requests
      WHERE clock_number = $1
        AND property_id  = $2
        AND status IN ('in_signing', 'approved')
        AND from_date <= $3
        AND to_date   >= $4
        AND id <> $5
      LIMIT 1`,
    [clockNumber, propertyId, toDate, fromDate, except],
  );
  if (duplicate.rows.length > 0) {
    const number = duplicate.rows[0].request_number;
    return issue(409, "DUPLICATE_VISIT", {
      ar: `يوجد طلب استضافة مكرر للموظف في نفس الفترة الزمنية (طلب رقم ${number})`,
      en: `A duplicate hosting request already exists for this profile in the same date range (Request ${number})`,
    });
  }

  const { maxNights, maxVisitsPerYear, cooldownDays } =
    await visitLimits(propertyId);

  const nights = Math.max(0, nightsBetween(fromDate, toDate));
  if (maxNights > 0 && nights > maxNights)
    return issue(409, "OVER_MAX_NIGHTS", {
      ar: `مدة الزيارة (${nights} ليلة) تتجاوز الحد المسموح (${maxNights} ليلة)`,
      en: `The visit length (${nights} nights) exceeds the allowed maximum (${maxNights} nights)`,
    });

  if (maxVisitsPerYear > 0) {
    const year = fromDate.slice(0, 4);
    const count = await pool.query(
      `SELECT COUNT(*)::int AS n
         FROM public.hosting_requests
        WHERE clock_number = $1
          AND property_id  = $2
          AND status IN ('in_signing', 'approved')
          AND from_date >= $3 AND from_date <= $4
          AND id <> $5`,
      [clockNumber, propertyId, `${year}-01-01`, `${year}-12-31`, except],
    );
    if ((count.rows[0]?.n ?? 0) >= maxVisitsPerYear)
      return issue(409, "OVER_MAX_VISITS", {
        ar: `تم بلوغ الحد الأقصى لعدد الزيارات في السنة (${maxVisitsPerYear}) لهذا الموظف`,
        en: `This employee has reached the maximum number of visits per year (${maxVisitsPerYear})`,
      });
  }

  if (cooldownDays > 0) {
    const last = await pool.query(
      `SELECT MAX(to_date)::text AS last_to
         FROM public.hosting_requests
        WHERE clock_number = $1
          AND property_id  = $2
          AND status IN ('in_signing', 'approved')
          AND to_date < $3
          AND id <> $4`,
      [clockNumber, propertyId, fromDate, except],
    );
    const lastTo = last.rows[0]?.last_to;
    const gap = lastTo ? nightsBetween(lastTo, fromDate) : cooldownDays;
    if (gap < cooldownDays)
      return issue(409, "VISIT_TOO_SOON", {
        ar: `يجب مرور ${cooldownDays} يوم بين الزيارات (متبقٍ ${cooldownDays - gap} يوم)`,
        en: `A ${cooldownDays}-day gap is required between visits (${cooldownDays - gap} day(s) remaining)`,
      });
  }
  return null;
}

/**
 * What holds a room of the visit hotel: a resident living in it now, or a
 * booking that shares a night with the visit. Without dates only residents
 * count, since a booking matters only for the nights it covers.
 */
export async function visitRoomUse(
  tenantDb: any,
  hotelId: number,
  roomId: number,
  stay: { from: string; to: string } | null,
  exceptRequestId?: number,
): Promise<{ occupied: boolean; booking: RoomBooking | null }> {
  const residents = await tenantDb.execute(sql`
    SELECT 1 FROM assignments
     WHERE room_id = ${roomId} AND status = 'ACTIVE' LIMIT 1`);
  const bookings = stay
    ? await loadRoomBookings(tenantDb, hotelId, roomId, null, exceptRequestId)
    : [];
  return {
    occupied: residents.rows.length > 0,
    booking:
      bookings.find((b) =>
        staysOverlap(
          { checkIn: b.from, checkOut: b.to },
          { checkIn: stay!.from, checkOut: stay!.to },
        ),
      ) ?? null,
  };
}

/** Why the visit cannot have this room of `hotelId`, or null when it can. */
export async function visitRoomIssue(visit: {
  hotelId: number;
  roomId: number;
  fromDate: string;
  toDate: string;
  exceptRequestId?: number;
}): Promise<VisitIssue | null> {
  const use = await withTenant(visit.hotelId, async (tenantDb) => {
    const room = await tenantDb.execute(
      sql`SELECT 1 FROM rooms WHERE id = ${visit.roomId}`,
    );
    if (room.rows.length === 0) return null;
    return visitRoomUse(
      tenantDb,
      visit.hotelId,
      visit.roomId,
      { from: visit.fromDate, to: visit.toDate },
      visit.exceptRequestId,
    );
  });
  if (!use)
    return issue(400, "ROOM_NOT_FOUND", {
      ar: "الغرفة المختارة غير موجودة في فندق الزيارة",
      en: "The chosen room is not in the visit hotel",
    });
  if (use.occupied)
    return issue(409, "ROOM_OCCUPIED", {
      ar: "غرفة الزيارة المختارة ساكنة حالياً",
      en: "The chosen visit room is occupied",
    });
  if (use.booking) {
    const period = bookingPeriod(use.booking);
    return issue(409, "ROOM_BOOKED", {
      ar: `غرفة الزيارة المختارة محجوزة ${period.ar}`,
      en: `The chosen visit room is booked ${period.en}`,
    });
  }
  return null;
}
