// The bed waiting list: employees without a bed, and which of them could be
// housed right now.
//
// Nothing is recorded when a bed is freed. The match is worked out from the
// rooms and stays as they stand each time the bell or the list asks (the bell
// asks every 15 seconds), so a bed freed by ANY route counts: a check-out, a
// room move, a move to another hotel, an HR departure, a room back from
// maintenance or a new room.
//
// "Suitable" is the housing policy the placement itself is checked against
// (checkPolicyCompliance), and the room offered first is the one the
// assignment screen recommends (recommendBestRooms). Placing the person stays
// a staff decision; this only tells them a bed is there.
//
// - Longest wait first. A bed offered to one person is not offered to the
//   next, so two free beds alert for two people, not for the whole list.
// - A bed kept for an open reservation or a guest hosting is not free.
// - A dirty room counts, and says that it needs cleaning (the placement screen
//   accepts it too).
// - A shared room with one resident needs the override_single_occupancy
//   permission, so it is offered only when no other room suits, and says so.
import { asc, eq, inArray, sql } from "drizzle-orm";
import {
  bedWaitingListTable,
  buildingsTable,
  floorsTable,
  profilesTable,
  roomsTable,
  settingsTable,
  withTenant,
} from "@workspace/db";
import {
  checkPolicyCompliance,
  recommendBestRooms,
} from "@workspace/report-rows";
import {
  isTransferredAway,
  profileHousingBlock,
  returnToOldHotel,
  type HousingBlock,
} from "../routes/assignments/eligibility.js";
import { cairoToday } from "../validation/field-rules.js";
import { reservationBed } from "./date-range.js";
import { isDirtyRoomStatus } from "./room-status.js";
import { findProfilesInOtherProperties } from "./stay-elsewhere.js";
import type { TenantDb } from "./stay-checkout.js";

export interface BedMatch {
  roomId: number;
  roomNumber: string;
  buildingName: string | null;
  floorNumber: string | null;
  bedNumber: number | null;
  needsCleaning: boolean;
  /** One resident is in the room: placing a second needs a permission. */
  singleOccupant: boolean;
}

/** Something about the person that stops any placement (contract, status). */
export interface WaitBlock {
  ar: string;
  en: string;
}

export interface WaitingPerson {
  entryId: number;
  profile: any;
  /** From waitingStatusBlock: their status stops any placement. */
  statusBlock: WaitBlock | null;
}

export interface OpenStay {
  profileId: number;
  roomId: number;
  bedNumber: number | null;
  isEntireRoom: boolean;
}

/** Beds of a room that are spoken for but not occupied yet. */
export interface RoomHold {
  roomId: number;
  /** Infinity when the whole room is taken. */
  beds: number;
  bedNumber?: number | null;
}

export interface WaitingResult {
  match: BedMatch | null;
  block: WaitBlock | null;
}

const CLOSED_ROOM_STATUSES = new Set([
  "maintenance",
  "out_of_service",
  "out_of_order",
  "oos",
  "ooo",
]);

interface RoomState {
  room: any;
  occupancy: number;
  held: number;
  takenBeds: Set<number>;
  /** Residents already there; not counting beds offered in this pass. */
  residents: number;
}

/** First bed number nobody sleeps in or has reserved (null when unclear). */
function firstFreeBed(state: RoomState): number | null {
  const capacity = Number(state.room.capacity) || 1;
  for (let bed = 1; bed <= capacity; bed++) {
    if (!state.takenBeds.has(bed)) return bed;
  }
  return null;
}

function buildRoomStates(
  rooms: any[],
  stays: OpenStay[],
  holds: RoomHold[],
): Map<number, RoomState> {
  const states = new Map<number, RoomState>();
  for (const room of rooms) {
    if (room.isActive === false) continue;
    if (CLOSED_ROOM_STATUSES.has(String(room.status ?? "").toLowerCase()))
      continue;
    const own = stays.filter((s) => s.roomId === room.id);
    if (own.some((s) => s.isEntireRoom)) continue;
    const mine = holds.filter((h) => h.roomId === room.id);
    const held = mine.reduce((sum, h) => sum + h.beds, 0);
    const occupancy = Math.max(Number(room.currentOccupancy) || 0, own.length);
    const capacity = Number(room.capacity) || 1;
    if (capacity - occupancy - held <= 0) continue;

    const takenBeds = new Set<number>();
    for (const s of own) if (s.bedNumber) takenBeds.add(s.bedNumber);
    for (const h of mine) if (h.bedNumber) takenBeds.add(h.bedNumber);
    // A stay with no bed number takes the first bed left, as on the
    // assignment screen.
    for (const s of own) {
      if (s.bedNumber) continue;
      for (let bed = 1; bed <= capacity; bed++) {
        if (!takenBeds.has(bed)) {
          takenBeds.add(bed);
          break;
        }
      }
    }
    states.set(room.id, {
      room,
      occupancy,
      held,
      takenBeds,
      residents: occupancy,
    });
  }
  return states;
}

/**
 * Why the person's status keeps them from being housed, or null: the same
 * rule POST /assignments applies, including for someone back in a hotel they
 * were transferred away from. Reads the other hotels for that case, so never
 * call it inside a tenant transaction.
 */
export async function waitingStatusBlock(
  propertyId: number,
  profile: { status: string; nationalId: string; profileId: string },
): Promise<HousingBlock | null> {
  if (!isTransferredAway(profile.status))
    return profileHousingBlock(profile.status);
  const back = returnToOldHotel(
    await findProfilesInOtherProperties(propertyId, {
      nationalId: profile.nationalId,
      staffCode: profile.profileId,
    }),
  );
  return "block" in back ? back.block : null;
}

/** The expired-contract rule, which does not depend on the room. */
function contractBlock(profile: any, policySettings: any): WaitBlock | null {
  const contract = checkPolicyCompliance({
    profile,
    room: {},
    policySettings,
  }).violations.find((v) => v.code === "CONTRACT_EXPIRED");
  return contract ? { ar: contract.messageAr, en: contract.messageEn } : null;
}

/**
 * The bed each waiting person could take now, by entry id. `waiting` must be
 * in queue order; `occupants` are the profiles behind `stays`.
 */
export function matchWaitingList(input: {
  waiting: WaitingPerson[];
  rooms: any[];
  stays: OpenStay[];
  occupants: any[];
  holds: RoomHold[];
  policySettings: any;
}): Map<number, WaitingResult> {
  const { waiting, policySettings } = input;
  const results = new Map<number, WaitingResult>();
  const states = buildRoomStates(input.rooms, input.stays, input.holds);
  // Grows with each bed offered, so the next person is checked against the
  // roommate they would really get.
  const assignments: any[] = input.stays.map((s) => ({
    ...s,
    status: "ACTIVE",
  }));
  const profiles = [...input.occupants];

  for (const { entryId, profile, statusBlock } of waiting) {
    const block = statusBlock ?? contractBlock(profile, policySettings);
    if (block) {
      results.set(entryId, { match: null, block });
      continue;
    }

    const rooms = input.rooms.map((room) => {
      const state = states.get(room.id);
      const capacity = Number(room.capacity) || 1;
      return {
        ...room,
        // The recommender skips a full room; it still learns from it where
        // each department lives.
        currentOccupancy: state ? state.occupancy + state.held : capacity,
      };
    });
    const { scoredRooms } = recommendBestRooms({
      profile,
      rooms,
      assignments,
      profiles,
      policySettings,
    });
    const suitable = scoredRooms.filter(
      ({ room }) =>
        checkPolicyCompliance({
          profile,
          room,
          assignments,
          profiles,
          policySettings,
        }).compliant,
    );
    const needsOverride = (roomId: number) => {
      const s = states.get(roomId)!;
      return (Number(s.room.capacity) || 1) > 1 && s.residents === 1;
    };
    const best =
      suitable.find(({ room }) => !needsOverride(room.id)) ?? suitable[0];
    if (!best) {
      results.set(entryId, { match: null, block: null });
      continue;
    }

    const state = states.get(best.room.id)!;
    const bedNumber = firstFreeBed(state);
    results.set(entryId, {
      block: null,
      match: {
        roomId: state.room.id,
        roomNumber: String(state.room.roomNumber ?? ""),
        buildingName: state.room.buildingName ?? null,
        floorNumber: state.room.floorNumber ?? null,
        bedNumber,
        needsCleaning: isDirtyRoomStatus(state.room.status),
        singleOccupant: needsOverride(state.room.id),
      },
    });

    state.occupancy += 1;
    if (bedNumber) state.takenBeds.add(bedNumber);
    assignments.push({
      roomId: state.room.id,
      profileId: profile.id,
      status: "ACTIVE",
    });
    profiles.push(profile);
    if ((Number(state.room.capacity) || 1) - state.occupancy - state.held <= 0)
      states.delete(state.room.id);
  }
  return results;
}

/**
 * Ends the wait of everyone housed since they were registered, by whatever
 * screen did it. The stay may already be over: they did get a bed.
 */
export async function closeHousedEntries(tenantDb: TenantDb): Promise<void> {
  await tenantDb.execute(sql`
    UPDATE bed_waiting_list w
       SET status = 'HOUSED', closed_at = now(), assignment_id = a.id
      FROM assignments a
     WHERE w.status = 'WAITING'
       AND a.profile_id = w.profile_id
       AND (a.created_at >= w.created_at
            OR upper(a.status) IN ('ACTIVE', 'VACATION', 'OCCUPIED_VACATION'))`);
}

/** Beds kept for people who have not arrived, and rooms guests are using. */
async function loadRoomHolds(
  tenantDb: TenantDb,
  propertyId: number,
): Promise<RoomHold[]> {
  const today = cairoToday();
  const holds: RoomHold[] = [];

  const reservations: any = await tenantDb.execute(sql`
    SELECT room_id, bed_number, notes,
           (bed_number = 'ALL' OR notes LIKE '%[حجز الغرفة بالكامل]%') AS whole_room
      FROM reservations
     WHERE room_id IS NOT NULL
       AND status IN ('UPCOMING', 'CONFIRMED', 'PENDING')
       AND (coalesce(check_out_date, '') = '' OR left(check_out_date, 10) >= ${today})`);
  for (const r of reservations.rows) {
    holds.push({
      roomId: Number(r.room_id),
      beds: r.whole_room ? Infinity : 1,
      bedNumber:
        Number(reservationBed({ bedNumber: r.bed_number, notes: r.notes })) ||
        null,
    });
  }

  // Guests with a room of their own take all of it. Guests in the host's room
  // take a bed each; once checked in, one of them is already in the room's
  // occupancy count.
  const hostings: any = await tenantDb.execute(sql`
    SELECT room_id, hosting_type, guests_count,
           upper(status) IN ('ACTIVE', 'CHECKED_IN') AS arrived
      FROM hostings
     WHERE room_id IS NOT NULL
       AND (upper(status) IN ('ACTIVE', 'CHECKED_IN')
            OR (upper(status) IN ('PENDING', 'APPROVED')
                AND left(expected_to, 10) >= ${today}))`);
  for (const h of hostings.rows) {
    const guests = Math.max(1, Number(h.guests_count) || 1);
    holds.push({
      roomId: Number(h.room_id),
      beds:
        h.hosting_type === "SAME_ROOM"
          ? h.arrived
            ? guests - 1
            : guests
          : Infinity,
    });
  }

  // Requests that picked a room but have no hosting yet.
  const requests: any = await tenantDb.execute(sql`
    SELECT assigned_room_id
      FROM public.hosting_requests
     WHERE assigned_room_id IS NOT NULL
       AND COALESCE(NULLIF(visit_hotel_id, 0), property_id) = ${propertyId}
       AND guest_hosting_id IS NULL
       AND status IN ('in_signing', 'pending', 'approved')
       AND left(to_date::text, 10) >= ${today}`);
  for (const r of requests.rows)
    holds.push({ roomId: Number(r.assigned_room_id), beds: Infinity });

  return holds;
}

export type WaitingRow = {
  entry: typeof bedWaitingListTable.$inferSelect;
  profile: typeof profilesTable.$inferSelect;
} & WaitingResult;

/** The open queue of one property, longest wait first, with its matches. */
export async function loadWaitingList(
  propertyId: number,
): Promise<WaitingRow[]> {
  const loaded = await withTenant(propertyId, async (tenantDb) => {
    // The bell calls this every few seconds: with nobody waiting it must cost
    // one small query.
    const [first] = await tenantDb
      .select({ id: bedWaitingListTable.id })
      .from(bedWaitingListTable)
      .where(eq(bedWaitingListTable.status, "WAITING"))
      .limit(1);
    if (!first) return null;
    await closeHousedEntries(tenantDb);

    const waiting = await tenantDb
      .select({ entry: bedWaitingListTable, profile: profilesTable })
      .from(bedWaitingListTable)
      .innerJoin(
        profilesTable,
        eq(profilesTable.id, bedWaitingListTable.profileId),
      )
      .where(eq(bedWaitingListTable.status, "WAITING"))
      .orderBy(asc(bedWaitingListTable.createdAt), asc(bedWaitingListTable.id));
    if (waiting.length === 0) return null;

    const [policySettings] = await tenantDb
      .select()
      .from(settingsTable)
      .limit(1);
    const rooms = await tenantDb
      .select({
        id: roomsTable.id,
        roomNumber: roomsTable.roomNumber,
        roomType: roomsTable.roomType,
        capacity: roomsTable.capacity,
        currentOccupancy: roomsTable.currentOccupancy,
        status: roomsTable.status,
        gender: roomsTable.gender,
        classification: roomsTable.classification,
        notes: roomsTable.notes,
        isActive: roomsTable.isActive,
        buildingId: roomsTable.buildingId,
        floorId: roomsTable.floorId,
        buildingName: buildingsTable.name,
        floorNumber: floorsTable.floorNumber,
      })
      .from(roomsTable)
      .leftJoin(buildingsTable, eq(buildingsTable.id, roomsTable.buildingId))
      .leftJoin(floorsTable, eq(floorsTable.id, roomsTable.floorId))
      .orderBy(asc(roomsTable.id));
    const openStays: any = await tenantDb.execute(sql`
      SELECT profile_id, room_id, bed_number, is_entire_room
        FROM assignments
       WHERE upper(status) IN ('ACTIVE', 'VACATION', 'OCCUPIED_VACATION')`);
    const stays: OpenStay[] = openStays.rows.map((s: any) => ({
      profileId: Number(s.profile_id),
      roomId: Number(s.room_id),
      bedNumber: s.bed_number == null ? null : Number(s.bed_number),
      isEntireRoom: s.is_entire_room === true,
    }));
    const occupantIds = [...new Set(stays.map((s) => s.profileId))];
    const occupants = occupantIds.length
      ? await tenantDb
          .select({
            id: profilesTable.id,
            profileId: profilesTable.profileId,
            firstName: profilesTable.firstName,
            lastName: profilesTable.lastName,
            gender: profilesTable.gender,
            department: profilesTable.department,
            nationality: profilesTable.nationality,
          })
          .from(profilesTable)
          .where(inArray(profilesTable.id, occupantIds))
      : [];

    return {
      waiting,
      rooms,
      stays,
      occupants,
      holds: await loadRoomHolds(tenantDb, propertyId),
      policySettings: policySettings ?? {},
    };
  });
  if (!loaded) return [];

  const people: WaitingPerson[] = [];
  for (const { entry, profile } of loaded.waiting) {
    const block = await waitingStatusBlock(propertyId, profile);
    people.push({
      entryId: entry.id,
      profile,
      statusBlock: block && { ar: block.error, en: block.errorEn },
    });
  }
  const results = matchWaitingList({ ...loaded, waiting: people });
  return loaded.waiting.map((w) => ({
    ...w,
    ...(results.get(w.entry.id) ?? { match: null, block: null }),
  }));
}

/** Two-part name for a list or an alert. */
export function waitingName(
  p: Pick<
    typeof profilesTable.$inferSelect,
    "firstName" | "lastName" | "firstNameAr" | "lastNameAr" | "profileId"
  >,
): { ar: string; en: string } {
  const join = (...parts: (string | null)[]) =>
    parts
      .map((x) => String(x ?? "").trim())
      .filter(Boolean)
      .join(" ");
  const en = join(p.firstName, p.lastName) || `#${p.profileId}`;
  return { en, ar: join(p.firstNameAr, p.lastNameAr) || en };
}

/** Alerts past this many are folded into one. */
export const MAX_SINGLE_ALERTS = 10;

/**
 * Bell entries for the people a bed is ready for. The id names the person and
 * the room, so an alert already read stays read until the offer changes.
 */
export function waitingBedNotifications(
  rows: WaitingRow[],
  property: { id: number; name?: string; allProperties?: boolean },
) {
  const ready = rows.filter((r) => r.match);
  const hotelAr = property.allProperties ? ` (${property.name})` : "";
  const alerts = ready.slice(0, MAX_SINGLE_ALERTS).map((r) => {
    const m = r.match!;
    const name = waitingName(r.profile);
    const bedAr = m.bedNumber ? ` سرير ${m.bedNumber}` : "";
    const bedEn = m.bedNumber ? `, bed ${m.bedNumber}` : "";
    const buildingAr = m.buildingName ? ` (${m.buildingName})` : "";
    const cleanAr = m.needsCleaning ? " الغرفة محتاجة تنظيف." : "";
    const cleanEn = m.needsCleaning ? " The room needs cleaning." : "";
    return {
      id: `waiting-bed-${property.id}-${r.entry.id}-${m.roomId}`,
      type: "WAITING_BED_READY",
      category: "accommodation",
      priority: "high" as const,
      title: `Bed Available for ${name.en}${hotelAr}`,
      titleAr: `سرير فاضي مناسب لـ ${name.ar}${hotelAr}`,
      description: `Room ${m.roomNumber}${bedEn}${buildingAr} suits ${name.en} (${r.profile.profileId}), who is on the waiting list.${cleanEn}`,
      descriptionAr: `غرفة ${m.roomNumber}${bedAr}${buildingAr} مناسبة لـ ${name.ar} (${r.profile.profileId}) من قائمة الانتظار.${cleanAr}`,
      entityId: r.entry.id,
      entityType: "bed_waiting_list",
      targetUrl: "/accommodation/waiting-list",
      createdAt: new Date().toISOString(),
    };
  });
  const more = ready.length - alerts.length;
  if (more > 0) {
    alerts.push({
      ...alerts[0]!,
      id: `waiting-bed-${property.id}-more-${more}`,
      title: `Beds Available for ${more} More on the Waiting List${hotelAr}`,
      titleAr: `فيه أسرّة مناسبة لـ ${more} كمان من قائمة الانتظار${hotelAr}`,
      description: "Open the waiting list to see who can be housed now.",
      descriptionAr: "افتح قائمة الانتظار لمعرفة من يمكن تسكينه الآن.",
      entityId: 0,
    });
  }
  return alerts;
}
