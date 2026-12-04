// Report row builders — operational room/HR reports:
//   out_of_service   — rooms taken out of service / order (lost capacity)
//   problem_rooms    — rooms ranked by maintenance ticket volume
//   awaiting_housing — active employees with no current accommodation
import { formatDate } from "../date-utils";
import {
  getProfileDisplayName,
  getProfileDisplayJobTitle,
  getProfileDisplayDepartment,
} from "../profile-display-utils";
import { formatNationality } from "../countries";
import {
  translateRoomType,
  translateMaintenanceCategory,
} from "../value-translators";
import type { ReportProcessorContext } from "./context";
import { matchesRoomType, matchesGender } from "./context";

const OUT_OF_SERVICE = new Set(["out_of_service", "out_of_order"]);

const floorName = (floorMap: any, floorId: any): string =>
  floorId ? floorMap[floorId] || `Floor ${floorId}` : "—";

// 1) OUT-OF-SERVICE ROOMS (الغرف خارج الخدمة)
export function processOutOfServiceRooms(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    rooms,
    buildingMap,
    floorMap,
    filterBuilding,
    filterFloor,
    filterRoomType,
    filteredBuildingIds,
    filteredFloorIds,
    applySearchAndDate,
  } = ctx;
  const list = rooms
    .filter((r: any) => {
      if (!OUT_OF_SERVICE.has(String(r.status || "").toLowerCase()))
        return false;
      if (
        filterBuilding !== "all" &&
        filterBuilding &&
        !filteredBuildingIds.has(Number(r.buildingId))
      )
        return false;
      if (
        filterFloor !== "all" &&
        filterFloor &&
        !filteredFloorIds.has(Number(r.floorId))
      )
        return false;
      if (
        filterRoomType !== "all" &&
        filterRoomType &&
        !matchesRoomType(r, filterRoomType)
      )
        return false;
      return true;
    })
    .map((r: any) => {
      const oos = String(r.status || "").toLowerCase() === "out_of_order";
      return {
        id: r.id,
        roomNumber: r.roomNumber,
        buildingName: buildingMap[r.buildingId] || "—",
        floorName: floorName(floorMap, r.floorId),
        roomType: ar ? translateRoomType(r.roomType, true) : r.roomType || "—",
        lostBeds: r.capacity || 0,
        rawStatus: oos ? "out_of_order" : "out_of_service",
        statusLabel: oos
          ? ar
            ? "خارج الخدمة (عطل)"
            : "Out of Order"
          : ar
            ? "خارج الخدمة (صيانة)"
            : "Out of Service",
        reason: r.notes || "—",
        lastUpdated: formatDate(r.updatedAt, "—"),
      };
    })
    .sort(
      (a: any, b: any) =>
        a.buildingName.localeCompare(b.buildingName) ||
        String(a.roomNumber).localeCompare(String(b.roomNumber)),
    );
  return applySearchAndDate(list, undefined, (r) => [
    r.roomNumber,
    r.buildingName,
    r.floorName,
    r.roomType,
    r.reason,
    r.statusLabel,
  ]);
}

// 2) PROBLEM ROOMS — recurring maintenance (الغرف كثيرة الأعطال)
export function processProblemRooms(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    maintenance,
    roomMap,
    buildingMap,
    floorMap,
    filterBuilding,
    filterFloor,
    filteredBuildingIds,
    filteredFloorIds,
    dateFrom,
    dateTo,
    applySearchAndDate,
  } = ctx;

  const byRoom = new Map<
    number,
    {
      room: any;
      total: number;
      open: number;
      last: string;
      categories: Record<string, number>;
    }
  >();

  for (const m of maintenance) {
    if (!m.roomId) continue;
    const room = roomMap[m.roomId];
    if (!room) continue;
    if (
      filterBuilding !== "all" &&
      filterBuilding &&
      !filteredBuildingIds.has(Number(room.buildingId))
    )
      continue;
    if (
      filterFloor !== "all" &&
      filterFloor &&
      !filteredFloorIds.has(Number(room.floorId))
    )
      continue;
    const iso = m.reportedAt ? String(m.reportedAt).slice(0, 10) : "";
    if (dateFrom && (!iso || iso < dateFrom)) continue;
    if (dateTo && (!iso || iso > dateTo)) continue;

    const g =
      byRoom.get(m.roomId) ||
      ({ room, total: 0, open: 0, last: "", categories: {} } as any);
    g.total++;
    const st = String(m.status || "").toLowerCase();
    if (st === "open" || st === "in_progress" || st === "pending") g.open++;
    if (iso && iso > g.last) g.last = iso;
    const cat = m.category || "maintenance";
    g.categories[cat] = (g.categories[cat] || 0) + 1;
    byRoom.set(m.roomId, g);
  }

  const list = [...byRoom.values()]
    .map((g) => {
      const room = g.room;
      const topCat =
        Object.entries(g.categories).sort((a, b) => b[1] - a[1])[0]?.[0] ||
        "maintenance";
      return {
        id: room.id,
        roomNumber: room.roomNumber,
        buildingName: buildingMap[room.buildingId] || "—",
        floorName: floorName(floorMap, room.floorId),
        totalTickets: g.total,
        openTickets: g.open,
        topCategory: ar ? translateMaintenanceCategory(topCat, true) : topCat,
        lastTicketDate: g.last ? formatDate(g.last, "—") : "—",
      };
    })
    .sort(
      (a, b) =>
        b.totalTickets - a.totalTickets || b.openTickets - a.openTickets,
    );

  return applySearchAndDate(list, undefined, (r) => [
    r.roomNumber,
    r.buildingName,
    r.floorName,
    r.topCategory,
  ]);
}

// 3) AWAITING HOUSING — active employees with no current bed (الموظفون بدون سكن)
export function processAwaitingHousing(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    profiles,
    assignments,
    filterDepartment,
    filterGender,
    filterNationality,
    filterEmploymentType,
    applySearchAndDate,
  } = ctx;

  const housed = new Set<number>();
  for (const a of assignments) {
    const st = String(a.status || "").toLowerCase();
    if (st === "active" || st === "vacation") housed.add(a.profileId);
  }

  const list = profiles
    .filter((p: any) => {
      if (housed.has(p.id)) return false;
      const st = String(p.status || "").toUpperCase();
      if (st === "INACTIVE" || st === "CHECKED_OUT" || st === "LEFT")
        return false;
      if (
        filterDepartment !== "all" &&
        filterDepartment &&
        p.department !== filterDepartment
      )
        return false;
      if (
        filterGender !== "all" &&
        filterGender &&
        !matchesGender(p.gender, filterGender)
      )
        return false;
      if (
        filterNationality !== "all" &&
        filterNationality &&
        p.nationality !== filterNationality
      )
        return false;
      if (
        filterEmploymentType !== "all" &&
        filterEmploymentType &&
        String(p.employmentType || "INTERNAL").toLowerCase() !==
          String(filterEmploymentType).toLowerCase()
      )
        return false;
      return true;
    })
    .map((p: any) => ({
      id: p.id,
      profileCode: p.profileId || `EMP-${p.id}`,
      fullName: getProfileDisplayName(p, ar),
      department: getProfileDisplayDepartment(p, ar) || "—",
      jobTitle: getProfileDisplayJobTitle(p, ar) || "—",
      nationality: ar
        ? formatNationality(p.nationality, true, false)
        : p.nationality || "—",
      gender: p.gender || "—",
      phone: p.phone || "—",
      employmentType: p.employmentType || "INTERNAL",
      companyName:
        p.companyName ||
        (p.employmentType === "THIRD_PARTY"
          ? ar
            ? "طرف ثالث"
            : "Third Party"
          : ar
            ? "الفندق"
            : "Hotel"),
      hireDate: formatDate(p.hireDate, "—"),
    }))
    .sort((a: any, b: any) => a.fullName.localeCompare(b.fullName));

  return applySearchAndDate(list, "hireDate", (r) => [
    r.fullName,
    r.profileCode,
    r.department,
    r.jobTitle,
    r.nationality,
    r.phone,
    r.companyName,
  ]);
}
