// Reservations that say a guest is in the building while no bed is held for
// them: status CHECKED_IN, but no open stay (assignment ACTIVE / VACATION)
// belongs to the reservation. A stay belongs to it when its notes carry
// "حجز رقم #<id>" (written at reservation check-in) or its resident has the
// reservation's profile code / national ID. Such records come from a stay
// that was ended by a route that did not close the reservation (fixed in
// lib/stay-checkout.ts) and must be shown, not hidden, so someone decides
// whether the guest left or still lives there.
import { sql } from "drizzle-orm";
import type { TenantDb } from "./stay-checkout.js";

export interface StaleCheckedInReservation {
  id: number;
  firstName: string;
  lastName: string;
  profileCode: string | null;
  roomId: number | null;
  roomNumber: string | null;
  checkInDate: string | null;
  checkOutDate: string | null;
}

/** SQL condition: reservation `r` has no open stay behind it. */
export const RESERVATION_WITHOUT_OPEN_STAY_SQL = `NOT EXISTS (
  SELECT 1 FROM assignments a
  LEFT JOIN profiles p ON p.id = a.profile_id
  WHERE upper(a.status) IN ('ACTIVE', 'VACATION', 'OCCUPIED_VACATION')
    AND (
      a.notes ~ ('حجز رقم #' || r.id || '([^0-9]|$)')
      OR (coalesce(trim(r.profile_code), '') <> '' AND trim(p.profile_id) = trim(r.profile_code))
      OR (coalesce(trim(r.guest_id_card_number), '') <> '' AND trim(p.national_id) = trim(r.guest_id_card_number))
    )
)`;

/**
 * Checked-in reservations with no open stay, oldest check-out first.
 * `pastCheckOutBefore` (YYYY-MM-DD) keeps only those whose check-out date is
 * before that day. Runs in the caller's tenant transaction (search_path).
 */
export async function listStaleCheckedInReservations(
  tenantDb: TenantDb,
  opts: { pastCheckOutBefore?: string; limit?: number } = {},
): Promise<StaleCheckedInReservation[]> {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);
  const before = opts.pastCheckOutBefore
    ? sql`AND nullif(r.check_out_date, '') IS NOT NULL AND left(r.check_out_date, 10) < ${opts.pastCheckOutBefore}`
    : sql``;
  const result: any = await tenantDb.execute(sql`
    SELECT r.id, r.first_name, r.last_name, r.profile_code, r.room_id,
           rm.room_number, r.check_in_date, r.check_out_date
    FROM reservations r
    LEFT JOIN rooms rm ON rm.id = r.room_id
    WHERE r.status = 'CHECKED_IN'
      ${before}
      AND ${sql.raw(RESERVATION_WITHOUT_OPEN_STAY_SQL)}
    ORDER BY nullif(r.check_out_date, '') ASC NULLS LAST, r.id ASC
    LIMIT ${limit}
  `);
  const rows: any[] = Array.isArray(result) ? result : (result?.rows ?? []);
  return rows.map((r) => ({
    id: Number(r.id),
    firstName: r.first_name ?? "",
    lastName: r.last_name ?? "",
    profileCode: r.profile_code ?? null,
    roomId: r.room_id == null ? null : Number(r.room_id),
    roomNumber: r.room_number ?? null,
    checkInDate: r.check_in_date ?? null,
    checkOutDate: r.check_out_date ?? null,
  }));
}
