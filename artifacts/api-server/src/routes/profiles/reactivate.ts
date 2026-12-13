import { Router } from "express";
import { withTenant, profilesTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { logActivity } from "../../lib/activity-logger.js";
import { requirePermission } from "../../middlewares/permissions.js";
import {
  getTenantId,
  su,
  assertPropertyAccess,
} from "../../lib/request-utils.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import { resolveProfileTenant } from "./shared.js";
import { validate } from "../../middlewares/validate.js";
import { IdParams } from "../../validation/schemas.js";
import {
  canReactivateStatus,
  normalizeStatus,
} from "../../lib/reactivation.js";

const router: Router = Router();

// Rehired employee: set a profile that left the company back to ACTIVE so it
// can be housed again. Has its own permission, separate from profiles.edit.
router.post(
  "/profiles/:id/reactivate",
  requirePermission("profiles", "reactivate"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const id = Number(req.params.id);
    if (!id) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const resolved = await resolveProfileTenant(id, getTenantId(req));
    if (!resolved) {
      res.status(404).json({ error: "Profile not found" });
      return;
    }
    const { propertyId, profile } = resolved;
    if (!assertPropertyAccess(req, res, propertyId)) return;

    const previous = normalizeStatus(profile.status);
    if (!canReactivateStatus(previous)) {
      res.status(409).json({
        error: "هذا الموظف غير مسجل كمغادر للشركة.",
        errorEn: "This employee is not marked as having left the company.",
        code: "PROFILE_NOT_REACTIVATABLE",
      });
      return;
    }

    const updated = await withTenant(propertyId, async (tenantDb) => {
      const [row] = await tenantDb
        .update(profilesTable)
        .set({ status: "ACTIVE" })
        .where(eq(profilesTable.id, id))
        .returning();
      return row;
    });

    if (!updated) {
      res.status(404).json({ error: "Profile not found" });
      return;
    }

    const s = su(req);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `رجوع الموظف للعمل: ${updated.firstName} ${updated.lastName}`,
      actionType: "UPDATE",
      module: "profiles",
      entityType: "profile",
      entityId: updated.id,
      details: `Status ${previous} -> ACTIVE`,
    });
    broadcastToProperty(propertyId, {
      module: "profiles",
      action: "updated",
      entityId: updated.id,
    });

    res.json({
      id: updated.id,
      status: updated.status,
      previousStatus: previous,
    });
  },
);

export default router;
