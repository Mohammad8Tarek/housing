// A housekeeping worker's rooms for today, in the employee portal. Whoever's
// profile is linked to a housekeeping worker record sees that worker's rooms
// and nobody else's (lib/cleaning-plan.ts).
import { Router } from "express";
import { withTenant } from "@workspace/db";
import { logActivity } from "../../lib/activity-logger.js";
import {
  cleanerWorkerIds,
  finishTask,
  loadPlanRows,
} from "../../lib/cleaning-plan.js";
import { broadcastToProperty } from "../../lib/websocket.js";
import { validate } from "../../middlewares/validate.js";
import { cairoToday } from "../../validation/field-rules.js";
import { IdParams } from "../../validation/schemas.js";
import { portalSession } from "../portal-auth/shared.js";

const router: Router = Router();

router.get("/my-cleaning", async (req, res): Promise<void> => {
  const sess = portalSession(req)!;
  const date = cairoToday();
  const result = await withTenant(sess.propertyId, async (tenantDb) => {
    const workerIds = await cleanerWorkerIds(tenantDb, sess.profileDbId);
    if (workerIds.length === 0) return null;
    const rows = await loadPlanRows(tenantDb, date);
    return rows.filter((r) => r.workerId && workerIds.includes(r.workerId));
  });
  res.json({
    success: true,
    isCleaner: result !== null,
    date,
    // Only what is needed to find and clean the room: nothing on who lives there.
    rooms: (result ?? []).map((r) => ({
      taskId: r.taskId,
      roomNumber: r.roomNumber,
      buildingName: r.buildingName,
      floorNumber: r.floorNumber,
      occupied: r.occupied,
      state: r.state,
      notes: r.notes,
      doneAt: r.doneAt,
    })),
  });
});

router.post(
  "/my-cleaning/:id/done",
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const sess = portalSession(req)!;
    const taskId = Number(req.params.id);
    const result = await withTenant(sess.propertyId, async (tenantDb) =>
      finishTask(tenantDb, {
        taskId,
        planDate: cairoToday(),
        workerIds: await cleanerWorkerIds(tenantDb, sess.profileDbId),
        by: sess.fullName,
      }),
    );
    if (!result.ok) {
      res.status(result.status).json({
        success: false,
        code: result.code,
        message: result.ar,
        messageEn: result.en,
      });
      return;
    }
    if (result.changed) {
      await logActivity({
        req,
        propertyId: sess.propertyId,
        username: sess.profileId,
        userRole: "profile",
        action: `تنظيف الغرفة رقم ${result.roomNumber} (من بوابة الموظفين)`,
        actionType: "UPDATE_STATUS",
        module: "housekeeping",
        entityType: "room",
        entityId: result.roomId,
        details: { roomNumber: result.roomNumber, taskId, by: sess.fullName },
      });
      for (const module of ["rooms", "housekeeping", "dashboard"] as const)
        broadcastToProperty(sess.propertyId, { module, action: "sync" });
    }
    res.json({ success: true });
  },
);

export default router;
