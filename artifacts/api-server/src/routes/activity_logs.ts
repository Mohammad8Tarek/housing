import { reportPropertyCondition } from "../lib/report-property-scope.js";
import { Router } from "express";
import { db, activityLogsTable, propertiesTable } from "@workspace/db";
import { eq, desc, and, SQL, sql } from "drizzle-orm";
import { requirePermission } from "../middlewares/permissions.js";
import { getTenantId } from "../lib/request-utils.js";
import { validate } from "../middlewares/validate.js";
import { CommonListQuery } from "../validation/schemas.js";
import { logger } from "../lib/logger.js";

const router: Router = Router();

router.get(
  "/activity-logs",
  requirePermission("activity_log", "view"),
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    try {
      const rawPropertyId = req.query.propertyId as string | undefined;
      const isAll =
        !rawPropertyId ||
        rawPropertyId === "all" ||
        rawPropertyId === "-1" ||
        rawPropertyId === "0";
      const numericPropertyId = isAll ? null : Number(rawPropertyId);

      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(Math.max(1, Number(req.query.limit) || 20), 100);
      const offset = (page - 1) * limit;

      const moduleFilter = req.query.module as string | undefined;
      const actionFilter = req.query.action as string | undefined;
      const actionTypeFilter = req.query.actionType as string | undefined;
      const severityFilter = req.query.severity as string | undefined;
      const searchFilter = req.query.search as string | undefined;
      const dateFrom = req.query.dateFrom as string | undefined;
      const dateTo = req.query.dateTo as string | undefined;
      const entityTypeFilter = req.query.entityType as string | undefined;
      const entityIdFilter = Number(req.query.entityId) || undefined;
      const userIdFilter = Number(req.query.userId) || undefined;

      // Get property map for friendly names
      const allProps = await db.select().from(propertiesTable);
      const propertyMap = new Map<
        number,
        { name: string; displayName?: string | null }
      >();
      for (const p of allProps) {
        propertyMap.set(p.id, { name: p.name, displayName: p.displayName });
      }

      const buildConditions = () => {
        const conditions: SQL[] = [];

        if (moduleFilter && moduleFilter !== "all") {
          conditions.push(eq(activityLogsTable.module, moduleFilter));
        }

        // `action` filters the SPECIFIC event (action column) only; the
        // category lives in `actionType` and is filtered separately, so the two
        // never overlap. (The UI now filters by category + search; this stays
        // for API/back-compat callers that pass an exact action.)
        if (actionFilter && actionFilter !== "all") {
          conditions.push(eq(activityLogsTable.action, actionFilter));
        }

        if (actionTypeFilter && actionTypeFilter !== "all") {
          // actionType is stored uppercase (CREATE, UPDATE, PERMISSIONS…).
          conditions.push(
            sql`UPPER(${activityLogsTable.actionType}) = ${actionTypeFilter.toUpperCase()}`,
          );
        }

        if (severityFilter && severityFilter !== "all") {
          conditions.push(
            eq(activityLogsTable.severity, severityFilter.toLowerCase()),
          );
        }

        if (entityTypeFilter && entityTypeFilter !== "all") {
          conditions.push(eq(activityLogsTable.entityType, entityTypeFilter));
        }

        if (entityIdFilter && entityIdFilter > 0) {
          conditions.push(eq(activityLogsTable.entityId, entityIdFilter));
        }

        if (userIdFilter && userIdFilter > 0) {
          conditions.push(eq(activityLogsTable.userId, userIdFilter));
        }

        if (dateFrom) {
          try {
            const fromDate = new Date(`${dateFrom}T00:00:00`);
            if (!isNaN(fromDate.getTime())) {
              conditions.push(
                sql`${activityLogsTable.timestamp} >= ${fromDate}`,
              );
            }
          } catch {}
        }

        if (dateTo) {
          try {
            const toDate = new Date(`${dateTo}T23:59:59.999`);
            if (!isNaN(toDate.getTime())) {
              conditions.push(sql`${activityLogsTable.timestamp} <= ${toDate}`);
            }
          } catch {}
        }

        if (searchFilter && searchFilter.trim()) {
          const searchPattern = `%${searchFilter.trim()}%`;
          conditions.push(
            sql`${activityLogsTable.username} ILIKE ${searchPattern} OR ${activityLogsTable.action} ILIKE ${searchPattern} OR ${activityLogsTable.details}::text ILIKE ${searchPattern} OR ${activityLogsTable.ipAddress} ILIKE ${searchPattern} OR ${activityLogsTable.entityType} ILIKE ${searchPattern} OR ${activityLogsTable.userRole} ILIKE ${searchPattern}`,
          );
        }

        return conditions;
      };

      let result: any[] = [];
      let total = 0;

      // Single source of truth: the master public.activity_logs. Every record
      // carries its own property_id, so a specific-property view is just a
      // property_id filter on the same table — no second tenant-schema copy to
      // read (and no event showing up twice). Non–system-admins are still
      // scoped to the properties they may access via reportPropertyCondition.
      {
        const conditions = buildConditions();

        const propertyScope = reportPropertyCondition(
          req,
          activityLogsTable.propertyId,
        );
        if (propertyScope) conditions.push(propertyScope);

        if (numericPropertyId && numericPropertyId > 0) {
          conditions.push(eq(activityLogsTable.propertyId, numericPropertyId));
        }

        const whereClause =
          conditions.length > 0 ? and(...conditions) : undefined;

        const [countResult] = await db
          .select({ count: sql`count(*)`.mapWith(Number) })
          .from(activityLogsTable)
          .where(whereClause);

        total = countResult?.count || 0;

        const queryBuilder = db
          .select({
            id: activityLogsTable.id,
            propertyId: activityLogsTable.propertyId,
            username: activityLogsTable.username,
            userId: activityLogsTable.userId,
            userRole: activityLogsTable.userRole,
            action: activityLogsTable.action,
            actionType: activityLogsTable.actionType,
            module: activityLogsTable.module,
            severity: activityLogsTable.severity,
            entityType: activityLogsTable.entityType,
            entityId: activityLogsTable.entityId,
            ipAddress: activityLogsTable.ipAddress,
            userAgent: activityLogsTable.userAgent,
            details: activityLogsTable.details,
            timestamp: activityLogsTable.timestamp,
          })
          .from(activityLogsTable)
          .orderBy(desc(activityLogsTable.timestamp))
          .limit(limit)
          .offset(offset);

        if (whereClause) {
          queryBuilder.where(whereClause);
        }

        result = await queryBuilder;
      }

      const formatted = result.map((l: any) => {
        const pId = l.propertyId
          ? Number(l.propertyId)
          : numericPropertyId || null;
        const propInfo = pId ? propertyMap.get(pId) : null;
        return {
          id: Number(l.id),
          propertyId: pId,
          propertyName:
            propInfo?.displayName ||
            propInfo?.name ||
            (pId ? `Property #${pId}` : "نظام عام / Global"),
          username: l.username ?? "",
          userId: l.userId ? Number(l.userId) : null,
          userRole: l.userRole ?? null,
          action: l.action ?? "",
          actionType: l.actionType ?? "INFO",
          module: l.module ?? "system",
          severity: l.severity ?? "info",
          entityType: l.entityType ?? null,
          entityId: l.entityId ? Number(l.entityId) : null,
          ipAddress: l.ipAddress ?? null,
          userAgent: l.userAgent ?? null,
          details: l.details ?? null,
          timestamp:
            l.timestamp instanceof Date &&
            typeof l.timestamp.toISOString === "function"
              ? l.timestamp.toISOString()
              : String(l.timestamp),
        };
      });

      res.json({
        data: formatted,
        pagination: {
          total,
          page,
          limit,
        },
      });
    } catch (err: any) {
      logger.error({ err }, "[ActivityLogs] Error fetching logs");
      res.status(500).json({
        error: "Failed to fetch activity logs",
        details: err?.message,
      });
    }
  },
);

// ─── GET /activity-logs/facets ────────────────────────────────────────────
// Distinct filter values (modules, action types, entity types, severities)
// present in the current scope, so the audit page's dropdowns stay precise
// and only offer values that actually occur.
router.get(
  "/activity-logs/facets",
  requirePermission("activity_log", "view"),
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    try {
      const rawPropertyId = req.query.propertyId as string | undefined;
      const isAll =
        !rawPropertyId ||
        rawPropertyId === "all" ||
        rawPropertyId === "-1" ||
        rawPropertyId === "0";
      const numericPropertyId = isAll ? null : Number(rawPropertyId);

      // Facets come from the same master table the list reads, scoped to the
      // caller's accessible properties and (optionally) the selected property.
      const conditions: SQL[] = [];
      const propertyScope = reportPropertyCondition(
        req,
        activityLogsTable.propertyId,
      );
      if (propertyScope) conditions.push(propertyScope);
      if (numericPropertyId && numericPropertyId > 0) {
        conditions.push(eq(activityLogsTable.propertyId, numericPropertyId));
      }
      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      const rows = await db
        .select({
          module: activityLogsTable.module,
          actionType: activityLogsTable.actionType,
          entityType: activityLogsTable.entityType,
          severity: activityLogsTable.severity,
        })
        .from(activityLogsTable)
        .where(whereClause)
        .limit(5000);
      const modules = new Set<string>();
      const actionTypes = new Set<string>();
      const entityTypes = new Set<string>();
      const severities = new Set<string>();
      for (const r of rows as any[]) {
        if (r.module) modules.add(String(r.module));
        if (r.actionType) actionTypes.add(String(r.actionType).toUpperCase());
        if (r.entityType) entityTypes.add(String(r.entityType));
        if (r.severity) severities.add(String(r.severity).toLowerCase());
      }

      res.json({
        modules: [...modules].sort(),
        actionTypes: [...actionTypes].sort(),
        entityTypes: [...entityTypes].sort(),
        severities: [...severities].sort(),
      });
    } catch (err: any) {
      logger.error({ err }, "[ActivityLogs] facets error");
      res.status(500).json({ error: "Failed to load facets" });
    }
  },
);

// ─── GET /activity-logs/security ──────────────────────────────────────────
// Convenience endpoint for security audit (login attempts, lockouts, property switches)
router.get(
  "/activity-logs/security",
  requirePermission("activity_log", "view"),
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const limit = Math.min(Number(req.query.limit) || 200, 1000);

    // Read the master table scoped to this property (single source of truth).
    const result = await db
      .select({
        id: activityLogsTable.id,
        username: activityLogsTable.username,
        userId: activityLogsTable.userId,
        userRole: activityLogsTable.userRole,
        action: activityLogsTable.action,
        actionType: activityLogsTable.actionType,
        module: activityLogsTable.module,
        severity: activityLogsTable.severity,
        ipAddress: activityLogsTable.ipAddress,
        details: activityLogsTable.details,
        timestamp: activityLogsTable.timestamp,
      })
      .from(activityLogsTable)
      .where(
        and(
          eq(activityLogsTable.propertyId, propertyId),
          eq(activityLogsTable.module, "auth"),
          eq(activityLogsTable.severity, "warning"),
        ),
      )
      .orderBy(desc(activityLogsTable.timestamp))
      .limit(limit);

    const formatted = (result as any[]).map((l: any) => ({
      id: Number(l.id),
      propertyId,
      username: l.username ?? "",
      userId: l.userId ? Number(l.userId) : null,
      userRole: l.userRole ?? null,
      action: l.action ?? "",
      actionType: l.actionType ?? "INFO",
      module: l.module ?? "system",
      severity: l.severity ?? "info",
      ipAddress: l.ipAddress ?? null,
      details: l.details ?? null,
      timestamp:
        l.timestamp instanceof Date &&
        typeof l.timestamp.toISOString === "function"
          ? l.timestamp.toISOString()
          : String(l.timestamp),
    }));

    res.json(formatted);
  },
);

// ─── GET /activity-logs/summary ───────────────────────────────────────────
// Compact aggregates for the audit page's header: totals, today's counts,
// today's security alerts, and the most active users / modules. Scoped exactly
// like the list (accessible properties + optional selected property + optional
// date range) so the numbers always match what the table can show.
router.get(
  "/activity-logs/summary",
  requirePermission("activity_log", "view"),
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    try {
      const rawPropertyId = req.query.propertyId as string | undefined;
      const isAll =
        !rawPropertyId ||
        rawPropertyId === "all" ||
        rawPropertyId === "-1" ||
        rawPropertyId === "0";
      const numericPropertyId = isAll ? null : Number(rawPropertyId);
      const dateFrom = req.query.dateFrom as string | undefined;
      const dateTo = req.query.dateTo as string | undefined;
      // Mirror the list's filters so the header cards always match the table
      // scope (same property + date range + module/action/severity/search).
      const moduleFilter = req.query.module as string | undefined;
      const actionFilter = req.query.action as string | undefined;
      const actionTypeFilter = req.query.actionType as string | undefined;
      const severityFilter = req.query.severity as string | undefined;
      const entityTypeFilter = req.query.entityType as string | undefined;
      const entityIdFilter = Number(req.query.entityId) || undefined;
      const searchFilter = req.query.search as string | undefined;

      const base: SQL[] = [];
      const propertyScope = reportPropertyCondition(
        req,
        activityLogsTable.propertyId,
      );
      if (propertyScope) base.push(propertyScope);
      if (numericPropertyId && numericPropertyId > 0) {
        base.push(eq(activityLogsTable.propertyId, numericPropertyId));
      }
      if (moduleFilter && moduleFilter !== "all") {
        base.push(eq(activityLogsTable.module, moduleFilter));
      }
      if (actionFilter && actionFilter !== "all") {
        base.push(eq(activityLogsTable.action, actionFilter));
      }
      if (actionTypeFilter && actionTypeFilter !== "all") {
        base.push(
          sql`UPPER(${activityLogsTable.actionType}) = ${actionTypeFilter.toUpperCase()}`,
        );
      }
      if (severityFilter && severityFilter !== "all") {
        base.push(eq(activityLogsTable.severity, severityFilter.toLowerCase()));
      }
      if (entityTypeFilter && entityTypeFilter !== "all") {
        base.push(eq(activityLogsTable.entityType, entityTypeFilter));
      }
      if (entityIdFilter && entityIdFilter > 0) {
        base.push(eq(activityLogsTable.entityId, entityIdFilter));
      }
      if (searchFilter && searchFilter.trim()) {
        const searchPattern = `%${searchFilter.trim()}%`;
        base.push(
          sql`${activityLogsTable.username} ILIKE ${searchPattern} OR ${activityLogsTable.action} ILIKE ${searchPattern} OR ${activityLogsTable.details}::text ILIKE ${searchPattern} OR ${activityLogsTable.ipAddress} ILIKE ${searchPattern} OR ${activityLogsTable.entityType} ILIKE ${searchPattern} OR ${activityLogsTable.userRole} ILIKE ${searchPattern}`,
        );
      }
      if (dateFrom) {
        const fromDate = new Date(`${dateFrom}T00:00:00`);
        if (!isNaN(fromDate.getTime()))
          base.push(sql`${activityLogsTable.timestamp} >= ${fromDate}`);
      }
      if (dateTo) {
        const toDate = new Date(`${dateTo}T23:59:59.999`);
        if (!isNaN(toDate.getTime()))
          base.push(sql`${activityLogsTable.timestamp} <= ${toDate}`);
      }
      const baseWhere = base.length > 0 ? and(...base) : undefined;

      // Type-specific counts across the whole scoped set (not just one page) so
      // the page's stat cards show real totals.
      const loginsWhere = and(
        ...base,
        sql`UPPER(${activityLogsTable.actionType}) = 'LOGIN' OR UPPER(${activityLogsTable.action}) = 'LOGIN'`,
      );
      const deletionsWhere = and(
        ...base,
        sql`UPPER(${activityLogsTable.actionType}) = 'DELETE' OR UPPER(${activityLogsTable.action}) LIKE '%DELETE%'`,
      );
      // One definition of "security event", used everywhere so the numbers are
      // consistent: an alert-level severity, OR the SECURITY category (login
      // failures, lockouts, 2FA, password resets… are logged with
      // actionType='SECURITY' and action = the specific event). The whole OR is
      // parenthesised so it composes with the other ANDed conditions.
      const securityPredicate = sql`(LOWER(${activityLogsTable.severity}) IN ('warning','high','critical','error') OR UPPER(${activityLogsTable.actionType}) = 'SECURITY')`;
      const securityWhere = and(...base, securityPredicate);

      const todayStart = new Date();
      todayStart.setHours(0, 0, 0, 0);
      const todayWhere = and(
        ...base,
        sql`${activityLogsTable.timestamp} >= ${todayStart}`,
      );
      const securityTodayWhere = and(
        ...base,
        sql`${activityLogsTable.timestamp} >= ${todayStart}`,
        securityPredicate,
      );

      const [
        [totalRow],
        [todayRow],
        [secRow],
        [loginsRow],
        [deletionsRow],
        [secTotalRow],
        topUsers,
        topModules,
      ] = await Promise.all([
        db
          .select({ c: sql`count(*)`.mapWith(Number) })
          .from(activityLogsTable)
          .where(baseWhere),
        db
          .select({ c: sql`count(*)`.mapWith(Number) })
          .from(activityLogsTable)
          .where(todayWhere),
        db
          .select({ c: sql`count(*)`.mapWith(Number) })
          .from(activityLogsTable)
          .where(securityTodayWhere),
        db
          .select({ c: sql`count(*)`.mapWith(Number) })
          .from(activityLogsTable)
          .where(loginsWhere),
        db
          .select({ c: sql`count(*)`.mapWith(Number) })
          .from(activityLogsTable)
          .where(deletionsWhere),
        db
          .select({ c: sql`count(*)`.mapWith(Number) })
          .from(activityLogsTable)
          .where(securityWhere),
        db
          .select({
            name: activityLogsTable.username,
            c: sql`count(*)`.mapWith(Number),
          })
          .from(activityLogsTable)
          .where(baseWhere)
          .groupBy(activityLogsTable.username)
          .orderBy(sql`count(*) DESC`)
          .limit(5),
        db
          .select({
            name: activityLogsTable.module,
            c: sql`count(*)`.mapWith(Number),
          })
          .from(activityLogsTable)
          .where(baseWhere)
          .groupBy(activityLogsTable.module)
          .orderBy(sql`count(*) DESC`)
          .limit(5),
      ]);

      res.json({
        total: totalRow?.c || 0,
        today: todayRow?.c || 0,
        securityToday: secRow?.c || 0,
        logins: loginsRow?.c || 0,
        deletions: deletionsRow?.c || 0,
        securityAlerts: secTotalRow?.c || 0,
        topUsers: (topUsers as any[])
          .filter((r) => r.name)
          .map((r) => ({ name: String(r.name), count: r.c })),
        topModules: (topModules as any[])
          .filter((r) => r.name)
          .map((r) => ({ name: String(r.name), count: r.c })),
      });
    } catch (err: any) {
      logger.error({ err }, "[ActivityLogs] summary error");
      res.status(500).json({ error: "Failed to load summary" });
    }
  },
);

export default router;
