// Fallback host / room details for guest hostings whose stored references no
// longer resolve in the property's own schema.
//
// A hosting stores `profile_id` and `room_id` as ids of the tenant schema it
// lives in (the tenant tables carry no foreign keys). Two kinds of rows lose
// those links:
//   1. The host's profile row was deleted (e.g. profiles re-imported under new
//      ids), so `profile_id` points at nothing.
//   2. Legacy hostings created from a hosting request whose visit hotel is a
//      different property were written into the requesting property's schema
//      while `room_id` came from the visit hotel's schema.
// When a hosting was created from a hosting request, public.hosting_requests
// still holds the host's name, clock number and the visit hotel, so the list
// can show who the host was and which room (in which hotel) was used instead of
// a bare "#id".
import { pool } from "@workspace/db";
import { logger } from "./logger.js";
import { safeSchemaName } from "./pg-ident.js";

export interface HostingRef {
  id: number;
  profileId: number | null;
  roomId: number | null;
  expectedFrom: string | null;
  /** The profile join in the hosting's own schema found a row. */
  hasProfile: boolean;
  /** The room join in the hosting's own schema found a row. */
  hasRoom: boolean;
}

export interface LinkedRequestRow {
  id: number;
  request_number: string | null;
  property_id: number;
  visit_hotel_id: number | null;
  guest_hosting_id: number | null;
  profile_name: string | null;
  clock_number: string | null;
  department: string | null;
  position: string | null;
  assigned_room_id: number | null;
  from_date: string | Date | null;
}

export interface ExternalRoom {
  id: number;
  roomNumber: string | null;
  roomType: string | null;
  capacity: number | null;
  buildingName: string | null;
  floorNumber: string | null;
  propertyId: number;
  propertyName: string | null;
}

export interface HostingFallback {
  /** The host's name as recorded on the hosting request. */
  hostName: string | null;
  hostClockNumber: string | null;
  hostDepartment: string | null;
  hostJobTitle: string | null;
  hostingRequestId: number | null;
  hostingRequestNumber: string | null;
  /** The host's current profile in this property, found by clock number. */
  profile: Record<string, any> | null;
  /** The room, when it belongs to another property (the visit hotel). */
  externalRoom: ExternalRoom | null;
}

const DAY_MS = 86_400_000;

function dayValue(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isNaN(t) ? null : t;
  }
  // Compare calendar days: "2026-09-17", "2026-09-17T00:00:00.000+03:00" and
  // the UTC rendering of a local midnight all land within a day of each other.
  const t = new Date(String(value)).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * The hosting request a hosting was created from. `guest_hosting_id` is an id
 * in some tenant schema, so a candidate must belong to this property (as its
 * visit hotel, or — for legacy rows — as the requesting property) and start on
 * the hosting's start date (±1 day for time-zone rendering).
 */
export function pickLinkedRequest(
  hosting: Pick<HostingRef, "id" | "expectedFrom">,
  candidates: readonly LinkedRequestRow[],
  propertyId: number,
): LinkedRequestRow | null {
  const from = dayValue(hosting.expectedFrom);
  const matches = candidates.filter((r) => {
    if (Number(r.guest_hosting_id) !== Number(hosting.id)) return false;
    const target = Number(r.visit_hotel_id || r.property_id);
    if (target !== propertyId && Number(r.property_id) !== propertyId)
      return false;
    const reqFrom = dayValue(r.from_date);
    if (from != null && reqFrom != null && Math.abs(from - reqFrom) > DAY_MS)
      return false;
    return true;
  });
  if (matches.length === 0) return null;
  return (
    matches.find(
      (r) => Number(r.visit_hotel_id || r.property_id) === propertyId,
    ) ?? matches[0]
  );
}

/** True when the hosting needs fallback data at all. */
export function needsFallback(h: HostingRef): boolean {
  return !h.hasProfile || (h.roomId != null && !h.hasRoom);
}

/**
 * Fallback details for hostings whose profile or room did not resolve.
 * `loadProfilesByClock` returns this property's profiles whose clock number
 * (profiles.profile_id) is in the list. Never throws: on any lookup error the
 * hostings simply get no fallback.
 */
export async function resolveHostingFallbacks(
  propertyId: number,
  hostings: readonly HostingRef[],
  loadProfilesByClock: (clockNumbers: string[]) => Promise<any[]>,
): Promise<Map<number, HostingFallback>> {
  const out = new Map<number, HostingFallback>();
  const pending = hostings.filter(needsFallback);
  if (pending.length === 0) return out;

  try {
    const reqRes = await pool.query(
      `SELECT id, request_number, property_id, visit_hotel_id, guest_hosting_id,
              profile_name, clock_number, department, "position",
              assigned_room_id, from_date
         FROM public.hosting_requests
        WHERE guest_hosting_id = ANY($1::int[])
          AND (property_id = $2 OR visit_hotel_id = $2)`,
      [pending.map((h) => h.id), propertyId],
    );
    const candidates = reqRes.rows as LinkedRequestRow[];

    const linked = new Map<number, LinkedRequestRow>();
    for (const h of pending) {
      const r = pickLinkedRequest(h, candidates, propertyId);
      if (r) linked.set(h.id, r);
    }

    // Host: the current profile with the same clock number, if any.
    const clocks = [
      ...new Set(
        pending
          .filter((h) => !h.hasProfile)
          .map((h) => linked.get(h.id)?.clock_number?.trim())
          .filter((c): c is string => !!c),
      ),
    ];
    const byClock = new Map<string, any>();
    if (clocks.length > 0) {
      for (const p of await loadProfilesByClock(clocks)) {
        const key = String(p.profileId ?? "").trim();
        if (key && !byClock.has(key)) byClock.set(key, p);
      }
    }

    // Room: rooms that live in the visit hotel's schema.
    const externalWanted = new Map<number, Set<number>>();
    for (const h of pending) {
      const r = linked.get(h.id);
      if (!r || h.hasRoom || h.roomId == null) continue;
      const target = Number(r.visit_hotel_id || r.property_id);
      if (target === propertyId) continue;
      if (Number(r.assigned_room_id) !== Number(h.roomId)) continue;
      const set = externalWanted.get(target) ?? new Set<number>();
      set.add(Number(h.roomId));
      externalWanted.set(target, set);
    }
    const externalRooms = new Map<string, ExternalRoom>();
    if (externalWanted.size > 0) {
      const propRes = await pool.query(
        `SELECT id, schema_name, display_name, name
           FROM public.properties WHERE id = ANY($1::int[])`,
        [[...externalWanted.keys()]],
      );
      for (const prop of propRes.rows) {
        const roomIds = externalWanted.get(Number(prop.id));
        if (!roomIds || !prop.schema_name) continue;
        const schema = safeSchemaName(prop.schema_name);
        const roomRes = await pool.query(
          `SELECT r.id, r.room_number, r.room_type, r.capacity,
                  b.name AS building_name, f.floor_number
             FROM "${schema}".rooms r
             LEFT JOIN "${schema}".buildings b ON b.id = r.building_id
             LEFT JOIN "${schema}".floors f ON f.id = r.floor_id
            WHERE r.id = ANY($1::int[])`,
          [[...roomIds]],
        );
        const propertyName =
          String(prop.display_name || prop.name || "").trim() || null;
        for (const room of roomRes.rows) {
          externalRooms.set(`${prop.id}:${room.id}`, {
            id: Number(room.id),
            roomNumber: room.room_number ?? null,
            roomType: room.room_type ?? null,
            capacity: room.capacity ?? null,
            buildingName: room.building_name ?? null,
            floorNumber: room.floor_number ?? null,
            propertyId: Number(prop.id),
            propertyName,
          });
        }
      }
    }

    for (const h of pending) {
      const r = linked.get(h.id);
      if (!r) continue;
      const clock = r.clock_number?.trim() || null;
      const target = Number(r.visit_hotel_id || r.property_id);
      out.set(h.id, {
        hostName: r.profile_name?.trim() || null,
        hostClockNumber: clock,
        hostDepartment: r.department ?? null,
        hostJobTitle: r.position ?? null,
        hostingRequestId: Number(r.id),
        hostingRequestNumber: r.request_number ?? null,
        profile: !h.hasProfile && clock ? (byClock.get(clock) ?? null) : null,
        externalRoom:
          !h.hasRoom && h.roomId != null
            ? (externalRooms.get(`${target}:${h.roomId}`) ?? null)
            : null,
      });
    }
  } catch (err) {
    logger.warn({ err }, "[Hostings] fallback host/room lookup failed");
  }
  return out;
}

/**
 * Fields added to a hosting in API responses. `hostProfileMissing` is true
 * when neither the stored profile id nor the request's clock number resolves
 * to a profile of this property.
 */
export function fallbackFields(
  hasProfile: boolean,
  fb: HostingFallback | undefined,
) {
  return {
    hostName: fb?.hostName ?? null,
    hostClockNumber: fb?.hostClockNumber ?? null,
    hostDepartment: fb?.hostDepartment ?? null,
    hostJobTitle: fb?.hostJobTitle ?? null,
    hostingRequestId: fb?.hostingRequestId ?? null,
    hostingRequestNumber: fb?.hostingRequestNumber ?? null,
    hostProfileMissing: !hasProfile && !fb?.profile,
    externalRoom: fb?.externalRoom ?? null,
  };
}
