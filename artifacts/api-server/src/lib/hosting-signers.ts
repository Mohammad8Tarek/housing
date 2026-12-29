// Who signs a hosting request step, and how they are told it is their turn.
//
// An approval post ("housing_manager", "hr_manager", ...) is normally stored
// as the user's job title; older accounts carry it as a role. Signing, the
// live notices and the bell all go through postKeys(), so whoever may sign a
// step is also the one who hears about it.
import { pool } from "@workspace/db";
import { isBlockedUserStatus } from "../middlewares/permissions.js";
import { logger } from "./logger.js";
import { broadcastToProperty, notifyUsers } from "./websocket.js";

export function approvalRoleKey(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** The approval posts a user holds, from the job title and every role. */
export function postKeys(jobTitle: unknown, roles: unknown): Set<string> {
  const values = [jobTitle, ...(Array.isArray(roles) ? roles : [roles])];
  return new Set(values.map(approvalRoleKey).filter(Boolean));
}

export interface UserRow {
  id: number;
  username: string;
  phone: string | null;
  roles: string[] | null;
  job_title: string | null;
  property_id: number | null;
  property_ids: Array<number | string> | null;
  status: string | null;
}

/** May this account sign a `role` step of a request owned by `propertyId`? */
export function canSignStep(
  user: UserRow,
  role: string,
  propertyId: number,
): boolean {
  if (isBlockedUserStatus(user.status)) return false;
  if (!postKeys(user.job_title, user.roles).has(approvalRoleKey(role)))
    return false;
  const roles = (user.roles ?? []).map(approvalRoleKey);
  if (roles.includes("super_admin") || roles.includes("system_admin"))
    return true;
  const hotels = user.property_ids?.length
    ? user.property_ids.map(Number)
    : [Number(user.property_id)];
  return hotels.includes(Number(propertyId));
}

export interface PendingStep {
  stepOrder: number;
  role: string;
  labelAr: string;
  labelEn: string;
  signers: Array<{ id: number; username: string; phone: string | null }>;
}

/**
 * The step a request waits on and who can sign it: active users holding the
 * post in the request's hotel who have not already acted on this request (one
 * person cannot sign two steps). Null when nothing is waiting.
 */
export async function pendingStep(
  requestId: number,
): Promise<PendingStep | null> {
  try {
    return await loadPendingStep(requestId);
  } catch (err) {
    // The signature is already saved: failing to look up the next signer must
    // not turn it into an error.
    logger.error({ err, requestId }, "[hosting-requests] signer lookup failed");
    return null;
  }
}

async function loadPendingStep(requestId: number): Promise<PendingStep | null> {
  const stepRes = await pool.query(
    `SELECT r.property_id, s.step_order, s.role_required, s.label_ar, s.label_en
       FROM public.hosting_requests r
       JOIN public.hosting_request_approval_steps s
         ON s.request_id = r.id AND s.step_order = r.current_step_order
      WHERE r.id = $1 AND r.status = 'in_signing' AND s.status = 'pending'
      LIMIT 1`,
    [requestId],
  );
  const step = stepRes.rows[0];
  if (!step) return null;
  const usersRes = await pool.query(
    `SELECT u.id, u.username, u.phone, u.roles, u.job_title, u.property_id,
            u.property_ids, u.status
       FROM public.users u
      WHERE NOT EXISTS (
              SELECT 1 FROM public.hosting_request_approval_steps a
               WHERE a.request_id = $1 AND a.signed_by_user_id = u.id
                 AND a.status IN ('signed', 'rejected', 'returned'))`,
    [requestId],
  );
  return {
    stepOrder: Number(step.step_order),
    role: step.role_required,
    labelAr: step.label_ar || step.role_required,
    labelEn: step.label_en || step.role_required,
    signers: (usersRes.rows as UserRow[])
      .filter((u) => canSignStep(u, step.role_required, step.property_id))
      .map((u) => ({ id: u.id, username: u.username, phone: u.phone })),
  };
}

export interface Notice {
  title: string;
  message: string;
  titleAr: string;
  messageAr: string;
}

/** A pop-up on every open screen of these users, whichever hotel it shows. */
export function notify(
  userIds: number[],
  requestId: number,
  notice: Notice,
): void {
  try {
    notifyUsers(userIds, {
      type: "notification",
      module: "notifications",
      action: "created",
      data: { ...notice, entityId: requestId },
    });
  } catch (err) {
    // A notice must never fail the approval it reports.
    logger.warn({ err, requestId }, "[hosting-requests] notice failed");
  }
}

/** Open request lists and bells in these hotels reload. */
export function refreshRequests(...propertyIds: unknown[]): void {
  for (const id of new Set(propertyIds.map(Number).filter((n) => n > 0))) {
    broadcastToProperty(id, { module: "hosting-requests", action: "updated" });
    broadcastToProperty(id, { module: "notifications", action: "updated" });
  }
}
