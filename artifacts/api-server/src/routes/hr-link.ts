/**
 * /api/hr-link — employees from the HR web system, reviewed and saved by a
 * person. A small program in the hotel (interfaces/hr-link-bridge) does the
 * reading and holds the HR account:
 *   1. POST /read      asks for one employee number, or for everyone
 *   2. the bridge picks the request up and answers (routes/hr-link-bridge.ts)
 *   3. GET /read/:id   compares the answer with the property's profiles
 *   4. POST /apply     adds and updates the ones the person chose
 * Separate from HR Sync (routes/hr-sync.ts), which works on its own.
 */
import { randomBytes } from "node:crypto";
import { Router } from "express";
import { and, eq } from "drizzle-orm";
import {
  db,
  hrLinkRequestsTable,
  hrLinkTable,
  profilesTable,
  withTenant,
  type HrLinkRequest,
} from "@workspace/db";
import { matchesSearch } from "@workspace/report-rows/search-utils";
import { logActivity } from "../lib/activity-logger.js";
import { applyHrEmployees } from "../lib/hr-link/apply.js";
import {
  ONLINE_MS,
  READ_TIMEOUT_MS,
  hashHrLinkKey,
} from "../lib/hr-link/bridge.js";
import {
  profileFinder,
  reviewRow,
  toHrEmployee,
  type HrEmployee,
  type HrRow,
  type RowKind,
} from "../lib/hr-link/employees.js";
import { getCheckedPropertyId, getTenantId, su } from "../lib/request-utils.js";
import { broadcastToProperty } from "../lib/websocket.js";
import { requireAnyPermission } from "../middlewares/permissions.js";
import { validate } from "../middlewares/validate.js";
import {
  HrLinkApplyBody,
  HrLinkKeyBody,
  HrLinkReadBody,
  HrLinkReviewQuery,
  IdParams,
} from "../validation/schemas.js";

const router: Router = Router();

const canView = requireAnyPermission(["hr_sync", "view"], ["settings", "view"]);

/** The employees of an answer, each number once. */
function answeredEmployees(request: HrLinkRequest): HrEmployee[] {
  const byCode = new Map<string, HrEmployee>();
  for (const row of (request.employees ?? []) as HrRow[]) {
    const e = toHrEmployee(row);
    if (e && !byCode.has(e.code)) byCode.set(e.code, e);
  }
  return [...byCode.values()];
}

async function findRequest(
  propertyId: number,
  id: number,
): Promise<HrLinkRequest | undefined> {
  const [request] = await db
    .select()
    .from(hrLinkRequestsTable)
    .where(
      and(
        eq(hrLinkRequestsTable.id, id),
        eq(hrLinkRequestsTable.propertyId, propertyId),
      ),
    );
  return request;
}

const isOnline = (lastSeenAt: Date | null | undefined): boolean =>
  !!lastSeenAt && Date.now() - lastSeenAt.getTime() < ONLINE_MS;

// ─── GET /hr-link/status ─────────────────────────────────────────────────────
router.get("/status", canView, async (req, res): Promise<void> => {
  const propertyId = getTenantId(req);
  if (!propertyId) {
    res.status(400).json({ error: "propertyId is required" });
    return;
  }
  const [link] = await db
    .select()
    .from(hrLinkTable)
    .where(eq(hrLinkTable.propertyId, propertyId));
  res.json({
    linked: !!link,
    online: isOnline(link?.lastSeenAt),
    keyHint: link?.keyHint ?? null,
    createdBy: link?.createdBy ?? null,
    createdAt: link?.createdAt ?? null,
    lastSeenAt: link?.lastSeenAt ?? null,
    bridgeVersion: link?.bridgeVersion ?? null,
  });
});

// ─── POST /hr-link/key — a new key for the bridge; the old one stops working ─
router.post(
  "/key",
  requireAnyPermission(["hr_sync", "edit"], ["settings", "edit"]),
  validate({ body: HrLinkKeyBody }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const s = su(req);
    const apiKey = `hrl_${randomBytes(32).toString("base64url")}`;
    const values = {
      keyHash: hashHrLinkKey(apiKey),
      keyHint: apiKey.slice(-4),
      createdBy: String(s.username),
      createdAt: new Date(),
      lastSeenAt: null,
      bridgeVersion: null,
    };
    await db
      .insert(hrLinkTable)
      .values({ propertyId, ...values })
      .onConflictDoUpdate({ target: hrLinkTable.propertyId, set: values });
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: "إنشاء مفتاح جديد لبرنامج ربط موظفي الـ HR",
      actionType: "UPDATE",
      module: "hr_sync",
      entityType: "hr_link",
      entityId: propertyId,
    });
    // Shown this once; only its hash is kept.
    res.status(201).json({ apiKey });
  },
);

// ─── DELETE /hr-link/key — the bridge is refused from now on ─────────────────
router.delete(
  "/key",
  requireAnyPermission(["hr_sync", "edit"], ["settings", "edit"]),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    await db.delete(hrLinkTable).where(eq(hrLinkTable.propertyId, propertyId));
    await db
      .delete(hrLinkRequestsTable)
      .where(eq(hrLinkRequestsTable.propertyId, propertyId));
    const s = su(req);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: "إيقاف برنامج ربط موظفي الـ HR",
      actionType: "DELETE",
      module: "hr_sync",
      entityType: "hr_link",
      entityId: propertyId,
    });
    res.json({ success: true });
  },
);

// ─── POST /hr-link/read — ask HR for one employee number, or everyone ────────
router.post(
  "/read",
  requireAnyPermission(["hr_sync", "edit"], ["settings", "edit"]),
  validate({ body: HrLinkReadBody }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const [link] = await db
      .select({ lastSeenAt: hrLinkTable.lastSeenAt })
      .from(hrLinkTable)
      .where(eq(hrLinkTable.propertyId, propertyId));
    if (!isOnline(link?.lastSeenAt)) {
      res.status(409).json({
        error: "برنامج الربط مش شغال على جهاز الفندق. شغّله وجرّب تاني.",
        errorEn:
          "The link program is not running on the hotel computer. Start it and try again.",
        code: "BRIDGE_OFFLINE",
      });
      return;
    }
    const [request] = await db
      .insert(hrLinkRequestsTable)
      .values({
        propertyId,
        kind: req.body.kind,
        employeeCode: req.body.employeeCode ?? null,
        requestedBy: String(su(req).username),
      })
      .returning({ id: hrLinkRequestsTable.id });
    res.status(201).json({ id: request!.id });
  },
);

// ─── GET /hr-link/read/:id — the answer, compared with the profiles here ─────
router.get(
  "/read/:id",
  canView,
  validate({ params: IdParams, query: HrLinkReviewQuery }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    const request = await findRequest(propertyId, Number(req.params.id));
    if (!request) {
      res.status(404).json({
        error: "البيانات دي اتمسحت. اطلبها من الـ HR تاني.",
        errorEn: "This data was cleared. Ask HR for it again.",
        code: "NOT_FOUND",
      });
      return;
    }
    if (request.status !== "DONE") {
      const late =
        request.status !== "FAILED" &&
        Date.now() - request.createdAt.getTime() > READ_TIMEOUT_MS;
      res.json({
        status: late ? "FAILED" : request.status,
        errorCode: late ? "TIMEOUT" : request.errorCode,
      });
      return;
    }

    const { page, limit, show, search } = req.query as unknown as {
      page: number;
      limit: number;
      show?: RowKind;
      search?: string;
    };
    const find = profileFinder(
      await withTenant(propertyId, (tenantDb) =>
        tenantDb.select().from(profilesTable),
      ),
    );
    const rows = answeredEmployees(request).map((e) =>
      reviewRow(e, find(e.code)),
    );
    const counts: Record<RowKind, number> = {
      new: 0,
      update: 0,
      same: 0,
      check: 0,
      inactive: 0,
    };
    for (const r of rows) counts[r.kind]++;
    const found = rows.filter(
      (r) =>
        (!show || r.kind === show) &&
        (!search ||
          matchesSearch([r.code, r.nameEn, r.nameAr, r.department], search)),
    );
    res.json({
      status: "DONE",
      kind: request.kind,
      counts,
      newWithoutGender: rows.filter((r) => r.kind === "new" && !r.gender)
        .length,
      // The hotels in the answer: the HR account decides which ones it sees.
      locations: [...new Set(rows.map((r) => r.location).filter(Boolean))],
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

// ─── POST /hr-link/apply — save the chosen employees ─────────────────────────
router.post(
  "/apply",
  requireAnyPermission(["hr_sync", "edit"], ["settings", "edit"]),
  validate({ body: HrLinkApplyBody }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const { requestId, ...choice } = req.body;
    const request = await findRequest(propertyId, requestId);
    if (request?.status !== "DONE") {
      res.status(404).json({
        error: "البيانات دي اتمسحت. اطلبها من الـ HR تاني.",
        errorEn: "This data was cleared. Ask HR for it again.",
        code: "NOT_FOUND",
      });
      return;
    }
    const result = await applyHrEmployees(
      propertyId,
      answeredEmployees(request),
      choice,
    );
    const s = su(req);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `سحب موظفين من سيستم الـ HR: إضافة ${result.added.length} وتحديث ${result.updated.length}`,
      actionType: "SYNC",
      module: "hr_sync",
      entityType: "profile",
      entityId: propertyId,
      details: result,
    });
    if (result.added.length || result.updated.length)
      broadcastToProperty(propertyId, {
        module: "profiles",
        action: "updated",
      });
    res.json(result);
  },
);

export default router;
