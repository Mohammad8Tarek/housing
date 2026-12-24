// The bed waiting list (lib/bed-waiting-list.ts): who waits for a bed, which
// bed is free for them now, putting someone on it and taking them off.
import { Router } from "express";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  assignmentsTable,
  bedWaitingListTable,
  buildingsTable,
  profilesTable,
  propertiesTable,
  roomsTable,
  db,
  withTenant,
} from "@workspace/db";
import { matchesSearch } from "@workspace/report-rows/search-utils";
import { logActivity } from "../lib/activity-logger.js";
import {
  closeHousedEntries,
  loadWaitingList,
  waitingName,
  type BedMatch,
  type WaitBlock,
} from "../lib/bed-waiting-list.js";
import { logger } from "../lib/logger.js";
import {
  isAllPropertiesRequest,
  reportPropertyList,
} from "../lib/report-property-list.js";
import { getCheckedPropertyId, getTenantId, su } from "../lib/request-utils.js";
import {
  findActiveStayInOtherProperty,
  stayElsewhereRefusal,
} from "../lib/stay-elsewhere.js";
import { broadcastToProperty } from "../lib/websocket.js";
import {
  requireAnyPermission,
  requirePermission,
} from "../middlewares/permissions.js";
import { validate } from "../middlewares/validate.js";
import {
  AddToWaitingListBody,
  BedWaitingListQuery,
  IdParams,
} from "../validation/schemas.js";
import { profileHousingBlock } from "./assignments/eligibility.js";

const router: Router = Router();

/** Finished entries read per hotel (newest first). */
const CLOSED_LIMIT = 1000;

type EntryRow = typeof bedWaitingListTable.$inferSelect;
type ProfileRow = typeof profilesTable.$inferSelect;

/** One row as the screen shows it (no national ID, phone or other details). */
function toRow(
  property: { id: number; name: string },
  entry: EntryRow,
  profile: ProfileRow,
  extra: {
    match?: BedMatch | null;
    block?: WaitBlock | null;
    housedRoom?: string | null;
  },
) {
  const name = waitingName(profile);
  return {
    id: entry.id,
    propertyId: property.id,
    propertyName: property.name,
    profileId: profile.id,
    profileCode: profile.profileId,
    name: name.en,
    nameAr: name.ar,
    gender: profile.gender,
    level: profile.level,
    jobTitle: profile.jobTitle,
    jobTitleAr: profile.jobTitleAr,
    department: profile.department,
    departmentAr: profile.departmentAr,
    status: entry.status,
    notes: entry.notes,
    createdBy: entry.createdBy,
    createdAt: entry.createdAt,
    closedAt: entry.closedAt,
    closedBy: entry.closedBy,
    match: extra.match ?? null,
    block: extra.block ?? null,
    housedRoom: extra.housedRoom ?? null,
  };
}

async function waitingRows(property: { id: number; name: string }) {
  const rows = await loadWaitingList(property.id);
  return rows.map((r) => toRow(property, r.entry, r.profile, r));
}

async function closedRows(property: { id: number; name: string }) {
  return withTenant(property.id, async (tenantDb) => {
    await closeHousedEntries(tenantDb);
    const rows = await tenantDb
      .select({
        entry: bedWaitingListTable,
        profile: profilesTable,
        roomNumber: roomsTable.roomNumber,
        buildingName: buildingsTable.name,
      })
      .from(bedWaitingListTable)
      .innerJoin(
        profilesTable,
        eq(profilesTable.id, bedWaitingListTable.profileId),
      )
      .leftJoin(
        assignmentsTable,
        eq(assignmentsTable.id, bedWaitingListTable.assignmentId),
      )
      .leftJoin(roomsTable, eq(roomsTable.id, assignmentsTable.roomId))
      .leftJoin(buildingsTable, eq(buildingsTable.id, roomsTable.buildingId))
      .where(ne(bedWaitingListTable.status, "WAITING"))
      .orderBy(desc(bedWaitingListTable.closedAt), desc(bedWaitingListTable.id))
      .limit(CLOSED_LIMIT);
    return rows.map((r) =>
      toRow(property, r.entry, r.profile, {
        housedRoom: r.roomNumber
          ? [r.roomNumber, r.buildingName].filter(Boolean).join(" - ")
          : null,
      }),
    );
  });
}

// ─── GET /bed-waiting-list ───────────────────────────────────────────────────
router.get(
  "/bed-waiting-list",
  requirePermission("accommodation", "view"),
  validate({ query: BedWaitingListQuery }),
  async (req, res): Promise<void> => {
    const { page, limit, search, status } = req.query as any;
    let properties: { id: number; name: string }[];
    if (isAllPropertiesRequest(req)) {
      properties = await reportPropertyList(req, "accommodation", "view");
    } else {
      const propertyId = getTenantId(req);
      if (!propertyId) {
        res.status(400).json({ error: "propertyId is required" });
        return;
      }
      const [p] = await db
        .select({
          id: propertiesTable.id,
          name: propertiesTable.name,
          displayName: propertiesTable.displayName,
        })
        .from(propertiesTable)
        .where(eq(propertiesTable.id, propertyId));
      properties = [{ id: propertyId, name: p?.displayName || p?.name || "" }];
    }

    const open = status === "WAITING";
    const all: ReturnType<typeof toRow>[] = [];
    for (const property of properties) {
      try {
        all.push(
          ...(open ? await waitingRows(property) : await closedRows(property)),
        );
      } catch (err) {
        // One hotel that cannot be read does not hide the others.
        if (properties.length === 1) throw err;
        logger.warn(
          { err, propertyId: property.id },
          "[bed-waiting-list] could not read property",
        );
      }
    }
    if (properties.length > 1) {
      const time = (r: (typeof all)[number]) =>
        new Date((open ? r.createdAt : r.closedAt) ?? 0).getTime();
      all.sort((a, b) => (open ? time(a) - time(b) : time(b) - time(a)));
    }

    const found = search
      ? all.filter((r) =>
          matchesSearch(
            [r.name, r.nameAr, r.profileCode, r.department, r.departmentAr],
            search,
          ),
        )
      : all;
    res.json({
      data: found.slice((page - 1) * limit, page * limit),
      readyCount: found.filter((r) => r.match).length,
      pagination: {
        total: found.length,
        page,
        limit,
        totalPages: Math.ceil(found.length / limit),
      },
    });
  },
);

// ─── POST /bed-waiting-list ──────────────────────────────────────────────────
router.post(
  "/bed-waiting-list",
  requirePermission("accommodation", "create"),
  validate({ body: AddToWaitingListBody }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const { profileId, notes } = req.body as {
      profileId: number;
      notes: string;
    };

    const [person] = await withTenant(propertyId, (tenantDb) =>
      tenantDb
        .select()
        .from(profilesTable)
        .where(eq(profilesTable.id, profileId))
        .limit(1),
    );
    if (!person) {
      res.status(404).json({
        error: "الموظف غير مسجل في هذا الفندق.",
        errorEn: "This employee is not registered in this hotel.",
        code: "PROFILE_NOT_FOUND",
      });
      return;
    }
    const block = profileHousingBlock(person.status);
    if (block) {
      res.status(block.status).json(block);
      return;
    }
    const elsewhere = await findActiveStayInOtherProperty(propertyId, {
      nationalId: person.nationalId,
      staffCode: person.profileId,
    });
    if (elsewhere) {
      res.status(409).json(stayElsewhereRefusal(elsewhere));
      return;
    }

    const s = su(req);
    const result = await withTenant(propertyId, async (tenantDb) => {
      const [stay] = await tenantDb
        .select({ roomNumber: roomsTable.roomNumber })
        .from(assignmentsTable)
        .leftJoin(roomsTable, eq(roomsTable.id, assignmentsTable.roomId))
        .where(
          and(
            eq(assignmentsTable.profileId, profileId),
            inArray(sql`upper(${assignmentsTable.status})`, [
              "ACTIVE",
              "VACATION",
              "OCCUPIED_VACATION",
            ]),
          ),
        )
        .limit(1);
      if (stay) return { stay } as const;
      // A previous wait that ended with a stay is closed first, so it does
      // not block a new one.
      await closeHousedEntries(tenantDb);
      const [entry] = await tenantDb
        .insert(bedWaitingListTable)
        .values({ profileId, notes, createdBy: String(s.username) })
        .onConflictDoNothing()
        .returning();
      return { entry } as const;
    });
    if ("stay" in result) {
      res.status(409).json({
        error: `الموظف ساكن بالفعل في غرفة ${result.stay!.roomNumber ?? ""}.`,
        errorEn: `This employee already has a bed in room ${result.stay!.roomNumber ?? ""}.`,
        code: "PROFILE_ALREADY_ASSIGNED",
      });
      return;
    }
    if (!result.entry) {
      res.status(409).json({
        error: "الموظف مسجل بالفعل في قائمة الانتظار.",
        errorEn: "This employee is already on the waiting list.",
        code: "ALREADY_WAITING",
      });
      return;
    }

    const name = waitingName(person);
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `إضافة ${name.ar} (${person.profileId}) إلى قائمة انتظار الأسرّة`,
      actionType: "CREATE",
      module: "accommodation",
      entityType: "bed_waiting_list",
      entityId: result.entry.id,
      details: { profileId, notes },
    });
    broadcastToProperty(propertyId, {
      module: "accommodation",
      action: "updated",
      entityId: result.entry.id,
    });

    // Tell the person adding them when a bed is already there.
    const row = (await loadWaitingList(propertyId)).find(
      (r) => r.entry.id === result.entry!.id,
    );
    res.status(201).json({
      id: result.entry.id,
      match: row?.match ?? null,
      block: row?.block ?? null,
    });
  },
);

// ─── DELETE /bed-waiting-list/:id ────────────────────────────────────────────
// Takes the person off the list; the record stays, as CANCELLED.
router.delete(
  "/bed-waiting-list/:id",
  requireAnyPermission(["accommodation", "create"], ["accommodation", "edit"]),
  validate({ params: IdParams }),
  async (req, res): Promise<void> => {
    const propertyId = getCheckedPropertyId(req);
    if (!propertyId) {
      res.status(400).json({ error: "propertyId is required" });
      return;
    }
    const id = Number(req.params.id);
    const s = su(req);
    const entry = await withTenant(propertyId, async (tenantDb) => {
      const [row] = await tenantDb
        .update(bedWaitingListTable)
        .set({
          status: "CANCELLED",
          closedAt: new Date(),
          closedBy: String(s.username),
        })
        .where(
          and(
            eq(bedWaitingListTable.id, id),
            eq(bedWaitingListTable.status, "WAITING"),
          ),
        )
        .returning();
      return row;
    });
    if (!entry) {
      res.status(404).json({
        error: "الموظف مش موجود في قائمة الانتظار.",
        errorEn: "This employee is not on the waiting list any more.",
        code: "NOT_WAITING",
      });
      return;
    }
    await logActivity({
      req,
      propertyId,
      username: s.username,
      userId: s.userId,
      userRole: s.userRole,
      action: `إزالة الموظف #${entry.profileId} من قائمة انتظار الأسرّة`,
      actionType: "UPDATE",
      module: "accommodation",
      entityType: "bed_waiting_list",
      entityId: entry.id,
      details: { profileId: entry.profileId },
    });
    broadcastToProperty(propertyId, {
      module: "accommodation",
      action: "updated",
      entityId: entry.id,
    });
    res.json({ success: true });
  },
);

export default router;
