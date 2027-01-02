import { Router } from "express";
import type { z } from "zod";
import { pool } from "@workspace/db";
import { logActivity } from "../../lib/activity-logger.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import { pendingStep, refreshRequests } from "../../lib/hosting-signers.js";
import { requirePermission } from "../../middlewares/permissions.js";
import {
  CreateFamilyVisitBody,
  su,
  resolveRequestId,
  canAccessProperty,
  inaccessibleHotelIds,
  HOTEL_ACCESS_DENIED_MESSAGE,
} from "./shared.js";
import { buildHostingRequestUpdate } from "./update-query.js";
import { tellSigners } from "./tell-signers.js";
import { validate } from "../../middlewares/validate.js";
import { RequestRefParams } from "../../validation/schemas.js";
import { logger } from "../../lib/logger.js";
import { toDay } from "../../lib/date-range.js";
import {
  visitDatesIssue,
  visitRoomIssue,
  type VisitIssue,
} from "./visit-checks.js";

const router: Router = Router();

/**
 * Why an edit cannot be saved, or null. Only what the edit changes is
 * checked, so a note on an older request can always be saved; a returned
 * request holds its dates and room again, so there everything is checked.
 */
async function editIssue(
  current: any,
  body: z.infer<typeof CreateFamilyVisitBody>,
  resubmitted: boolean,
): Promise<VisitIssue | null> {
  const open = ["in_signing", "pending", "approved"].includes(current.status);
  if (!open && !resubmitted) return null;

  const requestId = Number(current.id);
  const owner = Number(current.property_id);
  const savedHotel = Number(current.visit_hotel_id) || owner;
  const savedRoom = Number(current.assigned_room_id) || null;
  const hotelId = body.visitHotelId || savedHotel;
  const roomId = body.assignedRoomId || savedRoom;
  const movesDates =
    toDay(body.fromDate) !== current.from_date ||
    toDay(body.toDate) !== current.to_date;
  const movesRoom = hotelId !== savedHotel || roomId !== savedRoom;

  if (movesRoom && current.guest_hosting_id)
    return {
      status: 409,
      code: "ALREADY_IN_GUEST_HOSTING",
      message:
        "الطلب وصل صفحة تسكين الاستضافات، فتغيير الغرفة أو فندق الزيارة بيتم من هناك / The request is on the Guest Hosting page; change its room or visit hotel there",
    };
  // A room belongs to one hotel: the saved one means nothing in another.
  if (hotelId !== savedHotel && savedRoom && !body.assignedRoomId)
    return {
      status: 400,
      code: "ROOM_REQUIRED",
      message:
        "اختر غرفة في فندق الزيارة الجديد / Choose a room in the new visit hotel",
    };

  const stay = {
    fromDate: body.fromDate,
    toDate: body.toDate,
    exceptRequestId: requestId,
  };
  if (movesDates || resubmitted) {
    const dates = await visitDatesIssue({
      ...stay,
      clockNumber: current.clock_number,
      propertyId: owner,
    });
    if (dates) return dates;
  }
  return roomId &&
    !current.guest_hosting_id &&
    (movesDates || movesRoom || resubmitted)
    ? visitRoomIssue({ ...stay, hotelId, roomId })
    : null;
}

// PUT /api/hosting-requests/:id - Edit request
router.put(
  "/hosting-requests/:id",
  requirePermission("hosting_requests", "edit"),
  validate({ params: RequestRefParams }),
  async (req, res): Promise<void> => {
    const user = su(req);
    try {
      const requestId = await resolveRequestId(String(req.params.id));
      if (!requestId) {
        res.status(404).json({ success: false, message: "Request not found" });
        return;
      }

      const parsed = CreateFamilyVisitBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          success: false,
          message: parsed.error.issues.map((e: any) => e.message).join(", "),
        });
        return;
      }
      const body = parsed.data;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        const lockRes = await client.query(
          `SELECT id, status, request_number, property_id, hotel_id,
                  visit_hotel_id, clock_number, assigned_room_id,
                  guest_hosting_id, from_date::text AS from_date,
                  to_date::text AS to_date
             FROM public.hosting_requests WHERE id = $1 FOR UPDATE`,
          [requestId],
        );
        if (lockRes.rows.length === 0) {
          await client.query("ROLLBACK");
          res.status(404).json({
            success: false,
            message: "Request not found or access denied",
          });
          return;
        }

        // Tenant isolation: a user may only edit a request owned by a property
        // they belong to (system admins excepted). Mirrors the DELETE handler's
        // SQL filter and the sign/reject/reback workflow guards.
        if (
          !canAccessProperty(
            lockRes.rows[0].property_id,
            user.propertyIds,
            user.isSystemAdmin,
          )
        ) {
          await client.query("ROLLBACK");
          res.status(404).json({
            success: false,
            message: "Request not found or access denied",
          });
          return;
        }

        // A changed home hotel / visit residence must be one this user may
        // access (values already on the request are left as they are).
        const current = lockRes.rows[0];
        const changedHotels = [
          body.hotelId !== Number(current.hotel_id) ? body.hotelId : null,
          body.visitHotelId !== Number(current.visit_hotel_id)
            ? body.visitHotelId
            : null,
        ];
        if (inaccessibleHotelIds(user, changedHotels).length > 0) {
          await client.query("ROLLBACK");
          res
            .status(403)
            .json({ success: false, message: HOTEL_ACCESS_DENIED_MESSAGE });
          return;
        }

        const reqStatus = lockRes.rows[0]?.status;
        if (
          reqStatus !== "in_signing" &&
          reqStatus !== "returned" &&
          !user.isSystemAdmin
        ) {
          await client.query("ROLLBACK");
          res.status(400).json({
            success: false,
            message:
              "Cannot edit this request in its current status unless you are an admin",
          });
          return;
        }

        const resubmitted = reqStatus === "returned";
        const problem = await editIssue(current, body, resubmitted);
        if (problem) {
          await client.query("ROLLBACK");
          const { status, ...rest } = problem;
          res.status(status).json({ success: false, ...rest });
          return;
        }

        const update = buildHostingRequestUpdate(body, requestId);
        await client.query(update.text, update.values);

        // Editing a returned request sends it back for signing: the step that
        // returned it waits again, for the same post, with no trace of the
        // earlier action (which would bar that person from signing it).
        if (resubmitted) {
          await client.query(
            `UPDATE public.hosting_request_approval_steps
                SET status = 'pending', signed_by_user_id = NULL,
                    signed_at = NULL, signature_image_url_snapshot = NULL,
                    comment = NULL, waiting_since = NOW()
              WHERE request_id = $1 AND status = 'returned'`,
            [requestId],
          );
          await client.query(
            `UPDATE public.hosting_requests
                SET status = 'in_signing', rejected_at_step = NULL,
                    rejection_reason = NULL
              WHERE id = $1`,
            [requestId],
          );
        }

        await client.query("COMMIT");

        await logActivity({
          req,
          propertyId: user.propertyId ?? 0,
          username: user.username,
          userId: user.userId,
          userRole: user.userRole,
          action: "HOSTING_REQUEST_EDITED",
          actionType: "UPDATE",
          module: "accommodation",
          entityType: "hosting_request",
          entityId: requestId,
          details: resubmitted
            ? "Edited hosting request and sent it back for signing"
            : "Edited hosting request",
        });
        const step = resubmitted ? await pendingStep(requestId) : null;
        const waitingWithNoSigner = step
          ? tellSigners(step, {
              requestId,
              requestNumber: current.request_number,
              propertyId: current.property_id,
              titleEn: "Family visit request sent again",
              titleAr: "أُعيد إرسال طلب الزيارة بعد التعديل",
            })
          : null;

        broadcastToProperty(user.propertyId, {
          type: "data_updated",
          module: "accommodation",
          action: "updated",
        });
        refreshRequests(current.property_id);

        res.json({
          success: true,
          message: "Request updated successfully",
          resubmitted,
          waitingWithNoSigner,
        });
      } catch (txErr: unknown) {
        await client.query("ROLLBACK");
        throw txErr;
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      logger.error({ err }, "ROUTE ERROR");
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, message });
    }
  },
);

// DELETE /api/hosting-requests/:id - Delete request
router.delete(
  "/hosting-requests/:id",
  requirePermission("hosting_requests", "delete"),
  validate({ params: RequestRefParams }),
  async (req, res): Promise<void> => {
    const user = su(req);
    try {
      const requestId = await resolveRequestId(String(req.params.id));
      if (!requestId) {
        res.status(404).json({ success: false, message: "Request not found" });
        return;
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        let checkRes;
        if (user.isSystemAdmin) {
          checkRes = await client.query(
            "SELECT id, property_id FROM public.hosting_requests WHERE id = $1 FOR UPDATE",
            [requestId],
          );
        } else {
          checkRes = await client.query(
            "SELECT id, property_id FROM public.hosting_requests WHERE id = $1 AND property_id = ANY($2::int[]) FOR UPDATE",
            [requestId, user.propertyIds],
          );
        }
        if (checkRes.rows.length === 0) {
          await client.query("ROLLBACK");
          res.status(404).json({
            success: false,
            message: "Request not found or access denied",
          });
          return;
        }

        await client.query(
          "DELETE FROM public.hosting_request_approval_steps WHERE request_id = $1",
          [requestId],
        );
        await client.query(
          "DELETE FROM public.hosting_requests WHERE id = $1",
          [requestId],
        );

        await client.query("COMMIT");

        await logActivity({
          req,
          propertyId: user.propertyId ?? 0,
          username: user.username,
          userId: user.userId,
          userRole: user.userRole,
          action: "HOSTING_REQUEST_DELETED",
          actionType: "DELETE",
          module: "accommodation",
          entityType: "hosting_request",
          entityId: requestId,
          details: "Deleted hosting request",
        });

        broadcastToProperty(user.propertyId, {
          type: "data_updated",
          module: "accommodation",
          action: "deleted",
        });
        refreshRequests(checkRes.rows[0].property_id);

        res.json({ success: true, message: "Request deleted successfully" });
      } catch (txErr: unknown) {
        await client.query("ROLLBACK");
        throw txErr;
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      logger.error({ err }, "ROUTE ERROR");
      const message = err instanceof Error ? err.message : String(err);
      res.status(500).json({ success: false, message });
    }
  },
);

export default router;
