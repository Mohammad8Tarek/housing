import {
  DUPLICATE_STAY_ERROR,
  decidePolicy,
  evaluatePlacementPolicy,
  exceptionColumns,
  isDuplicateActiveStay,
} from "../lib/placement-policy.js";
import { Router } from "express";
import {
  withTenant,
  reservationsTable,
  roomsTable,
  assignmentsTable,
  profilesTable,
  buildingsTable,
} from "@workspace/db";
import { eq, and, sql, SQL, desc, ilike, ne, or, inArray } from "drizzle-orm";
import {
  CreateReservationBody,
  UpdateReservationBody,
  GetReservationParams,
  UpdateReservationParams,
  DeleteReservationParams,
  CheckinReservationParams,
  CheckinReservationBody,
  ListReservationsQueryParams,
} from "@workspace/api-zod";
import { logActivity } from "../lib/activity-logger.js";
import { logger } from "../lib/logger.js";
import { getTenantId, su } from "../lib/request-utils.js";
import { roomStatusAfterCheckIn } from "../lib/room-status.js";
import { reservationBed, staysOverlap } from "../lib/date-range.js";
import {
  checkoutStayInTx,
  findReservationStayId,
  type StayCheckoutResult,
} from "../lib/stay-checkout.js";
import { notifyResidentStay } from "../lib/resident-notify.js";
import {
  requirePermission,
  requireAnyPermission,
  hasPermission,
} from "../middlewares/permissions.js";
import { broadcastToProperty } from "../lib/websocket.js";
import {
  sendCheckInWhatsAppNotification,
  sendReservationConfirmationWhatsApp,
} from "../lib/whatsapp-engine.js";
import { findReservationAcrossAllProperties } from "../lib/cross-property-service.js";
import {
  findActiveStayInOtherProperty,
  stayElsewhereRefusal,
} from "../lib/stay-elsewhere.js";
import { buildReservationSearchConditions } from "../lib/search-helper.js";
import { validate } from "../middlewares/validate.js";
import {
  CommonListQuery,
  IdParams,
  ReservationCheckoutBody,
  SendWhatsAppBody,
} from "../validation/schemas.js";

import {
  firstFieldIssue,
  dateRangeIssue,
  normalizeDigitFields,
  sendFieldIssue,
  type FieldKind,
} from "../validation/field-rules.js";
import { todayISO } from "@workspace/dates";

const RESERVATION_FIELD_RULES: Record<string, FieldKind> = {
  guestPhone: "phone",
  guestIdCardNumber: "nationalId",
  profileCode: "code",
  firstName: "name",
  lastName: "name",
};

const router: Router = Router();

/**
 * Block a non-system-admin from acting on a reservation that lives in a hotel
 * they are not a member of. These handlers resolve the owning property from the
 * reservation id (findReservationAcrossAllProperties) when it is not in the
 * caller's own property, which would otherwise allow cross-hotel reads/writes.
 * Returns false (and sends 403) when denied.
 */
function assertResvPropertyAccess(
  req: any,
  res: any,
  propertyId: number,
): boolean {
  const authUser = req.authUser;
  if (
    authUser &&
    !authUser.isSystemAdmin &&
    Array.isArray(authUser.propertyIds) &&
    authUser.propertyIds.length > 0 &&
    !authUser.propertyIds.includes(propertyId)
  ) {
    res
      .status(403)
      .json({ error: "Access denied to this reservation's hotel" });
    return false;
  }
  return true;
}

function toCamel(row: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(row)) {
    const camel = k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
    const dateFields = [
      "checkInDate",
      "checkOutDate",
      "actualCheckInDate",
      "actualCheckOutDate",
      "createdAt",
      "updatedAt",
    ];
    if (v instanceof Date) out[camel] = v.toISOString();
    else if (dateFields.includes(camel) && v == null) out[camel] = null;
    else out[camel] = v;
  }
  return out;
}

function fmtReservation(r: Record<string, any>) {
  if (!r) return r;
  return toCamel(r);
}

function cleanText(value: unknown, max = 250): string {
  return String(value ?? "")
    .trim()
    .slice(0, max);
}

router.get(
  "/reservations",
  requirePermission("reservations", "view"),
  validate({ query: CommonListQuery }),
  async (req, res) => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const query = ListReservationsQueryParams.safeParse(req.query);
    const conditions: SQL[] = [];

    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(
      5000,
      Math.max(1, parseInt(req.query.limit as string) || 25),
    );
    const offset = (page - 1) * limit;
    const search = (req.query.search as string) || "";
    const excludeStatus = (req.query.excludeStatus as string) || "";

    if (query.success && query.data.status && query.data.status !== "all") {
      conditions.push(eq(reservationsTable.status, query.data.status));
    } else if (excludeStatus) {
      conditions.push(ne(reservationsTable.status, excludeStatus));
    }

    if (search.trim()) {
      const searchCond = buildReservationSearchConditions(search, {
        reservationsTable,
        roomsTable,
        buildingsTable,
      });
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const { data, total } = await withTenant(propertyId, async (tenantDb) => {
      let countQuery = tenantDb
        .select({ count: sql<number>`count(*)` })
        .from(reservationsTable)
        .leftJoin(roomsTable, eq(reservationsTable.roomId, roomsTable.id))
        .leftJoin(
          buildingsTable,
          eq(roomsTable.buildingId, buildingsTable.id),
        ) as any;
      if (conditions.length > 0)
        countQuery = countQuery.where(and(...conditions));
      const countResult = await countQuery;
      const totalCount = Number(countResult[0]?.count ?? 0);

      let baseQuery = tenantDb
        .select({
          id: reservationsTable.id,
          roomId: reservationsTable.roomId,
          roomType: reservationsTable.roomType,
          roomNumber: roomsTable.roomNumber,
          buildingId: roomsTable.buildingId,
          buildingName: buildingsTable.name,
          firstName: reservationsTable.firstName,
          lastName: reservationsTable.lastName,
          checkInDate: reservationsTable.checkInDate,
          checkOutDate: reservationsTable.checkOutDate,
          notes: reservationsTable.notes,
          guestIdCardNumber: reservationsTable.guestIdCardNumber,
          guestPhone: reservationsTable.guestPhone,
          jobTitle: reservationsTable.jobTitle,
          department: reservationsTable.department,
          nationality: reservationsTable.nationality,
          gender: reservationsTable.gender,
          profileCode: reservationsTable.profileCode,
          level: reservationsTable.level,
          bedNumber: reservationsTable.bedNumber,
          status: reservationsTable.status,
          employmentType: sql<string>`COALESCE(NULLIF(${reservationsTable.employmentType}, ''), ${profilesTable.employmentType}, 'INTERNAL')`,
          companyName: sql<string>`COALESCE(NULLIF(${reservationsTable.companyName}, ''), ${profilesTable.companyName}, '')`,
          createdAt: reservationsTable.createdAt,
        })
        .from(reservationsTable)
        .leftJoin(roomsTable, eq(reservationsTable.roomId, roomsTable.id))
        .leftJoin(buildingsTable, eq(roomsTable.buildingId, buildingsTable.id))
        .leftJoin(
          profilesTable,
          or(
            and(
              ne(reservationsTable.profileCode, ""),
              eq(reservationsTable.profileCode, profilesTable.profileId),
            ),
            and(
              ne(reservationsTable.guestIdCardNumber, ""),
              eq(reservationsTable.guestIdCardNumber, profilesTable.nationalId),
            ),
          ),
        )
        .orderBy(desc(reservationsTable.createdAt), desc(reservationsTable.id))
        .limit(limit)
        .offset(offset) as any;
      if (conditions.length > 0)
        baseQuery = baseQuery.where(and(...conditions));

      const rows = await baseQuery;
      return { data: rows, total: totalCount };
    });

    res.json({
      data: data.map((r: any) => fmtReservation({ ...r, propertyId })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page < Math.ceil(total / limit),
        hasPrevPage: page > 1,
      },
    });
  },
);

router.post(
  "/reservations",
  requirePermission("reservations", "create"),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    normalizeDigitFields(req.body, ["guestPhone", "guestIdCardNumber"]);
    const parsed = CreateReservationBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const body = req.body as any;
    {
      // A reservation for an existing employee carries that profile's data;
      // values equal to the stored profile are not re-checked, so profiles
      // saved before these rules can still be booked.
      let linked: Record<string, unknown> | null = null;
      const linkedCode =
        typeof body.profileCode === "string" ? body.profileCode.trim() : "";
      if (linkedCode) {
        const [prof] = await withTenant(propertyId, (tenantDb) =>
          tenantDb
            .select({
              profileId: profilesTable.profileId,
              phone: profilesTable.phone,
              nationalId: profilesTable.nationalId,
              firstName: profilesTable.firstName,
              lastName: profilesTable.lastName,
            })
            .from(profilesTable)
            .where(eq(profilesTable.profileId, linkedCode))
            .limit(1),
        );
        if (prof)
          linked = {
            profileCode: prof.profileId,
            guestPhone: prof.phone,
            // The booking form sends the employee code when there is no ID.
            guestIdCardNumber: prof.nationalId || prof.profileId,
            firstName: prof.firstName,
            lastName: prof.lastName,
          };
      }
      const issue =
        firstFieldIssue(body, RESERVATION_FIELD_RULES, {
          nationality: body.nationality,
          previous: linked,
        }) ??
        dateRangeIssue(body.checkInDate, body.checkOutDate, "checkOutDate");
      if (issue) {
        sendFieldIssue(res, issue);
        return;
      }
    }

    try {
      const result = await withTenant(propertyId, async (tenantDb) => {
        const nat = cleanText(body.nationality, 120);
        const gen = cleanText(body.gender, 20);
        const code = cleanText(body.profileCode, 80);
        const lvl = cleanText(body.level, 80);
        const fn = cleanText(body.firstName, 120);
        const ln = cleanText(body.lastName, 120);
        const phone = cleanText(body.guestPhone, 80);
        const idNum = cleanText(body.guestIdCardNumber, 120);
        const dept = cleanText(body.department, 120);
        const jt = cleanText(body.jobTitle, 120);
        const rt = cleanText(body.roomType, 80);
        const notes = cleanText(body.notes, 2000);
        const empType =
          cleanText(body.employmentType, 50) ||
          (cleanText(body.department, 120) === "طرف ثالث"
            ? "THIRD_PARTY"
            : "INTERNAL");
        const compName = cleanText(body.companyName, 200) || "";

        const rId = body.roomId ? parseInt(body.roomId) : null;
        const bedNum = body.bedNumber ? String(body.bedNumber) : null;

        // ── 0. منع تكرار الحجز (Duplicate Reservation Protection) ─────────────
        const checkIn = body.checkInDate
          ? String(body.checkInDate).slice(0, 10)
          : null;
        if (checkIn) {
          const duplicateConditions: SQL[] = [];
          if (code) {
            duplicateConditions.push(eq(reservationsTable.profileCode, code));
          }
          if (idNum) {
            duplicateConditions.push(
              eq(reservationsTable.guestIdCardNumber, idNum),
            );
          }
          if (fn && ln) {
            duplicateConditions.push(
              and(
                ilike(reservationsTable.firstName, fn),
                ilike(reservationsTable.lastName, ln),
              )!,
            );
          }

          if (duplicateConditions.length > 0) {
            const existingRes = await tenantDb
              .select({
                id: reservationsTable.id,
                status: reservationsTable.status,
                checkInDate: reservationsTable.checkInDate,
              })
              .from(reservationsTable)
              .where(
                and(
                  or(...duplicateConditions),
                  eq(reservationsTable.checkInDate, checkIn),
                  inArray(reservationsTable.status, [
                    "UPCOMING",
                    "CONFIRMED",
                    "PENDING",
                  ]),
                ),
              )
              .limit(1);

            if (existingRes.length > 0) {
              return {
                error: `يوجد حجز نشط مسبقاً لهذا النزيل بنفس تاريخ الوصول (${checkIn}). لا يمكن إنشاء حجز مكرر.`,
                code: "RESERVATION_DUPLICATE",
                status: 409,
              };
            }
          }
        }

        // Lock the room row: two reservations made at the same moment for
        // the same bed are checked one after the other, not both against
        // the state before either was saved.
        if (rId) {
          await tenantDb
            .select({ id: roomsTable.id })
            .from(roomsTable)
            .where(eq(roomsTable.id, rId))
            .for("update");
        }

        if (rId && bedNum && bedNum !== "ALL" && checkIn) {
          // Any open reservation of this bed whose nights overlap this one
          // (not only one arriving the very same day). The bed is read from
          // the bed_number column or from the notes tag create writes.
          const roomReservations = await tenantDb
            .select({
              id: reservationsTable.id,
              firstName: reservationsTable.firstName,
              lastName: reservationsTable.lastName,
              bedNumber: reservationsTable.bedNumber,
              notes: reservationsTable.notes,
              checkInDate: reservationsTable.checkInDate,
              checkOutDate: reservationsTable.checkOutDate,
            })
            .from(reservationsTable)
            .where(
              and(
                eq(reservationsTable.roomId, rId),
                inArray(reservationsTable.status, [
                  "UPCOMING",
                  "CONFIRMED",
                  "PENDING",
                ]),
              ),
            );
          const existingBedRes = roomReservations.find(
            (r) =>
              reservationBed(r) === bedNum &&
              staysOverlap(
                { checkIn: r.checkInDate, checkOut: r.checkOutDate },
                { checkIn, checkOut: body.checkOutDate },
              ),
          );

          if (existingBedRes) {
            return {
              error: `السرير رقم ${bedNum} في هذه الغرفة محجوز بالفعل في نفس الفترة للنزيل (${existingBedRes.firstName} ${existingBedRes.lastName}) من ${existingBedRes.checkInDate}${existingBedRes.checkOutDate ? ` إلى ${existingBedRes.checkOutDate}` : ""}.`,
              errorEn: `Bed ${bedNum} in this room is already reserved for an overlapping period.`,
              code: "BED_ALREADY_RESERVED",
              status: 409,
            };
          }

          // فحص التسكين النشط على نفس السرير
          const [existingActiveBed] = await tenantDb
            .select({
              id: assignmentsTable.id,
              firstName: profilesTable.firstName,
              lastName: profilesTable.lastName,
            })
            .from(assignmentsTable)
            .leftJoin(
              profilesTable,
              eq(assignmentsTable.profileId, profilesTable.id),
            )
            .where(
              and(
                eq(assignmentsTable.roomId, rId),
                eq(assignmentsTable.bedNumber, parseInt(bedNum)),
                eq(assignmentsTable.status, "ACTIVE"),
              ),
            )
            .limit(1);

          if (existingActiveBed) {
            return {
              error: `السرير رقم ${bedNum} مشغول حالياً بالموظف (${existingActiveBed.firstName || ""} ${existingActiveBed.lastName || ""}) ومقيم بالسكن. لا يمكن اختياره.`,
              code: "BED_ALREADY_OCCUPIED",
              status: 409,
            };
          }
        }

        // ── فحص التسكين في غرفة بها شخص بمفرده أو حجز غرفة كاملة ───────────
        if (rId) {
          const [roomData] = await tenantDb
            .select({
              capacity: roomsTable.capacity,
              currentOccupancy: roomsTable.currentOccupancy,
            })
            .from(roomsTable)
            .where(eq(roomsTable.id, rId))
            .limit(1);

          if (roomData && roomData.capacity > 1) {
            const activeInRoom = await tenantDb
              .select({ id: assignmentsTable.id })
              .from(assignmentsTable)
              .where(
                and(
                  eq(assignmentsTable.roomId, rId),
                  eq(assignmentsTable.status, "ACTIVE"),
                ),
              );
            const effOcc = Math.max(
              roomData.currentOccupancy ?? 0,
              activeInRoom.length,
            );
            // By permission only, not by role name.
            const authUser = (req as any).authUser;
            const hasOverridePerm =
              !!authUser &&
              (hasPermission(
                authUser,
                "reservations",
                "override_single_occupancy",
              ) ||
                hasPermission(
                  authUser,
                  "accommodation",
                  "override_single_occupancy",
                ));

            if (effOcc === 1 && !hasOverridePerm) {
              return {
                error:
                  "هذه الغرفة يشغلها شخص بمفرده وبها أسِرّة شاغرة. حجز سرير إضافي بها يتطلب صلاحية إدارية استثنائية (override_single_occupancy).",
                code: "PERMISSION_DENIED_SINGLE_OCCUPANCY",
                status: 403,
              };
            }

            if (bedNum === "ALL" && !hasOverridePerm) {
              return {
                error:
                  "حجز غرفة متعددة الأسِرّة بالكامل لشخص واحد يتطلب صلاحية إدارية استثنائية (override_single_occupancy).",
                code: "PERMISSION_DENIED_ENTIRE_ROOM",
                status: 403,
              };
            }
          }
        }

        let finalNotes = notes;
        if (bedNum === "ALL") {
          finalNotes = `[حجز الغرفة بالكامل] ${finalNotes}`.trim();
        } else if (bedNum) {
          finalNotes = `[سرير رقم: ${bedNum}] ${finalNotes}`.trim();
        }

        const insertRes = (await tenantDb.execute(sql`
        INSERT INTO reservations
          (room_id, first_name, last_name, room_type, check_in_date, check_out_date,
           notes, guest_id_card_number, guest_phone, job_title, department,
           status, nationality, gender, profile_code, level, employment_type, company_name)
        VALUES
          (${rId}, ${fn}, ${ln}, ${rt}, ${body.checkInDate ?? null}, ${body.checkOutDate ?? null},
           ${finalNotes}, ${idNum}, ${phone}, ${jt}, ${dept},
           'UPCOMING', ${nat}, ${gen}, ${code}, ${lvl}, ${empType}, ${compName})
        RETURNING *
      `)) as any;
        const rows = Array.isArray(insertRes)
          ? insertRes
          : (insertRes?.rows ?? []);
        return rows[0] ? toCamel(rows[0]) : null;
      });

      if (!result) {
        res.status(500).json({ error: "Insert failed" });
        return;
      }

      if ("error" in result && result.error) {
        res
          .status(result.status || 400)
          .json({ error: result.error, code: result.code });
        return;
      }

      const guestFullName =
        `${result.firstName ?? ""} ${result.lastName ?? ""}`.trim() || "Guest";
      const s = su(req);
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `حجز جديد للضيف: ${guestFullName}`,
        actionType: "CREATE",
        module: "reservations",
        entityType: "reservation",
        entityId: result.id,
        details: `Check-in: ${result.checkInDate}, Check-out: ${result.checkOutDate}`,
      });
      broadcastToProperty(propertyId, {
        module: "reservations",
        action: "created",
        entityId: result.id,
      });
      broadcastToProperty(propertyId, { module: "dashboard", action: "sync" });

      // ── إرسال تأكيد الحجز عبر الواتساب تلقائياً ──────────────
      sendReservationConfirmationWhatsApp({
        propertyId,
        reservationId: result.id,
        phoneOverride: body.guestPhone,
      }).catch((err) => {
        logger.warn(
          { err },
          "[POST /reservations] WhatsApp confirmation dispatch warning",
        );
      });

      res.status(201).json({ ...result, propertyId });
    } catch (err: any) {
      logger.error({ err }, "[POST /reservations] error");
      res.status(500).json({ error: "Failed to create reservation" });
    }
  },
);

router.get(
  "/reservations/:id",
  requirePermission("reservations", "view"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    try {
      let propertyId = getTenantId(req);
      const params = GetReservationParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: params.error.message });
        return;
      }

      let reservation: any = null;
      if (propertyId) {
        const [found] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select()
            .from(reservationsTable)
            .where(eq(reservationsTable.id, params.data.id));
        });
        if (found) reservation = found;
      }

      if (!reservation) {
        const cross = await findReservationAcrossAllProperties(params.data.id);
        if (cross) {
          reservation = cross.reservation;
          propertyId = cross.propertyId;
        }
      }

      if (!reservation) {
        res.status(404).json({ error: "Reservation not found" });
        return;
      }

      if (!assertResvPropertyAccess(req, res, propertyId)) return;

      res.json({
        ...fmtReservation(reservation),
        propertyId,
      });
    } catch (err: any) {
      logger.error({ err }, "[GET /reservations/:id] error");
      res.status(500).json({ error: "Failed to fetch reservation" });
    }
  },
);

router.patch(
  "/reservations/:id",
  requirePermission("reservations", "edit"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    try {
      let propertyId = getTenantId(req);
      const params = UpdateReservationParams.safeParse(req.params);
      normalizeDigitFields(req.body, ["guestPhone", "guestIdCardNumber"]);
      const parsed = UpdateReservationBody.safeParse(req.body);
      if (!params.success || !parsed.success) {
        res.status(400).json({ error: "Invalid request" });
        return;
      }

      let existingReservation: any = null;
      if (propertyId) {
        const [found] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select({
              id: reservationsTable.id,
              status: reservationsTable.status,
              firstName: reservationsTable.firstName,
              lastName: reservationsTable.lastName,
              guestPhone: reservationsTable.guestPhone,
              guestIdCardNumber: reservationsTable.guestIdCardNumber,
              nationality: reservationsTable.nationality,
              checkInDate: reservationsTable.checkInDate,
              checkOutDate: reservationsTable.checkOutDate,
            })
            .from(reservationsTable)
            .where(eq(reservationsTable.id, params.data.id));
        });
        if (found) existingReservation = found;
      }

      if (!existingReservation) {
        const cross = await findReservationAcrossAllProperties(params.data.id);
        if (cross) {
          existingReservation = cross.reservation;
          propertyId = cross.propertyId;
        }
      }

      if (!existingReservation || !propertyId) {
        res.status(404).json({ error: "Reservation not found" });
        return;
      }

      if (!assertResvPropertyAccess(req, res, propertyId)) return;

      const body = req.body as any;
      // Format rules and date order. Unchanged fields are not re-checked, so
      // reservations saved before these rules can still be edited.
      {
        const prev = existingReservation as Record<string, unknown>;
        const pick = (f: string) => (body[f] !== undefined ? body[f] : prev[f]);
        const datesChanged =
          body.checkInDate !== undefined || body.checkOutDate !== undefined;
        const issue =
          firstFieldIssue(body, RESERVATION_FIELD_RULES, {
            nationality: pick("nationality"),
            previous: prev,
          }) ??
          (datesChanged
            ? dateRangeIssue(
                pick("checkInDate"),
                pick("checkOutDate"),
                "checkOutDate",
              )
            : null);
        if (issue) {
          sendFieldIssue(res, issue);
          return;
        }
      }
      // Status is not editable here: writing it directly skipped the bed,
      // room and stay changes of check-in / checkout / cancel. Sending the
      // current status back unchanged (an edit form echoing it) is ignored.
      if (
        body.status !== undefined &&
        body.status !== null &&
        String(body.status).toUpperCase() !==
          String(existingReservation.status ?? "").toUpperCase()
      ) {
        res.status(400).json({
          error:
            "لا يمكن تغيير حالة الحجز من شاشة التعديل. استخدم تسجيل الوصول أو تسجيل المغادرة أو إلغاء الحجز.",
          errorEn:
            "A reservation's status cannot be changed by editing it. Use check-in, check-out or cancel.",
          code: "STATUS_NOT_EDITABLE",
        });
        return;
      }
      const { status: _ignoredStatus, ...editable } = parsed.data as Record<
        string,
        any
      >;
      const updateData: Record<string, any> = { ...editable };
      if (body.firstName !== undefined)
        updateData.firstName = cleanText(body.firstName, 120);
      if (body.lastName !== undefined)
        updateData.lastName = cleanText(body.lastName, 120);
      if (body.guestIdCardNumber !== undefined)
        updateData.guestIdCardNumber = cleanText(body.guestIdCardNumber, 120);
      if (body.guestPhone !== undefined)
        updateData.guestPhone = cleanText(body.guestPhone, 80);
      if (body.department !== undefined)
        updateData.department = cleanText(body.department, 120);
      if (body.jobTitle !== undefined)
        updateData.jobTitle = cleanText(body.jobTitle, 120);
      if (body.nationality !== undefined)
        updateData.nationality = cleanText(body.nationality, 120);
      if (body.gender !== undefined)
        updateData.gender = cleanText(body.gender, 20);
      if (body.level !== undefined)
        updateData.level = cleanText(body.level, 80);
      if (body.employmentType !== undefined)
        updateData.employmentType = cleanText(body.employmentType, 50);
      if (body.companyName !== undefined)
        updateData.companyName = cleanText(body.companyName, 200);
      if (body.roomId !== undefined)
        updateData.roomId = body.roomId ? Number(body.roomId) : null;
      if (body.bedNumber !== undefined)
        updateData.bedNumber = String(body.bedNumber ?? "");
      if (body.roomType !== undefined)
        updateData.roomType = body.roomType ? String(body.roomType) : null;

      const [updated] = await withTenant(propertyId, async (tenantDb) => {
        const [res] =
          Object.keys(updateData).length === 0
            ? await tenantDb
                .select()
                .from(reservationsTable)
                .where(eq(reservationsTable.id, params.data.id))
            : await tenantDb
                .update(reservationsTable)
                .set(updateData)
                .where(eq(reservationsTable.id, params.data.id))
                .returning();

        if (
          res &&
          (body.employmentType !== undefined || body.companyName !== undefined)
        ) {
          const pUpdate: Record<string, any> = {};
          if (body.employmentType !== undefined)
            pUpdate.employmentType = cleanText(body.employmentType, 50);
          if (body.companyName !== undefined)
            pUpdate.companyName = cleanText(body.companyName, 200);

          if (res.profileCode) {
            await tenantDb
              .update(profilesTable)
              .set(pUpdate)
              .where(eq(profilesTable.profileId, res.profileCode));
          } else if (res.guestIdCardNumber) {
            await tenantDb
              .update(profilesTable)
              .set(pUpdate)
              .where(eq(profilesTable.nationalId, res.guestIdCardNumber));
          }
        }
        return [res];
      });

      if (!updated) {
        res.status(404).json({ error: "Reservation not found" });
        return;
      }
      broadcastToProperty(propertyId, {
        module: "reservations",
        action: "updated",
        entityId: updated.id,
      });
      broadcastToProperty(propertyId, { module: "dashboard", action: "sync" });
      res.json({
        ...fmtReservation(updated),
        propertyId,
      });
    } catch (err: any) {
      logger.error({ err }, "[PATCH /reservations/:id] error");
      res.status(500).json({ error: "Failed to update reservation" });
    }
  },
);

router.delete(
  "/reservations/:id",
  requirePermission("reservations", "delete"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    try {
      let propertyId = getTenantId(req);
      const params = DeleteReservationParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: params.error.message });
        return;
      }

      let existing: any = null;
      if (propertyId) {
        const [r] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select()
            .from(reservationsTable)
            .where(eq(reservationsTable.id, params.data.id));
        });
        if (r) existing = r;
      }

      if (!existing) {
        const cross = await findReservationAcrossAllProperties(params.data.id);
        if (cross) {
          existing = cross.reservation;
          propertyId = cross.propertyId;
        }
      }

      if (!existing || !propertyId) {
        res.status(404).json({ error: "Reservation not found" });
        return;
      }

      if (!assertResvPropertyAccess(req, res, propertyId)) return;

      // Deleting a checked-in reservation would hide a stay that still holds a
      // bed (or, if the bed was already released, the record of it): it must
      // be checked out first.
      const deleted = await withTenant(propertyId, async (tenantDb) => {
        return await tenantDb
          .delete(reservationsTable)
          .where(
            and(
              eq(reservationsTable.id, params.data.id),
              ne(reservationsTable.status, "CHECKED_IN"),
            ),
          )
          .returning({ id: reservationsTable.id });
      });
      if (deleted.length === 0) {
        res.status(409).json({
          error: "لا يمكن حذف حجز تم تسكينه. سجّل مغادرة النزيل أولاً.",
          errorEn:
            "A checked-in reservation cannot be deleted. Check the guest out first.",
          code: "RESERVATION_CHECKED_IN",
        });
        return;
      }

      if (existing) {
        const s = su(req);
        await logActivity({
          req,
          propertyId,
          username: s.username,
          userId: s.userId,
          userRole: s.userRole,
          action: `حذف حجز الضيف: ${(existing as any).guestName ?? existing.firstName}`,
          actionType: "DELETE",
          module: "reservations",
          entityType: "reservation",
          entityId: existing.id,
          severity: "warning",
        });
        broadcastToProperty(propertyId, {
          module: "reservations",
          action: "deleted",
          entityId: existing.id,
        });
        broadcastToProperty(propertyId, {
          module: "dashboard",
          action: "sync",
        });
      }
      res.sendStatus(204);
    } catch (err: any) {
      logger.error({ err }, "[DELETE /reservations/:id] error");
      res.status(500).json({ error: "Failed to delete reservation" });
    }
  },
);

/** Thrown inside the check-in transaction to refuse it and roll it back. */
class CheckinRefused extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super("check-in refused");
  }
}

router.post(
  "/reservations/:id/checkin",
  requireAnyPermission(["reservations", "checkin"], ["reservations", "edit"]),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    const params = CheckinReservationParams.safeParse(req.params);
    const parsed = CheckinReservationBody.safeParse(req.body);
    if (!params.success || !parsed.success) {
      res.status(400).json({ error: "Invalid request" });
      return;
    }

    try {
      const resId = params.data.id;
      const roomId = parsed.data.roomId;
      const cin = parsed.data.actualCheckInDate ?? new Date().toISOString();

      if (propertyId) {
        const [exists] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select({ id: reservationsTable.id })
            .from(reservationsTable)
            .where(eq(reservationsTable.id, resId))
            .limit(1);
        });
        if (!exists) {
          const cross = await findReservationAcrossAllProperties(resId);
          if (cross) propertyId = cross.propertyId;
        }
      } else {
        const cross = await findReservationAcrossAllProperties(resId);
        if (cross) propertyId = cross.propertyId;
      }

      if (!propertyId) {
        res.status(404).json({ error: "Reservation not found" });
        return;
      }

      if (!assertResvPropertyAccess(req, res, propertyId)) return;

      // One hotel at a time: someone still housed in another property is
      // checked out there first (checked before the locks below).
      {
        const keys = await withTenant(propertyId, async (tenantDb) => {
          const [r] = await tenantDb
            .select()
            .from(reservationsTable)
            .where(eq(reservationsTable.id, resId))
            .limit(1);
          const code = String((r as any)?.profileCode ?? "").trim();
          const [p] = code
            ? await tenantDb
                .select({ nationalId: profilesTable.nationalId })
                .from(profilesTable)
                .where(eq(profilesTable.profileId, code))
                .limit(1)
            : [];
          return {
            staffCode: code || null,
            nationalId: p?.nationalId || r?.guestIdCardNumber || null,
          };
        });
        const stayElsewhere = await findActiveStayInOtherProperty(
          propertyId,
          keys,
        );
        if (stayElsewhere) {
          res.status(409).json(stayElsewhereRefusal(stayElsewhere));
          return;
        }
      }

      const result = await withTenant(propertyId, async (tenantDb) => {
        // Locked: a double-submitted check-in waits here and then sees the
        // reservation already CHECKED_IN (409) instead of housing twice.
        const [current] = await tenantDb
          .select()
          .from(reservationsTable)
          .where(eq(reservationsTable.id, resId))
          .limit(1)
          .for("update");

        if (!current) return { notFound: true } as const;
        if (current.status !== "UPCOMING") {
          return { conflict: true, status: current.status } as const;
        }

        // Lock the room: two check-ins cannot take its last bed at once.
        const [room] = await tenantDb
          .select({
            id: roomsTable.id,
            roomNumber: roomsTable.roomNumber,
            currentOccupancy: roomsTable.currentOccupancy,
            capacity: roomsTable.capacity,
            status: roomsTable.status,
          })
          .from(roomsTable)
          .where(eq(roomsTable.id, roomId))
          .limit(1)
          .for("update");

        if (!room) return { roomNotFound: true } as const;
        if (room.currentOccupancy >= room.capacity) {
          return { roomFull: true, capacity: room.capacity } as const;
        }

        // Same room checks as a normal check-in (POST /assignments).
        if (
          [
            "maintenance",
            "out_of_service",
            "out_of_order",
            "oos",
            "ooo",
          ].includes(String(room.status ?? "").toLowerCase())
        ) {
          throw new CheckinRefused(400, {
            error: `لا يمكن التسكين في هذه الغرفة لأنها غير صالحة للسكن حالياً (الحالة: ${room.status}).`,
            errorEn: `This room cannot be used right now (status: ${room.status}).`,
            code: "ROOM_NOT_ELIGIBLE",
          });
        }
        const roomActive = await tenantDb
          .select({
            bedNumber: assignmentsTable.bedNumber,
            isEntireRoom: assignmentsTable.isEntireRoom,
          })
          .from(assignmentsTable)
          .where(
            and(
              eq(assignmentsTable.roomId, roomId),
              eq(assignmentsTable.status, "ACTIVE"),
            ),
          );
        if (roomActive.some((a) => a.isEntireRoom)) {
          throw new CheckinRefused(409, {
            error:
              "هذه الغرفة مخصصة بالكامل لموظف آخر ولا يمكن تسكين أي شخص إضافي عليها.",
            errorEn: "This room is booked entirely by another resident.",
            code: "ROOM_ENTIRE_OCCUPIED",
          });
        }

        // 1. Find or create profile
        let profile: any = null;
        const pCode = (current as any).profileCode;
        if (pCode) {
          const [p] = await tenantDb
            .select()
            .from(profilesTable)
            .where(eq(profilesTable.profileId, pCode))
            .limit(1);
          if (p) profile = p;
        }
        if (!profile && current.guestIdCardNumber) {
          const [p] = await tenantDb
            .select()
            .from(profilesTable)
            .where(eq(profilesTable.nationalId, current.guestIdCardNumber))
            .limit(1);
          if (p) profile = p;
        }
        if (!profile && current.firstName && current.lastName) {
          const [p] = await tenantDb
            .select()
            .from(profilesTable)
            .where(
              and(
                ilike(profilesTable.firstName, current.firstName.trim()),
                ilike(profilesTable.lastName, current.lastName.trim()),
              ),
            )
            .limit(1);
          if (p) profile = p;
        }

        // 2. Prevent checking in if the person is ALREADY actively residing in another room!
        if (profile) {
          const [activeAssignment] = await tenantDb
            .select({
              id: assignmentsTable.id,
              roomId: assignmentsTable.roomId,
              roomNumber: roomsTable.roomNumber,
            })
            .from(assignmentsTable)
            .leftJoin(roomsTable, eq(assignmentsTable.roomId, roomsTable.id))
            .where(
              and(
                eq(assignmentsTable.profileId, profile.id),
                eq(assignmentsTable.status, "ACTIVE"),
              ),
            )
            .limit(1);

          if (activeAssignment) {
            return {
              alreadyAssigned: true,
              profileName: `${profile.firstName} ${profile.lastName}`,
              roomNumber:
                activeAssignment.roomNumber ?? activeAssignment.roomId,
            } as const;
          }
        }

        // 3. Create profile if it didn't exist
        if (!profile) {
          const isTP =
            (current as any).employmentType === "THIRD_PARTY" ||
            current.department === "طرف ثالث";
          const newProfileId =
            pCode ||
            `${isTP ? "TP" : "EMP"}-${Date.now().toString().slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
          const [created] = await tenantDb
            .insert(profilesTable)
            .values({
              profileId: newProfileId,
              firstName: current.firstName.trim(),
              lastName: current.lastName.trim(),
              nationalId: current.guestIdCardNumber || "",
              phone: current.guestPhone || "",
              department: current.department || (isTP ? "طرف ثالث" : ""),
              jobTitle: current.jobTitle || "",
              nationality: (current as any).nationality || "",
              gender: (current as any).gender || "M",
              hireDate: current.checkInDate || todayISO(),
              status: "ACTIVE",
              employmentType: isTP
                ? "THIRD_PARTY"
                : (current as any).employmentType || "INTERNAL",
              companyName: (current as any).companyName || "",
            } as any)
            .returning();
          profile = created;
        } else {
          await tenantDb
            .update(profilesTable)
            .set({
              status: "ACTIVE",
              ...((current as any).employmentType
                ? { employmentType: (current as any).employmentType }
                : {}),
              ...((current as any).companyName
                ? { companyName: (current as any).companyName }
                : {}),
              ...(!profile.phone && current.guestPhone
                ? { phone: current.guestPhone.trim() }
                : {}),
            })
            .where(eq(profilesTable.id, profile.id));
          if (!profile.phone && current.guestPhone) {
            profile.phone = current.guestPhone.trim();
          }
        }

        const isEntireRoom = Boolean(
          current.notes?.includes("[حجز الغرفة بالكامل]") ||
          current.notes?.includes("[تسكين الغرفة بالكامل]") ||
          (current as any).isEntireRoom,
        );
        const bedMatch = current.notes?.match(/\[سرير رقم:?\s*(\d+)\]/);
        if (isEntireRoom && roomActive.length > 0) {
          throw new CheckinRefused(409, {
            error: `لا يمكن تخصيص الغرفة بالكامل لوجود مقيمين حاليين بها (${roomActive.length}).`,
            errorEn: `The room cannot be booked entirely while ${roomActive.length} resident(s) live in it.`,
            code: "ROOM_NOT_EMPTY_FOR_ENTIRE",
          });
        }
        const takenBeds = new Set(
          roomActive.map((a) => Number(a.bedNumber)).filter(Boolean),
        );
        let bed: number | null = bedMatch ? parseInt(bedMatch[1]) : null;
        if (isEntireRoom) {
          bed = bed ?? 1;
        } else if (bed != null) {
          if (bed < 1 || bed > room.capacity) {
            throw new CheckinRefused(400, {
              error: `رقم السرير ${bed} غير موجود في الغرفة (عدد الأسرة ${room.capacity}).`,
              errorEn: `Bed ${bed} does not exist in this room (${room.capacity} beds).`,
              code: "INVALID_BED",
            });
          }
          if (takenBeds.has(bed)) {
            throw new CheckinRefused(409, {
              error: `السرير رقم ${bed} مشغول حالياً. اختار سرير تاني.`,
              errorEn: `Bed ${bed} is already taken. Pick another bed.`,
              code: "BED_TAKEN",
            });
          }
        } else {
          // No bed chosen: the first free one (never a bed someone holds).
          for (let b = 1; b <= room.capacity; b++) {
            if (!takenBeds.has(b)) {
              bed = b;
              break;
            }
          }
          if (bed == null) {
            return { roomFull: true, capacity: room.capacity } as const;
          }
        }

        // Housing policy (same rules as the screens). A refusal rolls back
        // the whole check-in, including a profile created above.
        const policy = decidePolicy(
          req,
          await evaluatePlacementPolicy(tenantDb, {
            profileId: profile.id,
            roomId,
            isEntireRoom,
          }),
          req.body,
        );
        if (!policy.ok) {
          throw new CheckinRefused(policy.status, policy.body);
        }
        const policyCols = exceptionColumns(policy.exception);

        const newOccupancy = isEntireRoom
          ? room.capacity
          : Math.min(room.capacity, room.currentOccupancy + 1);

        // 4. Update room occupancy (a room with a resident is occupied;
        //    one still waiting for cleaning stays flagged)
        await tenantDb
          .update(roomsTable)
          .set({
            currentOccupancy: newOccupancy,
            status: roomStatusAfterCheckIn(room.status),
          })
          .where(eq(roomsTable.id, roomId));

        // 5. Create ACTIVE assignment in assignmentsTable (So he appears in In-House!)
        const [assignment] = await tenantDb
          .insert(assignmentsTable)
          .values({
            profileId: profile.id,
            roomId: roomId,
            bedNumber: bed,
            isEntireRoom: isEntireRoom,
            checkInDate: String(cin),
            expectedCheckOutDate: current.checkOutDate || null,
            status: "ACTIVE",
            hasPolicyException: policyCols.hasPolicyException,
            policyExceptionReason: policyCols.policyExceptionReason,
            policyApprovedBy: policyCols.policyApprovedBy,
            notes: [
              policyCols.notePrefix || null,
              `حجز رقم #${current.id}${current.notes ? ` - ${current.notes}` : ""}`,
            ]
              .filter(Boolean)
              .join(" "),
          })
          .returning();

        // 6. Update reservation status to CHECKED_IN
        const [updated] = await tenantDb
          .update(reservationsTable)
          .set({ status: "CHECKED_IN", roomId, checkInDate: String(cin) })
          .where(eq(reservationsTable.id, resId))
          .returning();

        return {
          data: updated,
          assignment,
          profile,
          room,
          policyException: policy.exception,
          policyWarnings: policy.warnings,
        } as const;
      }).catch((err) => {
        if (err instanceof CheckinRefused) return { refused: err } as const;
        if (isDuplicateActiveStay(err)) {
          return {
            refused: new CheckinRefused(409, DUPLICATE_STAY_ERROR),
          } as const;
        }
        throw err;
      });

      if ("refused" in result) {
        res.status(result.refused.status).json(result.refused.body);
        return;
      }

      if ("notFound" in result) {
        res.status(404).json({ error: "Reservation not found" });
        return;
      }
      if ("conflict" in result) {
        res.status(409).json({
          error: `Cannot check in: reservation is "${result.status}", expected "UPCOMING"`,
        });
        return;
      }
      if ("roomNotFound" in result) {
        res.status(404).json({ error: "Room not found" });
        return;
      }
      if ("roomFull" in result) {
        res.status(409).json({
          error: `Room is full (capacity ${result.capacity})`,
        });
        return;
      }
      if ("alreadyAssigned" in result) {
        res.status(409).json({
          error: `الموظف (${result.profileName}) مسكّن بالفعل في الغرفة #${result.roomNumber}. لا يمكن تسكينه مرتين دون تسجيل خروجه أولاً أو عمل روم موف.`,
          code: "PROFILE_ALREADY_ASSIGNED",
        });
        return;
      }

      const updated = result.data;
      const s = su(req);
      const guestName =
        `${updated.firstName ?? ""} ${updated.lastName ?? ""}`.trim() ||
        "Guest";
      const roomNum = result.room?.roomNumber ?? "";
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `تسجيل وصول وتسكين الضيف: ${guestName} في الغرفة رقم ${roomNum}`,
        actionType: "CHECKIN",
        module: "reservations",
        entityType: "reservation",
        entityId: updated.id,
        details: {
          roomNumber: roomNum,
          roomId,
          guestName,
          checkInDate: updated.checkInDate,
          checkOutDate: updated.checkOutDate,
          performedBy: s.username,
          performedByRole: s.userRole,
          policyException: result.policyException ?? undefined,
          policyWarnings: result.policyWarnings?.length
            ? result.policyWarnings.map((v) => v.code)
            : undefined,
        },
      });

      broadcastToProperty(propertyId, {
        module: "reservations",
        action: "checkin",
        entityId: updated.id,
      });
      broadcastToProperty(propertyId, {
        module: "assignments",
        action: "created",
        entityId: result.assignment.id,
      });
      broadcastToProperty(propertyId, {
        module: "accommodation",
        action: "created",
        entityId: result.assignment.id,
      });
      broadcastToProperty(propertyId, {
        module: "rooms",
        action: "updated",
        entityId: roomId,
      });
      broadcastToProperty(propertyId, {
        module: "housing",
        action: "updated",
        entityId: roomId,
      });
      broadcastToProperty(propertyId, {
        module: "profiles",
        action: "updated",
        entityId: result.profile.id,
      });
      broadcastToProperty(propertyId, { module: "dashboard", action: "sync" });

      // ── WhatsApp Welcome & Check-in Notification ─────────────────────────
      sendCheckInWhatsAppNotification({
        propertyId,
        profileId: result.profile.id,
        roomId: roomId,
        bedId: result.assignment?.bedNumber || null,
        startDate: updated.checkInDate,
      }).catch((err) => {
        logger.error(
          { err },
          "[WhatsApp Hook] Error sending check-in notification from reservation",
        );
      });

      res.status(201).json({
        ...updated,
        propertyId,
        assignment: result.assignment,
        profile: result.profile,
        room: result.room,
      });
    } catch (err: any) {
      logger.error({ err }, "[POST /reservations/:id/checkin] error");
      res.status(500).json({ error: "Check-in failed" });
    }
  },
);

router.patch(
  "/reservations/:id/checkout",
  requireAnyPermission(
    ["reservations", "checkout"],
    ["reservations", "edit"],
    ["accommodation", "checkout"],
    ["accommodation", "edit"],
  ),
  validate({ params: IdParams }),
  validate({ body: ReservationCheckoutBody }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    if (propertyId) {
      const [exists] = await withTenant(propertyId, async (tenantDb) => {
        return await tenantDb
          .select({ id: reservationsTable.id })
          .from(reservationsTable)
          .where(eq(reservationsTable.id, id))
          .limit(1);
      });
      if (!exists) {
        const cross = await findReservationAcrossAllProperties(id);
        if (cross) propertyId = cross.propertyId;
      }
    } else {
      const cross = await findReservationAcrossAllProperties(id);
      if (cross) propertyId = cross.propertyId;
    }

    if (!propertyId) {
      res.status(404).json({ error: "Reservation not found" });
      return;
    }

    if (!assertResvPropertyAccess(req, res, propertyId)) return;

    const body = req.body as {
      checkOutDate?: string;
      notes?: string;
      reason?: string;
    };
    const checkOutDate = body.checkOutDate || new Date().toISOString();

    // Same checkout as the In-House screen (lib/stay-checkout.ts): the stay the
    // check-in created is closed, the bed released and the room flagged for
    // cleaning, all in this transaction. The assignment is locked before the
    // reservation is touched (the shared lock order), so a concurrent checkout
    // of the same stay from either screen waits and then finds it closed.
    const result = await withTenant(propertyId, async (tenantDb) => {
      const [reservation] = await tenantDb
        .select()
        .from(reservationsTable)
        .where(eq(reservationsTable.id, id))
        .limit(1);
      if (!reservation)
        return { error: "Reservation not found", status: 404 } as const;
      if (reservation.status !== "CHECKED_IN")
        return {
          error: "Reservation is not checked in",
          status: 409,
          currentStatus: reservation.status,
        } as const;

      let stay: Extract<StayCheckoutResult, { ok: true }> | null = null;
      const stayId = await findReservationStayId(tenantDb, reservation);
      if (stayId) {
        const r = await checkoutStayInTx(tenantDb, {
          assignmentId: stayId,
          checkOutDate,
          reason:
            String(body.reason ?? "").trim() ||
            `تسجيل مغادرة من الحجز #${id} / Reservation checkout`,
          notes: body.notes || null,
          reservationId: id,
        });
        if (r.ok) stay = r;
      } else {
        // No open stay to close (already checked out from In-House, or a
        // legacy check-in without one): only the reservation is closed. The
        // room is not touched, so its occupancy is never decremented twice.
        logger.warn(
          { reservationId: id, propertyId },
          "[PATCH /reservations/:id/checkout] no open assignment linked to the reservation",
        );
      }

      let updated = stay?.reservation ?? null;
      if (!updated) {
        [updated] = await tenantDb
          .update(reservationsTable)
          .set({ status: "COMPLETED", checkOutDate })
          .where(
            and(
              eq(reservationsTable.id, id),
              eq(reservationsTable.status, "CHECKED_IN"),
            ),
          )
          .returning();
      }
      if (!updated)
        return {
          error: "Reservation is not checked in",
          status: 409,
          currentStatus: "COMPLETED",
        } as const;

      return {
        updated,
        checkOutDate,
        roomNumber: stay?.room?.roomNumber ?? undefined,
        roomId: stay?.room?.id ?? null,
        assignment: stay?.assignment ?? null,
      } as const;
    });

    if ("error" in result) {
      res.status(result.status ?? 409).json({
        error: result.error,
        ...("currentStatus" in result
          ? { currentStatus: result.currentStatus }
          : {}),
      });
      return;
    }

    const s = su(req);
    const guestName =
      `${result.updated.firstName ?? ""} ${result.updated.lastName ?? ""}`.trim() ||
      "Guest";
    const roomNum = result.roomNumber;
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `تسجيل مغادرة الضيف: ${guestName}${roomNum ? ` من الغرفة رقم ${roomNum}` : ""}`,
      actionType: "CHECKOUT",
      module: "reservations",
      entityType: "reservation",
      entityId: result.updated.id,
      details: {
        roomNumber: roomNum,
        roomId: result.updated.roomId,
        assignmentId: result.assignment?.id ?? undefined,
        guestName,
        checkOutDate: result.checkOutDate,
        performedBy: s.username,
        performedByRole: s.userRole,
      },
    });

    broadcastToProperty(propertyId, {
      module: "reservations",
      action: "checkout",
      entityId: result.updated.id,
    });
    if (result.assignment) {
      broadcastToProperty(propertyId, {
        module: "accommodation",
        action: "checkout",
        entityId: result.assignment.id,
      });
      void notifyResidentStay(propertyId, result.assignment.profileId, {
        kind: "check_out",
        roomNumber: result.roomNumber ?? "",
      });
    }
    if (result.roomId)
      broadcastToProperty(propertyId, {
        module: "housing",
        action: "updated",
        entityId: result.roomId,
      });
    broadcastToProperty(propertyId, { module: "dashboard", action: "sync" });

    res.json({
      ...fmtReservation(result.updated),
      propertyId,
      assignmentId: result.assignment?.id ?? null,
      stayCheckedOut: Boolean(result.assignment),
    });
  },
);

const handleCancelReservation = async (req: any, res: any): Promise<void> => {
  let propertyId = getTenantId(req);
  try {
    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    if (propertyId) {
      const [exists] = await withTenant(propertyId, async (tenantDb) => {
        return await tenantDb
          .select({ id: reservationsTable.id })
          .from(reservationsTable)
          .where(eq(reservationsTable.id, id))
          .limit(1);
      });
      if (!exists) {
        const cross = await findReservationAcrossAllProperties(id);
        if (cross) propertyId = cross.propertyId;
      }
    } else {
      const cross = await findReservationAcrossAllProperties(id);
      if (cross) propertyId = cross.propertyId;
    }

    if (!propertyId) {
      res.status(404).json({ error: "Reservation not found" });
      return;
    }

    if (!assertResvPropertyAccess(req, res, propertyId)) return;

    // A checked-in reservation has a bed behind it: cancelling it here would
    // leave that stay active with its reservation "Cancelled". It is ended by
    // check-out (which also releases the bed), never by cancel.
    const outcome = await withTenant(propertyId, async (tenantDb) => {
      const [row] = await tenantDb
        .update(reservationsTable)
        .set({ status: "CANCELLED" })
        .where(
          and(
            eq(reservationsTable.id, id),
            ne(reservationsTable.status, "CHECKED_IN"),
          ),
        )
        .returning();
      if (row) return { updated: row, currentStatus: row.status } as const;
      const [found] = await tenantDb
        .select({ status: reservationsTable.status })
        .from(reservationsTable)
        .where(eq(reservationsTable.id, id))
        .limit(1);
      return { currentStatus: found?.status ?? null } as const;
    });

    const updated = "updated" in outcome ? outcome.updated : null;
    if (!updated) {
      if (outcome.currentStatus) {
        res.status(409).json({
          error:
            "لا يمكن إلغاء حجز تم تسكينه. سجّل مغادرة النزيل أولاً لتحرير السرير.",
          errorEn:
            "A checked-in reservation cannot be cancelled. Check the guest out first so the bed is released.",
          code: "RESERVATION_CHECKED_IN",
          currentStatus: outcome.currentStatus,
        });
        return;
      }
      res.status(404).json({ error: "Reservation not found" });
      return;
    }

    const s = su(req);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `إلغاء حجز الضيف: ${(updated as any).guestName ?? updated.firstName}`,
      actionType: "CANCEL",
      module: "reservations",
      entityType: "reservation",
      entityId: updated.id,
      severity: "warning",
    });

    broadcastToProperty(propertyId, {
      module: "reservations",
      action: "updated",
      entityId: updated.id,
    });
    broadcastToProperty(propertyId, { module: "dashboard", action: "sync" });

    res.json({ ...fmtReservation(updated), propertyId });
  } catch (err: any) {
    logger.error({ err }, "[CANCEL reservation] error");
    res.status(500).json({ error: "Failed to cancel reservation" });
  }
};

router.patch(
  "/reservations/:id/cancel",
  requirePermission("reservations", "edit"),
  handleCancelReservation,
);
router.post(
  "/reservations/:id/cancel",
  requirePermission("reservations", "edit"),
  handleCancelReservation,
);

// ── إرسال / إعادة إرسال تأكيد الحجز يدوياً عبر الواتساب ──────────────
// Sending a WhatsApp confirmation is an outbound action with a real side
// effect (it messages the guest), so it needs the action-level `edit`
// permission — like cancel/extend — not just `view`.
router.post(
  "/reservations/:id/send-whatsapp",
  requirePermission("reservations", "edit"),
  validate({ params: IdParams }),
  validate({ body: SendWhatsAppBody }),
  async (req, res): Promise<void> => {
    try {
      const propertyId = getTenantId(req);
      if (!propertyId) {
        res.status(400).json({ error: "propertyId is required" });
        return;
      }

      const reservationId = parseInt(String(req.params.id), 10);
      if (isNaN(reservationId)) {
        res.status(400).json({ error: "Invalid reservation ID" });
        return;
      }

      const phoneOverride = req.body?.phone
        ? String(req.body.phone).trim()
        : undefined;

      const result = await sendReservationConfirmationWhatsApp({
        propertyId,
        reservationId,
        phoneOverride,
      });

      if (!result.success) {
        res.status(400).json(result);
        return;
      }

      res.json(result);
    } catch (err: any) {
      logger.error({ err }, "[POST /reservations/:id/send-whatsapp] error");
      res
        .status(500)
        .json({ error: "Failed to dispatch WhatsApp confirmation" });
    }
  },
);

export default router;
