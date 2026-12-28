// Bell alerts for hosting requests that wait for a signature.
//
// A signer sees every request that waits for them, in all their hotels,
// whichever hotel is on screen. System admins also see what waits for someone
// else in the hotel(s) on screen.
import { pool } from "@workspace/db";
import {
  hasPermission,
  scopeAllowsProperty,
} from "../middlewares/permissions.js";
import { approvalRoleKey, postKeys } from "./hosting-signers.js";
import { logger } from "./logger.js";

export interface PendingSignatureRow {
  id: number;
  request_number: string;
  profile_name: string;
  property_id: number;
  hotel_name: string | null;
  step_order: number;
  role_required: string;
  label_ar: string | null;
  label_en: string | null;
  /** Changes with every signature, return and edit. */
  version: string | number;
  /** This user already signed another step, so cannot sign this one. */
  acted: boolean;
}

export function pendingSignatureNotification(
  row: PendingSignatureRow,
  mine: boolean,
  otherHotel: boolean,
) {
  const hotel = otherHotel && row.hotel_name ? row.hotel_name : null;
  const forEn = `Hosting request ${row.request_number} for ${row.profile_name}${hotel ? ` (${hotel})` : ""}`;
  const forAr = `طلب الاستضافة ${row.request_number} للموظف ${row.profile_name}${hotel ? ` (${hotel})` : ""}`;
  const postEn = row.label_en || row.role_required;
  const postAr = row.label_ar || row.role_required;
  return {
    // One alert per step: having seen the request at step 1 must not hide it
    // when it comes back for step 2.
    id: `hosting-requests-${row.id}-${row.step_order}-${row.version}`,
    type: "HOSTING_REQUEST_PENDING",
    category: "accommodation",
    priority: "high" as const,
    title: mine
      ? "Hosting Request Waiting for Your Signature"
      : "Pending Hosting Request Approval",
    titleAr: mine
      ? "طلب استضافة في انتظار توقيعك"
      : "طلب استضافة بانتظار الاعتماد",
    description: mine
      ? `${forEn} needs your approval as ${postEn}`
      : `${forEn} is waiting for ${postEn} approval`,
    descriptionAr: mine
      ? `${forAr} ينتظر توقيعك كـ ${postAr}`
      : `${forAr} بانتظار اعتماد ${postAr}`,
    entityId: row.id,
    entityType: "hosting_requests",
    targetUrl: `/hosting-requests/${encodeURIComponent(row.request_number)}`,
    createdAt: new Date().toISOString(),
  };
}

/** `propertyId` null = the All Properties screen. */
export async function pendingSignatureNotifications(
  authUser: any,
  propertyId: number | null,
) {
  if (!authUser || !hasPermission(authUser, "hosting_requests", "view"))
    return [];
  try {
    const isAdmin = authUser.isSystemAdmin === true;
    const hotels = ((authUser.propertyIds ?? []) as number[]).filter((id) =>
      scopeAllowsProperty(authUser, "hosting_requests", "view", id),
    );
    // public.*: hotel schemas have empty tables of the same names.
    const res = await pool.query(
      `SELECT r.id, r.request_number, r.profile_name, r.property_id,
              COALESCE(NULLIF(p.display_name, ''), p.name) AS hotel_name,
              s.step_order, s.role_required, s.label_ar, s.label_en,
              floor(extract(epoch FROM r.updated_at))::bigint AS version,
              EXISTS (
                SELECT 1 FROM public.hosting_request_approval_steps a
                 WHERE a.request_id = r.id AND a.signed_by_user_id = $1
                   AND a.status IN ('signed', 'rejected', 'returned')
              ) AS acted
         FROM public.hosting_requests r
         JOIN public.hosting_request_approval_steps s
           ON s.request_id = r.id AND s.step_order = r.current_step_order
         LEFT JOIN public.properties p ON p.id = r.property_id
        WHERE r.status = 'in_signing' AND s.status = 'pending'
          AND ($2::boolean OR r.property_id = ANY($3::int[]))
        ORDER BY r.updated_at DESC
        LIMIT 200`,
      [authUser.id, isAdmin, hotels],
    );
    const posts = postKeys(authUser.jobTitle, authUser.roles);
    return (res.rows as PendingSignatureRow[])
      .map((row) => {
        const mine =
          !row.acted && posts.has(approvalRoleKey(row.role_required));
        const onScreen = propertyId === null || row.property_id === propertyId;
        if (!mine && !(isAdmin && onScreen)) return null;
        return pendingSignatureNotification(
          row,
          mine,
          row.property_id !== propertyId,
        );
      })
      .filter((n) => n !== null)
      .slice(0, 30);
  } catch (err) {
    logger.error({ err }, "[notifications] pending signatures failed");
    return [];
  }
}
