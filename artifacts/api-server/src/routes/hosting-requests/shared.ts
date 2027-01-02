// Helpers shared by the hosting-requests route modules.
import { pool } from "@workspace/db";
import { logger } from "../../lib/logger.js";
import { safeSchemaName } from "../../lib/pg-ident.js";
import { z } from "zod/v4";
import { parseDay } from "../../validation/field-rules.js";
import { getTenantId } from "../../lib/request-utils.js";
import { approvalRoleKey, postKeys } from "../../lib/hosting-signers.js";
import { guestHostingPropertyId } from "./guest-hosting.js";
import {
  MAX_STEP_MINUTES,
  MIN_STEP_MINUTES,
} from "../../validation/schemas.js";
import { todayISO } from "@workspace/dates";

export const APPROVAL_ROLES = [
  "housing_manager",
  "hr_manager",
  "accounts_manager",
] as const;

export const STEP_ROLES: Record<number, string> = {
  1: "housing_manager",
  2: "hr_manager",
  3: "accounts_manager",
};

export interface SignatureStepPolicyItem {
  stepOrder: number;
  roleRequired: string;
  labelAr: string;
  labelEn: string;
  isMandatory?: boolean;
  /** Minutes the step may wait for its signer; empty = no limit. */
  timeLimitMinutes?: number | null;
  /** Passes by itself once that time runs out. */
  autoBypass?: boolean;
}

/** A hotel's policy is stored as the settings page sent it, so read it safely. */
export function stepTiming(step: {
  timeLimitMinutes?: unknown;
  autoBypass?: unknown;
}): { timeLimitMinutes: number | null; autoBypass: boolean } {
  const minutes = Number(step.timeLimitMinutes);
  const valid =
    Number.isInteger(minutes) &&
    minutes >= MIN_STEP_MINUTES &&
    minutes <= MAX_STEP_MINUTES;
  return {
    timeLimitMinutes: valid ? minutes : null,
    autoBypass: valid && step.autoBypass === true,
  };
}

export const DEFAULT_SIGNATURE_POLICY: SignatureStepPolicyItem[] = [
  {
    stepOrder: 1,
    roleRequired: "housing_manager",
    labelAr: "مدير السكن",
    labelEn: "Housing Manager",
    isMandatory: true,
  },
  {
    stepOrder: 2,
    roleRequired: "hr_manager",
    labelAr: "مدير الموارد البشرية",
    labelEn: "Human Resources Manager",
    isMandatory: true,
  },
  {
    stepOrder: 3,
    roleRequired: "accounts_manager",
    labelAr: "المدير المالي / الحسابات",
    labelEn: "Accounts / Finance Manager",
    isMandatory: true,
  },
];

export async function getPropertySignaturePolicy(
  propertyId?: number | null,
): Promise<SignatureStepPolicyItem[]> {
  if (!propertyId) return DEFAULT_SIGNATURE_POLICY;
  try {
    const propRes = await pool.query(
      "SELECT schema_name FROM public.properties WHERE id = $1 LIMIT 1",
      [propertyId],
    );
    const schema = propRes.rows[0]?.schema_name;
    if (schema && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema)) {
      const sRes = await pool.query(
        `SELECT hosting_request_signature_policy FROM "${schema}".settings LIMIT 1`,
      );
      const policy = sRes.rows[0]?.hosting_request_signature_policy;
      if (Array.isArray(policy) && policy.length > 0) {
        return policy;
      }
    }
  } catch (err: any) {
    logger.warn(
      { err: err.message, propertyId },
      "Could not fetch property signature policy, falling back to default",
    );
  }
  return DEFAULT_SIGNATURE_POLICY;
}

const visitDate = (label: string) =>
  z
    .string()
    .min(1)
    .max(40)
    .refine((v) => {
      const d = parseDay(v);
      return d !== null && d !== "invalid";
    }, `${label} مش تاريخ صحيح / ${label} is not a valid date`);

export const CreateFamilyVisitBody = z
  .object({
    hotelId: z.number().optional(),
    visitHotelId: z.number().optional(),
    clockNumber: z.string().max(50).optional(),
    numberOfRooms: z
      .number()
      .int(
        "عدد الغرف لازم يكون رقم صحيح / Number of rooms must be a whole number",
      )
      .min(1)
      .max(
        20,
        "عدد الغرف لازم يكون من 1 لـ 20 / Number of rooms must be 1 to 20",
      ),
    assignedRoomId: z.number().int().optional(),
    familyMembersCount: z
      .number()
      .int(
        "عدد أفراد الأسرة لازم يكون رقم صحيح / Family members must be a whole number",
      )
      .min(1)
      .max(
        50,
        "عدد أفراد الأسرة لازم يكون من 1 لـ 50 / Family members must be 1 to 50",
      ),
    familyMembersIncluded: z.string().max(2000).optional(),
    fromDate: visitDate("تاريخ البداية From date"),
    toDate: visitDate("تاريخ النهاية To date"),
    consumedDays: z
      .number()
      .int()
      .min(
        1,
        "الزيارة لازم تكون ليلة واحدة على الأقل / The visit must be at least one night",
      )
      .max(366, "الزيارة مينفعش تزيد عن سنة / The visit cannot exceed a year"),
    remarks: z.string().max(2000).optional(),
    attachmentData: z.string().optional(),
  })
  .refine(
    (b) => {
      const f = parseDay(b.fromDate);
      const t = parseDay(b.toDate);
      return !f || !t || f === "invalid" || t === "invalid" || t >= f;
    },
    {
      message:
        "تاريخ نهاية الزيارة مينفعش يكون قبل تاريخ البداية / The visit end date cannot be before the start date",
      path: ["toDate"],
    },
  );

export const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(5000).default(25),
  status: z.string().optional(),
  hotelId: z.coerce.number().optional(),
  search: z.string().optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
});

export const SignBody = z.object({
  comment: z.string().optional(),
});

export const RejectBody = z.object({
  reason: z.string().min(1, "Rejection reason is required"),
});

export const RebackBody = z.object({
  reason: z.string().min(1, "Reback reason is required"),
});

export function su(req: any) {
  const s = req.session ?? {};
  const a = req.authUser as any;
  return {
    userId: s.userId,
    // The hotel on screen when the client names it (requirePermission has
    // checked the user may use it), else the one the session was opened on.
    propertyId: getTenantId(req) || s.propertyId,
    propertyIds: a?.propertyIds ?? (s.propertyId ? [s.propertyId] : []),
    username: s.username,
    userRole: Array.isArray(s.userRole) ? s.userRole[0] : s.userRole || "",
    // Every role and the current job title; the session only has the first
    // role, and the title as it was at login.
    roles: (a?.roles ?? [s.userRole].flat().filter(Boolean)) as string[],
    jobTitle: a?.jobTitle ?? s.jobTitle ?? "",
    isSystemAdmin: !!s.isSystemAdmin,
  };
}

export async function resolveRequestId(
  paramId: string,
): Promise<number | null> {
  let requestId = parseInt(paramId);
  if (isNaN(requestId)) {
    const lookupRes = await pool.query(
      "SELECT id FROM public.hosting_requests WHERE request_number = $1 LIMIT 1",
      [paramId],
    );
    if (lookupRes.rows.length === 0) return null;
    return lookupRes.rows[0].id;
  }
  return requestId;
}

export function canAccessProperty(
  requestPropertyId: number,
  userPropertyIds: number[],
  isSystemAdmin: boolean,
): boolean {
  if (isSystemAdmin) return true;
  return userPropertyIds.includes(requestPropertyId);
}

/**
 * The hotel ids a create/edit body points at (home hotel and visit residence)
 * that the user may not access. Empty when all are allowed.
 */
export function inaccessibleHotelIds(
  user: ReturnType<typeof su>,
  ids: Array<number | null | undefined>,
): number[] {
  return ids
    .filter((id): id is number => id != null && Number(id) > 0)
    .map(Number)
    .filter(
      (id) =>
        !canAccessProperty(
          id,
          (user.propertyIds ?? []).map(Number),
          user.isSystemAdmin,
        ),
    );
}

export const HOTEL_ACCESS_DENIED_MESSAGE =
  "لا يمكنك إنشاء أو تعديل طلب استضافة لفندق ليس لديك صلاحية عليه / You cannot create or edit a hosting request for a hotel you cannot access";

export function userMatchesApprovalRole(
  user: ReturnType<typeof su>,
  requiredRole: string,
): boolean {
  const required = approvalRoleKey(requiredRole);
  return !!required && postKeys(user.jobTitle, user.roles).has(required);
}

export async function hasAlreadyActedOnRequest(
  client: any,
  requestId: number,
  userId: number,
): Promise<boolean> {
  const existingAction = await client.query(
    `SELECT id
     FROM public.hosting_request_approval_steps
     WHERE request_id = $1
       AND signed_by_user_id = $2
       AND status IN ('signed', 'rejected', 'returned')
     LIMIT 1`,
    [requestId, userId],
  );
  return existingAction.rows.length > 0;
}

export async function generateRequestNumber(
  client: any,
  propertyId: number,
): Promise<string> {
  const year = Number(todayISO().slice(0, 4));
  let code = "FV";

  if (propertyId) {
    const propRes = await client.query(
      "SELECT code FROM public.properties WHERE id = $1",
      [propertyId],
    );
    if (propRes.rows.length > 0 && propRes.rows[0].code) {
      code = propRes.rows[0].code.toUpperCase();
    }
  }

  const prefix = `${code}-${year}-`;

  // Use advisory lock keyed by property+year to prevent race condition
  // NOTE: Uses the transaction client so the lock is held until COMMIT
  const lockKey = propertyId * 10000 + year || year;
  await client.query("SELECT pg_advisory_xact_lock($1)", [lockKey]);

  const res = await client.query(
    "SELECT COUNT(*)::int AS cnt FROM public.hosting_requests WHERE request_number LIKE $1",
    [`${prefix}%`],
  );
  const seq = (res.rows[0]?.cnt ?? 0) + 1;
  return `${prefix}${String(seq).padStart(4, "0")}`;
}

export async function getRequestWithSteps(
  requestId: number,
  propertyIds: number[],
  isSystemAdmin: boolean,
) {
  const requestRes = await pool.query(
    `SELECT fvr.*, p.display_name AS property_name, h1.display_name AS hotel_name, h2.display_name AS visit_hotel_name,
      cu.username AS creator_name,
      json_agg(
        json_build_object(
          'id', fas.id,
          'stepOrder', fas.step_order,
          'roleRequired', fas.role_required,
          'status', fas.status,
          'labelAr', fas.label_ar,
          'labelEn', fas.label_en,
          'signedByUserId', fas.signed_by_user_id,
          'signedAt', fas.signed_at,
          'signatureImageUrlSnapshot', fas.signature_image_url_snapshot,
          'comment', fas.comment,
          'timeLimitMinutes', fas.time_limit_minutes,
          'autoBypass', fas.auto_bypass,
          'waitingSince', fas.waiting_since,
          'bypassedAt', fas.bypassed_at,
          'signerName', su.username,
          'signerJobTitle', su.job_title
        ) ORDER BY fas.step_order
      ) FILTER (WHERE fas.id IS NOT NULL) AS approval_steps
    FROM public.hosting_requests fvr
    LEFT JOIN public.properties p ON p.id = fvr.property_id
    LEFT JOIN public.properties h1 ON h1.id = fvr.hotel_id
    LEFT JOIN public.properties h2 ON h2.id = fvr.visit_hotel_id
    LEFT JOIN public.hosting_request_approval_steps fas ON fas.request_id = fvr.id
    LEFT JOIN public.users su ON su.id = fas.signed_by_user_id
    LEFT JOIN public.users cu ON cu.id = fvr.requester_user_id
    WHERE fvr.id = $1
    GROUP BY fvr.id, p.display_name, h1.display_name, h2.display_name, cu.username`,
    [requestId],
  );
  if (requestRes.rows.length === 0) return null;
  const row = requestRes.rows[0];
  if (!isSystemAdmin && !propertyIds.includes(row.property_id)) return null;

  const request = {
    id: row.id,
    propertyId: row.property_id,
    requestNumber: row.request_number,
    hotelId: row.hotel_id,
    hotelName: row.hotel_name,
    visitHotelId: row.visit_hotel_id,
    visitHotelName: row.visit_hotel_name,
    profileName: row.profile_name,
    clockNumber: row.clock_number,
    department: row.department,
    position: row.position,
    numberOfRooms: row.number_of_rooms,
    assignedRoomId: row.assigned_room_id,
    assignedRoomNumber: row.assigned_room_number || null,
    familyMembersCount: row.family_members_count,
    familyMembersIncluded: row.family_members_included,
    fromDate: row.from_date,
    toDate: row.to_date,
    consumedDays: row.consumed_days,
    remarks: row.remarks,
    status: row.status,
    currentStepOrder: row.current_step_order,
    rejectedAtStep: row.rejected_at_step ?? null,
    rejectionReason: row.rejection_reason ?? null,
    creatorName: row.creator_name ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    propertyName: row.property_name,
    approvalSteps: row.approval_steps || [],
    routeChanges: row.route_changes ?? [],
    guestHostingId: row.guest_hosting_id,
    guestHostingStatus: row.guest_hosting_status ?? null,
    // The hotel whose Guest Hosting page lists it.
    guestHostingPropertyId: await guestHostingPropertyId(row),
    attachmentData: row.attachment_data,
  };

  if (request.assignedRoomId) {
    try {
      // The room is in the hotel being visited.
      const roomPropertyId = row.visit_hotel_id || row.property_id;
      const propRes = await pool.query(
        "SELECT schema_name FROM public.properties WHERE id = $1",
        [roomPropertyId],
      );
      const schemaName = safeSchemaName(
        propRes.rows[0]?.schema_name || `prop_${roomPropertyId}`,
      );
      const roomRes = await pool.query(
        `SELECT room_number FROM "${schemaName}".rooms WHERE id = $1`,
        [request.assignedRoomId],
      );
      if (roomRes.rows.length > 0) {
        request.assignedRoomNumber = roomRes.rows[0].room_number;
      }
    } catch (e) {
      logger.error({ err: e }, "Error fetching room number for family visit");
    }
  }

  return request;
}
