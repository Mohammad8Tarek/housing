// Today's cleaning plan for the supervisor (lib/cleaning-plan.ts): which worker
// has which room, sharing the rooms out, and sending one back. The worker's own
// list is in portal-data/cleaning.ts.
import { Router, type Request, type Response } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { cleaningTasksTable, withTenant, workersTable } from "@workspace/db";
import { matchesSearch } from "@workspace/report-rows/search-utils";
import { logActivity } from "../lib/activity-logger.js";
import {
  assignRooms,
  byPlace,
  canClean,
  distributeRooms,
  loadPlanRows,
  loadPlanWorkers,
  returnTask,
  type PlanState,
} from "../lib/cleaning-plan.js";
import { getCheckedPropertyId, getTenantId, su } from "../lib/request-utils.js";
import { broadcastToProperty } from "../lib/websocket.js";
import { requirePermission } from "../middlewares/permissions.js";
import { validate } from "../middlewares/validate.js";
import { cairoToday } from "../validation/field-rules.js";
import {
  AssignCleaningBody,
  CleaningPlanQuery,
  DistributeCleaningBody,
  IdParams,
  ReturnCleaningBody,
} from "../validation/schemas.js";

const router: Router = Router();

const WORKER_REFUSAL = {
  error: "اختار عامل نضافة متاح (مش في إجازة).",
  errorEn: "Choose a housekeeping worker who is available (not on leave).",
  code: "WORKER_NOT_AVAILABLE",
};

/** The hotel a write acts on; answers 400 itself when there is none. */
function writeProperty(req: Request, res: Response): number | null {
  const propertyId = getCheckedPropertyId(req);
  if (propertyId) return propertyId;
  res.status(400).json({ error: "propertyId is required" });
  return null;
}

async function logPlan(
  req: Request,
  propertyId: number,
  action: string,
  details: Record<string, unknown>,
  entityId?: number,
) {
  const s = su(req);
  await logActivity({
    req,
    propertyId,
    username: s.username,
    userId: s.userId,
    userRole: s.userRole,
    action,
    actionType: "UPDATE",
    module: "housekeeping",
    entityType: "cleaning_task",
    entityId,
    details,
  });
  broadcastToProperty(propertyId, { module: "housekeeping", action: "sync" });
}

// ─── GET /housekeeping-plan ──────────────────────────────────────────────────
router.get(
  "/housekeeping-plan",
  requirePermission("housekeeping", "view"),
  validate({ query: CleaningPlanQuery }),
  async (req, res): Promise<void> => {
    const { page, limit, search, workerId, state } = req.query as any;
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const date = cairoToday();
    const { rows, workers } = await withTenant(
      propertyId,
      async (tenantDb) => ({
        rows: await loadPlanRows(tenantDb, date),
        workers: await loadPlanWorkers(tenantDb, date),
      }),
    );

    const summary: Record<PlanState, number> = {
      UNASSIGNED: 0,
      ASSIGNED: 0,
      BLOCKED: 0,
      DONE: 0,
    };
    for (const r of rows) summary[r.state]++;

    const found = rows.filter(
      (r) =>
        (!state || r.state === state) &&
        (!workerId || r.workerId === workerId) &&
        (!search ||
          matchesSearch([r.roomNumber, r.buildingName, r.workerName], search)),
    );
    res.json({
      date,
      summary,
      workers,
      data: found.slice((page - 1) * limit, page * limit),
      pagination: {
        total: found.length,
        page,
        limit,
        totalPages: Math.ceil(found.length / limit),
      },
    });
  },
);

// ─── POST /housekeeping-plan/assign ──────────────────────────────────────────
// Gives the rooms to one worker, or (workerId null) takes them out of the plan.
router.post(
  "/housekeeping-plan/assign",
  requirePermission("housekeeping", "assign"),
  validate({ body: AssignCleaningBody }),
  async (req, res): Promise<void> => {
    const propertyId = writeProperty(req, res);
    if (!propertyId) return;
    const { roomIds, workerId } = req.body as {
      roomIds: number[];
      workerId: number | null;
    };
    const planDate = cairoToday();

    if (workerId === null) {
      const removed = await withTenant(propertyId, (tenantDb) =>
        tenantDb
          .delete(cleaningTasksTable)
          .where(
            and(
              eq(cleaningTasksTable.planDate, planDate),
              eq(cleaningTasksTable.status, "PENDING"),
              inArray(cleaningTasksTable.roomId, roomIds),
            ),
          )
          .returning({ roomId: cleaningTasksTable.roomId }),
      );
      if (removed.length > 0)
        await logPlan(
          req,
          propertyId,
          `إلغاء تكليف نظافة ${removed.length} غرفة`,
          { planDate, roomIds: removed.map((r) => r.roomId) },
        );
      res.json({ success: true, assigned: 0, removed: removed.length });
      return;
    }

    const result = await withTenant(propertyId, async (tenantDb) => {
      const [worker] = await tenantDb
        .select()
        .from(workersTable)
        .where(eq(workersTable.id, workerId))
        .limit(1);
      if (!worker || !canClean(worker)) return null;
      const wanted = new Set(roomIds);
      const rooms = (await loadPlanRows(tenantDb, planDate)).filter(
        (r) =>
          wanted.has(r.roomId) &&
          (r.state === "UNASSIGNED" || r.state === "ASSIGNED"),
      );
      await assignRooms(tenantDb, {
        planDate,
        roomIds: rooms.map((r) => r.roomId),
        worker,
        by: String(su(req).username),
      });
      return { worker, rooms };
    });
    if (!result) {
      res.status(409).json(WORKER_REFUSAL);
      return;
    }
    const assigned = result.rooms.length;
    if (assigned > 0)
      await logPlan(
        req,
        propertyId,
        `تكليف ${result.worker.name} بنظافة ${assigned} غرفة`,
        {
          planDate,
          workerId,
          rooms: result.rooms.map((r) => r.roomNumber),
        },
      );
    // Rooms cleaned or closed since the page was loaded are left out.
    res.json({
      success: true,
      assigned,
      skipped: new Set(roomIds).size - assigned,
    });
  },
);

// ─── POST /housekeeping-plan/distribute ──────────────────────────────────────
// Shares every room nobody has between the chosen workers.
router.post(
  "/housekeeping-plan/distribute",
  requirePermission("housekeeping", "assign"),
  validate({ body: DistributeCleaningBody }),
  async (req, res): Promise<void> => {
    const propertyId = writeProperty(req, res);
    if (!propertyId) return;
    const chosen = new Set((req.body as { workerIds: number[] }).workerIds);
    const planDate = cairoToday();
    const by = String(su(req).username);

    const result = await withTenant(propertyId, async (tenantDb) => {
      const rooms = (await loadPlanRows(tenantDb, planDate))
        .filter((r) => r.state === "UNASSIGNED")
        .sort(byPlace);
      const workers = (await loadPlanWorkers(tenantDb, planDate)).filter((w) =>
        chosen.has(w.id),
      );
      if (workers.length !== chosen.size || workers.some((w) => !w.available))
        return null;
      const shares = distributeRooms(
        rooms,
        workers.map((w) => ({ id: w.id, load: w.open + w.done })),
      );
      for (const worker of workers) {
        await assignRooms(tenantDb, {
          planDate,
          roomIds: (shares.get(worker.id) ?? []).map((r) => r.roomId),
          worker,
          by,
        });
      }
      return {
        rooms: rooms.length,
        shares: workers.map((w) => ({
          workerId: w.id,
          name: w.name,
          rooms: shares.get(w.id)?.length ?? 0,
        })),
      };
    });
    if (!result) {
      res.status(409).json(WORKER_REFUSAL);
      return;
    }
    if (result.rooms > 0)
      await logPlan(
        req,
        propertyId,
        `توزيع نظافة ${result.rooms} غرفة على ${result.shares.length} عامل`,
        { planDate, shares: result.shares },
      );
    res.json({ success: true, assigned: result.rooms, shares: result.shares });
  },
);

// ─── POST /housekeeping-plan/:id/return ──────────────────────────────────────
// Not clean enough: the room goes back to the same worker, with a note.
router.post(
  "/housekeeping-plan/:id/return",
  requirePermission("housekeeping", "assign"),
  validate({ params: IdParams, body: ReturnCleaningBody }),
  async (req, res): Promise<void> => {
    const propertyId = writeProperty(req, res);
    if (!propertyId) return;
    const taskId = Number(req.params.id);
    const { notes } = req.body as { notes: string };
    const planDate = cairoToday();
    const result = await withTenant(propertyId, (tenantDb) =>
      returnTask(tenantDb, { taskId, planDate, notes }),
    );
    if (!result.ok) {
      res
        .status(result.status)
        .json({ error: result.ar, errorEn: result.en, code: result.code });
      return;
    }
    await logPlan(
      req,
      propertyId,
      `إرجاع الغرفة ${result.roomNumber} للنظافة مرة أخرى`,
      { planDate, roomId: result.roomId, notes },
      taskId,
    );
    broadcastToProperty(propertyId, { module: "rooms", action: "sync" });
    broadcastToProperty(propertyId, { module: "dashboard", action: "sync" });
    res.json({ success: true });
  },
);

export default router;
