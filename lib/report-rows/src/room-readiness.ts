// Room readiness, counted one way for every screen (Housing page, hotel
// dashboard, All Properties). Each room is in exactly one group, so the groups
// always add up to the number of rooms.

export interface ReadinessRoom {
  id: number;
  status?: string | null;
  currentOccupancy?: number | null;
}

export interface RoomReadiness {
  total: number;
  /** Vacant and clean: someone can be housed in it now. */
  ready: number;
  /** Someone lives in it, clean or not. */
  occupied: number;
  /** Vacant, waiting for housekeeping. */
  dirty: number;
  /** Out of use. */
  maintenance: number;
  /** Of `occupied`, the rooms that also wait for housekeeping. */
  occupiedDirty: number;
  /** `ready` as a whole percentage of `total` (0 with no rooms). */
  rate: number;
}

const MAINTENANCE_STATUSES = [
  "maintenance",
  "out_of_service",
  "out_of_order",
  "ooo",
  "oos",
];

const norm = (status: string | null | undefined): string =>
  String(status ?? "")
    .trim()
    .toLowerCase() || "available";

/** True when a room is out of use, whatever the spelling of its status. */
export function isMaintenanceRoomStatus(
  status: string | null | undefined,
): boolean {
  return MAINTENANCE_STATUSES.includes(norm(status));
}

/** True when a room waits for housekeeping, lived in or not. */
export function roomNeedsCleaning(status: string | null | undefined): boolean {
  const s = norm(status);
  return s.endsWith("dirty") || s === "in_cleaning";
}

export const readinessRate = (ready: number, total: number): number =>
  total > 0 ? Math.round((ready / total) * 100) : 0;

/**
 * @param residentsByRoom active stays per room id. A room also counts as
 *   occupied by its own occupancy or status (hosted guests have no stay row).
 */
export function roomReadiness(
  rooms: readonly ReadinessRoom[],
  residentsByRoom: ReadonlyMap<number, number>,
): RoomReadiness {
  let ready = 0;
  let occupied = 0;
  let dirty = 0;
  let maintenance = 0;
  let occupiedDirty = 0;
  for (const room of rooms) {
    const status = norm(room.status);
    const residents = Math.max(
      Number(room.currentOccupancy) || 0,
      residentsByRoom.get(room.id) ?? 0,
    );
    if (isMaintenanceRoomStatus(status)) {
      maintenance++;
    } else if (residents > 0 || status.startsWith("occupied")) {
      occupied++;
      if (status.endsWith("dirty")) occupiedDirty++;
    } else if (status === "dirty" || status === "in_cleaning") {
      dirty++;
    } else {
      // available, inspected and the older room_vacant / bed_vacant spellings
      ready++;
    }
  }
  return {
    total: rooms.length,
    ready,
    occupied,
    dirty,
    maintenance,
    occupiedDirty,
    rate: readinessRate(ready, rooms.length),
  };
}
