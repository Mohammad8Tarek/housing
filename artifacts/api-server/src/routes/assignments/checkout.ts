import { Router } from "express";
import { withTenant, assignmentsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import {
  CheckoutAssignmentBody,
  CheckoutAssignmentParams,
  CheckoutAssignmentResponse,
} from "@workspace/api-zod";
import { logActivity } from "../../lib/activity-logger.js";
import { requireAnyPermission } from "../../middlewares/permissions.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import { notifyResidentStay } from "../../lib/resident-notify.js";
import { getTenantId, su } from "../../lib/request-utils.js";
import { findAssignmentAcrossAllProperties } from "../../lib/cross-property-service.js";
import { checkoutStayInTx } from "../../lib/stay-checkout.js";
import { fmtAssignment } from "./shared.js";
import { validate } from "../../middlewares/validate.js";
import { IdParams } from "../../validation/schemas.js";

const router: Router = Router();

// ─── POST /assignments/:id/checkout ──────────────────────────────────────
router.post(
  "/assignments/:id/checkout",
  requireAnyPermission(
    ["accommodation", "checkout"],
    ["accommodation", "edit"],
  ),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);

    const params = CheckoutAssignmentParams.safeParse(req.params);
    const parsed = CheckoutAssignmentBody.safeParse(req.body);
    if (!params.success || !parsed.success) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }

    const rawReason = String(
      (req.body as any)?.checkOutReason || (req.body as any)?.reason || "",
    ).trim();
    if (!rawReason) {
      res.status(400).json({
        error:
          "سبب تسجيل الخروج والمغادرة إلزامي (Check-out reason is mandatory)",
      });
      return;
    }

    // Try finding assignment in propertyId first
    let assignment: any = null;
    if (propertyId) {
      try {
        [assignment] = await withTenant(propertyId, async (tenantDb) => {
          return tenantDb
            .select()
            .from(assignmentsTable)
            .where(eq(assignmentsTable.id, params.data.id))
            .limit(1);
        });
      } catch (e) {
        // Fall through to cross-property search
      }
    }

    // If not found in propertyId or propertyId wasn't passed, search all properties
    if (!assignment) {
      const crossFound = await findAssignmentAcrossAllProperties(
        params.data.id,
      );
      if (crossFound) {
        propertyId = crossFound.propertyId;
        assignment = crossFound.assignment;
      }
    }

    if (!assignment) {
      res.status(404).json({ error: "Assignment not found" });
      return;
    }

    const authUser = (req as any).authUser;
    if (
      authUser &&
      !authUser.isSystemAdmin &&
      Array.isArray(authUser.propertyIds) &&
      authUser.propertyIds.length > 0 &&
      !authUser.propertyIds.includes(propertyId)
    ) {
      res.status(403).json({
        error: "Access denied to the hotel where this resident is housed",
      });
      return;
    }

    const statusUpper = String(assignment.status || "").toUpperCase();
    if (!["ACTIVE", "VACATION", "OCCUPIED_VACATION"].includes(statusUpper)) {
      res.status(409).json({
        error: `لا يمكن تسجيل مغادرة للتسكين رقم #${assignment.id} لأن حالته الحالية هي (${assignment.status}). تسجيل الخروج متاح فقط للتسكين النشط أو المقيمين في إجازة.`,
      });
      return;
    }

    // Close the stay in one transaction (assignment row locked first): a
    // second checkout of the same stay — double click, retry — waits for this
    // one and then gets 409 instead of decrementing the room twice.
    const result = await withTenant(propertyId, (tenantDb) =>
      checkoutStayInTx(tenantDb, {
        assignmentId: params.data.id,
        checkOutDate: parsed.data.checkOutDate || new Date().toISOString(),
        reason: rawReason,
        notes: parsed.data.notes || null,
      }),
    );

    if (!result.ok) {
      if (result.status === 404) {
        res.status(404).json({ error: "Assignment not found" });
        return;
      }
      res.status(409).json({
        error: `لا يمكن تسجيل مغادرة للتسكين رقم #${params.data.id} لأن حالته الحالية هي (${result.currentStatus}). تسجيل الخروج متاح فقط للتسكين النشط أو المقيمين في إجازة.`,
        errorEn: `Assignment #${params.data.id} is ${result.currentStatus}; only an active stay can be checked out.`,
        code: result.code,
      });
      return;
    }

    const s = su(req);
    const roomNum = result.room?.roomNumber ?? "";
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `تسجيل مغادرة من الغرفة رقم ${roomNum} - الموظف #${result.assignment!.profileId} (السبب: ${rawReason})`,
      actionType: "CHECKOUT",
      module: "accommodation",
      entityType: "assignment",
      entityId: result.assignment!.id,
      details: {
        roomNumber: roomNum,
        roomId: result.room?.id,
        profileId: result.assignment!.profileId,
        checkoutDate: new Date().toISOString(),
        checkoutReason: rawReason,
        performedBy: s.username,
        performedByRole: s.userRole,
      },
    });

    broadcastToProperty(propertyId, {
      module: "accommodation",
      action: "checkout",
      entityId: result.assignment!.id,
    });
    if (result.room)
      broadcastToProperty(propertyId, {
        module: "housing",
        action: "updated",
        entityId: result.room.id,
      });
    if (result.reservation)
      broadcastToProperty(propertyId, {
        module: "reservations",
        action: "checkout",
        entityId: result.reservation.id,
      });
    broadcastToProperty(propertyId, { module: "dashboard", action: "sync" });

    // Push to the resident's own opted-in devices (never blocks the response).
    void notifyResidentStay(propertyId, result.assignment!.profileId, {
      kind: "check_out",
      roomNumber: roomNum,
    });

    res.json(
      CheckoutAssignmentResponse.parse({
        ...fmtAssignment(result.assignment!),
        propertyId,
      }),
    );
  },
);

export default router;
