import { Router } from "express";
import {
  assignmentsTable,
  reservationsTable,
  hostingsTable,
  profilesTable,
  withTenant,
} from "@workspace/db";
import { eq, and, lte, gte, isNull, or, sql } from "drizzle-orm";
import {
  requireAuth,
  hasPermission,
  scopeAllowsProperty,
} from "../middlewares/permissions.js";
import { validate } from "../middlewares/validate.js";
import { CommonListQuery } from "../validation/schemas.js";
import { logger } from "../lib/logger.js";
import {
  ABSENCE_DAYS_SETTING_SQL,
  absentResidentsCountSql,
  normalizeAbsenceDays,
} from "../lib/gate-absence.js";
import {
  DOCUMENT_ALERT_DAYS_SETTING_SQL,
  dueDocumentsCountSql,
  dueDocumentsReportUrl,
  normalizeDocumentAlertDays,
} from "../lib/document-expiry.js";
import {
  loadWaitingList,
  waitingBedNotifications,
} from "../lib/bed-waiting-list.js";
import { dmy } from "../lib/hosting-extension.js";
import { pendingSignatureNotifications } from "../lib/hosting-signature-alerts.js";
import {
  isAllPropertiesRequest,
  reportPropertyList,
} from "../lib/report-property-list.js";

const router: Router = Router();

// Helper: does the auth user have a specific permission?
function can(authUser: any, module: string, action: string): boolean {
  if (!authUser) return false;
  return hasPermission(authUser, module as any, action as any);
}

router.get(
  "/notifications",
  requireAuth,
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    const { propertyId } = req.query as Record<string, string>;
    const pid = propertyId ? parseInt(propertyId) : null;
    const authUser = (req as any).authUser;

    // All Properties mode: beds ready for people on the waiting lists, and the
    // document expiry alert summed over every hotel the user may see profiles
    // in (one hotel for a single-hotel user).
    if (!pid && isAllPropertiesRequest(req)) {
      try {
        const notifications = [
          ...(await pendingSignatureNotifications(authUser, null)),
          ...(can(authUser, "accommodation", "view")
            ? await allPropertiesWaitingBeds(req)
            : []),
          ...(can(authUser, "profiles", "view")
            ? await allPropertiesDocumentAlert(req)
            : []),
        ];
        res.json({ count: notifications.length, notifications });
      } catch (err) {
        logger.error({ err }, "[notifications] all-properties failed");
        res.json({ count: 0, notifications: [] });
      }
      return;
    }

    if (!pid) {
      res.json({ count: 0, notifications: [] });
      return;
    }

    // Permission flags — determine what this user is allowed to see
    const canViewAccommodation = can(authUser, "accommodation", "view");
    const canViewReservations = can(authUser, "reservations", "view");
    const canViewMaintenance = can(authUser, "maintenance", "view");
    const canViewGuestHosting = can(authUser, "guest_hosting", "view");
    const canViewHousekeeping = can(authUser, "housekeeping", "view");
    const canViewHousing = can(authUser, "housing", "view");
    const canViewProfiles = can(authUser, "profiles", "view");
    const canViewEvaluations = can(authUser, "evaluations", "view");
    const canViewPortalContent = can(authUser, "portal_content", "view");
    const isSystemAdmin = authUser?.isSystemAdmin ?? false;

    // Beds ready for people on the waiting list. Read before (not inside) the
    // transaction below, so one request never holds two connections.
    const waitingBeds =
      canViewAccommodation &&
      scopeAllowsProperty(authUser, "accommodation", "view", pid)
        ? await waitingBedsForProperty({ id: pid })
        : [];
    const pendingSignatures = await pendingSignatureNotifications(
      authUser,
      pid,
    );

    try {
      await withTenant(pid, async (tenantDb) => {
        const today = new Date().toISOString().split("T")[0];
        const threeDaysLater = new Date(Date.now() + 3 * 86400000)
          .toISOString()
          .split("T")[0];

        const notifications: Array<{
          id: string;
          type: string;
          category: string;
          priority: "high" | "medium" | "low";
          title: string;
          titleAr: string;
          description: string;
          descriptionAr: string;
          entityId: number;
          entityType: string;
          targetUrl: string;
          createdAt: string;
        }> = [...pendingSignatures, ...waitingBeds];

        const queries: Promise<any>[] = [];
        const queryLabels: string[] = [];

        // 1. Overdue check-outs — accommodation.view required
        if (canViewAccommodation) {
          queries.push(
            tenantDb
              .select({
                id: assignmentsTable.id,
                expectedCheckOutDate: assignmentsTable.expectedCheckOutDate,
                empFirst: profilesTable.firstName,
                empLast: profilesTable.lastName,
              })
              .from(assignmentsTable)
              .leftJoin(
                profilesTable,
                eq(assignmentsTable.profileId, profilesTable.id),
              )
              .where(
                and(
                  eq(assignmentsTable.status, "ACTIVE"),
                  lte(assignmentsTable.expectedCheckOutDate, today),
                ),
              ),
          );
          queryLabels.push("overdueAssignments");
        }

        // 2. Upcoming check-outs (within 3 days) — accommodation.view required
        if (canViewAccommodation) {
          queries.push(
            tenantDb
              .select({
                id: assignmentsTable.id,
                expectedCheckOutDate: assignmentsTable.expectedCheckOutDate,
                empFirst: profilesTable.firstName,
                empLast: profilesTable.lastName,
              })
              .from(assignmentsTable)
              .leftJoin(
                profilesTable,
                eq(assignmentsTable.profileId, profilesTable.id),
              )
              .where(
                and(
                  eq(assignmentsTable.status, "ACTIVE"),
                  gte(assignmentsTable.expectedCheckOutDate, today),
                  lte(assignmentsTable.expectedCheckOutDate, threeDaysLater),
                ),
              ),
          );
          queryLabels.push("upcomingCheckouts");
        }

        // 3. Today reservations arriving — reservations.view required
        if (canViewReservations) {
          queries.push(
            tenantDb
              .select()
              .from(reservationsTable)
              .where(
                and(
                  eq(reservationsTable.status, "UPCOMING"),
                  lte(reservationsTable.checkInDate, today),
                ),
              ),
          );
          queryLabels.push("todayReservations");
        }

        // 4. Pending guest hostings — accommodation.view required
        if (canViewAccommodation) {
          queries.push(
            tenantDb
              .select({
                id: hostingsTable.id,
                guestsCount: hostingsTable.guestsCount,
                expectedFrom: hostingsTable.expectedFrom,
                empFirst: profilesTable.firstName,
                empLast: profilesTable.lastName,
              })
              .from(hostingsTable)
              .leftJoin(
                profilesTable,
                eq(hostingsTable.profileId, profilesTable.id),
              )
              .where(eq(hostingsTable.status, "PENDING")),
          );
          queryLabels.push("pendingHostings");
        }

        // 4b. Approved guest hostings nobody has housed yet (still to come, or
        // approved in the last week) — guest_hosting.view required
        if (canViewGuestHosting) {
          queries.push(
            tenantDb
              .select({
                id: hostingsTable.id,
                guestsCount: hostingsTable.guestsCount,
                expectedFrom: hostingsTable.expectedFrom,
                expectedTo: hostingsTable.expectedTo,
                empFirst: profilesTable.firstName,
                empLast: profilesTable.lastName,
              })
              .from(hostingsTable)
              .leftJoin(
                profilesTable,
                eq(hostingsTable.profileId, profilesTable.id),
              )
              .where(
                and(
                  eq(hostingsTable.status, "APPROVED"),
                  or(
                    gte(sql`left(${hostingsTable.expectedTo}, 10)`, today),
                    gte(
                      hostingsTable.createdAt,
                      new Date(Date.now() - 7 * 86400000),
                    ),
                  ),
                ),
              )
              .limit(20),
          );
          queryLabels.push("approvedHostings");
        }

        // 5. Assignments missing checkout date — accommodation.view required
        if (canViewAccommodation) {
          queries.push(
            tenantDb
              .select({
                id: assignmentsTable.id,
                empFirst: profilesTable.firstName,
                empLast: profilesTable.lastName,
              })
              .from(assignmentsTable)
              .leftJoin(
                profilesTable,
                eq(assignmentsTable.profileId, profilesTable.id),
              )
              .where(
                and(
                  eq(assignmentsTable.status, "ACTIVE"),
                  isNull(assignmentsTable.expectedCheckOutDate),
                ),
              ),
          );
          queryLabels.push("noDateAssignments");
        }

        // 6. Maintenance issues — maintenance.view required
        if (canViewMaintenance) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT id, description, status, priority, reported_at FROM maintenance
                  WHERE status IN ('open', 'pending', 'in_progress')
                  ORDER BY CASE WHEN priority IN ('emergency', 'urgent', 'high') THEN 0 ELSE 1 END, reported_at DESC
                  LIMIT 30`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("openIssues");
        }

        // 8. Housekeeping: Dirty rooms needing cleaning — housekeeping.view or housing.view required
        if (canViewHousekeeping || canViewHousing) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT id, room_number, status, building_id, floor_id,
                         COUNT(*) OVER () AS total_count
                  FROM rooms 
                  WHERE status IN ('dirty', 'occupied_dirty')
                  LIMIT 30`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("dirtyRooms");
        }

        // 9. Housing: Out of service / Out of order rooms — housing.view required
        if (canViewHousing) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT id, room_number, status 
                  FROM rooms 
                  WHERE status IN ('out_of_service', 'out_of_order')
                  LIMIT 30`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("oosRooms");
        }

        // 10. Profiles: ID cards, passports and contracts of current
        // residents that expired or expire within the property's
        // document_expiry_alert_days (0 = off) — profiles.view required
        if (canViewProfiles) {
          queries.push(dueDocumentsForTenant(tenantDb));
          queryLabels.push("dueDocuments");
        }

        // 11. Profiles: Active profiles with NO room assignment — profiles.view or accommodation.view required
        if (canViewProfiles || canViewAccommodation) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT p.id, p.profile_id, p.first_name, p.last_name 
                  FROM profiles p 
                  WHERE p.status = 'ACTIVE' 
                    AND NOT EXISTS (
                      SELECT 1 FROM assignments a 
                      WHERE a.profile_id = p.id AND a.status = 'ACTIVE'
                    )
                  LIMIT 20`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("unassignedProfiles");
        }

        // 12. Smart Keys: Expired keys that need revocation — housing.view required
        if (canViewHousing || canViewAccommodation) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT id, room_id, card_number, expires_at 
                  FROM room_keys 
                  WHERE status = 'active' AND expires_at < NOW()
                  LIMIT 20`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("expiredKeys");
        }

        // 13. Evaluations: Pending evaluations awaiting review — evaluations.view required
        if (canViewEvaluations || isSystemAdmin) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT id, COALESCE(title_ar, title_en, 'Evaluation') AS title, status FROM evaluations WHERE status = 'pending' LIMIT 10`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("pendingEvaluations");
        }

        // 14. Portal Chat: Unread messages from residents — portal_content.view or admin required
        if (canViewPortalContent || isSystemAdmin) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT id, sender_id AS profile_id, content AS message, created_at 
                  FROM portal_messages 
                  WHERE is_deleted = false
                  ORDER BY created_at DESC 
                  LIMIT 15`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("unreadPortalChat");
        }

        // 15. HR Departures: Departed profiles with checkouts in last 48h needing room inspection
        if (canViewAccommodation || canViewHousekeeping) {
          queries.push(
            tenantDb
              .execute(
                sql`SELECT a.id, a.check_out_date, a.notes, r.room_number, r.id AS room_id, p.first_name, p.last_name, p.profile_id
                  FROM assignments a
                  JOIN profiles p ON a.profile_id = p.id
                  JOIN rooms r ON a.room_id = r.id
                  WHERE a.status = 'CHECKED_OUT'
                    AND a.notes LIKE '%HR departure%'
                    AND a.check_out_date >= TO_CHAR(CURRENT_DATE - INTERVAL '2 days', 'YYYY-MM-DD')
                  ORDER BY a.check_out_date DESC
                  LIMIT 15`,
              )
              .catch(() => ({ rows: [] })),
          );
          queryLabels.push("hrDepartures");
        }

        // 15. Residents with no gate scan for N days (bed probably empty) —
        // accommodation.view required. Off when the property sets 0 days.
        if (canViewAccommodation) {
          queries.push(
            (async () => {
              const setting: any = await tenantDb.execute(
                sql.raw(ABSENCE_DAYS_SETTING_SQL),
              );
              const days = normalizeAbsenceDays(setting?.rows?.[0]?.days);
              if (days <= 0) return { days, count: 0 };
              const res: any = await tenantDb.execute(
                sql.raw(absentResidentsCountSql(days)),
              );
              return { days, count: Number(res?.rows?.[0]?.count ?? 0) };
            })().catch(() => ({ days: 0, count: 0 })),
          );
          queryLabels.push("absentResidents");
        }

        // ── Execute all permitted queries in parallel ─────────────────────
        const results = await Promise.all(queries);
        const byLabel: Record<string, any> = {};
        queryLabels.forEach((label, i) => {
          byLabel[label] = results[i];
        });

        // ── Map results to notification objects ───────────────────────────

        // HR Departures Alarms
        for (const row of (byLabel.hrDepartures as any)?.rows ?? []) {
          notifications.push({
            id: `hr-departure-${row.id}`,
            type: "HR_DEPARTURE_CHECKOUT",
            category: "accommodation",
            priority: "high",
            title: "تنبيه تصفية موظف من الموارد البشرية",
            titleAr: "تنبيه تصفية موظف من الموارد البشرية",
            description: `الموظف ${row.first_name} ${row.last_name} (${row.profile_id}) تم إنهاء خدمته وإخلاء الغرفة رقم ${row.room_number}. يرجى معاينة وتنظيف الغرفة.`,
            descriptionAr: `الموظف ${row.first_name} ${row.last_name} (${row.profile_id}) تم إنهاء خدمته وإخلاء الغرفة رقم ${row.room_number}. يرجى معاينة وتنظيف الغرفة.`,
            entityId: row.room_id,
            entityType: "room",
            targetUrl: `/${pid}/housing`,
            createdAt: new Date().toISOString(),
          });
        }

        // Overdue checkouts
        for (const a of byLabel.overdueAssignments ?? []) {
          notifications.push({
            id: `overdue-${a.id}`,
            type: "OVERDUE_CHECKOUT",
            category: "accommodation",
            priority: "high",
            title: `Overdue Checkout`,
            titleAr: `مغادرة متأخرة`,
            description: `${a.empFirst} ${a.empLast} was expected to checkout on ${a.expectedCheckOutDate}`,
            descriptionAr: `${a.empFirst} ${a.empLast} كان من المفترض مغادرته بتاريخ ${a.expectedCheckOutDate}`,
            entityId: a.id,
            entityType: "assignment",
            targetUrl: "/accommodation/in-house",
            createdAt: new Date().toISOString(),
          });
        }

        // Upcoming checkouts
        for (const a of byLabel.upcomingCheckouts ?? []) {
          notifications.push({
            id: `upcoming-checkout-${a.id}`,
            type: "UPCOMING_CHECKOUT",
            category: "accommodation",
            priority: "medium",
            title: `Upcoming Checkout`,
            titleAr: `مغادرة قريبة خلال 3 أيام`,
            description: `${a.empFirst} ${a.empLast} is expected to checkout on ${a.expectedCheckOutDate}`,
            descriptionAr: `${a.empFirst} ${a.empLast} من المقرر مغادرته بتاريخ ${a.expectedCheckOutDate}`,
            entityId: a.id,
            entityType: "assignment",
            targetUrl: "/accommodation/in-house",
            createdAt: new Date().toISOString(),
          });
        }

        // Today reservations
        for (const r of byLabel.todayReservations ?? []) {
          notifications.push({
            id: `reservation-checkin-${r.id}`,
            type: "RESERVATION_CHECKIN",
            category: "reservations",
            priority: "medium",
            title: `Guest Arriving Today`,
            titleAr: `وصول حجز اليوم`,
            description: `${r.firstName} ${r.lastName} is expected to check in today`,
            descriptionAr: `${r.firstName} ${r.lastName} من المتوقع وصوله اليوم`,
            entityId: r.id,
            entityType: "reservation",
            targetUrl: "/accommodation/reservations",
            createdAt: new Date().toISOString(),
          });
        }

        // Pending guest hostings
        for (const h of byLabel.pendingHostings ?? []) {
          notifications.push({
            id: `pending-hosting-${h.id}`,
            type: "PENDING_HOSTING",
            category: "accommodation",
            priority: "low",
            title: `Pending Guest Hosting`,
            titleAr: `تسكين ضيافة معلق`,
            description: `${h.empFirst} ${h.empLast} requested hosting for ${h.guestsCount} guest(s)`,
            descriptionAr: `${h.empFirst} ${h.empLast} طلب استضافة لعدد ${h.guestsCount} ضيف`,
            entityId: h.id,
            entityType: "hosting",
            targetUrl: "/accommodation/guest-hosting",
            createdAt: new Date().toISOString(),
          });
        }

        // Approved guest hostings waiting to be housed
        for (const h of byLabel.approvedHostings ?? []) {
          const host = [h.empFirst, h.empLast].filter(Boolean).join(" ") || "—";
          const from = dmy(String(h.expectedFrom).slice(0, 10));
          const to = dmy(String(h.expectedTo).slice(0, 10));
          notifications.push({
            id: `approved-hosting-${h.id}`,
            type: "APPROVED_HOSTING",
            category: "accommodation",
            priority: "high",
            title: `Approved Hosting Ready to House`,
            titleAr: `استضافة معتمدة في انتظار التسكين`,
            description: `${h.guestsCount} guest(s) of ${host}, ${from} to ${to}`,
            descriptionAr: `${h.guestsCount} ضيف للموظف ${host}، من ${from} إلى ${to}`,
            entityId: h.id,
            entityType: "hosting",
            targetUrl: "/accommodation/guest-hosting",
            createdAt: new Date().toISOString(),
          });
        }

        // Assignments missing checkout date
        const noDateArr: any[] = byLabel.noDateAssignments ?? [];
        if (noDateArr.length > 0) {
          notifications.push({
            id: `no-checkout-date-${noDateArr.length}`,
            type: "NO_CHECKOUT_DATE",
            category: "accommodation",
            priority: "medium",
            title: `${noDateArr.length} Assignment(s) Missing Checkout Date`,
            titleAr: `${noDateArr.length} تسكين بدون تاريخ مغادرة`,
            description: `${noDateArr.length} active resident(s) have no checkout date set.`,
            descriptionAr: `يوجد ${noDateArr.length} ساكن نشط بدون تحديد تاريخ مغادرة متوقع.`,
            entityId: noDateArr[0].id,
            entityType: "assignment",
            targetUrl: "/accommodation/in-house",
            createdAt: new Date().toISOString(),
          });
        }

        // Maintenance tickets
        const openIssues: any[] =
          (byLabel.openIssues as any)?.rows ??
          (Array.isArray(byLabel.openIssues) ? byLabel.openIssues : []);
        if (openIssues.length > 0) {
          const emergencyTickets = openIssues.filter((m: any) =>
            ["emergency", "urgent", "critical", "high"].includes(
              String(m.priority || "").toLowerCase(),
            ),
          );

          if (emergencyTickets.length > 0) {
            notifications.push({
              id: `urgent-maintenance-${emergencyTickets.length}`,
              type: "EMERGENCY_MAINTENANCE",
              category: "maintenance",
              priority: "high",
              title: `${emergencyTickets.length} Urgent Maintenance Ticket(s)`,
              titleAr: `${emergencyTickets.length} بلاغ صيانة طارئ وعاجل`,
              description: `Critical maintenance ticket(s) requiring immediate attention.`,
              descriptionAr: `يوجد بلاغات صيانة طارئة تتطلب تدخلاً فورياً.`,
              entityId: emergencyTickets[0].id,
              entityType: "maintenance",
              targetUrl: "/maintenance",
              createdAt: new Date().toISOString(),
            });
          }

          const regularTickets = openIssues.filter(
            (m: any) =>
              !["emergency", "urgent", "critical", "high"].includes(
                String(m.priority || "").toLowerCase(),
              ),
          );

          if (regularTickets.length > 0) {
            notifications.push({
              id: `open-maintenance-${regularTickets.length}`,
              type: "OPEN_MAINTENANCE",
              category: "maintenance",
              priority: "medium",
              title: `${regularTickets.length} Open Maintenance Request(s)`,
              titleAr: `${regularTickets.length} طلب صيانة قيد المتابعة`,
              description: `${regularTickets.length} maintenance request(s) waiting for resolution.`,
              descriptionAr: `يوجد ${regularTickets.length} طلب صيانة قيد المعالجة والإنجاز.`,
              entityId: regularTickets[0].id,
              entityType: "maintenance",
              targetUrl: "/maintenance",
              createdAt: new Date().toISOString(),
            });
          }
        }

        // Housekeeping: Dirty rooms
        const dirtyRows: any[] = (byLabel.dirtyRooms as any)?.rows ?? [];
        const dirtyTotal = Number(
          dirtyRows[0]?.total_count ?? dirtyRows.length,
        );
        if (dirtyTotal > 0) {
          notifications.push({
            id: `dirty-rooms-${dirtyTotal}`,
            type: "DIRTY_ROOMS",
            category: "housekeeping",
            priority: "high",
            title: `${dirtyTotal} Room(s) Need Housekeeping Cleaning`,
            titleAr: `${dirtyTotal} غرفة تحتاج تنظيف فوري (هاوس كيبنج)`,
            description: `${dirtyTotal} room(s) are currently dirty or occupied dirty.`,
            descriptionAr: `يوجد ${dirtyTotal} غرفة متسخة أو مشغولة تحتاج للتنظيف.`,
            entityId: dirtyRows[0].id,
            entityType: "room",
            targetUrl: "/housekeeping",
            createdAt: new Date().toISOString(),
          });
        }

        // Housing: Out of Service rooms
        const oosRows: any[] = (byLabel.oosRooms as any)?.rows ?? [];
        if (oosRows.length > 0) {
          notifications.push({
            id: `oos-rooms-${oosRows.length}`,
            type: "OUT_OF_SERVICE_ROOMS",
            category: "housekeeping",
            priority: "medium",
            title: `${oosRows.length} Room(s) Out of Service`,
            titleAr: `${oosRows.length} غرفة خارج الخدمة أو تحت الصيانة`,
            description: `${oosRows.length} room(s) are currently marked out of service or out of order.`,
            descriptionAr: `يوجد ${oosRows.length} غرفة معطلة أو خارج الخدمة حالياً.`,
            entityId: oosRows[0].id,
            entityType: "room",
            targetUrl: "/housing",
            createdAt: new Date().toISOString(),
          });
        }

        // Profiles: expired / soon-expiring documents
        const due = byLabel.dueDocuments as DueDocuments | undefined;
        if (due && due.total > 0) {
          notifications.push(dueDocumentsNotification(due, false));
        }

        // Profiles: Active with NO room assignment
        const unassignedRows: any[] =
          (byLabel.unassignedProfiles as any)?.rows ?? [];
        if (unassignedRows.length > 0) {
          notifications.push({
            id: `unassigned-profiles-${unassignedRows.length}`,
            type: "UNASSIGNED_PROFILES",
            category: "profiles",
            priority: "medium",
            title: `${unassignedRows.length} Active Profile(s) Without Room Assignment`,
            titleAr: `${unassignedRows.length} موظف نشط بدون تسكين في غرفة`,
            description: `${unassignedRows.length} active employee(s) have not been assigned to any room.`,
            descriptionAr: `يوجد ${unassignedRows.length} موظف بحالة نشطة لكنهم غير مسكنين في أي غرفة حالياً.`,
            entityId: unassignedRows[0].id,
            entityType: "profile",
            targetUrl: "/accommodation/in-house",
            createdAt: new Date().toISOString(),
          });
        }

        // Accommodation: residents with no gate activity for N days
        const absent = byLabel.absentResidents as
          | { days: number; count: number }
          | undefined;
        if (absent && absent.count > 0) {
          notifications.push({
            id: `no-gate-activity-${absent.count}-${absent.days}`,
            type: "NO_GATE_ACTIVITY",
            category: "accommodation",
            priority: "medium",
            title: `${absent.count} Resident(s) With No Gate Activity for ${absent.days}+ Days`,
            titleAr: `${absent.count} مقيم لم يمروا على البوابة منذ ${absent.days} يوم أو أكثر`,
            description: `${absent.count} checked-in resident(s) have not passed the gate for ${absent.days} days or more. Their beds may be empty.`,
            descriptionAr: `يوجد ${absent.count} مقيم مسكّن لم يمر على البوابة منذ ${absent.days} يوم أو أكثر، وقد تكون أسرّتهم شاغرة فعلياً.`,
            entityId: 0,
            entityType: "assignment",
            targetUrl: "/accommodation/in-house?absent=1",
            createdAt: new Date().toISOString(),
          });
        }

        // Smart Keys: Expired keys
        const expiredKeyRows: any[] = (byLabel.expiredKeys as any)?.rows ?? [];
        if (expiredKeyRows.length > 0) {
          notifications.push({
            id: `expired-keys-${expiredKeyRows.length}`,
            type: "EXPIRED_KEYS",
            category: "accommodation",
            priority: "medium",
            title: `${expiredKeyRows.length} Expired Room Key Card(s)`,
            titleAr: `${expiredKeyRows.length} كرت غرفة منتهي الصلاحية`,
            description: `${expiredKeyRows.length} key card(s) have passed their expiration date.`,
            descriptionAr: `يوجد ${expiredKeyRows.length} كرت غرفة منتهي الصلاحية يحتاج للتحديث أو الإلغاء.`,
            entityId: expiredKeyRows[0].id,
            entityType: "room_key",
            targetUrl: "/housing",
            createdAt: new Date().toISOString(),
          });
        }

        // Evaluations: Pending
        const evalRows: any[] = (byLabel.pendingEvaluations as any)?.rows ?? [];
        if (evalRows.length > 0) {
          notifications.push({
            id: `pending-evaluations-${evalRows.length}`,
            type: "PENDING_EVALUATION",
            category: "evaluations",
            priority: "low",
            title: `${evalRows.length} Pending Evaluation(s)`,
            titleAr: `${evalRows.length} تقييم موظف بانتظار الاعتماد`,
            description: `${evalRows.length} evaluation(s) waiting for review.`,
            descriptionAr: `يوجد ${evalRows.length} تقييم للموظفين بحاجة للمراجعة والاعتماد.`,
            entityId: evalRows[0].id,
            entityType: "evaluation",
            targetUrl: "/portal",
            createdAt: new Date().toISOString(),
          });
        }

        // Portal Chat: Unread messages
        const chatRows: any[] = (byLabel.unreadPortalChat as any)?.rows ?? [];
        if (chatRows.length > 0) {
          notifications.push({
            id: `unread-chat-${chatRows.length}`,
            type: "UNREAD_PORTAL_CHAT",
            category: "chat",
            priority: "high",
            title: `${chatRows.length} New Message(s) From Portal Chat`,
            titleAr: `${chatRows.length} رسالة جديدة في شات البوابة`,
            description: `${chatRows.length} resident message(s) awaiting your response.`,
            descriptionAr: `وصلت ${chatRows.length} رسالة جديدة من الموظفين عبر البوابة بانتظار الرد.`,
            entityId: chatRows[0].id,
            entityType: "portal_chat",
            targetUrl: "/portal",
            createdAt: new Date().toISOString(),
          });
        }

        // Sort: high priority first, then medium, then low
        const sorted = notifications.sort((a, b) => {
          const pOrder: Record<string, number> = { high: 0, medium: 1, low: 2 };
          return (pOrder[a.priority] ?? 3) - (pOrder[b.priority] ?? 3);
        });

        res.json({
          count: sorted.length,
          notifications: sorted,
        });
      });
    } catch (err) {
      logger.error({ err }, "[notifications] failed to build notifications");
      res.json({ count: 0, notifications: [] });
    }
  },
);

type DueDocuments = {
  days: number;
  total: number;
  expired: number;
  people: number;
};

/** Due-document counts for the tenant the query runs in. */
async function dueDocumentsForTenant(tenantDb: any): Promise<DueDocuments> {
  try {
    const setting: any = await tenantDb.execute(
      sql.raw(DOCUMENT_ALERT_DAYS_SETTING_SQL),
    );
    const days = normalizeDocumentAlertDays(setting?.rows?.[0]?.days);
    if (days <= 0) return { days, total: 0, expired: 0, people: 0 };
    const res: any = await tenantDb.execute(
      sql.raw(dueDocumentsCountSql(days)),
    );
    const r = res?.rows?.[0] ?? {};
    return {
      days,
      total: Number(r.total ?? 0),
      expired: Number(r.expired ?? 0),
      people: Number(r.people ?? 0),
    };
  } catch {
    return { days: 0, total: 0, expired: 0, people: 0 };
  }
}

/** One bell entry for due documents (one hotel, or summed over hotels). */
export function dueDocumentsNotification(
  due: DueDocuments,
  allProperties: boolean,
) {
  // Hotels can set different windows; the summed alert names the widest.
  const soon = due.total - due.expired;
  const where = allProperties ? " across your hotels" : "";
  const whereAr = allProperties ? " في كل الفنادق" : "";
  return {
    id: `due-documents-${allProperties ? "all-" : ""}${due.total}-${due.expired}-${due.days}`,
    type: "EXPIRING_DOCUMENTS",
    category: "profiles",
    priority: (due.expired > 0 ? "high" : "medium") as "high" | "medium",
    title: `${due.total} Resident Document(s) Expired or Expiring Within ${due.days} Days${where}`,
    titleAr: `${due.total} مستند لمقيمين منتهي أو ينتهي خلال ${due.days} يوم${whereAr}`,
    description: `${due.expired} expired and ${soon} expiring soon (ID cards, passports and contracts) for ${due.people} resident(s).`,
    descriptionAr: `${due.expired} منتهي و${soon} ينتهي قريباً (بطاقات وجوازات سفر وعقود) لعدد ${due.people} مقيم.`,
    entityId: 0,
    entityType: "profile",
    targetUrl: dueDocumentsReportUrl(due.days, allProperties),
    createdAt: new Date().toISOString(),
  };
}

/** Waiting-list alerts of one hotel; none when the list cannot be read. */
async function waitingBedsForProperty(property: {
  id: number;
  name?: string;
  allProperties?: boolean;
}) {
  try {
    return waitingBedNotifications(
      await loadWaitingList(property.id),
      property,
    );
  } catch (err) {
    logger.warn(
      { err, propertyId: property.id },
      "[notifications] waiting list failed",
    );
    return [];
  }
}

/** Waiting-list alerts of every hotel the user may see, each named. */
async function allPropertiesWaitingBeds(req: any) {
  const props = await reportPropertyList(req, "accommodation", "view");
  const alerts = [];
  for (const p of props)
    alerts.push(
      ...(await waitingBedsForProperty({ ...p, allProperties: true })),
    );
  return alerts;
}

/** The due-documents alert summed over every hotel the user may see. */
async function allPropertiesDocumentAlert(req: any) {
  const props = await reportPropertyList(req, "profiles", "view");
  const sum: DueDocuments = { days: 0, total: 0, expired: 0, people: 0 };
  for (const p of props) {
    const d = await withTenant(p.id, (tenantDb) =>
      dueDocumentsForTenant(tenantDb),
    ).catch(() => null);
    if (!d || d.days <= 0) continue;
    sum.days = Math.max(sum.days, d.days);
    sum.total += d.total;
    sum.expired += d.expired;
    sum.people += d.people;
  }
  return sum.total > 0 ? [dueDocumentsNotification(sum, true)] : [];
}

export default router;
