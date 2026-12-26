import { Router } from "express";
import { withTenant, assignmentsTable, roomsTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { requirePermission } from "../../middlewares/permissions.js";
import { validate } from "../../middlewares/validate.js";
import { DashboardHorizonQuery } from "../../validation/schemas.js";
import { getTenantId } from "../../lib/request-utils.js";
import { roomReadiness } from "@workspace/report-rows";
import { isDirtyRoomStatus } from "../../lib/room-status.js";
import { occupancyTrend, trendStart } from "../../lib/occupancy-trend.js";
import { openTicketsSql, safeSelect, statusEq } from "./shared.js";

const router: Router = Router();

// ─── GET /dashboard/analytics (Executive deep analytics) ──────────────────
router.get(
  "/dashboard/analytics",
  requirePermission("dashboard", "view"),
  validate({ query: DashboardHorizonQuery }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    const horizon = String(req.query.horizon || "7d").toLowerCase();

    if (!propertyId) {
      res
        .status(400)
        .json({ success: false, message: "propertyId is required" });
      return;
    }

    try {
      const data = await withTenant(propertyId, async (tenantDb) => {
        // Perf (Rule — aggregate in SQL, don't pull whole tables into JS):
        // rooms and active assignments are bounded (≈ bed count) and drive
        // intricate occupancy math, so they stay as row reads. The previously
        // loaded full `profiles` and `maintenance` tables (and an entirely
        // unused `reservations` load) are replaced by GROUP BY / COUNT FILTER
        // aggregates so nothing unbounded is materialized in memory.
        const [rooms, assignments, deptRows, genderRow, maintRow] =
          await Promise.all([
            safeSelect(() => tenantDb.select().from(roomsTable)),
            safeSelect(() =>
              tenantDb
                .select()
                .from(assignmentsTable)
                .where(statusEq(assignmentsTable.status, "active")),
            ),
            // Department breakdown — mirrors JS `(department || "General").trim()`.
            safeSelect(
              async () =>
                (
                  await tenantDb.execute(sql`
                    SELECT TRIM(CASE WHEN department IS NULL OR department = ''
                                     THEN 'General' ELSE department END) AS name,
                           COUNT(*)::int AS count
                    FROM profiles
                    GROUP BY 1
                  `)
                ).rows as { name: string; count: number }[],
            ),
            // Gender split — mirrors JS `(gender || "M").toUpperCase()` → F/FEMALE.
            safeSelect(
              async () =>
                (
                  await tenantDb.execute(sql`
                    SELECT
                      COUNT(*) FILTER (
                        WHERE UPPER(COALESCE(NULLIF(gender, ''), 'M')) IN ('F','FEMALE')
                      )::int AS female,
                      COUNT(*) FILTER (
                        WHERE UPPER(COALESCE(NULLIF(gender, ''), 'M')) NOT IN ('F','FEMALE')
                      )::int AS male
                    FROM profiles
                  `)
                ).rows as { female: number; male: number }[],
            ),
            // Open / urgent maintenance counts.
            safeSelect(
              async () =>
                (
                  await tenantDb.execute(sql`
                    SELECT
                      COUNT(*) FILTER (WHERE ${openTicketsSql(sql`status`)})::int AS open,
                      COUNT(*) FILTER (
                        WHERE ${openTicketsSql(sql`status`)} AND lower(priority) = 'emergency'
                      )::int AS urgent
                    FROM maintenance
                  `)
                ).rows as { open: number; urgent: number }[],
            ),
          ]);

        const roomCapacityMap = new Map<number, number>();
        const roomOccupantCount = new Map<number, number>();
        let dirtyRooms = 0;
        let totalBeds = 0;

        for (const a of assignments) {
          if (!a.roomId) continue;
          roomOccupantCount.set(
            a.roomId,
            (roomOccupantCount.get(a.roomId) || 0) + 1,
          );
        }

        for (const r of rooms) {
          const cap = Number(r.capacity) || 1;
          roomCapacityMap.set(r.id, cap);
          totalBeds += cap;
          if (isDirtyRoomStatus(r.status)) dirtyRooms++;
        }

        const readiness = roomReadiness(rooms, roomOccupantCount);
        const occupiedRooms = readiness.occupied;

        let occupiedBeds = 0;
        for (const a of assignments) {
          if (!a.roomId) continue;
          if (a.isEntireRoom) {
            occupiedBeds += roomCapacityMap.get(a.roomId) || 1;
          } else {
            occupiedBeds += 1;
          }
        }

        const availableBeds = Math.max(0, totalBeds - occupiedBeds);
        const bedUtilization =
          totalBeds > 0
            ? Math.round((occupiedBeds / totalBeds) * 1000) / 10
            : 0;
        const roomOccupancyRate =
          rooms.length > 0
            ? Math.round((occupiedRooms / rooms.length) * 1000) / 10
            : 0;

        // 2. Department Breakdown (aggregated in SQL above)
        const totalProfiles = deptRows.reduce((s, r) => s + Number(r.count), 0);
        const departmentBreakdown = deptRows
          .map((r) => {
            const count = Number(r.count);
            return {
              name: r.name,
              count,
              percentage:
                totalProfiles > 0
                  ? Math.round((count / totalProfiles) * 100)
                  : 0,
            };
          })
          .sort((a, b) => b.count - a.count);

        // 3. Gender Distribution (aggregated in SQL above)
        const maleCount = Number(genderRow[0]?.male ?? 0);
        const femaleCount = Number(genderRow[0]?.female ?? 0);

        // 4. Trend Trajectory (Last 7, 30 or 90 days)
        const daysCount =
          horizon === "30d"
            ? 30
            : horizon === "quarter"
              ? 90
              : horizon === "today"
                ? 1
                : 7;
        const trendPoints = occupancyTrend({
          stays: await safeSelect(() =>
            tenantDb
              .select({
                roomId: assignmentsTable.roomId,
                isEntireRoom: assignmentsTable.isEntireRoom,
                status: assignmentsTable.status,
                checkInDate: assignmentsTable.checkInDate,
                checkOutDate: assignmentsTable.checkOutDate,
              })
              .from(assignmentsTable)
              .where(
                sql`lower(${assignmentsTable.status}) = 'active'
                    OR ${assignmentsTable.checkOutDate} >= ${trendStart(daysCount)}`,
              ),
          ),
          capacityByRoom: roomCapacityMap,
          days: daysCount,
        });

        // 5. Turnover & Readiness Health
        const openMaintCount = Number(maintRow[0]?.open ?? 0);
        const urgentMaintCount = Number(maintRow[0]?.urgent ?? 0);

        return {
          roomStatusBreakdown: {
            total: rooms.length,
            available: readiness.ready,
            occupied: occupiedRooms,
            dirty: readiness.dirty,
            occupiedDirty: readiness.occupiedDirty,
            maintenance: readiness.maintenance,
            occupancyRate: roomOccupancyRate,
          },
          bedCapacity: {
            totalBeds,
            occupiedBeds,
            availableBeds,
            utilizationPercent: bedUtilization,
          },
          departmentBreakdown,
          genderDistribution: {
            male: maleCount,
            female: femaleCount,
          },
          trendPoints,
          turnoverHealth: {
            cleanRate: readiness.rate,
            pendingClean: dirtyRooms,
            openMaintenance: openMaintCount,
            urgentMaintenance: urgentMaintCount,
          },
        };
      });

      res.json(data);
    } catch (err: any) {
      res.status(500).json({
        success: false,
        message: err.message || "Failed to load analytics",
      });
    }
  },
);

export default router;
