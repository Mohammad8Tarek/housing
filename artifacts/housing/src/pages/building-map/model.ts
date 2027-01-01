// Pure data model for the interactive building map (/building-map).
//
// Turns the flat buildings / floors / rooms / active-assignments lists into
// one drawable structure per building: floors ordered top → ground, rooms in
// natural room-number order, each room classified into a single map state.
// Kept free of React so it can be unit-tested.
import { toAsciiDigits } from "@workspace/dates";
import { hotelDay } from "@/lib/date-utils";

export type MapRoomState =
  | "vacant"
  | "partial"
  | "full"
  | "checkout_soon"
  | "maintenance";

/** Order used by the legend and the stats. */
export const MAP_ROOM_STATES: MapRoomState[] = [
  "vacant",
  "partial",
  "full",
  "checkout_soon",
  "maintenance",
];

/** A stay that ends within this many days (or is already overdue) is "soon". */
export const CHECKOUT_SOON_DAYS = 7;

const MAINTENANCE_STATUSES = new Set([
  "maintenance",
  "out_of_service",
  "out_of_order",
  "oos",
  "ooo",
]);

export type MapOccupant = {
  assignmentId: number;
  profileId: number | null;
  profileCode: string | null;
  nameEn: string;
  nameAr: string;
  departmentEn: string;
  departmentAr: string;
  jobTitleEn: string;
  jobTitleAr: string;
  bedNumber: number | null;
  isEntireRoom: boolean;
  checkInDate: string | null;
  expectedCheckOutDate: string | null;
  /** Days until the expected check-out (negative = overdue, null = open stay). */
  daysLeft: number | null;
};

export type MapRoom = {
  id: number;
  roomNumber: string;
  buildingId: number;
  floorId: number | null;
  roomType: string;
  gender: string | null;
  capacity: number;
  occupiedBeds: number;
  freeBeds: number;
  rawStatus: string;
  state: MapRoomState;
  occupants: MapOccupant[];
  /** Smallest daysLeft among the occupants, null when no end date is known. */
  soonestDaysLeft: number | null;
};

export type MapFloor = {
  key: string;
  floorId: number | null;
  label: string;
  /** True when the floor was inferred from room numbers (room had no floor). */
  derived: boolean;
  rooms: MapRoom[];
};

export type MapStats = {
  rooms: number;
  beds: number;
  occupiedBeds: number;
  occupancyPct: number;
  /** Residents whose stay ends within CHECKOUT_SOON_DAYS (overdue included). */
  checkoutsSoon: number;
  byState: Record<MapRoomState, number>;
};

export type MapBuilding = {
  id: number;
  nameEn: string;
  nameAr: string;
  /** Top floor first, ground/basement last — the order they are drawn in. */
  floors: MapFloor[];
  stats: MapStats;
};

const norm = (s: unknown) =>
  String(s ?? "")
    .toLowerCase()
    .trim();

/** Whole days from `fromISO` to `toISO` ("YYYY-MM-DD"); null if either is bad. */
export function daysBetween(
  fromISO: string,
  toISO: string | null | undefined,
): number | null {
  if (!toISO) return null;
  const a = Date.parse(`${String(fromISO).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(toISO).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Numeric height of a floor label so floors can be stacked: "G"/"أرضي" → 0,
 * "B2"/"بدروم" → negative, "Roof"/"سطح" → top, otherwise the first number in
 * the label (Arabic-Indic digits included). Unknown labels → null.
 */
export function floorLevel(label: string | null | undefined): number | null {
  const s = toAsciiDigits(norm(label)).replace(/[\s_-]+/g, " ");
  if (!s) return null;
  if (
    /^(g|gf|ground|ground floor|lobby|أرضي|ارضي|الأرضي|الارضي|الدور الأرضي|الدور الارضي)$/.test(
      s,
    )
  )
    return 0;
  const basement = s.match(/^(b|basement|بدروم|البدروم|قبو)\s*(\d*)$/);
  if (basement) return -(Number(basement[2]) || 1);
  if (/^(roof|rooftop|r|سطح|السطح|رووف)$/.test(s)) return 1000;
  const n = s.match(/-?\d+/);
  return n ? Number(n[0]) : null;
}

/** Floor number guessed from a room number: "205" → 2, "1204" → 12, "G05" → 0. */
export function floorFromRoomNumber(roomNumber: string): number | null {
  const s = toAsciiDigits(norm(roomNumber));
  if (/^g\d/.test(s)) return 0;
  const digits = s.match(/\d+/)?.[0];
  if (!digits || digits.length < 3) return null;
  return Number(digits.slice(0, digits.length - 2));
}

export const compareRoomNumbers = (a: string, b: string) =>
  toAsciiDigits(a).localeCompare(toAsciiDigits(b), undefined, {
    numeric: true,
    sensitivity: "base",
  });

function joinName(parts: unknown[]): string {
  return parts
    .map((p) => String(p ?? "").trim())
    .filter(Boolean)
    .join(" ");
}

export function toOccupant(a: any, todayISO: string): MapOccupant {
  const expected = a.expectedCheckOutDate
    ? String(a.expectedCheckOutDate).slice(0, 10)
    : null;
  return {
    assignmentId: Number(a.id),
    profileId: a.profileId != null ? Number(a.profileId) : null,
    profileCode: a.profileCode ?? null,
    nameEn: joinName([a.profileFirstName, a.profileLastName]),
    nameAr: joinName([
      a.profileFirstNameAr,
      a.profileLastNameAr,
      a.profileThirdNameAr,
      a.profileFourthNameAr,
    ]),
    departmentEn: a.profileDepartment ?? "",
    departmentAr: a.profileDepartmentAr ?? "",
    jobTitleEn: a.profileJobTitle ?? "",
    jobTitleAr: a.profileJobTitleAr ?? "",
    bedNumber: a.bedNumber != null ? Number(a.bedNumber) : null,
    isEntireRoom: !!a.isEntireRoom,
    checkInDate: hotelDay(a.checkInDate),
    expectedCheckOutDate: expected,
    daysLeft: daysBetween(todayISO, expected),
  };
}

/**
 * One state per room, in priority order: maintenance, check-out soon, full,
 * partly occupied, vacant. `occupiedBeds` is the number of active stays (or
 * the room's stored occupancy when residents are hidden).
 *
 * Cleaning is deliberately not a map state: the map shows who can be housed
 * where, and the housekeeping screen shows what needs cleaning. The room panel
 * still shows the room's own status.
 */
export function classifyRoom(input: {
  status: string | null | undefined;
  capacity: number;
  occupiedBeds: number;
  entireRoom: boolean;
  soonestDaysLeft: number | null;
}): MapRoomState {
  const s = norm(input.status);
  if (MAINTENANCE_STATUSES.has(s)) return "maintenance";
  const occupied = input.occupiedBeds > 0;
  if (
    occupied &&
    input.soonestDaysLeft != null &&
    input.soonestDaysLeft <= CHECKOUT_SOON_DAYS
  )
    return "checkout_soon";
  if (
    input.entireRoom ||
    (occupied && input.occupiedBeds >= Math.max(1, input.capacity))
  )
    return "full";
  if (occupied) return "partial";
  return "vacant";
}

export function emptyStats(): MapStats {
  return {
    rooms: 0,
    beds: 0,
    occupiedBeds: 0,
    occupancyPct: 0,
    checkoutsSoon: 0,
    byState: {
      vacant: 0,
      partial: 0,
      full: 0,
      checkout_soon: 0,
      maintenance: 0,
    },
  };
}

export function computeStats(rooms: MapRoom[]): MapStats {
  const stats = emptyStats();
  for (const r of rooms) {
    stats.rooms += 1;
    stats.beds += r.capacity;
    stats.occupiedBeds += Math.min(r.occupiedBeds, r.capacity);
    stats.byState[r.state] += 1;
    stats.checkoutsSoon += r.occupants.filter(
      (o) => o.daysLeft != null && o.daysLeft <= CHECKOUT_SOON_DAYS,
    ).length;
  }
  stats.occupancyPct =
    stats.beds > 0 ? Math.round((stats.occupiedBeds / stats.beds) * 100) : 0;
  return stats;
}

export function mergeStats(list: MapStats[]): MapStats {
  const out = emptyStats();
  for (const s of list) {
    out.rooms += s.rooms;
    out.beds += s.beds;
    out.occupiedBeds += s.occupiedBeds;
    out.checkoutsSoon += s.checkoutsSoon;
    for (const k of MAP_ROOM_STATES) out.byState[k] += s.byState[k];
  }
  out.occupancyPct =
    out.beds > 0 ? Math.round((out.occupiedBeds / out.beds) * 100) : 0;
  return out;
}

type BuildInput = {
  buildings: any[];
  floors: any[];
  rooms: any[];
  /** Active stays; pass null when the viewer can't see residents. */
  assignments: any[] | null;
  todayISO: string;
};

/** Builds the drawable model for every building, ordered by name. */
export function buildBuildingMap({
  buildings,
  floors,
  rooms,
  assignments,
  todayISO,
}: BuildInput): MapBuilding[] {
  const residentsKnown = Array.isArray(assignments);
  const byRoom = new Map<number, MapOccupant[]>();
  for (const a of assignments ?? []) {
    if (norm(a.status) && norm(a.status) !== "active") continue;
    const roomId = Number(a.roomId);
    const list = byRoom.get(roomId) ?? [];
    list.push(toOccupant(a, todayISO));
    byRoom.set(roomId, list);
  }

  const floorsById = new Map<number, any>();
  for (const f of floors) floorsById.set(Number(f.id), f);

  const mapRooms: MapRoom[] = [];
  for (const r of rooms) {
    if (r.isActive === false) continue;
    const occupants = (byRoom.get(Number(r.id)) ?? []).sort(
      (x, y) => (x.bedNumber ?? 99) - (y.bedNumber ?? 99),
    );
    const capacity = Math.max(1, Number(r.capacity) || 1);
    const occupiedBeds = residentsKnown
      ? occupants.length
      : Math.max(0, Number(r.currentOccupancy) || 0);
    const entireRoom = occupants.some((o) => o.isEntireRoom);
    const days = occupants
      .map((o) => o.daysLeft)
      .filter((d): d is number => d != null);
    const soonestDaysLeft = days.length ? Math.min(...days) : null;
    const usedBeds = entireRoom ? capacity : Math.min(occupiedBeds, capacity);
    mapRooms.push({
      id: Number(r.id),
      roomNumber: String(r.roomNumber ?? ""),
      buildingId: Number(r.buildingId),
      floorId: r.floorId != null ? Number(r.floorId) : null,
      roomType: r.roomType ?? "",
      gender: r.gender ?? null,
      capacity,
      occupiedBeds: usedBeds,
      freeBeds: Math.max(0, capacity - usedBeds),
      rawStatus: norm(r.status),
      state: classifyRoom({
        status: r.status,
        capacity,
        occupiedBeds,
        entireRoom,
        soonestDaysLeft,
      }),
      occupants,
      soonestDaysLeft,
    });
  }

  const result: MapBuilding[] = [];
  for (const b of buildings) {
    const bId = Number(b.id);
    const bRooms = mapRooms.filter((r) => r.buildingId === bId);
    const floorMap = new Map<string, MapFloor & { level: number | null }>();

    for (const f of floors) {
      if (Number(f.buildingId) !== bId) continue;
      floorMap.set(`f${f.id}`, {
        key: `f${f.id}`,
        floorId: Number(f.id),
        label: String(f.floorNumber ?? ""),
        derived: false,
        level: floorLevel(f.floorNumber),
        rooms: [],
      });
    }
    for (const room of bRooms) {
      const f = room.floorId != null ? floorsById.get(room.floorId) : null;
      if (f && Number(f.buildingId) === bId) {
        floorMap.get(`f${f.id}`)!.rooms.push(room);
        continue;
      }
      // Room points at no floor of this building: place it by room number.
      const level = floorFromRoomNumber(room.roomNumber);
      const key = `d${level ?? "x"}`;
      if (!floorMap.has(key)) {
        floorMap.set(key, {
          key,
          floorId: null,
          label: level != null ? String(level) : "",
          derived: true,
          level,
          rooms: [],
        });
      }
      floorMap.get(key)!.rooms.push(room);
    }

    const ordered = [...floorMap.values()].sort((x, y) => {
      if (x.level != null && y.level != null && x.level !== y.level)
        return y.level - x.level;
      if (x.level == null && y.level != null) return 1;
      if (y.level == null && x.level != null) return -1;
      return compareRoomNumbers(y.label, x.label);
    });
    const outFloors: MapFloor[] = ordered.map(({ level: _l, ...f }) => ({
      ...f,
      rooms: f.rooms.sort((x, y) =>
        compareRoomNumbers(x.roomNumber, y.roomNumber),
      ),
    }));

    result.push({
      id: bId,
      nameEn: String(b.name ?? ""),
      nameAr: String(b.nameAr || b.name || ""),
      floors: outFloors,
      stats: computeStats(bRooms),
    });
  }

  return result.sort((x, y) => compareRoomNumbers(x.nameEn, y.nameEn));
}

/**
 * The resident's profile id when their profile can be opened, else null.
 *
 * A stay whose profile is not in this property comes back with no name and no
 * staff code. Its id must not be linked: ids are per property, so the same
 * number can be someone else's profile elsewhere.
 */
export function linkableProfileId(o: MapOccupant): number | null {
  if (!o.profileId) return null;
  return o.nameEn || o.nameAr || o.profileCode ? o.profileId : null;
}

/** A permission limited to some properties applies only in those. */
export function scopeCoversProperty(
  scopes: Record<string, number[]> | null | undefined,
  module: string,
  action: string,
  propertyId: number | null,
): boolean {
  const scope =
    scopes?.[`${module}.${action}`] ?? scopes?.[`${module}:${action}`];
  if (!scope || scope.length === 0) return true;
  return propertyId != null && scope.includes(propertyId);
}

/** Room id from the map's own address (?room=12), null when absent or bad. */
export function roomIdFromSearch(search: string): number | null {
  const n = Number(new URLSearchParams(search).get("room"));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Room number, resident name, staff code or department contains the query. */
export function roomMatchesQuery(room: MapRoom, query: string): boolean {
  const q = toAsciiDigits(norm(query));
  if (!q) return true;
  if (toAsciiDigits(norm(room.roomNumber)).includes(q)) return true;
  return room.occupants.some((o) =>
    [o.nameEn, o.nameAr, o.profileCode, o.departmentEn, o.departmentAr].some(
      (v) => toAsciiDigits(norm(v)).includes(q),
    ),
  );
}
