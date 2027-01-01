import { Router } from "express";
import {
  withTenant,
  hostingsTable,
  hostingCompanionsTable,
  profilesTable,
  roomsTable,
  buildingsTable,
  floorsTable,
  assignmentsTable,
  settingsTable,
} from "@workspace/db";
import {
  eq,
  and,
  inArray,
  sql,
  or,
  ne,
  ilike,
  desc,
  count,
  getTableColumns,
} from "drizzle-orm";
import {
  CreateHostingBody,
  UpdateHostingBody,
  UpdateHostingParams,
  DeleteHostingParams,
  ApproveHostingParams,
  CheckinHostingParams,
  CheckinHostingBody,
  CheckoutHostingParams,
} from "@workspace/api-zod";
import { logActivity } from "../lib/activity-logger.js";
import { logger } from "../lib/logger.js";
import { shrinkImageDataUrl } from "../lib/image-resize.js";
import {
  requirePermission,
  requireAnyPermission,
} from "../middlewares/permissions.js";
import {
  getTenantId,
  getCheckedPropertyId,
  su,
  assertPropertyAccess,
} from "../lib/request-utils.js";
import { broadcastToProperty } from "../lib/websocket.js";
import { toDay } from "../lib/date-range.js";
import {
  EXTENDABLE_STATUSES,
  addedNights,
  bookingInExtraNights,
  bookingPeriod,
  clashOnNights,
  dmy,
  extensionDateIssue,
  holdsRoom,
  linkedHostingRequest,
  loadHostHostings,
  loadRoomBookings,
  nightsBetween,
  roomClash,
  type BilingualText,
} from "../lib/hosting-extension.js";
import { findHostingAcrossAllProperties } from "../lib/cross-property-service.js";
import {
  roomStatusAfterCheckIn,
  roomStatusAfterDeparture,
} from "../lib/room-status.js";
import { validate } from "../middlewares/validate.js";
import {
  resolveHostingFallbacks,
  fallbackFields,
  type HostingRef,
} from "../lib/hosting-host-fallback.js";
import {
  CommonListQuery,
  IdParams,
  IdCompanionIdParams,
  CompanionBody,
  HostingExtendBody,
} from "../validation/schemas.js";

import {
  nameIssue,
  nationalIdIssue,
  normalizeDigits,
  dateRangeIssue,
  sendFieldIssue,
  cairoToday,
  parseDay,
} from "../validation/field-rules.js";
import { todayISO } from "@workspace/dates";

const router: Router = Router();
const MAX_DOCUMENT_IMAGE_LENGTH = 7 * 1024 * 1024;
const DOCUMENT_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const DOCUMENT_WEB_URL_RE = /^https?:\/\/[^\s]+$/i;
const DOCUMENT_TYPES = new Set(["ID", "PASSPORT", "OTHER"]);

function fmtHosting(r: Record<string, any>) {
  const dateFields = [
    "expectedFrom",
    "expectedTo",
    "actualCheckIn",
    "actualCheckOut",
    "createdAt",
    "updatedAt",
  ];
  const out: Record<string, any> = { ...r };
  for (const f of dateFields) {
    if (out[f] instanceof Date && typeof out[f].toISOString === "function")
      out[f] = out[f].toISOString();
    else if (out[f] == null) out[f] = null;
  }
  return out;
}

function fmtCompanion(c: Record<string, any>) {
  const out: Record<string, any> = { ...c };
  const dateFields = ["createdAt", "updatedAt"];
  for (const f of dateFields) {
    if (out[f] instanceof Date && typeof out[f].toISOString === "function")
      out[f] = out[f].toISOString();
    else if (out[f] == null) out[f] = null;
  }
  out.documentImage = safeDocumentImage(out.documentImage);
  return out;
}

function safeDocumentImage(value: unknown) {
  if (value == null || value === "") return null;
  const image = String(value);
  if (image.length > MAX_DOCUMENT_IMAGE_LENGTH) return null;
  if (DOCUMENT_DATA_IMAGE_RE.test(image) || DOCUMENT_WEB_URL_RE.test(image))
    return image;
  return null;
}

function normalizeDocumentImage(value: unknown) {
  if (value == null || value === "") return null;
  const image = String(value);
  if (image.length > MAX_DOCUMENT_IMAGE_LENGTH) {
    throw new Error("Document image exceeds the 5 MB upload limit");
  }
  if (!DOCUMENT_DATA_IMAGE_RE.test(image) && !DOCUMENT_WEB_URL_RE.test(image)) {
    throw new Error("Document image must be a PNG, JPG, WEBP, or GIF image");
  }
  return image;
}

// Shrinks an already-validated companion document image (data URL) to WebP
// server-side. normalizeCompanionInput stays synchronous (it validates and
// throws); this async step runs after validation, right before insert. Web
// URLs, GIFs, and undecodable data pass through unchanged (shrinkImageDataUrl
// safe fallback), so the stored shape never breaks.
async function shrinkCompanionImage<T extends { documentImage: string | null }>(
  companion: T,
): Promise<T> {
  if (companion.documentImage) {
    companion.documentImage = await shrinkImageDataUrl(companion.documentImage);
  }
  return companion;
}

function normalizeDocumentFileName(value: unknown) {
  if (value == null || value === "") return null;
  return (
    String(value)
      .replace(/[^\w.\- ()]/g, "")
      .slice(0, 160)
      .trim() || null
  );
}

function normalizeCompanionInput(c: Record<string, any>) {
  const name = String(c.name ?? "").trim();
  if (!name) throw new Error("اسم المرافق مطلوب (Companion name is required)");
  const nameProblem = nameIssue(name);
  if (nameProblem)
    throw new Error(
      `اسم المرافق: ${nameProblem.ar} (Companion name: ${nameProblem.en})`,
    );
  const rawId =
    c.idNumber !== null && c.idNumber !== undefined
      ? normalizeDigits(String(c.idNumber)).trim()
      : "";
  // "OTHER" documents (e.g. a birth certificate) keep their own format.
  const idProblem =
    rawId && String(c.documentType ?? "").toUpperCase() !== "OTHER"
      ? nationalIdIssue(rawId)
      : null;
  if (idProblem)
    throw new Error(
      `رقم هوية المرافق ${name}: ${idProblem.ar} (Companion ${name} ID: ${idProblem.en})`,
    );
  if (c.age !== null && c.age !== undefined && c.age !== "") {
    const age = Number(c.age);
    if (!Number.isInteger(age) || age < 0 || age > 120)
      throw new Error(
        `سن المرافق ${name} لازم يكون رقم صحيح من 0 لـ 120 (Companion age must be a whole number from 0 to 120)`,
      );
  }
  const documentType = c.documentType
    ? String(c.documentType).toUpperCase()
    : null;
  const isChild = Number(c.isChild) === 1 ? 1 : 0;
  return {
    name,
    idNumber: rawId ? rawId.slice(0, 80) : null,
    documentType:
      documentType && DOCUMENT_TYPES.has(documentType) ? documentType : null,
    documentImage: normalizeDocumentImage(c.documentImage),
    documentFileName: normalizeDocumentFileName(c.documentFileName),
    relation: c.relation ? String(c.relation).trim().slice(0, 80) : null,
    isChild,
    age:
      isChild && c.age != null && c.age !== ""
        ? Math.max(0, Math.min(17, Number(c.age) || 0))
        : null,
  };
}

function fmtRelated(r: Record<string, any> | null | undefined) {
  if (!r) return null;
  const out: Record<string, any> = { ...r };
  for (const [key, value] of Object.entries(out)) {
    if (value instanceof Date && typeof value.toISOString === "function") {
      out[key] = value.toISOString();
    }
  }
  return out;
}

// Companion ID images are stored inline as data URLs (hundreds of KB each).
// The hostings list sends a link to GET /hostings/:id/companions/:cid/document
// instead, computed in SQL so the image never leaves Postgres for a list. The
// checks mirror safeDocumentImage(): invalid or oversized images stay null.
function listCompanionColumns(propertyId: number) {
  const { documentImage, ...cols } = getTableColumns(hostingCompanionsTable);
  return {
    ...cols,
    documentImage: sql<string | null>`CASE
      WHEN ${documentImage} LIKE 'data:%' THEN
        CASE WHEN length(${documentImage}) <= ${MAX_DOCUMENT_IMAGE_LENGTH}
              AND ${documentImage} ~* '^data:image/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$'
          THEN '/api/hostings/' || ${hostingCompanionsTable.hostingId} || '/companions/'
            || ${hostingCompanionsTable.id} || '/document?propertyId=' || ${propertyId}::text
            || '&v=' || left(md5(${documentImage}), 12)
        END
      ELSE ${documentImage}
    END`,
  };
}

function fmtListCompanion(c: Record<string, any>) {
  const linked =
    typeof c.documentImage === "string" &&
    c.documentImage.startsWith("/api/hostings/");
  const out = fmtCompanion(c);
  if (linked) out.documentImage = c.documentImage;
  return out;
}

/** Why a change to a hosting was not saved. */
type HostingRefusal = { refused: { code: string; text: BilingualText } };

const HOSTING_CHANGED: BilingualText = {
  ar: "الاستضافة اتغيرت من مستخدم تاني. حدّث الصفحة وجرّب تاني",
  en: "Someone else changed this hosting. Refresh and try again",
};

/**
 * The hotel a hosting's room is in. Legacy hostings sit in the host's hotel
 * while their room is in the visit hotel, so the room is looked up there.
 */
function hostingRoomProperty(
  propertyId: number,
  roomId: number | null,
  request: Awaited<ReturnType<typeof linkedHostingRequest>>,
): number {
  return request && Number(request.assigned_room_id) === roomId
    ? Number(request.visit_hotel_id || request.property_id || propertyId)
    : propertyId;
}

/**
 * Locks the room for the rest of the transaction, so two date changes (or a
 * reservation made at the same moment) are checked one after the other.
 * Returns its capacity; 0 for a room in another hotel, which is not locked.
 */
async function lockRoomCapacity(
  tenantDb: any,
  propertyId: number,
  roomPropertyId: number,
  roomId: number,
): Promise<number> {
  if (roomPropertyId !== propertyId) return 0;
  const [room] = await tenantDb
    .select({ capacity: roomsTable.capacity })
    .from(roomsTable)
    .where(eq(roomsTable.id, roomId))
    .for("update");
  return room?.capacity ?? 0;
}

/** Who has the room booked besides this hosting, and who lives in it now. */
async function loadRoomUse(
  tenantDb: any,
  propertyId: number,
  roomPropertyId: number,
  roomId: number,
  hostingId: number,
) {
  const bookings =
    roomPropertyId === propertyId
      ? await loadRoomBookings(tenantDb, propertyId, roomId, hostingId)
      : await withTenant(roomPropertyId, (visitDb) =>
          loadRoomBookings(visitDb, roomPropertyId, roomId, null),
        );
  const [{ residents }] = await tenantDb
    .select({ residents: count() })
    .from(assignmentsTable)
    .where(
      and(
        eq(assignmentsTable.roomId, roomId),
        eq(assignmentsTable.status, "ACTIVE"),
      ),
    );
  return { bookings, residents: Number(residents) };
}

async function fetchCompanions(tenantDb: any, hostingId: number) {
  const rows = await tenantDb
    .select()
    .from(hostingCompanionsTable)
    .where(eq(hostingCompanionsTable.hostingId, hostingId));
  return rows.map(fmtCompanion);
}

router.get(
  "/hostings",
  requirePermission("guest_hosting", "view"),
  validate({ query: CommonListQuery }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    try {
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = Math.max(
        1,
        Math.min(5000, parseInt(req.query.limit as string) || 50),
      );
      const offset = (page - 1) * limit;

      const whereClauses: any[] = [];
      const countClauses: any[] = [];

      if (req.query.status) {
        whereClauses.push(eq(hostingsTable.status, req.query.status as any));
        countClauses.push(eq(hostingsTable.status, req.query.status as any));
      } else if (req.query.excludeStatus) {
        whereClauses.push(
          ne(hostingsTable.status, req.query.excludeStatus as any),
        );
        countClauses.push(
          ne(hostingsTable.status, req.query.excludeStatus as any),
        );
      }

      const search = (req.query.search as string)?.trim();
      if (search) {
        const searchCondition = or(
          ilike(profilesTable.firstName, `%${search}%`),
          ilike(profilesTable.lastName, `%${search}%`),
          ilike(profilesTable.profileId, `%${search}%`),
          ilike(roomsTable.roomNumber, `%${search}%`),
        );
        whereClauses.push(searchCondition);
        countClauses.push(searchCondition);
      }

      const result = await withTenant(propertyId, async (tenantDb) => {
        // Query paginated records with relations
        const rows = await tenantDb
          .select({
            hosting: hostingsTable,
            profile: profilesTable,
            room: roomsTable,
            building: buildingsTable,
            floor: floorsTable,
          })
          .from(hostingsTable)
          .leftJoin(
            profilesTable,
            eq(hostingsTable.profileId, profilesTable.id),
          )
          .leftJoin(roomsTable, eq(hostingsTable.roomId, roomsTable.id))
          .leftJoin(
            buildingsTable,
            eq(roomsTable.buildingId, buildingsTable.id),
          )
          .leftJoin(floorsTable, eq(roomsTable.floorId, floorsTable.id))
          .where(whereClauses.length > 0 ? and(...whereClauses) : undefined)
          .orderBy(desc(hostingsTable.id))
          .limit(limit)
          .offset(offset);

        // Count query
        const countQuery = tenantDb
          .select({ total: count() })
          .from(hostingsTable)
          .leftJoin(
            profilesTable,
            eq(hostingsTable.profileId, profilesTable.id),
          )
          .leftJoin(roomsTable, eq(hostingsTable.roomId, roomsTable.id));

        const [{ total }] = await (countClauses.length > 0
          ? countQuery.where(and(...countClauses))
          : countQuery);

        const hostingIds = rows.map((r) => r.hosting.id);
        const companions =
          hostingIds.length > 0
            ? await tenantDb
                .select(listCompanionColumns(propertyId))
                .from(hostingCompanionsTable)
                .where(inArray(hostingCompanionsTable.hostingId, hostingIds))
            : [];

        const companionMap = new Map<number, any[]>();
        for (const c of companions) {
          const arr = companionMap.get(c.hostingId) ?? [];
          arr.push(fmtListCompanion(c));
          companionMap.set(c.hostingId, arr);
        }

        return { rows, companionMap, total };
      });

      // Hostings whose host profile or room no longer resolves here (deleted
      // profile, or a legacy row whose room is in the visit hotel's schema):
      // fill in the host and room from the hosting request they came from.
      const fallbacks = await resolveHostingFallbacks(
        propertyId,
        result.rows.map(
          (r): HostingRef => ({
            id: r.hosting.id,
            profileId: r.hosting.profileId,
            roomId: r.hosting.roomId,
            expectedFrom: r.hosting.expectedFrom,
            hasProfile: !!r.profile,
            hasRoom: !!r.room,
          }),
        ),
        (clocks) =>
          withTenant(propertyId, (tenantDb) =>
            tenantDb
              .select()
              .from(profilesTable)
              .where(inArray(profilesTable.profileId, clocks)),
          ),
      );

      const { rows, companionMap } = result;
      const data = rows.map((r) => {
        const h = fmtHosting(r.hosting);
        const fb = fallbacks.get(r.hosting.id);
        const profile = r.profile ?? fb?.profile ?? null;
        return {
          ...h,
          ...fallbackFields(!!r.profile, fb),
          profile: profile ? fmtRelated(profile) : null,
          room: r.room
            ? {
                ...fmtRelated(r.room),
                buildingName: r.building?.name ?? null,
                floorNumber: r.floor?.floorNumber ?? null,
              }
            : null,
          companions: companionMap.get(r.hosting.id) ?? [],
          propertyId,
        };
      });

      res.json({
        data,
        pagination: {
          total: Number(result.total),
          page,
          limit,
          totalPages: Math.ceil(Number(result.total) / limit),
        },
      });
    } catch (error: any) {
      logger.error({ err: error }, "[List Hostings API] Error");
      res.status(500).json({ error: "Failed to fetch hostings" });
    }
  },
);

router.post(
  "/hostings",
  requirePermission("guest_hosting", "create"),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const parsed = CreateHostingBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const data = parsed.data as any;
    if (
      !Number.isInteger(Number(data.guestsCount)) ||
      Number(data.guestsCount) < 1 ||
      Number(data.guestsCount) > 50
    ) {
      res.status(400).json({
        error:
          "عدد الضيوف لازم يكون رقم صحيح من 1 لـ 50 (Guests count must be a whole number from 1 to 50)",
        code: "INVALID_FIELD",
        field: "guestsCount",
      });
      return;
    }
    let companions: ReturnType<typeof normalizeCompanionInput>[] | undefined;
    try {
      companions = Array.isArray((req.body as any).companions)
        ? await Promise.all(
            ((req.body as any).companions as Record<string, any>[]).map((c) =>
              shrinkCompanionImage(normalizeCompanionInput(c)),
            ),
          )
        : undefined;
    } catch (error: any) {
      res
        .status(400)
        .json({ error: error.message || "Invalid companion data" });
      return;
    }

    const fromDate = new Date(data.expectedFrom);
    const toDate = new Date(data.expectedTo);
    if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
      res
        .status(400)
        .json({ error: "Invalid date format for expectedFrom or expectedTo" });
      return;
    }
    if (toDate.getTime() < fromDate.getTime()) {
      res.status(400).json({
        error:
          "تاريخ نهاية الاستضافة يجب أن يكون بعد تاريخ البداية / Expected end date must be on or after start date",
      });
      return;
    }

    const result = await withTenant(propertyId, async (tenantDb) => {
      // Check for overlapping active hostings for this profile
      const overlapping = await tenantDb
        .select({ id: hostingsTable.id })
        .from(hostingsTable)
        .where(
          and(
            eq(hostingsTable.profileId, data.profileId),
            or(
              eq(hostingsTable.status, "PENDING"),
              eq(hostingsTable.status, "APPROVED"),
              eq(hostingsTable.status, "CHECKED_IN"),
            ),
            sql`${hostingsTable.expectedFrom} <= ${data.expectedTo} AND ${hostingsTable.expectedTo} >= ${data.expectedFrom}`,
          ),
        )
        .limit(1);

      if (overlapping.length > 0) {
        return {
          conflict: true,
          customError: `يوجد طلب استضافة نشط لهذا الموظف في نفس الفترة (طلب #${overlapping[0].id})`,
        } as const;
      }

      if (data.roomId) {
        const [room] = await tenantDb
          .select({
            currentOccupancy: roomsTable.currentOccupancy,
            capacity: roomsTable.capacity,
            roomNumber: roomsTable.roomNumber,
          })
          .from(roomsTable)
          .where(eq(roomsTable.id, data.roomId))
          .limit(1);
        if (room) {
          const guestsCount = Math.max(
            1,
            data.guestsCount || (companions ? companions.length : 1),
          );
          if (guestsCount > room.capacity) {
            return {
              conflict: true,
              customError: `عدد الضيوف والمرافقين (${guestsCount}) يتجاوز سعة الغرفة #${room.roomNumber} (${room.capacity} أفراد)`,
            } as const;
          }
          if (room.currentOccupancy >= room.capacity) {
            return {
              conflict: true,
              customError: `الغرفة #${room.roomNumber} ممتلئة بالكامل.`,
            } as const;
          }
        }
      }

      const [hosting] = await tenantDb
        .insert(hostingsTable)
        .values({
          ...data,
          notes: data.notes ?? "",
          status: "PENDING",
        })
        .returning();

      if (companions && companions.length > 0) {
        await tenantDb.insert(hostingCompanionsTable).values(
          companions.map((c) => ({
            hostingId: hosting.id,
            ...c,
          })),
        );
      }
      const companionsList = await tenantDb
        .select()
        .from(hostingCompanionsTable)
        .where(eq(hostingCompanionsTable.hostingId, hosting.id));
      return { data: { hosting, companionsList } } as const;
    });

    if ("conflict" in result) {
      res.status(409).json({ error: result.customError });
      return;
    }

    const resData = result.data;

    const s = su(req);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `طلب استضافة جديد للموظف #${resData.hosting.profileId}`,
      actionType: "CREATE",
      module: "accommodation",
      entityType: "hosting",
      entityId: resData.hosting.id,
      details: `Guests: ${resData.hosting.guestsCount}`,
    });
    res.status(201).json({
      ...fmtHosting(resData.hosting),
      propertyId,
      companions: resData.companionsList.map(fmtCompanion),
    });
  },
);

// GET /hostings/:id — Fetch single hosting with profile, room, building, floor
router.get(
  "/hostings/:id",
  requirePermission("guest_hosting", "view"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    const hostingId = parseInt(req.params.id as string);
    if (isNaN(hostingId)) {
      res.status(400).json({ error: "Invalid hosting ID" });
      return;
    }

    if (propertyId) {
      const [exists] = await withTenant(propertyId, async (tenantDb) => {
        return await tenantDb
          .select({ id: hostingsTable.id })
          .from(hostingsTable)
          .where(eq(hostingsTable.id, hostingId))
          .limit(1);
      });
      if (!exists) {
        const cross = await findHostingAcrossAllProperties(hostingId);
        if (cross) {
          propertyId = cross.propertyId;
          if (!assertPropertyAccess(req, res, propertyId)) return;
        }
      }
    } else {
      const cross = await findHostingAcrossAllProperties(hostingId);
      if (cross) {
        propertyId = cross.propertyId;
        if (!assertPropertyAccess(req, res, propertyId)) return;
      }
    }

    if (!propertyId) {
      res.status(404).json({ error: "Hosting not found" });
      return;
    }

    try {
      const { hostings, companions } = await withTenant(
        propertyId,
        async (tenantDb) => {
          const rows = await tenantDb
            .select({
              hosting: hostingsTable,
              profile: profilesTable,
              room: roomsTable,
              building: buildingsTable,
              floor: floorsTable,
            })
            .from(hostingsTable)
            .leftJoin(
              profilesTable,
              eq(hostingsTable.profileId, profilesTable.id),
            )
            .leftJoin(roomsTable, eq(hostingsTable.roomId, roomsTable.id))
            .leftJoin(
              buildingsTable,
              eq(roomsTable.buildingId, buildingsTable.id),
            )
            .leftJoin(floorsTable, eq(roomsTable.floorId, floorsTable.id))
            .where(eq(hostingsTable.id, hostingId))
            .limit(1);

          if (rows.length === 0) return { hostings: [], companions: [] };

          const companionsList = await tenantDb
            .select()
            .from(hostingCompanionsTable)
            .where(eq(hostingCompanionsTable.hostingId, hostingId));

          return { hostings: rows, companions: companionsList };
        },
      );

      if (hostings.length === 0) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }

      const {
        hosting,
        profile: joinedProfile,
        room,
        building,
        floor,
      } = hostings[0];
      const tenantId = propertyId;
      const fb = (
        await resolveHostingFallbacks(
          tenantId,
          [
            {
              id: hosting.id,
              profileId: hosting.profileId,
              roomId: hosting.roomId,
              expectedFrom: hosting.expectedFrom,
              hasProfile: !!joinedProfile,
              hasRoom: !!room,
            },
          ],
          (clocks) =>
            withTenant(tenantId, (tenantDb) =>
              tenantDb
                .select()
                .from(profilesTable)
                .where(inArray(profilesTable.profileId, clocks)),
            ),
        )
      ).get(hosting.id);
      const profile = joinedProfile ?? fb?.profile ?? null;
      const base = fmtHosting({
        ...hosting,
        propertyId,
        companions: companions.map(fmtCompanion),
      });

      res.json({
        success: true,
        data: {
          ...base,
          ...fallbackFields(!!joinedProfile, fb),
          companions: companions.map(fmtCompanion),
          profile: profile ? fmtRelated(profile) : null,
          room: room
            ? {
                ...fmtRelated(room),
                buildingName: building?.name ?? null,
                buildingLocation: building?.location ?? null,
                floorNumber: floor?.floorNumber ?? null,
                floorDescription: floor?.description ?? null,
              }
            : null,
        },
      });
    } catch (error: any) {
      logger.error({ err: error }, "[Hostings API] Error fetching hosting");
      res.status(500).json({ error: "Failed to fetch hosting" });
    }
  },
);

router.patch(
  "/hostings/:id",
  requirePermission("guest_hosting", "edit"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    try {
      const params = UpdateHostingParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: params.error.message });
        return;
      }

      const parsed = UpdateHostingBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }

      if (propertyId) {
        const [exists] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select({ id: hostingsTable.id })
            .from(hostingsTable)
            .where(eq(hostingsTable.id, params.data.id))
            .limit(1);
        });
        if (!exists) {
          const cross = await findHostingAcrossAllProperties(params.data.id);
          if (cross) {
            propertyId = cross.propertyId;
            if (!assertPropertyAccess(req, res, propertyId)) return;
          }
        }
      } else {
        const cross = await findHostingAcrossAllProperties(params.data.id);
        if (cross) {
          propertyId = cross.propertyId;
          if (!assertPropertyAccess(req, res, propertyId)) return;
        }
      }

      if (!propertyId) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }

      // A new start or end date must keep the stay in order (end on or
      // after start), checked against the stored date it is paired with.
      const changesStay =
        parsed.data.expectedFrom !== undefined ||
        parsed.data.expectedTo !== undefined ||
        parsed.data.roomId !== undefined;
      let before: typeof hostingsTable.$inferSelect | undefined;
      let roomPropertyId = propertyId;
      if (changesStay) {
        const [cur] = await withTenant(propertyId, (tenantDb) =>
          tenantDb
            .select()
            .from(hostingsTable)
            .where(eq(hostingsTable.id, params.data.id))
            .limit(1),
        );
        const issue = dateRangeIssue(
          parsed.data.expectedFrom ?? cur?.expectedFrom,
          parsed.data.expectedTo ?? cur?.expectedTo,
          "expectedTo",
        );
        if (issue) {
          sendFieldIssue(res, issue);
          return;
        }
        before = cur;
        // A room picked on this screen is one of this hotel's rooms.
        if (cur?.roomId && (parsed.data.roomId ?? cur.roomId) === cur.roomId) {
          roomPropertyId = hostingRoomProperty(
            propertyId,
            cur.roomId,
            await linkedHostingRequest(propertyId, cur),
          );
        }
      }

      // Status is not editable here: writing it directly skipped the bed,
      // room and companion changes of approve / check-in / checkout. Sending
      // the current status back unchanged is ignored.
      const { status: requestedStatus, ...editable } = parsed.data as Record<
        string,
        any
      >;
      const result = await withTenant(propertyId, async (tenantDb) => {
        if (requestedStatus !== undefined && requestedStatus !== null) {
          const [cur] = await tenantDb
            .select({ status: hostingsTable.status })
            .from(hostingsTable)
            .where(eq(hostingsTable.id, params.data.id))
            .limit(1);
          if (
            cur &&
            String(requestedStatus).toUpperCase() !==
              String(cur.status ?? "").toUpperCase()
          ) {
            return { statusLocked: true } as const;
          }
        }
        if (parsed.data.roomId) {
          const [room] = await tenantDb
            .select({
              currentOccupancy: roomsTable.currentOccupancy,
              capacity: roomsTable.capacity,
            })
            .from(roomsTable)
            .where(eq(roomsTable.id, parsed.data.roomId))
            .limit(1);
          if (room && room.currentOccupancy >= room.capacity) {
            return {
              conflict: true,
              customError: "Cannot update hosting: Room is fully occupied.",
            } as const;
          }
        }

        // The room must be free in the nights this edit adds: a longer or
        // moved stay, or every night left when the room itself changes.
        // Nights the hosting already held are not checked again, so notes and
        // a shorter stay can always be saved.
        if (before) {
          const roomId =
            parsed.data.roomId === undefined
              ? before.roomId
              : parsed.data.roomId;
          // Lock the room, then the hosting (same order as extend).
          const capacity = roomId
            ? await lockRoomCapacity(
                tenantDb,
                propertyId!,
                roomPropertyId!,
                roomId,
              )
            : 0;
          const [current] = await tenantDb
            .select()
            .from(hostingsTable)
            .where(eq(hostingsTable.id, params.data.id))
            .for("update");
          if (!current) return { updated: undefined } as const;
          if (current.roomId !== before.roomId) {
            return {
              refused: { code: "HOSTING_CHANGED", text: HOSTING_CHANGED },
            } as HostingRefusal;
          }
          const nights = addedNights(
            roomId === current.roomId
              ? { from: current.expectedFrom, to: current.expectedTo }
              : null,
            {
              from: parsed.data.expectedFrom ?? current.expectedFrom,
              to: parsed.data.expectedTo ?? current.expectedTo,
            },
            cairoToday(),
          );
          if (roomId && nights.length > 0 && holdsRoom(current.status)) {
            const { bookings, residents } = await loadRoomUse(
              tenantDb,
              propertyId!,
              roomPropertyId!,
              roomId,
              current.id,
            );
            const clash = clashOnNights(bookings, nights, {
              hostingType: current.hostingType,
              guestsCount: current.guestsCount,
              residents,
              capacity,
            });
            if (clash) {
              const period = bookingPeriod(clash);
              return {
                refused: {
                  code: "ROOM_BOOKED",
                  text: {
                    ar: `الغرفة محجوزة في التواريخ دي: ${clash.who.ar} ${period.ar}`,
                    en: `The room is booked on these dates: ${clash.who.en} ${period.en}`,
                  },
                },
              } as HostingRefusal;
            }
          }
        }

        const [updated] =
          Object.keys(editable).length === 0
            ? await tenantDb
                .select()
                .from(hostingsTable)
                .where(eq(hostingsTable.id, params.data.id))
            : await tenantDb
                .update(hostingsTable)
                .set(editable as any)
                .where(eq(hostingsTable.id, params.data.id))
                .returning();
        return { updated } as const;
      });

      if ("statusLocked" in result) {
        res.status(400).json({
          error:
            "لا يمكن تغيير حالة الاستضافة من شاشة التعديل. استخدم الموافقة أو تسجيل الوصول أو تسجيل المغادرة.",
          errorEn:
            "A hosting's status cannot be changed by editing it. Use approve, check-in or check-out.",
          code: "STATUS_NOT_EDITABLE",
        });
        return;
      }

      if ("conflict" in result) {
        res.status(409).json({ error: result.customError });
        return;
      }

      if ("refused" in result) {
        const { code, text } = result.refused;
        res.status(409).json({
          error: `${text.ar} (${text.en})`,
          messageAr: text.ar,
          messageEn: text.en,
          code,
        });
        return;
      }

      const updated = result.updated;
      if (!updated) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }

      const updatedCompanions = await withTenant(propertyId, (tenantDb) =>
        fetchCompanions(tenantDb, updated.id),
      );

      const s = su(req);
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `تعديل طلب استضافة #${updated.id}`,
        actionType: "UPDATE",
        module: "accommodation",
        entityType: "hosting",
        entityId: updated.id,
      });

      const response = {
        ...fmtHosting(updated),
        companions: updatedCompanions,
        propertyId,
      };
      res.json(response);
    } catch (error: any) {
      logger.error({ err: error }, "[Update Hosting API] Error");
      res.status(500).json({ error: "Failed to update hosting" });
    }
  },
);

router.delete(
  "/hostings/:id",
  requirePermission("guest_hosting", "delete"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    const params = DeleteHostingParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: params.error.message });
      return;
    }

    if (propertyId) {
      const [exists] = await withTenant(propertyId, async (tenantDb) => {
        return await tenantDb
          .select({ id: hostingsTable.id })
          .from(hostingsTable)
          .where(eq(hostingsTable.id, params.data.id))
          .limit(1);
      });
      if (!exists) {
        const cross = await findHostingAcrossAllProperties(params.data.id);
        if (cross) {
          propertyId = cross.propertyId;
          if (!assertPropertyAccess(req, res, propertyId)) return;
        }
      }
    } else {
      const cross = await findHostingAcrossAllProperties(params.data.id);
      if (cross) {
        propertyId = cross.propertyId;
        if (!assertPropertyAccess(req, res, propertyId)) return;
      }
    }

    if (!propertyId) {
      res.status(404).json({ error: "Hosting not found" });
      return;
    }

    const existingH = await withTenant(propertyId, async (tenantDb) => {
      const [h] = await tenantDb
        .select()
        .from(hostingsTable)
        .where(eq(hostingsTable.id, params.data.id));
      if (h)
        await tenantDb
          .delete(hostingsTable)
          .where(eq(hostingsTable.id, params.data.id));
      return h;
    });

    if (existingH) {
      const s = su(req);
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `حذف طلب استضافة #${existingH.id}`,
        actionType: "DELETE",
        module: "accommodation",
        entityType: "hosting",
        entityId: existingH.id,
        severity: "warning",
      });
    }
    res.sendStatus(204);
  },
);

router.post(
  "/hostings/:id/approve",
  requirePermission("guest_hosting", "approve"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    try {
      const params = ApproveHostingParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: params.error.message });
        return;
      }

      if (propertyId) {
        const [exists] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select({ id: hostingsTable.id })
            .from(hostingsTable)
            .where(eq(hostingsTable.id, params.data.id))
            .limit(1);
        });
        if (!exists) {
          const cross = await findHostingAcrossAllProperties(params.data.id);
          if (cross) {
            propertyId = cross.propertyId;
            if (!assertPropertyAccess(req, res, propertyId)) return;
          }
        }
      } else {
        const cross = await findHostingAcrossAllProperties(params.data.id);
        if (cross) {
          propertyId = cross.propertyId;
          if (!assertPropertyAccess(req, res, propertyId)) return;
        }
      }

      if (!propertyId) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }

      const result = await withTenant(propertyId, async (tenantDb) => {
        const current = await tenantDb
          .select({ status: hostingsTable.status })
          .from(hostingsTable)
          .where(eq(hostingsTable.id, params.data.id))
          .limit(1);

        if (!current.length) return { notFound: true } as const;
        if (current[0].status !== "PENDING") {
          return { conflict: true, status: current[0].status } as const;
        }

        const rows = await tenantDb
          .update(hostingsTable)
          .set({ status: "APPROVED" })
          .where(eq(hostingsTable.id, params.data.id))
          .returning();
        return { data: rows[0] } as const;
      });

      if ("notFound" in result) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }
      if ("conflict" in result) {
        res.status(409).json({
          error: `Cannot approve: hosting is "${result.status}", expected "PENDING"`,
        });
        return;
      }

      const updated = result.data;

      const s = su(req);
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `الموافقة على طلب الاستضافة #${updated.id}`,
        actionType: "UPDATE",
        module: "guest_hosting",
        entityType: "hosting",
        entityId: updated.id,
      });

      const approveCompanions = await withTenant(propertyId, (tenantDb) =>
        fetchCompanions(tenantDb, updated.id),
      );
      const response = {
        ...fmtHosting(updated),
        companions: approveCompanions,
        propertyId,
      };
      res.json(response);
    } catch (error: any) {
      logger.error({ err: error }, "[Approve Hosting API] Error");
      res.status(500).json({ error: "Failed to approve hosting" });
    }
  },
);

router.post(
  "/hostings/:id/checkin",
  requireAnyPermission(["guest_hosting", "checkin"], ["guest_hosting", "edit"]),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    try {
      const params = CheckinHostingParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: params.error.message });
        return;
      }

      const parsed = CheckinHostingBody.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.message });
        return;
      }

      if (propertyId) {
        const [exists] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select({ id: hostingsTable.id })
            .from(hostingsTable)
            .where(eq(hostingsTable.id, params.data.id))
            .limit(1);
        });
        if (!exists) {
          const cross = await findHostingAcrossAllProperties(params.data.id);
          if (cross) {
            propertyId = cross.propertyId;
            if (!assertPropertyAccess(req, res, propertyId)) return;
          }
        }
      } else {
        const cross = await findHostingAcrossAllProperties(params.data.id);
        if (cross) {
          propertyId = cross.propertyId;
          if (!assertPropertyAccess(req, res, propertyId)) return;
        }
      }

      if (!propertyId) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }

      const result = await withTenant(propertyId, async (tenantDb) => {
        const current = await tenantDb
          .select({
            status: hostingsTable.status,
            roomId: hostingsTable.roomId,
          })
          .from(hostingsTable)
          .where(eq(hostingsTable.id, params.data.id))
          .limit(1);

        if (!current.length) return { notFound: true } as const;
        if (current[0].status !== "APPROVED") {
          return { conflict: true, status: current[0].status } as const;
        }

        const roomIdToUse = parsed.data.roomId ?? current[0].roomId;
        if (roomIdToUse) {
          // Lock the room: two check-ins cannot take its last bed at once.
          const [room] = await tenantDb
            .select({
              currentOccupancy: roomsTable.currentOccupancy,
              capacity: roomsTable.capacity,
              status: roomsTable.status,
            })
            .from(roomsTable)
            .where(eq(roomsTable.id, roomIdToUse))
            .limit(1)
            .for("update");

          if (
            room &&
            [
              "maintenance",
              "out_of_service",
              "out_of_order",
              "oos",
              "ooo",
            ].includes(String(room.status ?? "").toLowerCase())
          ) {
            return {
              conflict: true,
              customError: `لا يمكن التسكين في هذه الغرفة لأنها غير صالحة للسكن حالياً (${room.status}) / This room cannot be used right now.`,
            } as const;
          }
          if (room && room.currentOccupancy >= room.capacity) {
            return {
              conflict: true,
              customError: "Cannot check in: Room is fully occupied.",
            } as const;
          }
        }

        const rows = await tenantDb
          .update(hostingsTable)
          .set({
            actualCheckIn: parsed.data.actualCheckIn,
            ...(parsed.data.roomId !== undefined
              ? { roomId: parsed.data.roomId }
              : {}),
            status: "ACTIVE",
          })
          .where(eq(hostingsTable.id, params.data.id))
          .returning();

        // Update room occupancy
        if (roomIdToUse) {
          const [room] = await tenantDb
            .select({
              currentOccupancy: roomsTable.currentOccupancy,
              capacity: roomsTable.capacity,
              status: roomsTable.status,
            })
            .from(roomsTable)
            .where(eq(roomsTable.id, roomIdToUse))
            .limit(1);
          if (room) {
            const newOcc = room.currentOccupancy + 1;
            // A room with someone in it is occupied (still flagged if it
            // was waiting for cleaning).
            await tenantDb
              .update(roomsTable)
              .set({
                currentOccupancy: newOcc,
                status: roomStatusAfterCheckIn((room as any).status),
              })
              .where(eq(roomsTable.id, roomIdToUse));
          }
        }

        return { data: rows[0] } as const;
      });

      if ("notFound" in result) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }
      if ("conflict" in result) {
        if ("customError" in result) {
          res.status(409).json({ error: result.customError });
        } else {
          res.status(409).json({
            error: `Cannot check in: hosting is "${result.status}", expected "APPROVED"`,
          });
        }
        return;
      }

      const updated = result.data;

      const s = su(req);
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `وصول الضيوف للموظف #${updated.profileId}`,
        actionType: "CHECKIN",
        module: "accommodation",
        entityType: "hosting",
        entityId: updated.id,
      });

      const checkinCompanions = await withTenant(propertyId, (tenantDb) =>
        fetchCompanions(tenantDb, updated.id),
      );
      const response = {
        ...fmtHosting(updated),
        companions: checkinCompanions,
        propertyId,
      };
      res.json(response);
    } catch (error: any) {
      logger.error({ err: error }, "[Checkin Hosting API] Error");
      res.status(500).json({ error: "Failed to checkin hosting" });
    }
  },
);

router.post(
  "/hostings/:id/checkout",
  requireAnyPermission(
    ["guest_hosting", "checkout"],
    ["guest_hosting", "edit"],
    ["accommodation", "checkout"],
    ["accommodation", "edit"],
  ),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    let propertyId = getTenantId(req);
    try {
      const params = CheckoutHostingParams.safeParse(req.params);
      if (!params.success) {
        res.status(400).json({ error: params.error.message });
        return;
      }

      if (propertyId) {
        const [exists] = await withTenant(propertyId, async (tenantDb) => {
          return await tenantDb
            .select({ id: hostingsTable.id })
            .from(hostingsTable)
            .where(eq(hostingsTable.id, params.data.id))
            .limit(1);
        });
        if (!exists) {
          const cross = await findHostingAcrossAllProperties(params.data.id);
          if (cross) {
            propertyId = cross.propertyId;
            if (!assertPropertyAccess(req, res, propertyId)) return;
          }
        }
      } else {
        const cross = await findHostingAcrossAllProperties(params.data.id);
        if (cross) {
          propertyId = cross.propertyId;
          if (!assertPropertyAccess(req, res, propertyId)) return;
        }
      }

      if (!propertyId) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }

      const result = await withTenant(propertyId, async (tenantDb) => {
        const current = await tenantDb
          .select({ status: hostingsTable.status })
          .from(hostingsTable)
          .where(eq(hostingsTable.id, params.data.id))
          .limit(1);

        if (!current.length) return { notFound: true } as const;
        if (current[0].status !== "ACTIVE") {
          return { conflict: true, status: current[0].status } as const;
        }

        const rows = await tenantDb
          .update(hostingsTable)
          .set({
            actualCheckOut: todayISO(),
            status: "COMPLETED",
          })
          .where(eq(hostingsTable.id, params.data.id))
          .returning();

        // Decrement room occupancy
        if (rows[0]?.roomId) {
          const [room] = await tenantDb
            .select({ currentOccupancy: roomsTable.currentOccupancy })
            .from(roomsTable)
            .where(eq(roomsTable.id, rows[0].roomId))
            .limit(1);
          if (room) {
            const newOcc = Math.max(0, room.currentOccupancy - 1);
            await tenantDb
              .update(roomsTable)
              .set({
                currentOccupancy: newOcc,
                // Guests leave a room that needs cleaning.
                status: roomStatusAfterDeparture(newOcc),
              })
              .where(eq(roomsTable.id, rows[0].roomId));
          }
        }

        return { data: rows[0] } as const;
      });

      if ("notFound" in result) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }
      if ("conflict" in result) {
        res.status(409).json({
          error: `Cannot check out: hosting is "${result.status}", expected "ACTIVE"`,
        });
        return;
      }

      const updated = result.data;

      const s = su(req);
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `تسجيل مغادرة ضيوف للموظف #${updated.profileId}`,
        actionType: "CHECKOUT",
        module: "accommodation",
        entityType: "hosting",
        entityId: updated.id,
      });

      const checkoutCompanions = await withTenant(propertyId, (tenantDb) =>
        fetchCompanions(tenantDb, updated.id),
      );
      const response = {
        ...fmtHosting(updated),
        companions: checkoutCompanions,
        propertyId,
      };
      res.json(response);
    } catch (error: any) {
      logger.error({ err: error }, "[Checkout API] Error");
      res.status(500).json({ error: "Failed to checkout hosting" });
    }
  },
);

// POST /hostings/:id/extend — Push the end date back. Takes effect at once, with
// no approval step. The room (and the host) must be free in the extra nights;
// the old and new dates and the reason go to the activity log and the
// hosting's notes. The hosting request it came from is signed, so it keeps
// the dates that were approved.
router.post(
  "/hostings/:id/extend",
  requirePermission("guest_hosting", "edit"),
  validate({ params: IdParams, body: HostingExtendBody }),
  async (req, res): Promise<void> => {
    const refuse = (
      status: number,
      code: string,
      text: BilingualText,
      extra: Record<string, unknown> = {},
    ) => {
      res.status(status).json({
        error: `${text.ar} (${text.en})`,
        messageAr: text.ar,
        messageEn: text.en,
        code,
        ...extra,
      });
    };

    try {
      const propertyId = getCheckedPropertyId(req);
      if (!propertyId) {
        res.status(400).json({ error: "propertyId is required" });
        return;
      }
      if (!assertPropertyAccess(req, res, propertyId)) return;

      const id = Number(req.params.id);
      const reason = String(req.body.reason).trim();
      const newEnd = parseDay(req.body.expectedTo);
      if (!newEnd || newEnd === "invalid") {
        sendFieldIssue(res, {
          field: "expectedTo",
          ar: "تاريخ النهاية مش صحيح",
          en: "End date is not a valid date",
        });
        return;
      }

      const [before] = await withTenant(propertyId, (tenantDb) =>
        tenantDb
          .select()
          .from(hostingsTable)
          .where(eq(hostingsTable.id, id))
          .limit(1),
      );
      if (!before) {
        res.status(404).json({ error: "Hosting not found" });
        return;
      }
      if (!EXTENDABLE_STATUSES.includes(before.status.toUpperCase())) {
        refuse(409, "NOT_EXTENDABLE", {
          ar: "التمديد متاح بس للاستضافة الموافق عليها أو اللي ضيوفها موجودين دلوقتي",
          en: "Only an approved hosting or one with guests staying now can be extended",
        });
        return;
      }

      const today = cairoToday();
      const oldEnd = toDay(before.expectedTo);
      if (!oldEnd) {
        refuse(409, "NO_END_DATE", {
          ar: "الاستضافة ملهاش تاريخ نهاية صحيح. صحّحه الأول من شاشة التعديل",
          en: "This hosting has no valid end date. Correct it in Edit first",
        });
        return;
      }
      const dateIssue = extensionDateIssue(oldEnd, newEnd, today);
      if (dateIssue) {
        sendFieldIssue(res, { field: "expectedTo", ...dateIssue });
        return;
      }

      // The host's hotel limits the nights of a visit when the request is
      // made. An extension past that limit has to be confirmed knowingly.
      const request = await linkedHostingRequest(propertyId, before);
      const start = toDay(before.expectedFrom);
      const nights = start ? nightsBetween(start, newEnd) : 0;
      let maxNights = 0;
      if (request) {
        const [policy] = await withTenant(
          Number(request.property_id),
          (tenantDb) =>
            tenantDb
              .select({ maxNights: settingsTable.visitMaxNights })
              .from(settingsTable)
              .limit(1),
        );
        maxNights = Number(policy?.maxNights ?? 0) || 0;
      }
      const overMaxNights = maxNights > 0 && nights > maxNights;
      if (overMaxNights && req.body.overMaxNights !== true) {
        refuse(
          409,
          "OVER_MAX_NIGHTS",
          {
            ar: `الإقامة هتبقى ${nights} ليلة، والحد المسموح للزيارة ${maxNights} ليلة`,
            en: `The stay would be ${nights} nights; the visit limit is ${maxNights} nights`,
          },
          { nights, maxNights },
        );
        return;
      }

      const roomPropertyId = hostingRoomProperty(
        propertyId,
        before.roomId,
        request,
      );

      type Outcome =
        | { refused: { code: string; text: BilingualText } }
        | { updated: typeof hostingsTable.$inferSelect };
      const result = await withTenant<Outcome>(propertyId, async (tenantDb) => {
        const roomId = before.roomId;
        // Lock the room, then the hosting (same order as the edit screen).
        const capacity = roomId
          ? await lockRoomCapacity(tenantDb, propertyId, roomPropertyId, roomId)
          : 0;
        const [current] = await tenantDb
          .select()
          .from(hostingsTable)
          .where(eq(hostingsTable.id, id))
          .for("update");
        if (
          !current ||
          current.status !== before.status ||
          current.roomId !== before.roomId ||
          current.expectedTo !== before.expectedTo
        ) {
          return {
            refused: { code: "HOSTING_CHANGED", text: HOSTING_CHANGED },
          };
        }

        if (roomId) {
          const { bookings, residents } = await loadRoomUse(
            tenantDb,
            propertyId,
            roomPropertyId,
            roomId,
            id,
          );
          const clash = roomClash(bookings, {
            currentEnd: oldEnd,
            newEnd,
            today,
            hostingType: current.hostingType,
            guestsCount: current.guestsCount,
            residents,
            capacity,
          });
          if (clash) {
            const period = bookingPeriod(clash);
            return {
              refused: {
                code: "ROOM_BOOKED",
                text: {
                  ar: `الغرفة محجوزة في الأيام الزيادة: ${clash.who.ar} ${period.ar}`,
                  en: `The room is booked in the extra days: ${clash.who.en} ${period.en}`,
                },
              },
            };
          }
        }

        const hostClash = bookingInExtraNights(
          await loadHostHostings(tenantDb, current.profileId, id),
          oldEnd,
          newEnd,
          today,
        );
        if (hostClash) {
          const period = bookingPeriod(hostClash);
          return {
            refused: {
              code: "HOST_BUSY",
              text: {
                ar: `الموظف عنده استضافة تانية في الأيام الزيادة: ${hostClash.who.ar} ${period.ar}`,
                en: `The host has another hosting in the extra days: ${hostClash.who.en} ${period.en}`,
              },
            },
          };
        }

        const note = `[تمديد من ${dmy(oldEnd)} إلى ${dmy(newEnd)}: ${reason}]`;
        const [updated] = await tenantDb
          .update(hostingsTable)
          .set({
            // Same format the edit screen stores.
            expectedTo: `${newEnd}T00:00:00.000Z`,
            notes: [current.notes, note].filter(Boolean).join("\n"),
          })
          .where(eq(hostingsTable.id, id))
          .returning();
        return { updated };
      });

      if ("refused" in result) {
        refuse(409, result.refused.code, result.refused.text);
        return;
      }

      const { updated } = result;
      const s = su(req);
      await logActivity({
        req,
        propertyId,
        username: s.username,
        userId: s.userId,
        userRole: s.userRole,
        action: `تمديد الاستضافة #${id} من ${dmy(oldEnd)} إلى ${dmy(newEnd)}`,
        actionType: "UPDATE",
        module: "accommodation",
        entityType: "hosting",
        entityId: id,
        details: {
          summary: `تمديد من ${dmy(oldEnd)} إلى ${dmy(newEnd)}. السبب: ${reason}${
            overMaxNights
              ? ` (${nights} ليلة، أكتر من الحد المسموح ${maxNights})`
              : ""
          }`,
          previousEnd: oldEnd,
          newEnd,
          reason,
        },
      });
      broadcastToProperty(propertyId, {
        module: "accommodation",
        action: "updated",
        entityId: id,
      });

      res.json({ ...fmtHosting(updated), propertyId });
    } catch (error: any) {
      logger.error({ err: error }, "[Extend Hosting API] Error");
      res.status(500).json({ error: "Failed to extend hosting" });
    }
  },
);

/* Companions CRUD */
router.get(
  "/hostings/:id/companions/:companionId/document",
  requirePermission("guest_hosting", "view"),
  validate({ params: IdCompanionIdParams, query: CommonListQuery }),
  async (req, res, next): Promise<void> => {
    try {
      const propertyId = getTenantId(req);
      if (!propertyId) {
        res.status(400).json({ error: "propertyId is required" });
        return;
      }
      const hostingId = Number(req.params.id);
      const companionId = Number(req.params.companionId);
      const rows = await withTenant(propertyId, (tenantDb) =>
        tenantDb
          .select({ documentImage: hostingCompanionsTable.documentImage })
          .from(hostingCompanionsTable)
          .where(
            and(
              eq(hostingCompanionsTable.id, companionId),
              eq(hostingCompanionsTable.hostingId, hostingId),
            ),
          )
          .limit(1),
      );
      const image = safeDocumentImage(rows[0]?.documentImage);
      if (!image) {
        res.status(404).json({
          error: "Document not found",
          errorAr: "لا يوجد مستند لهذا المرافق",
        });
        return;
      }
      if (DOCUMENT_WEB_URL_RE.test(image)) {
        res.redirect(302, image);
        return;
      }
      const m = /^data:(image\/[a-z]+);base64,(.*)$/is.exec(image)!;
      res.setHeader(
        "Content-Type",
        m[1].toLowerCase().replace("image/jpg", "image/jpeg"),
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      // List links carry a content hash (?v=…), so the URL changes with the image.
      res.setHeader(
        "Cache-Control",
        req.query.v
          ? "private, max-age=31536000, immutable"
          : "private, no-cache",
      );
      res.send(Buffer.from(m[2], "base64"));
    } catch (err) {
      next(err);
    }
  },
);

router.get(
  "/hostings/:id/companions",
  requirePermission("guest_hosting", "view"),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const companions = await withTenant(propertyId, async (tenantDb) => {
      return await tenantDb
        .select()
        .from(hostingCompanionsTable)
        .where(eq(hostingCompanionsTable.hostingId, id));
    });

    res.json(companions.map(fmtCompanion));
  },
);

router.post(
  "/hostings/:id/companions",
  requirePermission("guest_hosting", "create"),
  validate({ params: IdParams }),
  validate({ body: CompanionBody }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const id = parseInt(req.params.id as string);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    let body: ReturnType<typeof normalizeCompanionInput>;
    try {
      body = await shrinkCompanionImage(
        normalizeCompanionInput(req.body as Record<string, any>),
      );
    } catch (error: any) {
      res
        .status(400)
        .json({ error: error.message || "Invalid companion data" });
      return;
    }

    const [companion] = await withTenant(propertyId, async (tenantDb) => {
      return await tenantDb
        .insert(hostingCompanionsTable)
        .values({
          hostingId: id,
          ...body,
        })
        .returning();
    });

    res.status(201).json(fmtCompanion(companion));
  },
);

router.delete(
  "/hostings/:id/companions/:companionId",
  requirePermission("guest_hosting", "delete"),
  validate({ params: IdCompanionIdParams }),
  async (req, res): Promise<void> => {
    const propertyId = getTenantId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }

    const hostingId = parseInt(req.params.id as string);
    if (isNaN(hostingId)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }
    const companionId = parseInt(req.params.companionId as string);
    if (isNaN(companionId)) {
      res.status(400).json({ error: "Invalid companion id" });
      return;
    }

    await withTenant(propertyId, async (tenantDb) => {
      await tenantDb
        .delete(hostingCompanionsTable)
        .where(
          and(
            eq(hostingCompanionsTable.id, companionId),
            eq(hostingCompanionsTable.hostingId, hostingId),
          ),
        );
    });

    res.sendStatus(204);
  },
);

export default router;
