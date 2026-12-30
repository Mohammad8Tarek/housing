/**
 * /api/hr-link — employees from the HR web system, reviewed and saved by a
 * person. This server cannot open HR, so the reading is done where HR opens,
 * with an HR account saved here (/sources):
 *   1. POST /read      asks for one employee number, for everyone, or for a
 *                      test of the account. Someone who may only look up does
 *                      not get the account: their browser reads with their own
 *                      HR sign-in, or the program below does
 *   2. either the person's own browser reads, with the add-on
 *      (interfaces/hr-link-addon), and answers with POST /read/:id/answer;
 *      or a program in the hotel (interfaces/hr-link-bridge) picks the request
 *      up and answers (routes/hr-link-bridge.ts)
 *   3. GET /read/:id   compares the answer with the property's profiles
 *   4. POST /apply     adds and updates the ones the person chose
 * The new profile form uses 1 to 3 to fill itself in.
 * Separate from HR Sync (routes/hr-sync.ts), which works on its own.
 */
import { randomBytes } from "node:crypto";
import { Router } from "express";
import { and, asc, eq } from "drizzle-orm";
import {
  db,
  hrLinkRequestsTable,
  hrLinkSourcesTable,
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
  READ_ALL_TIMEOUT_MS,
  READ_TIMEOUT_MS,
  hashHrLinkKey,
} from "../lib/hr-link/bridge.js";
import {
  SENSITIVE_CHANGES,
  idOwnerFinder,
  profileFinder,
  reviewRow,
  toHrEmployee,
  type HrEmployee,
  type HrRow,
  type ReviewRow,
  type RowKind,
} from "../lib/hr-link/employees.js";
import { reachSignInPage } from "../lib/hr-link/reach.js";
import {
  forgetOldAnswers,
  openAccount,
  readResult,
} from "../lib/hr-link/result.js";
import { logger } from "../lib/logger.js";
import {
  MASKED_VALUE,
  canViewSensitive,
  maskSensitiveRecord,
} from "../lib/sensitive-fields.js";
import { encryptSecret } from "../lib/mfa.js";
import { getCheckedPropertyId, getTenantId, su } from "../lib/request-utils.js";
import { broadcastToProperty } from "../lib/websocket.js";
import {
  hasPermission,
  requireAnyPermission,
  requirePermission,
  scopeAllowsProperty,
} from "../middlewares/permissions.js";
import { validate } from "../middlewares/validate.js";
import {
  HrLinkApplyBody,
  HrLinkKeyBody,
  HrLinkReadBody,
  HrLinkReviewQuery,
  HrLinkSourceBody,
  IdParams,
} from "../validation/schemas.js";

const router: Router = Router();

/** What each kind of read needs; the routes let in who has any of them. */
const READ_NEEDS = {
  ONE: "lookup",
  ALL: "import",
  TEST: "manage_sources",
} as const;

/** A permission the person has in this property. */
const may = (
  req: any,
  propertyId: number,
  action: "view" | "use_account" | (typeof READ_NEEDS)[keyof typeof READ_NEEDS],
): boolean =>
  hasPermission(req.authUser, "hr_link", action) &&
  scopeAllowsProperty(req.authUser, "hr_link", action, propertyId);
/**
 * Whether a saved HR password may reach this person's browser. Whoever manages
 * the accounts can give them to a program of their own (POST /key) anyway.
 */
const mayUseAccount = (req: any, propertyId: number): boolean =>
  may(req, propertyId, "use_account") || may(req, propertyId, "manage_sources");

/** The employees of an answer, each number once. */
function answeredEmployees(request: HrLinkRequest): HrEmployee[] {
  const byCode = new Map<string, HrEmployee>();
  for (const row of (request.employees ?? []) as HrRow[]) {
    const e = toHrEmployee(row);
    if (e && !byCode.has(e.code)) byCode.set(e.code, e);
  }
  return [...byCode.values()];
}

/** What a user without profiles.view_sensitive may see of a row. */
function maskRow(row: ReviewRow): ReviewRow {
  return {
    ...maskSensitiveRecord(row),
    photo: "",
    changes: row.changes.map((c) =>
      SENSITIVE_CHANGES.includes(c.field)
        ? { ...c, from: c.from && MASKED_VALUE, to: MASKED_VALUE }
        : c,
    ),
  };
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

async function findSource(propertyId: number, id: number) {
  const [source] = await db
    .select()
    .from(hrLinkSourcesTable)
    .where(
      and(
        eq(hrLinkSourcesTable.id, id),
        eq(hrLinkSourcesTable.propertyId, propertyId),
      ),
    );
  return source;
}
type Source = NonNullable<Awaited<ReturnType<typeof findSource>>>;

/**
 * The encrypted password to use: the one typed now, else the saved one, but
 * only with the address and user it was saved for. Otherwise anyone who can
 * edit settings could have it sent to a site of their own.
 */
function passwordFor(
  typed: { url: string; username: string; password?: string },
  saved: Source | undefined,
): string | null {
  if (typed.password) return encryptSecret(typed.password);
  return saved?.url === typed.url && saved.username === typed.username
    ? saved.passwordEnc
    : null;
}
const PASSWORD_NEEDED = {
  error: "اكتب باسورد الـ HR للعنوان واليوزر دول.",
  errorEn: "Type the HR password for this address and user.",
  code: "PASSWORD_NEEDED",
};
const SOURCE_NOT_FOUND = {
  error: "المصدر ده مش موجود.",
  errorEn: "This source does not exist.",
  code: "NOT_FOUND",
};

const isOnline = (lastSeenAt: Date | null | undefined): boolean =>
  !!lastSeenAt && Date.now() - lastSeenAt.getTime() < ONLINE_MS;

// ─── GET /hr-link/status ─────────────────────────────────────────────────────
const canSeeStatus = requireAnyPermission(
  ["hr_link", "view"],
  ["hr_link", "lookup"],
);
router.get("/status", canSeeStatus, async (req, res): Promise<void> => {
  const propertyId = getTenantId(req);
  if (!propertyId) {
    res.status(400).json({ error: "propertyId is required" });
    return;
  }
  const seesScreen = may(req, propertyId, "view");
  const [link] = await db
    .select()
    .from(hrLinkTable)
    .where(eq(hrLinkTable.propertyId, propertyId));
  const sources = await db
    .select()
    .from(hrLinkSourcesTable)
    .where(eq(hrLinkSourcesTable.propertyId, propertyId))
    .orderBy(asc(hrLinkSourcesTable.id));
  res.json({
    // Without the password, not even encrypted: only a read hands it out.
    sources: sources.map(({ passwordEnc, updatedBy: _by, ...s }) => ({
      ...s,
      // The new profile form only needs to name the source.
      username: seesScreen ? s.username : "",
      hasPassword: !!passwordEnc,
    })),
    mayUseAccount: mayUseAccount(req, propertyId),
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
  requirePermission("hr_link", "manage_sources"),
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
  requirePermission("hr_link", "manage_sources"),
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

// ─── POST /hr-link/sources, PUT and DELETE /hr-link/sources/:id ──────────────
async function saveSource(req: any, res: any, id: number | null) {
  const propertyId = getCheckedPropertyId(req);
  if (!propertyId) {
    res.status(400).json({ error: "propertyId is required" });
    return;
  }
  const { password, propertyId: _property, ...values } = req.body;
  const saved = id === null ? undefined : await findSource(propertyId, id);
  if (id !== null && !saved) {
    res.status(404).json(SOURCE_NOT_FOUND);
    return;
  }
  const passwordEnc = passwordFor({ ...values, password }, saved);
  if (!passwordEnc) {
    res.status(400).json(PASSWORD_NEEDED);
    return;
  }
  const s = su(req);
  const row = {
    ...values,
    passwordEnc,
    updatedBy: String(s.username),
    updatedAt: new Date(),
  };
  const [done] = saved
    ? await db
        .update(hrLinkSourcesTable)
        .set(row)
        .where(eq(hrLinkSourcesTable.id, saved.id))
        .returning({ id: hrLinkSourcesTable.id })
    : await db
        .insert(hrLinkSourcesTable)
        .values({ ...row, propertyId })
        .returning({ id: hrLinkSourcesTable.id });
  await logActivity({
    req,
    propertyId,
    username: s.username,
    userId: s.userId,
    userRole: s.userRole,
    action: `${saved ? "تعديل" : "إضافة"} مصدر موظفي الـ HR: ${values.label}`,
    actionType: saved ? "UPDATE" : "CREATE",
    module: "hr_sync",
    entityType: "hr_link_source",
    entityId: done!.id,
  });
  res.status(saved ? 200 : 201).json({ id: done!.id });
}
router.post(
  "/sources",
  requirePermission("hr_link", "manage_sources"),
  validate({ body: HrLinkSourceBody }),
  (req, res) => saveSource(req, res, null),
);
router.put(
  "/sources/:id",
  requirePermission("hr_link", "manage_sources"),
  validate({ params: IdParams, body: HrLinkSourceBody }),
  (req, res) => saveSource(req, res, Number(req.params.id)),
);
router.delete(
  "/sources/:id",
  requirePermission("hr_link", "manage_sources"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const source = await findSource(propertyId, Number(req.params.id));
    if (!source) {
      res.status(404).json(SOURCE_NOT_FOUND);
      return;
    }
    await db
      .delete(hrLinkSourcesTable)
      .where(eq(hrLinkSourcesTable.id, source.id));
    const s = su(req);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `حذف مصدر موظفي الـ HR: ${source.label}`,
      actionType: "DELETE",
      module: "hr_sync",
      entityType: "hr_link_source",
      entityId: source.id,
    });
    res.json({ success: true });
  },
);

// ─── POST /hr-link/sources/:id/reach — can this server open the HR site? ─────
// Opens the sign-in page of the saved address only; the account is not used.
router.post(
  "/sources/:id/reach",
  requirePermission("hr_link", "manage_sources"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const source = await findSource(propertyId, Number(req.params.id));
    if (!source) {
      res.status(404).json(SOURCE_NOT_FOUND);
      return;
    }
    const url = new URL(source.url);
    const isPlain = url.protocol === "http:";
    // Without the program the password would cross the internet, so whether
    // the same site also answers over https matters.
    const [site, secure] = await Promise.all([
      reachSignInPage(source.url),
      isPlain ? reachSignInPage(`https://${url.hostname}`) : null,
    ]);
    res.json({ site, secure });
  },
);

// ─── POST /hr-link/read — ask HR for one employee number, or everyone ────────
router.post(
  "/read",
  requireAnyPermission(
    ["hr_link", "lookup"],
    ["hr_link", "import"],
    ["hr_link", "manage_sources"],
  ),
  validate({ body: HrLinkReadBody }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const { kind, sourceId, inBrowser } = req.body;
    if (!may(req, propertyId, READ_NEEDS[kind as keyof typeof READ_NEEDS])) {
      res.status(403).json({
        error: "مالكش صلاحية تطلب ده من الـ HR.",
        errorEn: "You do not have permission to ask HR for this.",
        code: "PERMISSION_DENIED",
      });
      return;
    }
    const [link] = await db
      .select({ lastSeenAt: hrLinkTable.lastSeenAt })
      .from(hrLinkTable)
      .where(eq(hrLinkTable.propertyId, propertyId));
    if (!inBrowser && !isOnline(link?.lastSeenAt)) {
      res.status(409).json({
        error:
          "مفيش حاجة هنا تفتح الـ HR بالعنوان ده. نزّل إضافة المتصفح، أو شغّل برنامج الربط، وجرّب تاني.",
        errorEn:
          "Nothing here can open HR at this address. Put in the browser add-on, or start the link program, and try again.",
        code: "BRIDGE_OFFLINE",
      });
      return;
    }
    const saved = sourceId ? await findSource(propertyId, sourceId) : undefined;
    if (kind !== "TEST" && !saved?.isActive) {
      res.status(404).json(SOURCE_NOT_FOUND);
      return;
    }
    // Without the account, the add-on reads as whoever is signed in to HR in
    // that browser: no password leaves this server.
    const ownSignIn = inBrowser && !mayUseAccount(req, propertyId);
    const { url, username, branch } = kind === "TEST" ? req.body : saved!;
    const passwordEnc =
      kind === "TEST" ? passwordFor(req.body, saved) : saved!.passwordEnc;
    if (!passwordEnc) {
      res.status(400).json(PASSWORD_NEEDED);
      return;
    }
    const account = { url, username, branch, passwordEnc };
    const source = ownSignIn
      ? { url }
      : inBrowser
        ? openAccount(account)
        : null;
    if (inBrowser && !source) {
      res.status(400).json(PASSWORD_NEEDED);
      return;
    }
    await forgetOldAnswers();
    const employeeCode: string | null = req.body.employeeCode ?? null;
    const [request] = await db
      .insert(hrLinkRequestsTable)
      .values({
        propertyId,
        kind,
        employeeCode,
        requestedBy: String(su(req).username),
        // Already being read, so the program leaves it alone.
        ...(inBrowser ? { status: "RUNNING" } : { account }),
      })
      .returning({ id: hrLinkRequestsTable.id });
    res.setHeader("Cache-Control", "no-store");
    res
      .status(201)
      .json({ id: request!.id, ...(source && { kind, employeeCode, source }) });
  },
);

// ─── POST /hr-link/read/:id/answer — what the person's browser read ──────────
router.post(
  "/read/:id/answer",
  requireAnyPermission(
    ["hr_link", "lookup"],
    ["hr_link", "import"],
    ["hr_link", "manage_sources"],
  ),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const id = Number(req.params.id);
    const { outcome, refused } = readResult({ ...req.body, requestId: id });
    const [saved] = await db
      .update(hrLinkRequestsTable)
      .set(outcome)
      .where(
        and(
          eq(hrLinkRequestsTable.id, id),
          eq(hrLinkRequestsTable.propertyId, propertyId),
          eq(hrLinkRequestsTable.requestedBy, String(su(req).username)),
          eq(hrLinkRequestsTable.status, "RUNNING"),
        ),
      )
      .returning({ id: hrLinkRequestsTable.id });
    if (!saved) {
      res.status(409).json({
        error: "الطلب ده خلص. اطلب البيانات تاني.",
        errorEn: "This request is over. Ask for the data again.",
        code: "NOT_WAITING",
      });
      return;
    }
    // The screen shows which fields, from GET /read/:id.
    if (refused)
      logger.warn({ refused }, "[hr-link] the add-on's answer was refused");
    res.json({ success: true });
  },
);

// ─── GET /hr-link/read/:id — the answer, compared with the profiles here ─────
router.get(
  "/read/:id",
  requireAnyPermission(
    ["hr_link", "view"],
    ["hr_link", "lookup"],
    ["hr_link", "import"],
    ["hr_link", "manage_sources"],
  ),
  validate({ params: IdParams, query: HrLinkReviewQuery }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    const request = await findRequest(propertyId, Number(req.params.id));
    // Without the screen, only what the person asked for.
    if (
      !request ||
      (!may(req, propertyId, "view") &&
        request.requestedBy !== String(su(req).username))
    ) {
      res.status(404).json({
        error: "البيانات دي اتمسحت. اطلبها من الـ HR تاني.",
        errorEn: "This data was cleared. Ask HR for it again.",
        code: "NOT_FOUND",
      });
      return;
    }
    if (request.status !== "DONE") {
      const allowed =
        request.kind === "ALL" && request.status === "RUNNING"
          ? READ_ALL_TIMEOUT_MS
          : READ_TIMEOUT_MS;
      const late =
        request.status !== "FAILED" &&
        Date.now() - request.createdAt.getTime() > allowed;
      res.json({
        status: late ? "FAILED" : request.status,
        errorCode: late ? "TIMEOUT" : request.errorCode,
        branches: request.info?.branches ?? [],
        ...(request.info?.refused && { refused: request.info.refused }),
      });
      return;
    }
    if (request.kind === "TEST") {
      res.json({ status: "DONE", kind: "TEST", ...request.info?.test });
      return;
    }

    const { page, limit, show, search } = req.query as unknown as {
      page: number;
      limit: number;
      show?: RowKind;
      search?: string;
    };
    const profiles = await withTenant(propertyId, (tenantDb) =>
      tenantDb.select().from(profilesTable),
    );
    const find = profileFinder(profiles);
    const findIdOwner = idOwnerFinder(profiles);
    const rows = answeredEmployees(request).map((e) => {
      const profile = find(e.code);
      return reviewRow(e, profile, findIdOwner(e, profile));
    });
    const counts: Record<RowKind, number> = {
      new: 0,
      update: 0,
      differs: 0,
      same: 0,
      check: 0,
      duplicate: 0,
      inactive: 0,
    };
    for (const r of rows) counts[r.kind]++;
    const found = rows.filter(
      (r) =>
        (!show || r.kind === show) &&
        (!search ||
          matchesSearch([r.code, r.nameEn, r.nameAr, r.department], search)),
    );
    const shown = found.slice((page - 1) * limit, page * limit);
    res.json({
      status: "DONE",
      kind: request.kind,
      counts,
      newWithoutGender: rows.filter((r) => r.kind === "new" && !r.gender)
        .length,
      // The hotels in the answer: the HR account decides which ones it sees.
      locations: [...new Set(rows.map((r) => r.location).filter(Boolean))],
      // Rows with something HR would not give this time.
      incomplete: rows.filter((r) => r.incomplete).length,
      data: canViewSensitive(req) ? shown : shown.map(maskRow),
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
  requirePermission("hr_link", "import"),
  validate({ body: HrLinkApplyBody }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const { requestId, ...choice } = req.body;
    const request = await findRequest(propertyId, requestId);
    if (request?.status !== "DONE" || request.kind === "TEST") {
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
