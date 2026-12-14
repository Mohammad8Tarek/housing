// Report row builders — residents. Split out of useReportDataProcessor; logic unchanged.
import { formatDate } from "../date-utils";
import {
  getProfileDisplayName,
  getProfileDisplayJobTitle,
  getProfileDisplayDepartment,
} from "../profile-display-utils";
import { formatNationality } from "../countries";
import {
  transliterateFullName,
  hasArabicCharacters,
} from "../bilingual-name-engine";
import {
  translateDepartment,
  translateJobTitle,
} from "../bilingual-hospitality-dict";
import {
  translateRoomType,
  translateReservationStatus,
  translateHostingStatus,
  translateHostingRelation,
} from "../value-translators";
import {
  reservationOverdue,
  reservationOverdueLabel,
  todayISO,
} from "./stale-stays";
import type { ReportProcessorContext } from "./context";
import { matchesRoomType, matchesGender } from "./context";

// 4. PROFILES DIRECTORY REPORT (دليل البروفايلات)
export function processProfiles(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    filterBuilding,
    filterFloor,
    filterStatus,
    filterDepartment,
    filterGender,
    filterNationality,
    filterEmploymentType,
    profiles,
    assignments,
    buildingMap,
    roomMap,
    applySearchAndDate,
  } = ctx;
  const activeAssByProfile = new Map<number, any>();
  assignments
    .filter((a: any) => {
      const st = String(a.status || "").toLowerCase();
      return st === "active" || st === "vacation";
    })
    .forEach((a: any) => activeAssByProfile.set(a.profileId, a));

  const list = profiles
    .filter((e: any) => {
      const asgn = activeAssByProfile.get(e.id);
      const room = asgn ? roomMap[asgn.roomId] : null;
      const hasRoom = !!room;
      const isVacation =
        (e.status || "").toUpperCase() === "VACATION" ||
        (asgn?.status || "").toUpperCase() === "VACATION";

      if (
        filterBuilding !== "all" &&
        filterBuilding &&
        (!room || String(room.buildingId) !== String(filterBuilding))
      )
        return false;
      if (
        filterFloor !== "all" &&
        filterFloor &&
        (!room || String(room.floorId) !== String(filterFloor))
      )
        return false;

      if (filterStatus !== "all") {
        const fs = filterStatus.toUpperCase();
        if (fs === "ACTIVE" && (!hasRoom || isVacation)) return false;
        if (fs === "VACATION" && !isVacation) return false;
        if ((fs === "NO_ROOM" || fs === "UNASSIGNED") && hasRoom) return false;
        if (
          fs === "CHECKED_OUT" &&
          (hasRoom || (e.status !== "CHECKED_OUT" && e.status !== "LEFT"))
        )
          return false;
        if (fs === "INACTIVE" && e.status !== "INACTIVE") return false;
      }

      if (filterDepartment !== "all" && e.department !== filterDepartment)
        return false;
      if (filterGender !== "all" && !matchesGender(e.gender, filterGender))
        return false;
      if (filterNationality !== "all" && e.nationality !== filterNationality)
        return false;
      if (filterEmploymentType !== "all") {
        const et = e.employmentType || "INTERNAL";
        if (et.toLowerCase() !== filterEmploymentType.toLowerCase())
          return false;
      }
      return true;
    })
    .map((e: any) => {
      const asgn = activeAssByProfile.get(e.id);
      const room = asgn ? roomMap[asgn.roomId] : null;
      // NOTE: buildingMap/floorMap values are plain name strings (see useReportData).
      const bldName = room ? buildingMap[room.buildingId] || "" : "";
      const hasRoom = !!room;
      const isVacation =
        (e.status || "").toUpperCase() === "VACATION" ||
        (asgn?.status || "").toUpperCase() === "VACATION";
      const rawStatus = isVacation
        ? "VACATION"
        : hasRoom
          ? "ACTIVE"
          : e.status === "INACTIVE"
            ? "INACTIVE"
            : "UNASSIGNED";
      const statusLabel = ar
        ? rawStatus === "ACTIVE"
          ? "مقيم بالسكن"
          : rawStatus === "VACATION"
            ? "في إجازة"
            : rawStatus === "UNASSIGNED"
              ? "غير مسكّن"
              : "غير نشط"
        : rawStatus === "ACTIVE"
          ? "In-House"
          : rawStatus === "VACATION"
            ? "Vacation"
            : rawStatus === "UNASSIGNED"
              ? "Unassigned"
              : "Inactive";

      const assignedRoom = room
        ? `${bldName ? bldName + " • " : ""}${room.roomNumber}${asgn?.bedNumber ? ` (${ar ? `سرير ${asgn.bedNumber}` : `Bed ${asgn.bedNumber}`})` : ""}`
        : ar
          ? "بدون غرفة"
          : "No Room";

      return {
        id: e.id,
        profileCode: e.profileId || `EMP-${e.id}`,
        fullName: getProfileDisplayName(e, ar),
        nationalId: e.nationalId || "—",
        nationality: ar
          ? formatNationality(e.nationality, ar, false)
          : e.nationality || "—",
        phone: e.phone || "—",
        gender: e.gender || "M",
        dateOfBirth: formatDate(e.dateOfBirth, "—"),
        department: getProfileDisplayDepartment(e, ar) || "—",
        jobTitle: getProfileDisplayJobTitle(e, ar) || "—",
        level: e.level || "—",
        employmentType: e.employmentType || "INTERNAL",
        companyName:
          e.companyName ||
          (e.employmentType === "THIRD_PARTY"
            ? ar
              ? "طرف ثالث"
              : "Third Party"
            : ar
              ? "الفندق"
              : "Hotel"),
        hireDate: formatDate(e.hireDate, "—"),
        contractEndDate: e.openContract
          ? ar
            ? "عقد مفتوح"
            : "Open-ended"
          : formatDate(e.contractEndDate, "—"),
        address: e.address || "—",
        email: e.email || "—",
        emergencyContact: e.emergencyContact || "—",
        rawStatus,
        hasRoom,
        status: statusLabel,
        assignedRoom,
      };
    });

  return applySearchAndDate(list, "hireDate", (e) => [
    e.fullName,
    e.profileCode,
    e.nationalId,
    e.phone,
    e.department,
    e.jobTitle,
    e.nationality,
    e.companyName,
    e.assignedRoom,
    e.status,
  ]);
}

// 5. CONTRACT EXPIRATIONS REPORT (تقرير انتهاء العقود)
export function processExpiringContracts(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    filterStatus,
    filterDepartment,
    filterGender,
    filterNationality,
    profiles,
    assignments,
    buildingMap,
    roomMap,
    applySearchAndDate,
  } = ctx;
  const now = new Date();
  const activeAssByProfile = new Map<number, any>();
  assignments
    .filter((a: any) => a.status?.toLowerCase() === "active")
    .forEach((a: any) => activeAssByProfile.set(a.profileId, a));

  const list = profiles
    .filter((p: any) => {
      if (p.employmentType === "THIRD_PARTY" || !p.contractEndDate)
        return false;
      if (filterDepartment !== "all" && p.department !== filterDepartment)
        return false;
      if (filterGender !== "all" && !matchesGender(p.gender, filterGender))
        return false;
      if (filterNationality !== "all" && p.nationality !== filterNationality)
        return false;

      const exp = new Date(p.contractEndDate);
      const diffDays = Math.ceil(
        (exp.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
      );
      if (filterStatus === "expired" && diffDays >= 0) return false;
      if (filterStatus === "expiring_30" && (diffDays < 0 || diffDays > 30))
        return false;
      if (filterStatus === "active" && diffDays < 0) return false;

      return true;
    })
    .map((p: any) => {
      const exp = new Date(p.contractEndDate);
      const diffTime = exp.getTime() - now.getTime();
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      const asgn = activeAssByProfile.get(p.id);
      const room = asgn ? roomMap[asgn.roomId] : null;

      return {
        id: p.id,
        profileCode: p.profileId || `EMP-${p.id}`,
        fullName: getProfileDisplayName(p, ar),
        nationalId: p.nationalId || "—",
        phone: p.phone || "—",
        department: getProfileDisplayDepartment(p, ar) || "—",
        jobTitle: getProfileDisplayJobTitle(p, ar) || "—",
        contractEndDate: p.openContract
          ? ar
            ? "عقد مفتوح"
            : "Open-ended"
          : formatDate(p.contractEndDate, "—"),
        daysRemaining: diffDays,
        expStatus:
          diffDays < 0
            ? ar
              ? "منتهي"
              : "Expired"
            : diffDays <= 30
              ? ar
                ? "ينتهي قريباً"
                : "Expiring Soon"
              : ar
                ? "ساري"
                : "Active",
        assignedRoom: room
          ? ar
            ? `غرفة ${room.roomNumber} (${buildingMap[room.buildingId] || ""})`
            : `Room ${room.roomNumber} (${buildingMap[room.buildingId] || ""})`
          : ar
            ? "بدون غرفة"
            : "No Room",
      };
    })
    .sort((a: any, b: any) => a.daysRemaining - b.daysRemaining);

  return applySearchAndDate(list, "contractEndDate", (i) => [
    i.fullName,
    i.profileCode,
    i.nationalId,
    i.phone,
    i.department,
    i.jobTitle,
    i.assignedRoom,
    i.contractEndDate,
    i.expStatus,
  ]);
}

// 6. RESERVATIONS & ARRIVALS (الحجوزات والوصول)
export function processReservations(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    filterStatus,
    filterDepartment,
    filterRoomType,
    reservations,
    roomMap,
    applySearchAndDate,
  } = ctx;
  const today = todayISO();
  const list = reservations
    .filter((r: any) => {
      if (
        filterStatus !== "all" &&
        r.status?.toLowerCase() !== filterStatus.toLowerCase()
      )
        return false;
      if (filterDepartment !== "all" && r.department !== filterDepartment)
        return false;
      if (filterRoomType !== "all") {
        const room = r.roomId ? roomMap[r.roomId] : null;
        const matchObj = {
          roomType: r.roomType || room?.roomType,
          capacity: r.bedsCount || room?.capacity,
        };
        if (!matchesRoomType(matchObj, filterRoomType)) return false;
      }
      return true;
    })
    .map((r: any) => {
      const room = r.roomId ? roomMap[r.roomId] : null;
      // A past arrival is not a current one: flag a reservation still
      // UPCOMING after its arrival date, or still CHECKED_IN after its
      // check-out date.
      const overdue = reservationOverdue(r, today);
      const baseStatus = ar
        ? translateReservationStatus(r.status, true)
        : r.status || "UPCOMING";
      return {
        id: r.id,
        guestName:
          getProfileDisplayName(r, ar) ||
          (r.guestName
            ? ar
              ? hasArabicCharacters(r.guestName)
                ? r.guestName
                : transliterateFullName(r.guestName, "ar")
              : r.guestName
            : "—"),
        nationalId: r.guestIdCardNumber || "—",
        phone: r.guestPhone || "—",
        department: getProfileDisplayDepartment(r, ar) || "—",
        jobTitle: getProfileDisplayJobTitle(r, ar) || "—",
        roomType: ar ? translateRoomType(r.roomType, true) : r.roomType || "—",
        roomNumber: room ? room.roomNumber : "—",
        checkInDate: formatDate(r.checkInDate, "—"),
        checkOutDate: formatDate(r.checkOutDate, "—"),
        status: overdue
          ? `${baseStatus} — ${reservationOverdueLabel(overdue, ar)}`
          : baseStatus,
        overdue,
        notes: r.notes || "—",
      };
    });

  return applySearchAndDate(list, "checkInDate", (r) => [
    r.guestName,
    r.nationalId,
    r.phone,
    r.department,
    r.roomType,
    r.roomNumber,
    r.status,
  ]);
}

// 7. GUEST HOSTINGS (الاستضافات والزوار)
//
// Rows come from GET /hostings: each hosting carries its guests in
// `companions` (no flat guestName/relationship fields exist), its joined
// `profile` / `room`, and — when the stored profile or room no longer
// resolves in this property — `hostName` / `hostClockNumber` /
// `hostDepartment` / `externalRoom` taken from the hosting request it came
// from. Hostings have no fee fields, so Daily Rate / Total Fee stay "—"
// unless a row carries them.

/** The host's profile: the one the API joined, else the profiles list. */
function hostingHost(h: any, empMap: any): any | null {
  const p = h.profile ?? (h.profileId != null ? empMap[h.profileId] : null);
  return p && typeof p === "object" ? p : null;
}

export function hostingHostName(h: any, empMap: any, ar: boolean): string {
  const emp = hostingHost(h, empMap);
  if (emp) {
    const name = getProfileDisplayName(emp, ar);
    if (name && name !== "—") return name;
  }
  if (h.hostName) return String(h.hostName);
  if (h.profileId == null) return "—";
  return ar ? `ملف محذوف #${h.profileId}` : `Deleted profile #${h.profileId}`;
}

function hostingCompanions(h: any): any[] {
  return Array.isArray(h.companions) ? h.companions : [];
}

function joinValues(values: unknown[]): string {
  return values
    .map((v) => (v == null ? "" : String(v).trim()))
    .filter(Boolean)
    .join(", ");
}

export function processHostings(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    filterBuilding,
    filterFloor,
    filterStatus,
    filterDepartment,
    hostings,
    roomMap,
    empMap,
    filteredBuildingIds,
    filteredFloorIds,
    applySearchAndDate,
  } = ctx;
  const roomOf = (h: any) =>
    (h.roomId != null ? roomMap[h.roomId] : null) ?? h.room ?? null;
  const deptOf = (h: any) =>
    hostingHost(h, empMap)?.department ?? h.hostDepartment ?? null;
  const list = hostings
    .filter((h: any) => {
      const room = roomOf(h);
      if (
        filterBuilding !== "all" &&
        room &&
        !filteredBuildingIds.has(room.buildingId)
      )
        return false;
      if (filterFloor !== "all" && room && !filteredFloorIds.has(room.floorId))
        return false;
      if (
        filterStatus !== "all" &&
        h.status?.toLowerCase() !== filterStatus.toLowerCase()
      )
        return false;
      if (filterDepartment !== "all") {
        if (deptOf(h) !== filterDepartment) return false;
      }
      return true;
    })
    .map((h: any) => {
      const emp = hostingHost(h, empMap);
      const room = roomOf(h);
      const ext = room ? null : h.externalRoom;
      const companions = hostingCompanions(h);
      const names = companions.map((c: any) => c?.name).filter(Boolean);
      const rawGuest =
        joinValues(names.length ? names : [h.guestName]) ||
        (Number(h.guestsCount) > 0
          ? ar
            ? `${h.guestsCount} ضيف`
            : `${h.guestsCount} guest(s)`
          : "");
      const guestName = !rawGuest
        ? "—"
        : ar && names.length
          ? names
              .map((n: string) =>
                hasArabicCharacters(n) ? n : transliterateFullName(n, "ar"),
              )
              .join(", ")
          : rawGuest;
      const relations = companions.length
        ? companions.map((c: any) => c?.relation)
        : [h.relationship];
      const relation =
        joinValues(
          relations.map((r: any) =>
            r && ar ? translateHostingRelation(String(r), true) : r,
          ),
        ) || "—";
      const guestId =
        joinValues(
          companions.length
            ? companions.map((c: any) => c?.idNumber)
            : [h.guestNationalId],
        ) || "—";
      return {
        id: h.id,
        hostEmployee: hostingHostName(h, empMap, ar),
        hostDept: emp
          ? getProfileDisplayDepartment(emp, ar) || "—"
          : h.hostDepartment || "—",
        guestName,
        relation,
        guestId,
        roomNumber: room?.roomNumber
          ? room.roomNumber
          : ext?.roomNumber
            ? ext.propertyName
              ? `${ext.roomNumber} (${ext.propertyName})`
              : ext.roomNumber
            : "—",
        checkInDate: formatDate(h.expectedFrom, "—"),
        checkOutDate: formatDate(h.expectedTo, "—"),
        dailyRate: h.dailyRate ? `${h.dailyRate} EGP` : "—",
        totalAmount: h.totalAmount ? `${h.totalAmount} EGP` : "—",
        status: ar
          ? translateHostingStatus(h.status, true)
          : h.status || "pending",
      };
    });

  return applySearchAndDate(list, "checkInDate", (h) => [
    h.hostEmployee,
    h.guestName,
    h.guestId,
    h.relation,
    h.roomNumber,
    h.hostDept,
    h.status,
  ]);
}

export function processVacations(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    filterBuilding,
    filterFloor,
    filterStatus,
    filterDepartment,
    filterGender,
    filterNationality,
    filterRoomType,
    filterEmploymentType,
    dateFrom,
    dateTo,
    vacations,
    floorMap,
    roomMap,
    empMap,
    applySearchAndDate,
  } = ctx;
  const list = (vacations || [])
    .filter((v: any) => {
      const vRoom = v.roomId ? roomMap[v.roomId] : null;
      const vBuildingId = v.buildingId ?? vRoom?.buildingId;
      const vFloorId = v.floorId ?? vRoom?.floorId;
      const vRoomType = v.roomType || vRoom?.roomType || "";
      const vCapacity = v.capacity || vRoom?.capacity || 1;
      const vEmp = empMap[v.profileId] || {};
      const vGender = v.gender || vEmp.gender || "";
      const vNationality = v.nationality || vEmp.nationality || "";
      const vEmploymentType = v.employmentType || vEmp.employmentType || "";

      if (filterBuilding !== "all" && filterBuilding) {
        if (vBuildingId !== Number(filterBuilding)) return false;
      }
      if (filterFloor !== "all" && filterFloor) {
        if (vFloorId !== Number(filterFloor)) return false;
      }
      if (filterDepartment !== "all" && filterDepartment) {
        if (v.department !== filterDepartment) return false;
      }
      if (filterStatus !== "all" && filterStatus) {
        if (v.statusKey !== filterStatus.toUpperCase()) return false;
      }
      if (filterGender !== "all" && filterGender) {
        if (vGender !== filterGender) return false;
      }
      if (filterNationality !== "all" && filterNationality) {
        if (vNationality !== filterNationality) return false;
      }
      if (filterEmploymentType !== "all" && filterEmploymentType) {
        if (vEmploymentType !== filterEmploymentType) return false;
      }
      if (filterRoomType !== "all" && filterRoomType) {
        const dummyRoom = { roomType: vRoomType, capacity: vCapacity };
        if (!matchesRoomType(dummyRoom, filterRoomType)) return false;
      }

      // Historical Date Overlap Query: [dateFrom, dateTo]
      const vStart = v.startDate;
      const vEnd = v.actualReturnDate || v.endDate || "9999-12-31";

      if (dateFrom && vEnd < dateFrom) return false;
      if (dateTo && vStart > dateTo) return false;

      return true;
    })
    .map((v: any) => {
      const vRoom = v.roomId ? roomMap[v.roomId] : null;
      const vEmp = empMap[v.profileId] || {};
      const genderVal = v.gender || vEmp.gender || "";
      const natVal = v.nationality || vEmp.nationality || "";
      const roomTypeVal = v.roomType || vRoom?.roomType || "";
      const floorIdVal = v.floorId ?? vRoom?.floorId;
      const floorNameVal = floorIdVal
        ? floorMap[floorIdVal] || `Floor ${floorIdVal}`
        : "—";

      let statusBadge = ar ? "في إجازة حالياً" : "On Vacation";
      if (v.statusKey === "COMPLETED") {
        statusBadge = ar ? "عاد للعمل" : "Returned";
      } else if (v.statusKey === "OVERDUE") {
        statusBadge = ar ? "متأخر عن العودة" : "Overdue";
      }

      const housingDisplay =
        v.roomNumber && v.roomNumber !== "—"
          ? `${v.roomNumber}${v.bedNumber && v.bedNumber !== "—" ? ` (${ar ? `سرير ${v.bedNumber}` : `Bed ${v.bedNumber}`})` : ""}`
          : "—";

      // Unified profile context for bilingual resolution
      const effectiveEmp = {
        ...vEmp,
        fullName: vEmp.fullName || v.fullName,
        department: vEmp.department || v.department,
        jobTitle: vEmp.jobTitle || v.jobTitle,
      };

      const resolvedFullName =
        getProfileDisplayName(effectiveEmp, ar) ||
        (ar ? v.fullName : transliterateFullName(v.fullName, "en"));
      const resolvedDepartment =
        getProfileDisplayDepartment(effectiveEmp, ar) ||
        (ar ? v.department : translateDepartment(v.department, "en"));
      const resolvedJobTitle =
        getProfileDisplayJobTitle(effectiveEmp, ar) ||
        (ar ? v.jobTitle : translateJobTitle(v.jobTitle, "en"));

      return {
        id: v.id,
        profileId: v.profileId,
        profileCode: v.profileCode,
        fullName: resolvedFullName,
        department: resolvedDepartment,
        jobTitle: resolvedJobTitle,
        phone: v.phone || vEmp.phone || "",
        nationalId: v.nationalId || vEmp.nationalId || "",
        gender: genderVal,
        genderLabel:
          genderVal === "M"
            ? ar
              ? "ذكر"
              : "Male"
            : genderVal === "F"
              ? ar
                ? "أنثى"
                : "Female"
              : genderVal,
        nationality: natVal,
        nationalityLabel: ar
          ? formatNationality(natVal, true, false)
          : natVal || "—",
        employmentType: v.employmentType || vEmp.employmentType || "",
        roomNumber: v.roomNumber,
        bedNumber: v.bedNumber,
        roomType: roomTypeVal
          ? ar
            ? translateRoomType(roomTypeVal, true)
            : roomTypeVal
          : "—",
        floorName: floorNameVal,
        floorId: floorIdVal,
        housingInfo: housingDisplay,
        buildingName: v.buildingName,
        buildingId: v.buildingId,
        startDate: formatDate(v.startDate),
        endDate: formatDate(v.endDate),
        actualReturnDate:
          v.actualReturnDate && v.actualReturnDate !== "—"
            ? formatDate(v.actualReturnDate)
            : "—",
        duration: v.duration,
        status: statusBadge,
        statusKey: v.statusKey,
        notes: v.notes || "—",
      };
    });

  return applySearchAndDate(list, undefined, (v) => [
    v.profileCode,
    v.fullName,
    v.department,
    v.jobTitle,
    v.roomNumber,
    v.buildingName,
    v.floorName,
    v.genderLabel,
    v.nationalityLabel,
    v.roomType,
    v.startDate,
    v.endDate,
    v.actualReturnDate,
    v.status,
    v.notes,
  ]);
}

// 27. EMPLOYEE BIRTHDAYS (أعياد ميلاد الموظفين)
export function processBirthdays(ctx: ReportProcessorContext): any[] {
  const {
    ar,
    filterDepartment,
    filterGender,
    filterNationality,
    profiles,
    assignments,
    buildingMap,
    roomMap,
    applySearchAndDate,
  } = ctx;

  const now = new Date();
  const today0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const activeAssByProfile = new Map<number, any>();
  assignments
    .filter((a: any) => a.status?.toLowerCase() === "active")
    .forEach((a: any) => activeAssByProfile.set(a.profileId, a));

  const list = profiles
    .filter((p: any) => {
      if (!p.dateOfBirth) return false;
      if (filterDepartment !== "all" && p.department !== filterDepartment)
        return false;
      if (filterGender !== "all" && !matchesGender(p.gender, filterGender))
        return false;
      if (filterNationality !== "all" && p.nationality !== filterNationality)
        return false;
      return true;
    })
    .map((p: any) => {
      const dob = new Date(p.dateOfBirth);
      if (isNaN(dob.getTime())) return null;
      const bMonth = dob.getMonth();
      const bDay = dob.getDate();

      let nextBday = new Date(now.getFullYear(), bMonth, bDay);
      if (nextBday < today0)
        nextBday = new Date(now.getFullYear() + 1, bMonth, bDay);
      const daysUntil = Math.round(
        (nextBday.getTime() - today0.getTime()) / (1000 * 60 * 60 * 24),
      );
      const ageTurning = nextBday.getFullYear() - dob.getFullYear();

      const asgn = activeAssByProfile.get(p.id);
      const room = asgn ? roomMap[asgn.roomId] : null;
      const dd = String(bDay).padStart(2, "0");
      const mm = String(bMonth + 1).padStart(2, "0");

      return {
        id: p.id,
        profileCode: p.profileId || `EMP-${p.id}`,
        fullName: getProfileDisplayName(p, ar),
        department: getProfileDisplayDepartment(p, ar) || "—",
        jobTitle: getProfileDisplayJobTitle(p, ar) || "—",
        phone: p.phone || "—",
        dateOfBirth: formatDate(p.dateOfBirth, "—"),
        birthday: `${dd}/${mm}`,
        daysUntil,
        ageTurning,
        isToday: daysUntil === 0,
        upcomingLabel: ar
          ? daysUntil === 0
            ? "اليوم"
            : daysUntil === 1
              ? "غداً"
              : `بعد ${daysUntil} يوم`
          : daysUntil === 0
            ? "Today"
            : daysUntil === 1
              ? "Tomorrow"
              : `in ${daysUntil} days`,
        assignedRoom: room
          ? ar
            ? `غرفة ${room.roomNumber} (${buildingMap[room.buildingId] || ""})`
            : `Room ${room.roomNumber} (${buildingMap[room.buildingId] || ""})`
          : "—",
      };
    })
    .filter((x: any): x is any => x !== null)
    .sort((a: any, b: any) => a.daysUntil - b.daysUntil);

  return applySearchAndDate(list, "dateOfBirth", (i) => [
    i.fullName,
    i.profileCode,
    i.department,
    i.jobTitle,
    i.phone,
    i.birthday,
  ]);
}
