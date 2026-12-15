// Report row builders — grouped residents rosters. These mirror, on the
// server, the four client-side roster reports (Company / Nationalities /
// Overstay / Checkout-by-Reason) so they can be emailed and scheduled through
// the shared report pipeline. Rows are flat (one resident per row) with a
// grouping key column; the email/CSV renderer shows them as a table.
import { formatDate } from "../date-utils";
import {
  getProfileDisplayName,
  getProfileDisplayJobTitle,
  getProfileDisplayDepartment,
} from "../profile-display-utils";
import { formatNationality } from "../countries";
import { translateCheckoutReason } from "../value-translators";
import type { ReportProcessorContext } from "./context";
import { comparableDate } from "./context";
import {
  daysPast,
  isPastCheckOut,
  linkReservationsToStays,
  noStayLabel,
} from "./stale-stays";

/** YYYY-MM-DD for today (local). */
function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Whole days between an ISO-ish date and today (positive = in the past). */
function daysSince(iso: any): number | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return Math.round((today.getTime() - d.getTime()) / 86_400_000);
}

const companyLabel = (emp: any, ar: boolean): string =>
  emp?.companyName ||
  (emp?.employmentType === "THIRD_PARTY"
    ? ar
      ? "طرف ثالث"
      : "Third Party"
    : ar
      ? "الفندق"
      : "Hotel");

/** Active in-house assignments (status active/vacation) that still hold a room. */
function inHouseRows(ctx: ReportProcessorContext) {
  const {
    assignments,
    roomMap,
    empMap,
    buildingMap,
    filterBuilding,
    filterFloor,
    filterDepartment,
    filterNationality,
    filteredBuildingIds,
    filteredFloorIds,
  } = ctx;
  const out: Array<{ a: any; emp: any; room: any; bldName: string }> = [];
  for (const a of assignments) {
    const st = String(a.status || "").toLowerCase();
    if (st !== "active" && st !== "vacation") continue;
    const room = a.roomId ? roomMap[a.roomId] : null;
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
    const emp = empMap[a.profileId] || {};
    if (
      filterDepartment !== "all" &&
      filterDepartment &&
      emp.department !== filterDepartment
    )
      continue;
    if (
      filterNationality !== "all" &&
      filterNationality &&
      emp.nationality !== filterNationality
    )
      continue;
    out.push({ a, emp, room, bldName: buildingMap[room.buildingId] || "" });
  }
  return out;
}

// 1) COMPANY OCCUPANCY ROSTER (كشف إشغال الشركات)
export function processCompanyRoster(ctx: ReportProcessorContext): any[] {
  const { ar, applySearchAndDate } = ctx;
  const list = inHouseRows(ctx)
    .map(({ a, emp, room, bldName }) => ({
      companyName: companyLabel(emp, ar),
      fullName: getProfileDisplayName(emp, ar) || `#${a.profileId}`,
      jobTitle: getProfileDisplayJobTitle(emp, ar) || "—",
      department: getProfileDisplayDepartment(emp, ar) || "—",
      location: `${bldName ? bldName + " • " : ""}${room.roomNumber}${a.bedNumber ? ` (${ar ? `سرير ${a.bedNumber}` : `Bed ${a.bedNumber}`})` : ""}`,
      nationalId: emp.nationalId || "—",
      nationality: ar
        ? formatNationality(emp.nationality, true, false)
        : emp.nationality || "—",
    }))
    .sort(
      (x, y) =>
        x.companyName.localeCompare(y.companyName) ||
        x.fullName.localeCompare(y.fullName),
    );
  return applySearchAndDate(list, undefined, (r) => [
    r.companyName,
    r.fullName,
    r.jobTitle,
    r.department,
    r.location,
    r.nationalId,
    r.nationality,
  ]);
}

// 2) NATIONALITIES ROSTER (كشف الجنسيات)
export function processNationalitiesRoster(ctx: ReportProcessorContext): any[] {
  const { ar, applySearchAndDate } = ctx;
  const list = inHouseRows(ctx)
    .map(({ a, emp, room, bldName }) => ({
      nationality: ar
        ? formatNationality(emp.nationality, true, false) ||
          (ar ? "غير محدد" : "Unspecified")
        : emp.nationality || "Unspecified",
      fullName: getProfileDisplayName(emp, ar) || `#${a.profileId}`,
      companyName: companyLabel(emp, ar),
      department: getProfileDisplayDepartment(emp, ar) || "—",
      location: `${bldName ? bldName + " • " : ""}${room.roomNumber}`,
      nationalId: emp.nationalId || "—",
    }))
    .sort(
      (x, y) =>
        x.nationality.localeCompare(y.nationality) ||
        x.fullName.localeCompare(y.fullName),
    );
  return applySearchAndDate(list, undefined, (r) => [
    r.nationality,
    r.fullName,
    r.companyName,
    r.department,
    r.location,
    r.nationalId,
  ]);
}

// 3) OVERSTAY REPORT (الإقامات المتجاوزة)
export function processOverstay(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    applySearchAndDate,
    assignments,
    reservations,
    roomMap,
    empMap,
    buildingMap,
    filterBuilding,
    filterFloor,
    filterDepartment,
    filteredBuildingIds,
    filteredFloorIds,
  } = ctx;
  const today = todayISO();
  const stayRows = inHouseRows(ctx)
    .filter(({ a }) => {
      const exp = a.expectedCheckOutDate;
      if (!exp) return false;
      const iso = String(exp).slice(0, 10);
      return iso < today; // expected check-out already passed
    })
    .map(({ a, emp, room, bldName }) => {
      const over = daysSince(a.expectedCheckOutDate) ?? 0;
      return {
        fullName: getProfileDisplayName(emp, ar) || `#${a.profileId}`,
        location: `${bldName ? bldName + " • " : ""}${room.roomNumber}`,
        roomNumber: room.roomNumber,
        buildingName: bldName,
        department: getProfileDisplayDepartment(emp, ar) || "—",
        checkInDate: formatDate(a.checkInDate, "—"),
        expectedCheckOutDate: formatDate(a.expectedCheckOutDate, "—"),
        daysOverdue: over,
        companyName: companyLabel(emp, ar),
        stayStatus: ar ? "مقيم بالسكن" : "In-House",
        staleReservation: false,
      };
    });

  // Reservations still CHECKED_IN past their check-out date with no bed
  // behind them. The stay was ended by a route that did not close the
  // reservation, so they are in no In-House list; they are overdue all the
  // same and must be listed until someone checks them out or re-houses them.
  const staleRows = linkReservationsToStays(
    reservations || [],
    assignments || [],
    empMap,
  )
    .checkedInWithoutStay.filter((r: any) => isPastCheckOut(r, today))
    .filter((r: any) => {
      const room = r.roomId ? roomMap[r.roomId] : null;
      if (filterBuilding !== "all" && filterBuilding) {
        if (!room || !filteredBuildingIds.has(Number(room.buildingId)))
          return false;
      }
      if (filterFloor !== "all" && filterFloor) {
        if (!room || !filteredFloorIds.has(Number(room.floorId))) return false;
      }
      if (
        filterDepartment !== "all" &&
        filterDepartment &&
        r.department !== filterDepartment
      )
        return false;
      return true;
    })
    .map((r: any) => {
      const room = r.roomId ? roomMap[r.roomId] : null;
      const bldName = room ? buildingMap[room.buildingId] || "" : "";
      const roomNumber = room?.roomNumber ?? "—";
      return {
        fullName: getProfileDisplayName(r, ar) || `RES-${r.id}`,
        location: `${bldName ? bldName + " • " : ""}${roomNumber}`,
        roomNumber,
        buildingName: bldName,
        department: getProfileDisplayDepartment(r, ar) || "—",
        checkInDate: formatDate(r.checkInDate, "—"),
        expectedCheckOutDate: formatDate(r.checkOutDate, "—"),
        daysOverdue: daysPast(comparableDate(r.checkOutDate), today),
        companyName: companyLabel(r, ar),
        stayStatus: noStayLabel(ar),
        staleReservation: true,
        reservationId: r.id,
      };
    });

  const list = [...stayRows, ...staleRows].sort(
    (x, y) => y.daysOverdue - x.daysOverdue,
  );
  return applySearchAndDate(list, undefined, (r) => [
    r.fullName,
    r.location,
    r.department,
    r.companyName,
    r.expectedCheckOutDate,
  ]);
}

// 4) CHECKOUT LOG BY REASON (سجل المغادرات بالسبب)
export function processCheckoutLog(ctx: ReportProcessorContext): any[] {
  const { ar, assignments, roomMap, empMap, buildingMap, dateFrom, dateTo } =
    ctx;
  // When no explicit range is chosen (e.g. a recurring email), default to the
  // last 30 days so the report stays a useful, bounded "recent departures".
  let fromBound = dateFrom;
  if (!dateFrom && !dateTo) {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    fromBound = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  const list = assignments
    .filter((a: any) => {
      const st = String(a.status || "").toUpperCase();
      if (st !== "CHECKED_OUT" && st !== "ENDED") return false;
      if (!a.checkOutDate) return false;
      const iso = String(a.checkOutDate).slice(0, 10);
      if (fromBound && iso < fromBound) return false;
      if (dateTo && iso > dateTo) return false;
      return true;
    })
    .map((a: any) => {
      const emp = empMap[a.profileId] || {};
      const room = a.roomId ? roomMap[a.roomId] : null;
      const bldName = room ? buildingMap[room.buildingId] || "" : "";
      return {
        checkOutReason:
          translateCheckoutReason(a.checkOutReason, ar) ||
          (ar ? "بدون سبب مُسجَّل" : "No reason recorded"),
        fullName: getProfileDisplayName(emp, ar) || `#${a.profileId}`,
        location: room
          ? `${bldName ? bldName + " • " : ""}${room.roomNumber}`
          : "—",
        department: getProfileDisplayDepartment(emp, ar) || "—",
        checkInDate: formatDate(a.checkInDate, "—"),
        checkOutDate: formatDate(a.checkOutDate, "—"),
        _sortKey: String(a.checkOutDate),
      };
    })
    .sort((x: any, y: any) => (x._sortKey < y._sortKey ? 1 : -1))
    .map(({ _sortKey, ...r }: any) => r);

  // Search only (date filtering already applied above).
  return ctx.applySearchAndDate(list, undefined, (r: any) => [
    r.checkOutReason,
    r.fullName,
    r.location,
    r.department,
    r.checkOutDate,
  ]);
}
