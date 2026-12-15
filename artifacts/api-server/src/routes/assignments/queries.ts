import { Router } from "express";
import {
  db,
  withTenant,
  assignmentsTable,
  roomsTable,
  profilesTable,
  buildingsTable,
  floorsTable,
  roomMovesTable,
  activityLogsTable,
  propertiesTable,
} from "@workspace/db";
import { eq, and, or, sql, SQL, desc, inArray } from "drizzle-orm";
import { stayMovement, stayReasons } from "@workspace/report-rows";
import {
  ListAssignmentsQueryParams,
  ListAssignmentsResponse,
} from "@workspace/api-zod";
import {
  hasPermission,
  requirePermission,
  scopeAllowsProperty,
} from "../../middlewares/permissions.js";
import { listStaleCheckedInReservations } from "../../lib/stale-reservations.js";
import { getTenantId } from "../../lib/request-utils.js";
import { findProfileAcrossAllProperties } from "../../lib/cross-property-service.js";
import { buildAssignmentSearchConditions } from "../../lib/search-helper.js";
import { fmtAssignment } from "./shared.js";
import { validate } from "../../middlewares/validate.js";
import { CommonListQuery, InHouseListQuery } from "../../validation/schemas.js";
import { cairoToday } from "../../lib/maintenance-daily-report.js";
import {
  ABSENCE_DAYS_SETTING_SQL,
  LAST_GATE_DIRECTION_SQL,
  LAST_GATE_SCAN_AT_SQL,
  absentResidentConditionSql,
  normalizeAbsenceDays,
} from "../../lib/gate-absence.js";

const router: Router = Router();

// ─── GET /assignments/in-house ────────────────────────────────────────────────
router.get(
  "/assignments/in-house",
  requirePermission("accommodation", "view"),
  validate({ query: InHouseListQuery }),
  async (req, res): Promise<void> => {
    const query = req.query as any;
    // All Properties mode: every hotel this user may view, merged.
    const allMode = String(query.propertyId ?? "").toLowerCase() === "all";
    const propertyId = allMode ? 0 : getTenantId(req);
    if (!allMode && !propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const page = Math.max(1, parseInt(query.page || "1"));
    const limit = Math.max(1, parseInt(query.limit || "10"));
    const offset = (page - 1) * limit;

    const conditions: SQL[] = [];

    if (query.status && String(query.status).toUpperCase() !== "ALL") {
      conditions.push(eq(assignmentsTable.status, query.status));
    } else if (!query.status) {
      conditions.push(eq(assignmentsTable.status, "ACTIVE"));
    }
    if (query.buildingId) {
      conditions.push(eq(roomsTable.buildingId, parseInt(query.buildingId)));
    }
    if (query.floorId) {
      conditions.push(eq(roomsTable.floorId, parseInt(query.floorId)));
    }
    // Stays ending soon (expected_check_out_date is a YYYY-MM-DD text column).
    const today = cairoToday();
    const plusDays = (n: number) => {
      const d = new Date(`${today}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d.toISOString().slice(0, 10);
    };
    const endDate = sql`nullif(${assignmentsTable.expectedCheckOutDate}, '')`;
    const ending = query.ending as string | undefined;
    if (ending === "overdue") {
      conditions.push(sql`${endDate} < ${today}`);
    } else if (ending) {
      conditions.push(
        sql`${endDate} >= ${today} AND ${endDate} <= ${plusDays(Number(ending))}`,
      );
    }
    if (query.search) {
      const searchCond = buildAssignmentSearchConditions(query.search, {
        profilesTable,
        roomsTable,
        buildingsTable,
        assignmentsTable,
      });
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    // Reservation names are shown only to users who may read reservations.
    const authUser = (req as any).authUser;
    const canSeeReservations = Boolean(
      authUser && hasPermission(authUser, "reservations", "view"),
    );

    // Residents with no gate scan for the property's absence_alert_days.
    const wantAbsent = query.absent === "1" || query.absent === "true";

    const fetchProperty = (pid: number, lim: number, off: number) =>
      withTenant(pid, async (tenantDb) => {
        const settingRes: any = await tenantDb
          .execute(sql.raw(ABSENCE_DAYS_SETTING_SQL))
          .catch(() => null);
        const absenceDays = normalizeAbsenceDays(settingRes?.rows?.[0]?.days);
        const absentSql =
          absenceDays > 0
            ? sql.raw(absentResidentConditionSql(absenceDays, today))
            : null;
        if (wantAbsent) conditions.push(absentSql ?? sql`false`);

        const baseQuery = tenantDb
          .select({
            id: assignmentsTable.id,
            assignment: assignmentsTable,
            profileStatus: profilesTable.status,
            vacationStartDate: profilesTable.vacationStartDate,
            vacationEndDate: profilesTable.vacationEndDate,
            profileFirstName: profilesTable.firstName,
            profileLastName: profilesTable.lastName,
            profileFirstNameAr: profilesTable.firstNameAr,
            profileLastNameAr: profilesTable.lastNameAr,
            profileThirdNameAr: profilesTable.thirdNameAr,
            profileFourthNameAr: profilesTable.fourthNameAr,
            profileCode: profilesTable.profileId,
            profileGender: profilesTable.gender,
            profileNationality: profilesTable.nationality,
            profileDepartment: profilesTable.department,
            profileDepartmentAr: profilesTable.departmentAr,
            profileJobTitle: profilesTable.jobTitle,
            profileJobTitleAr: profilesTable.jobTitleAr,
            profilePhotoUrl: profilesTable.photoUrl,
            roomNumber: roomsTable.roomNumber,
            roomType: roomsTable.roomType,
            buildingId: roomsTable.buildingId,
            floorId: roomsTable.floorId,
            buildingName: buildingsTable.name,
            floorNumber: floorsTable.floorNumber,
            // Only looked up for the "no gate activity" list.
            lastGateScanAt: wantAbsent
              ? sql<string | null>`${sql.raw(LAST_GATE_SCAN_AT_SQL)}`
              : sql<string | null>`NULL`,
            lastGateDirection: wantAbsent
              ? sql<string | null>`${sql.raw(LAST_GATE_DIRECTION_SQL)}`
              : sql<string | null>`NULL`,
          })
          .from(assignmentsTable)
          .leftJoin(
            profilesTable,
            eq(assignmentsTable.profileId, profilesTable.id),
          )
          .leftJoin(roomsTable, eq(assignmentsTable.roomId, roomsTable.id))
          .leftJoin(
            buildingsTable,
            eq(roomsTable.buildingId, buildingsTable.id),
          )
          .leftJoin(floorsTable, eq(roomsTable.floorId, floorsTable.id))
          .where(and(...conditions));

        const countResult = await tenantDb
          .select({ count: sql<number>`count(*)` })
          .from(assignmentsTable)
          .leftJoin(
            profilesTable,
            eq(assignmentsTable.profileId, profilesTable.id),
          )
          .leftJoin(roomsTable, eq(assignmentsTable.roomId, roomsTable.id))
          .leftJoin(
            buildingsTable,
            eq(roomsTable.buildingId, buildingsTable.id),
          )
          .where(and(...conditions));

        const total = Number(countResult[0]?.count || 0);

        // How many active stays end soon — for the In-House filter chips.
        const [endingCounts] = await tenantDb
          .select({
            overdue: sql<number>`count(*) FILTER (WHERE ${endDate} < ${today})::int`,
            d7: sql<number>`count(*) FILTER (WHERE ${endDate} >= ${today} AND ${endDate} <= ${plusDays(7)})::int`,
            d14: sql<number>`count(*) FILTER (WHERE ${endDate} >= ${today} AND ${endDate} <= ${plusDays(14)})::int`,
            d30: sql<number>`count(*) FILTER (WHERE ${endDate} >= ${today} AND ${endDate} <= ${plusDays(30)})::int`,
          })
          .from(assignmentsTable)
          .where(eq(assignmentsTable.status, "ACTIVE"));

        // Reservations still CHECKED_IN past their check-out date with no bed
        // behind them: the In-House "past check-out date" view lists them so
        // they are not hidden (they are not stays, so they are not table rows).
        const staleReservations = canSeeReservations
          ? await listStaleCheckedInReservations(tenantDb, {
              pastCheckOutBefore: today,
              limit: 100,
            })
          : [];

        // How many residents have no gate scan for `absenceDays` days.
        let absentCount = 0;
        if (absentSql) {
          const [row] = await tenantDb
            .select({ n: sql<number>`count(*)::int` })
            .from(assignmentsTable)
            .innerJoin(
              profilesTable,
              eq(assignmentsTable.profileId, profilesTable.id),
            )
            .where(and(eq(assignmentsTable.status, "ACTIVE"), absentSql));
          absentCount = Number(row?.n ?? 0);
        }

        const items = await baseQuery
          .orderBy(
            ...(wantAbsent
              ? [
                  sql`${sql.raw(LAST_GATE_SCAN_AT_SQL)} ASC NULLS FIRST`,
                  desc(assignmentsTable.createdAt),
                ]
              : ending
                ? [
                    sql`${endDate} ASC NULLS LAST`,
                    desc(assignmentsTable.createdAt),
                  ]
                : [desc(assignmentsTable.createdAt)]),
          )
          .limit(lim)
          .offset(off);

        return {
          total,
          endingCounts,
          staleReservations,
          absence: { days: absenceDays, count: absentCount },
          data: items.map((i) => ({
            ...i.assignment,
            propertyId: pid,
            profileStatus: i.profileStatus,
            vacationStartDate: i.vacationStartDate,
            vacationEndDate: i.vacationEndDate,
            profileFirstName: i.profileFirstName,
            profileLastName: i.profileLastName,
            profileFirstNameAr: i.profileFirstNameAr,
            profileLastNameAr: i.profileLastNameAr,
            profileThirdNameAr: i.profileThirdNameAr,
            profileFourthNameAr: i.profileFourthNameAr,
            profileCode: i.profileCode,
            profileGender: i.profileGender,
            gender: i.profileGender,
            profileNationality: i.profileNationality,
            profileDepartment: i.profileDepartment,
            profileDepartmentAr: i.profileDepartmentAr,
            profileJobTitle: i.profileJobTitle,
            profileJobTitleAr: i.profileJobTitleAr,
            profilePhotoUrl: i.profilePhotoUrl,
            roomNumber: i.roomNumber,
            roomType: i.roomType,
            buildingId: i.buildingId,
            floorId: i.floorId,
            buildingName: i.buildingName,
            floorNumber: i.floorNumber,
            lastGateScanAt: i.lastGateScanAt,
            lastGateDirection: i.lastGateDirection,
          })),
        };
      });

    // Resilient fallback: Enrich any assignment whose profile data is missing locally
    // Cache lookups for this request so each profile id is searched across
    // tenants at most once (avoids one cross-tenant query per row).
    const profileLookupCache = new Map<
      number,
      ReturnType<typeof findProfileAcrossAllProperties>
    >();
    const lookupProfileCached = (id: number) => {
      let hit = profileLookupCache.get(id);
      if (!hit) {
        hit = findProfileAcrossAllProperties(id);
        profileLookupCache.set(id, hit);
      }
      return hit;
    };
    for (const item of result.data) {
      if (!item.profileFirstName && item.profileId) {
        const found = await lookupProfileCached(item.profileId);
        if (found?.profile) {
          item.profileFirstName = found.profile.firstName;
          item.profileLastName = found.profile.lastName;
          item.profileFirstNameAr = found.profile.firstNameAr;
          item.profileLastNameAr = found.profile.lastNameAr;
          item.profileThirdNameAr = found.profile.thirdNameAr;
          item.profileFourthNameAr = found.profile.fourthNameAr;
          item.profileCode = found.profile.profileId;
          item.profileNationality = found.profile.nationality;
          item.profileDepartment = found.profile.department;
          item.profileDepartmentAr = found.profile.departmentAr;
          item.profileJobTitle = found.profile.jobTitle;
          item.profileJobTitleAr = found.profile.jobTitleAr;
          item.profilePhotoUrl = found.profile.photoUrl;
          item.profileStatus = found.profile.status;
        }
      }
    }

    res.json({
      data: result.data.map((a) => fmtAssignment({ ...a, propertyId })),
      pagination: {
        total: result.total,
        page,
        limit,
      },
      endingCounts: result.endingCounts,
      staleReservations: result.staleReservations,
      absence: result.absence,
    });
  },
);

// ─── GET /assignments/history ────────────────────────────────────────────────
router.get(
  "/assignments/history",
  requirePermission("accommodation", "view"),
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const query = req.query as any;
    const page = Math.max(1, parseInt(query.page || "1"));
    const limit = Math.max(1, parseInt(query.limit || "20"));
    const offset = (page - 1) * limit;

    // Room / bed history (Room Log and the report) also wants current stays.
    const includeActive = query.includeActive === "1";
    const conditions: SQL[] = includeActive
      ? []
      : [sql`upper(${assignmentsTable.status}) != 'ACTIVE'`];

    const posInt = (v: unknown): number | null => {
      const n = Number(v);
      return Number.isInteger(n) && n > 0 ? n : null;
    };
    const roomIdQ = posInt(query.roomId);
    if (roomIdQ) conditions.push(eq(assignmentsTable.roomId, roomIdQ));
    const buildingIdQ = posInt(query.buildingId);
    if (buildingIdQ) conditions.push(eq(roomsTable.buildingId, buildingIdQ));
    const profileIdQ = posInt(query.profileId);
    if (profileIdQ) conditions.push(eq(assignmentsTable.profileId, profileIdQ));
    // Stays that overlap [from, to] (dates as YYYY-MM-DD).
    const day = (v: unknown): string | null =>
      typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
    const fromQ = day(query.from);
    const toQ = day(query.to);
    if (toQ) {
      conditions.push(sql`left(${assignmentsTable.checkInDate}, 10) <= ${toQ}`);
    }
    if (fromQ) {
      conditions.push(
        sql`left(COALESCE(${assignmentsTable.checkOutDate}, '9999-12-31'), 10) >= ${fromQ}`,
      );
    }
    // Movement type, in the names people use.
    const propertyMoveNote = sql`(${assignmentsTable.notes} ILIKE '%النقل إلى فندق%' OR ${assignmentsTable.notes} ILIKE '%نقل بين الفنادق%')`;
    switch (String(query.type ?? "").toUpperCase()) {
      case "ROOM_MOVE":
        conditions.push(
          sql`upper(${assignmentsTable.status}) IN ('TRANSFERRED','MOVED') AND NOT ${propertyMoveNote}`,
        );
        break;
      case "PROPERTY_MOVE":
        conditions.push(
          sql`upper(${assignmentsTable.status}) IN ('TRANSFERRED','MOVED') AND ${propertyMoveNote}`,
        );
        break;
      case "CHECKED_OUT":
        conditions.push(
          sql`upper(${assignmentsTable.status}) IN ('CHECKED_OUT','ENDED','LEFT','COMPLETED')`,
        );
        break;
      case "ACTIVE":
        conditions.push(sql`upper(${assignmentsTable.status}) = 'ACTIVE'`);
        break;
      case "POLICY_EXCEPTION":
        conditions.push(eq(assignmentsTable.hasPolicyException, true));
        break;
    }

    if (query.status && query.status !== "ALL") {
      const s = String(query.status).toUpperCase();
      if (s === "ENDED" || s === "CHECKED_OUT") {
        conditions.push(
          or(
            eq(assignmentsTable.status, "CHECKED_OUT"),
            eq(assignmentsTable.status, "ENDED"),
          )!,
        );
      } else {
        conditions.push(eq(assignmentsTable.status, s));
      }
    }

    if (query.search) {
      const searchCond = buildAssignmentSearchConditions(query.search, {
        profilesTable,
        roomsTable,
        buildingsTable,
        assignmentsTable,
      });
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const result = await withTenant(propertyId, async (tenantDb) => {
      const baseQuery = tenantDb
        .select({
          id: assignmentsTable.id,
          assignment: assignmentsTable,
          profileFirstName: profilesTable.firstName,
          profileLastName: profilesTable.lastName,
          profileFirstNameAr: profilesTable.firstNameAr,
          profileLastNameAr: profilesTable.lastNameAr,
          profileThirdNameAr: profilesTable.thirdNameAr,
          profileFourthNameAr: profilesTable.fourthNameAr,
          profileCode: profilesTable.profileId,
          profileNationalId: profilesTable.nationalId,
          profileNationality: profilesTable.nationality,
          profileDepartment: profilesTable.department,
          profileDepartmentAr: profilesTable.departmentAr,
          profileJobTitle: profilesTable.jobTitle,
          profileJobTitleAr: profilesTable.jobTitleAr,
          profilePhotoUrl: profilesTable.photoUrl,
          roomNumber: roomsTable.roomNumber,
          roomType: roomsTable.roomType,
          buildingId: roomsTable.buildingId,
          floorId: roomsTable.floorId,
          buildingName: buildingsTable.name,
          floorNumber: floorsTable.floorNumber,
        })
        .from(assignmentsTable)
        .leftJoin(
          profilesTable,
          eq(assignmentsTable.profileId, profilesTable.id),
        )
        .leftJoin(roomsTable, eq(assignmentsTable.roomId, roomsTable.id))
        .leftJoin(buildingsTable, eq(roomsTable.buildingId, buildingsTable.id))
        .leftJoin(floorsTable, eq(roomsTable.floorId, floorsTable.id))
        .where(and(...conditions));

      const countResult = await tenantDb
        .select({ count: sql<number>`count(*)` })
        .from(assignmentsTable)
        .leftJoin(
          profilesTable,
          eq(assignmentsTable.profileId, profilesTable.id),
        )
        .leftJoin(roomsTable, eq(assignmentsTable.roomId, roomsTable.id))
        .leftJoin(buildingsTable, eq(roomsTable.buildingId, buildingsTable.id))
        .leftJoin(floorsTable, eq(roomsTable.floorId, floorsTable.id))
        .where(and(...conditions));

      const total = Number(countResult[0]?.count || 0);

      const items = await baseQuery
        .orderBy(
          desc(
            sql`COALESCE(${assignmentsTable.checkOutDate}, ${assignmentsTable.createdAt}::text)`,
          ),
        )
        .limit(limit)
        .offset(offset);

      return {
        total,
        data: items.map((i) => ({
          ...i.assignment,
          profileFirstName: i.profileFirstName,
          profileLastName: i.profileLastName,
          profileFirstNameAr: i.profileFirstNameAr,
          profileLastNameAr: i.profileLastNameAr,
          profileThirdNameAr: i.profileThirdNameAr,
          profileFourthNameAr: i.profileFourthNameAr,
          profileCode: i.profileCode,
          profileNationalId: i.profileNationalId,
          profileNationality: i.profileNationality,
          profileDepartment: i.profileDepartment,
          profileDepartmentAr: i.profileDepartmentAr,
          profileJobTitle: i.profileJobTitle,
          profileJobTitleAr: i.profileJobTitleAr,
          profilePhotoUrl: i.profilePhotoUrl,
          roomNumber: i.roomNumber,
          roomType: i.roomType,
          buildingId: i.buildingId,
          floorId: i.floorId,
          buildingName: i.buildingName,
          floorNumber: i.floorNumber,
        })),
      };
    });

    const propertyNames = new Map<number, string>();
    let result: { total: number; data: any[] };
    if (allMode) {
      const user = (req as any).authUser;
      const isAdmin =
        user?.isSystemAdmin ||
        user?.roles?.includes("super_admin") ||
        user?.roles?.includes("system_admin");
      const myIds: number[] = (
        Array.isArray(user?.propertyIds) && user.propertyIds.length
          ? user.propertyIds
          : user?.propertyId
            ? [user.propertyId]
            : []
      ).map(Number);
      const props = (
        await db
          .select({
            id: propertiesTable.id,
            name: propertiesTable.name,
            displayName: propertiesTable.displayName,
          })
          .from(propertiesTable)
      ).filter(
        (p) =>
          (isAdmin || myIds.includes(p.id)) &&
          (!user || scopeAllowsProperty(user, "accommodation", "view", p.id)),
      );
      for (const p of props) propertyNames.set(p.id, p.displayName || p.name);
      // Each hotel gives its newest rows up to this page; merged and cut here.
      const want = Math.min(offset + limit, 5000);
      // One hotel at a time, so tenant connections aren't held all at once.
      const parts: { total: number; data: any[] }[] = [];
      for (const p of props) {
        parts.push(
          await fetchProperty(p.id, want, 0).catch(() => ({
            total: 0,
            data: [],
          })),
        );
      }
      const sortKey = (r: any) =>
        String(
          r.checkOutDate ??
            (r.createdAt instanceof Date
              ? r.createdAt.toISOString()
              : (r.createdAt ?? "")),
        );
      const merged = parts
        .flatMap((x) => x.data)
        .sort((x, y) => sortKey(y).localeCompare(sortKey(x)));
      result = {
        total: parts.reduce((n, x) => n + x.total, 0),
        data: merged.slice(offset, offset + limit),
      };
    } else {
      result = await fetchProperty(propertyId, limit, offset);
    }

    // Resilient fallback: Enrich any history record whose profile data is missing locally
    // Cache lookups for this request so each profile id is searched across
    // tenants at most once (avoids one cross-tenant query per row).
    const profileLookupCache = new Map<
      number,
      ReturnType<typeof findProfileAcrossAllProperties>
    >();
    const lookupProfileCached = (id: number) => {
      let hit = profileLookupCache.get(id);
      if (!hit) {
        hit = findProfileAcrossAllProperties(id);
        profileLookupCache.set(id, hit);
      }
      return hit;
    };
    for (const item of result.data) {
      if (!item.profileFirstName && item.profileId) {
        const found = await lookupProfileCached(item.profileId);
        if (found?.profile) {
          item.profileFirstName = found.profile.firstName;
          item.profileLastName = found.profile.lastName;
          item.profileFirstNameAr = found.profile.firstNameAr;
          item.profileLastNameAr = found.profile.lastNameAr;
          item.profileThirdNameAr = found.profile.thirdNameAr;
          item.profileFourthNameAr = found.profile.fourthNameAr;
          item.profileCode = found.profile.profileId;
          item.profileNationalId = found.profile.nationalId;
          item.profileNationality = found.profile.nationality;
          item.profileDepartment = found.profile.department;
          item.profileDepartmentAr = found.profile.departmentAr;
          item.profileJobTitle = found.profile.jobTitle;
          item.profileJobTitleAr = found.profile.jobTitleAr;
          item.profilePhotoUrl = found.profile.photoUrl;
        }
      }
    }

    // Who did it and why: the room-move record for moved stays, and the
    // activity log for the check-in and check-out.
    const extra = new Map<string, Record<string, unknown>>();
    const byProperty = new Map<number, any[]>();
    for (const r of result.data) {
      const pid = Number(r.propertyId);
      byProperty.set(pid, [...(byProperty.get(pid) ?? []), r]);
    }
    for (const [pid, rows] of byProperty) {
      const m = await historyMovesAndActors(pid, rows);
      for (const [id, x] of m) extra.set(`${pid}:${id}`, x);
    }

    res.json({
      data: result.data.map((a: any) => {
        const x = extra.get(`${a.propertyId}:${a.id}`) ?? {};
        const row = { ...a, ...x };
        return fmtAssignment({
          ...row,
          propertyId: a.propertyId,
          propertyName: propertyNames.get(Number(a.propertyId)) ?? null,
          movementType: stayMovement(row),
          reasonText: stayReasons(row, true),
          reasonTextEn: stayReasons(row, false),
        });
      }),
      pagination: {
        total: result.total,
        page,
        limit,
      },
    });
  },
);

/**
 * For a page of history rows: the matching room-move record (reason, reason
 * code, who moved them) and who checked them in and out (activity log).
 */
async function historyMovesAndActors(
  propertyId: number,
  rows: any[],
): Promise<Map<number, Record<string, unknown>>> {
  const out = new Map<number, Record<string, unknown>>();
  if (rows.length === 0) return out;
  const ids = rows.map((r) => Number(r.id));
  const profileIds = [...new Set(rows.map((r) => Number(r.profileId)))];
  try {
    const [moves, logs] = await Promise.all([
      db
        .select({
          assignmentId: roomMovesTable.assignmentId,
          profileId: roomMovesTable.profileId,
          oldRoomId: roomMovesTable.oldRoomId,
          newRoomNumber: roomMovesTable.newRoomNumber,
          newBuildingName: roomMovesTable.newBuildingName,
          moveReason: roomMovesTable.moveReason,
          reasonCode: roomMovesTable.reasonCode,
          actionByUsername: roomMovesTable.actionByUsername,
          createdAt: roomMovesTable.createdAt,
        })
        .from(roomMovesTable)
        .where(
          and(
            eq(roomMovesTable.propertyId, propertyId),
            inArray(roomMovesTable.profileId, profileIds),
          ),
        ),
      db
        .select({
          entityId: activityLogsTable.entityId,
          actionType: activityLogsTable.actionType,
          username: activityLogsTable.username,
          timestamp: activityLogsTable.timestamp,
        })
        .from(activityLogsTable)
        .where(
          and(
            eq(activityLogsTable.propertyId, propertyId),
            eq(activityLogsTable.entityType, "assignment"),
            inArray(activityLogsTable.entityId, ids),
          ),
        ),
    ]);
    for (const r of rows) {
      const x: Record<string, unknown> = {};
      const status = String(r.status ?? "").toUpperCase();
      if (status === "TRANSFERRED" || status === "MOVED") {
        // The move out of this room closest to when this stay ended.
        const ended = Date.parse(r.checkOutDate ?? "") || 0;
        const fromThisRoom = moves.filter(
          (m) =>
            Number(m.profileId) === Number(r.profileId) &&
            (m.oldRoomId == null || Number(m.oldRoomId) === Number(r.roomId)) &&
            m.reasonCode !== "CROSS_PROPERTY_IN",
        );
        let best: (typeof moves)[number] | null = null;
        let bestGap = Infinity;
        for (const m of fromThisRoom) {
          const gap = Math.abs(new Date(m.createdAt).getTime() - ended);
          if (gap < bestGap) {
            best = m;
            bestGap = gap;
          }
        }
        // Only trust a record from about the same time (a day either way).
        if (best && (!ended || bestGap <= 86_400_000)) {
          x.moveReason = best.moveReason;
          x.moveReasonCode = best.reasonCode;
          x.movedBy = best.actionByUsername;
          x.movedTo = [best.newBuildingName, best.newRoomNumber]
            .filter(Boolean)
            .join(" - ");
        }
      }
      const mine = logs
        .filter((l) => Number(l.entityId) === Number(r.id))
        .sort(
          (a, b) =>
            new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
        );
      const checkIn = mine.find((l) => l.actionType === "CREATE") ?? mine[0];
      const checkOut = [...mine]
        .reverse()
        .find((l) => l.actionType === "CHECKOUT");
      if (checkIn) x.checkedInBy = checkIn.username;
      if (checkOut) x.checkedOutBy = checkOut.username;
      out.set(Number(r.id), x);
    }
  } catch {
    // History still loads without the extra columns.
  }
  return out;
}

// ─── GET /assignments ─────────────────────────────────────────────────────
router.get(
  "/assignments",
  requirePermission("accommodation", "view"),
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const query = ListAssignmentsQueryParams.safeParse(req.query);
    const conditions: SQL[] = [];

    if (query.success) {
      if (
        query.data.status &&
        String(query.data.status).toUpperCase() !== "ALL"
      )
        conditions.push(eq(assignmentsTable.status, query.data.status));
      if (query.data.profileId)
        conditions.push(eq(assignmentsTable.profileId, query.data.profileId));
      if (query.data.roomId)
        conditions.push(eq(assignmentsTable.roomId, query.data.roomId));
    }

    const assignments = await withTenant(propertyId, async (tenantDb) => {
      const base = tenantDb
        .select({
          id: assignmentsTable.id,
          profileId: assignmentsTable.profileId,
          roomId: assignmentsTable.roomId,
          bedNumber: assignmentsTable.bedNumber,
          isEntireRoom: assignmentsTable.isEntireRoom,
          checkInDate: assignmentsTable.checkInDate,
          expectedCheckOutDate: assignmentsTable.expectedCheckOutDate,
          checkOutDate: assignmentsTable.checkOutDate,
          checkOutReason: assignmentsTable.checkOutReason,
          notes: assignmentsTable.notes,
          status: assignmentsTable.status,
          createdAt: assignmentsTable.createdAt,
          roomNumber: roomsTable.roomNumber,
          buildingId: roomsTable.buildingId,
          floorId: roomsTable.floorId,
          buildingName: buildingsTable.name,
          floorNumber: floorsTable.floorNumber,
          profileFirstName: profilesTable.firstName,
          profileLastName: profilesTable.lastName,
          profileFirstNameAr: profilesTable.firstNameAr,
          profileLastNameAr: profilesTable.lastNameAr,
          profileCode: profilesTable.profileId,
          profileGender: profilesTable.gender,
          gender: profilesTable.gender,
          profileDepartment: profilesTable.department,
          profileDepartmentAr: profilesTable.departmentAr,
          profileJobTitle: profilesTable.jobTitle,
          profileJobTitleAr: profilesTable.jobTitleAr,
          profileNationality: profilesTable.nationality,
        })
        .from(assignmentsTable)
        .leftJoin(
          profilesTable,
          eq(assignmentsTable.profileId, profilesTable.id),
        )
        .leftJoin(roomsTable, eq(assignmentsTable.roomId, roomsTable.id))
        .leftJoin(buildingsTable, eq(roomsTable.buildingId, buildingsTable.id))
        .leftJoin(floorsTable, eq(roomsTable.floorId, floorsTable.id));

      return conditions.length > 0
        ? await base
            .where(and(...conditions))
            .orderBy(desc(assignmentsTable.id))
        : await base.orderBy(desc(assignmentsTable.id));
    });

    const mapped = assignments.map((a) => ({
      ...fmtAssignment({ ...a, propertyId }),
      roomNumber: a.roomNumber ?? null,
      buildingId: a.buildingId ?? null,
      floorId: a.floorId ?? null,
      buildingName: a.buildingName ?? null,
      floorNumber: a.floorNumber ?? null,
      profileFirstName: a.profileFirstName ?? null,
      profileLastName: a.profileLastName ?? null,
      profileFirstNameAr: a.profileFirstNameAr ?? null,
      profileLastNameAr: a.profileLastNameAr ?? null,
      profileCode: a.profileCode ?? null,
      profileGender: a.profileGender ?? null,
      gender: a.gender ?? a.profileGender ?? null,
      profileDepartment: a.profileDepartment ?? null,
      profileDepartmentAr: a.profileDepartmentAr ?? null,
      profileJobTitle: a.profileJobTitle ?? null,
      profileJobTitleAr: a.profileJobTitleAr ?? null,
      profileNationality: a.profileNationality ?? null,
    }));

    const parsed = ListAssignmentsResponse.safeParse(mapped);
    res.json(parsed.success ? parsed.data : mapped);
  },
);

export default router;
