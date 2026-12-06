// Report row builders — planning / analytics summaries:
//   available_beds   — free beds ready for assignment, grouped by building + gender policy
//   monthly_movement — check-ins vs check-outs per month (net change)
//   stay_duration    — current residents bucketed by length of stay
import { comparableDate } from "./context";
import type { ReportProcessorContext } from "./context";
import { matchesRoomType, matchesGender } from "./context";

const OUT_OF_SERVICE = new Set([
  "maintenance",
  "out_of_service",
  "out_of_order",
  "oos",
  "ooo",
]);

const isFullLock = (a: any): boolean =>
  Boolean(
    a.isEntireRoom ||
    a.is_entire_room ||
    a.notes?.includes("[حجز الغرفة بالكامل]") ||
    a.notes?.includes("[تسكين الغرفة بالكامل]"),
  );

function genderBucket(room: any, occGenders: Set<string> | undefined): string {
  const rawGen = String(room.gender || room.genderPolicy || "")
    .trim()
    .toLowerCase();
  const isFemalePolicy =
    rawGen.includes("female") ||
    rawGen === "f" ||
    rawGen.includes("إناث") ||
    rawGen.includes("انثى") ||
    rawGen.includes("بنات") ||
    rawGen.includes("أنثى");
  const isMalePolicy =
    (rawGen.includes("male") && !rawGen.includes("fe")) ||
    rawGen === "m" ||
    rawGen.includes("ذكور") ||
    rawGen.includes("ذكر");
  if (isFemalePolicy) return "F";
  if (isMalePolicy) return "M";
  const hasMale = occGenders?.has("M");
  const hasFemale = occGenders?.has("F");
  if (hasFemale && !hasMale) return "F";
  if (hasMale && !hasFemale) return "M";
  return "MIXED";
}

function genderLabel(bucket: string, ar: boolean): string {
  if (bucket === "F") return ar ? "إناث" : "Female";
  if (bucket === "M") return ar ? "ذكور" : "Male";
  return ar ? "متاح للجميع / مختلط" : "Any / Mixed";
}

// 1) AVAILABLE BEDS — free capacity summary (الأسرّة الشاغرة المتاحة للتسكين)
export function processAvailableBeds(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    rooms,
    assignments,
    empMap,
    buildingMap,
    filterBuilding,
    filterFloor,
    filterRoomType,
    filterGender,
    filteredBuildingIds,
    filteredFloorIds,
    applySearchAndDate,
  } = ctx;

  const bedsByRoom = new Map<number, Set<number>>();
  const occupantsByRoom = new Map<number, number>();
  const fullLockRooms = new Set<number>();
  const occGendersByRoom = new Map<number, Set<string>>();

  assignments
    .filter((a: any) => String(a.status || "").toLowerCase() === "active")
    .forEach((a: any) => {
      if (!bedsByRoom.has(a.roomId)) bedsByRoom.set(a.roomId, new Set());
      occupantsByRoom.set(a.roomId, (occupantsByRoom.get(a.roomId) ?? 0) + 1);
      if (isFullLock(a)) fullLockRooms.add(a.roomId);
      if (a.bedNumber != null) bedsByRoom.get(a.roomId)!.add(a.bedNumber);
      const emp = empMap[a.profileId] || {};
      const g = String(emp.gender || a.profileGender || a.gender || "")
        .toUpperCase()
        .trim();
      if (g === "M" || g === "F") {
        if (!occGendersByRoom.has(a.roomId))
          occGendersByRoom.set(a.roomId, new Set());
        occGendersByRoom.get(a.roomId)!.add(g);
      }
    });

  // building|bucket -> aggregate
  const agg = new Map<
    string,
    {
      buildingId: any;
      buildingName: string;
      bucket: string;
      freeRooms: number;
      freeBeds: number;
      fullyVacant: number;
    }
  >();

  for (const r of rooms) {
    const status = String(r.status || "")
      .toLowerCase()
      .trim();
    if (OUT_OF_SERVICE.has(status)) continue;
    if (fullLockRooms.has(r.id)) continue;
    const cap = r.capacity || 1;
    // Occupancy from the ACTUAL active assignments (distinct beds, or the raw
    // occupant count when beds carry no number). The stored currentOccupancy
    // counter is only a fallback for rooms that have no assignment rows at all,
    // so a stale/inflated counter can never hide genuinely free beds.
    const beds = bedsByRoom.get(r.id)?.size ?? 0;
    const occupants = occupantsByRoom.get(r.id) ?? 0;
    const activeOcc = Math.max(beds, occupants);
    const occ = Math.min(
      cap,
      activeOcc > 0 ? activeOcc : r.currentOccupancy || 0,
    );
    const freeBeds = Math.max(0, cap - occ);
    if (freeBeds <= 0) continue;

    if (
      filterBuilding !== "all" &&
      filterBuilding &&
      !filteredBuildingIds.has(Number(r.buildingId))
    )
      continue;
    if (
      filterFloor !== "all" &&
      filterFloor &&
      !filteredFloorIds.has(Number(r.floorId))
    )
      continue;
    if (
      filterRoomType !== "all" &&
      filterRoomType &&
      !matchesRoomType(r, filterRoomType)
    )
      continue;

    const bucket = genderBucket(r, occGendersByRoom.get(r.id));
    if (filterGender === "M" && bucket === "F") continue;
    if (filterGender === "F" && bucket === "M") continue;

    const key = `${r.buildingId}|${bucket}`;
    const g =
      agg.get(key) ||
      ({
        buildingId: r.buildingId,
        buildingName: buildingMap[r.buildingId] || "—",
        bucket,
        freeRooms: 0,
        freeBeds: 0,
        fullyVacant: 0,
      } as any);
    g.freeRooms++;
    g.freeBeds += freeBeds;
    if (occ === 0) g.fullyVacant++;
    agg.set(key, g);
  }

  const order: Record<string, number> = { M: 0, F: 1, MIXED: 2 };
  const list = [...agg.values()]
    .map((g) => ({
      id: `${g.buildingId}-${g.bucket}`,
      buildingName: g.buildingName,
      genderPolicy: genderLabel(g.bucket, ar),
      bucket: g.bucket,
      freeRooms: g.freeRooms,
      freeBeds: g.freeBeds,
      fullyVacantRooms: g.fullyVacant,
    }))
    .sort(
      (a, b) =>
        a.buildingName.localeCompare(b.buildingName) ||
        (order[a.bucket] ?? 9) - (order[b.bucket] ?? 9),
    );

  return applySearchAndDate(list, undefined, (r) => [
    r.buildingName,
    r.genderPolicy,
  ]);
}

// 2) MONTHLY MOVEMENT — check-ins vs check-outs (حركة الموظفين الشهرية)
export function processMonthlyMovement(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    assignments,
    roomMap,
    filterBuilding,
    filterFloor,
    filteredBuildingIds,
    filteredFloorIds,
    dateFrom,
    dateTo,
    applySearchAndDate,
  } = ctx;

  const inRange = (iso: string): boolean => {
    if (!iso) return false;
    if (dateFrom && iso < dateFrom) return false;
    if (dateTo && iso > dateTo) return false;
    return true;
  };

  const roomPasses = (roomId: any): boolean => {
    if (filterBuilding === "all" && filterFloor === "all") return true;
    const room = roomMap[roomId];
    if (!room) return filterBuilding === "all" && filterFloor === "all";
    if (
      filterBuilding !== "all" &&
      filterBuilding &&
      !filteredBuildingIds.has(Number(room.buildingId))
    )
      return false;
    if (
      filterFloor !== "all" &&
      filterFloor &&
      !filteredFloorIds.has(Number(room.floorId))
    )
      return false;
    return true;
  };

  const months = new Map<string, { in: number; out: number }>();
  const bump = (key: string, field: "in" | "out") => {
    const m = months.get(key) || { in: 0, out: 0 };
    m[field]++;
    months.set(key, m);
  };

  for (const a of assignments) {
    if (!roomPasses(a.roomId)) continue;
    const ci = comparableDate(a.checkInDate);
    if (ci && inRange(ci)) bump(ci.slice(0, 7), "in");
    const co = comparableDate(a.checkOutDate);
    if (co && inRange(co)) bump(co.slice(0, 7), "out");
  }

  const list = [...months.entries()]
    .map(([key, v]) => {
      const [y, m] = key.split("-");
      return {
        id: key,
        monthKey: key,
        month: `${m}/${y}`,
        checkIns: v.in,
        checkOuts: v.out,
        net: v.in - v.out,
      };
    })
    .sort((a, b) => b.monthKey.localeCompare(a.monthKey));

  return applySearchAndDate(list, undefined, (r) => [r.month]);
}

// 3) STAY DURATION — current residents bucketed by tenure (توزيع مدة الإقامة)
const STAY_BUCKETS: {
  key: number;
  ar: string;
  en: string;
  test: (d: number) => boolean;
}[] = [
  { key: 0, ar: "أقل من شهر", en: "Under 1 month", test: (d) => d < 30 },
  {
    key: 1,
    ar: "1 - 3 أشهر",
    en: "1 - 3 months",
    test: (d) => d >= 30 && d < 90,
  },
  {
    key: 2,
    ar: "3 - 6 أشهر",
    en: "3 - 6 months",
    test: (d) => d >= 90 && d < 180,
  },
  {
    key: 3,
    ar: "6 - 12 شهر",
    en: "6 - 12 months",
    test: (d) => d >= 180 && d < 365,
  },
  { key: 4, ar: "أكثر من سنة", en: "Over 1 year", test: (d) => d >= 365 },
];

export function processStayDuration(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    assignments,
    empMap,
    roomMap,
    filterBuilding,
    filterFloor,
    filterDepartment,
    filterGender,
    filterNationality,
    filteredBuildingIds,
    filteredFloorIds,
    applySearchAndDate,
  } = ctx;

  const today = new Date();
  const todayMs = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );

  const counts = [0, 0, 0, 0, 0];
  const dayTotals = [0, 0, 0, 0, 0];
  let total = 0;

  for (const a of assignments) {
    const st = String(a.status || "").toLowerCase();
    if (st !== "active" && st !== "vacation") continue;
    const ci = comparableDate(a.checkInDate);
    if (!ci) continue;

    const room = roomMap[a.roomId];
    if (
      filterBuilding !== "all" &&
      filterBuilding &&
      !filteredBuildingIds.has(Number(room?.buildingId))
    )
      continue;
    if (
      filterFloor !== "all" &&
      filterFloor &&
      !filteredFloorIds.has(Number(room?.floorId))
    )
      continue;

    const emp = empMap[a.profileId] || {};
    if (
      filterDepartment !== "all" &&
      filterDepartment &&
      emp.department !== filterDepartment
    )
      continue;
    if (
      filterGender !== "all" &&
      filterGender &&
      !matchesGender(emp.gender, filterGender)
    )
      continue;
    if (
      filterNationality !== "all" &&
      filterNationality &&
      emp.nationality !== filterNationality
    )
      continue;

    const [y, m, d] = ci.split("-").map(Number);
    const ciMs = Date.UTC(y, (m || 1) - 1, d || 1);
    const days = Math.max(0, Math.floor((todayMs - ciMs) / 86400000));
    const bucket = STAY_BUCKETS.find((b) => b.test(days)) || STAY_BUCKETS[0];
    counts[bucket.key]++;
    dayTotals[bucket.key] += days;
    total++;
  }

  const list = STAY_BUCKETS.map((b) => ({
    id: b.key,
    bucketKey: b.key,
    bucketLabel: ar ? b.ar : b.en,
    count: counts[b.key],
    percentage: total > 0 ? Math.round((counts[b.key] / total) * 1000) / 10 : 0,
    avgDays:
      counts[b.key] > 0 ? Math.round(dayTotals[b.key] / counts[b.key]) : 0,
  }));

  return applySearchAndDate(list, undefined, (r) => [r.bucketLabel]);
}
