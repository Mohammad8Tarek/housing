// Reservations still CHECKED_IN with no bed behind them (the stay was ended by
// a route that did not close the reservation) must show up in the
// operational reports instead of disappearing from all of them.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  buildReportMaps,
  buildReportRows,
  type ReportDatasets,
  type ReportFilters,
} from "@workspace/report-rows";
import {
  linkReservationsToStays,
  reservationOverdue,
} from "@workspace/report-rows/processors/stale-stays";

const TODAY = "2026-12-14";
const now = new Date(`${TODAY}T10:00:00`);

function datasets(): ReportDatasets {
  return {
    buildings: [{ id: 1, name: "B1" }],
    floors: [{ id: 1, buildingId: 1, floorNumber: 2 }],
    rooms: [
      // room of the stale reservation: released, shows vacant / dirty
      {
        id: 204,
        roomNumber: "204",
        buildingId: 1,
        floorId: 1,
        capacity: 3,
        currentOccupancy: 0,
        status: "dirty",
      },
      // a normal occupied room
      {
        id: 202,
        roomNumber: "202",
        buildingId: 1,
        floorId: 1,
        capacity: 3,
        currentOccupancy: 1,
        status: "occupied",
      },
    ],
    profiles: [
      { id: 1, profileId: "E-1", firstName: "Sara", lastName: "Ali" },
      { id: 2, profileId: "E-2", firstName: "Omar", lastName: "Adel" },
    ],
    assignments: [
      // the stale guest's stay was closed (by HR departure) without the reservation
      {
        id: 10,
        profileId: 1,
        profileCode: "E-1",
        roomId: 204,
        status: "CHECKED_OUT",
        checkInDate: "2026-09-04",
        checkOutDate: "2026-09-10",
        notes: "حجز رقم #1 | تصفية من الموارد البشرية (HR Departure)",
      },
      // a resident whose reservation was completed while the stay is still open
      {
        id: 11,
        profileId: 2,
        profileCode: "E-2",
        roomId: 202,
        status: "ACTIVE",
        checkInDate: "2026-12-01",
        expectedCheckOutDate: "2027-01-30",
        notes: "حجز رقم #2",
      },
    ],
    reservations: [
      {
        id: 1,
        firstName: "Sara",
        lastName: "Ali",
        profileCode: "E-1",
        roomId: 204,
        status: "CHECKED_IN",
        checkInDate: "2026-09-04",
        checkOutDate: "2026-09-12",
      },
      {
        id: 2,
        firstName: "Omar",
        lastName: "Adel",
        profileCode: "E-2",
        roomId: 202,
        status: "COMPLETED",
        checkInDate: "2026-12-01",
        checkOutDate: "2027-01-30",
      },
      {
        id: 3,
        firstName: "Late",
        lastName: "Arrival",
        profileCode: "E-3",
        status: "UPCOMING",
        checkInDate: "2026-12-01",
        checkOutDate: "2027-02-01",
      },
    ],
    maintenance: [],
    hostings: [],
    equipmentInventory: [],
    gateLogs: [],
    vacations: [],
    settings: {},
  };
}

function rows(tab: string): any[] {
  const d = datasets();
  const f: ReportFilters = {
    ar: false,
    activeTab: tab,
    filterBuilding: "all",
    filterFloor: "all",
    filterStatus: "all",
    filterCategory: "all",
    inventoryViewMode: "summary",
    filterDepartment: "all",
    filterGender: "all",
    filterNationality: "all",
    filterRoomType: "all",
    filterEmploymentType: "all",
    waterSortMode: "room",
    search: "",
    dateFrom: "",
    dateTo: "",
  };
  return buildReportRows(f, d, buildReportMaps(d, false));
}

describe("linkReservationsToStays", () => {
  it("finds a checked-in reservation with no open stay, and a stay whose reservation closed", () => {
    const d = datasets();
    const links = linkReservationsToStays(d.reservations, d.assignments);
    expect(links.checkedInWithoutStay.map((r) => r.id)).toEqual([1]);
    expect(
      links.staysWithClosedReservation.map((x) => [
        x.stay.id,
        x.reservation.id,
      ]),
    ).toEqual([[11, 2]]);
  });

  it("treats a reservation as housed when an open stay names it or belongs to the same profile code", () => {
    const res = [{ id: 7, status: "CHECKED_IN", profileCode: "E-9" }];
    expect(
      linkReservationsToStays(res, [
        { id: 1, status: "ACTIVE", notes: "حجز رقم #7 - x" },
      ]).checkedInWithoutStay,
    ).toHaveLength(0);
    expect(
      linkReservationsToStays(res, [
        { id: 1, status: "VACATION", profileCode: "E-9", notes: "" },
      ]).checkedInWithoutStay,
    ).toHaveLength(0);
    // "#70" is another reservation
    expect(
      linkReservationsToStays(res, [
        { id: 1, status: "ACTIVE", notes: "حجز رقم #70" },
      ]).checkedInWithoutStay,
    ).toHaveLength(1);
  });

  it("flags overdue reservations by their dates", () => {
    expect(
      reservationOverdue(
        { status: "CHECKED_IN", checkOutDate: "2026-09-12" },
        TODAY,
      ),
    ).toBe("PAST_CHECK_OUT");
    expect(
      reservationOverdue(
        { status: "UPCOMING", checkInDate: "2026-12-01" },
        TODAY,
      ),
    ).toBe("PAST_ARRIVAL");
    expect(
      reservationOverdue(
        { status: "CHECKED_IN", checkOutDate: "2027-01-01" },
        TODAY,
      ),
    ).toBeNull();
  });
});

describe("reports surface stale checked-in reservations", () => {
  // Report builders read "today" from the clock.
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });
  afterAll(() => {
    vi.useRealTimers();
  });
  const withClock = <T>(fn: () => T): T => fn();

  it("Overstay lists the reservation past its check-out", () => {
    const list = withClock(() => rows("overstay"));
    const stale = list.find((r) => r.staleReservation);
    expect(stale).toMatchObject({ reservationId: 1, roomNumber: "204" });
    expect(stale.daysOverdue).toBe(93);
  });

  it("Due Out & Departures lists it as overdue", () => {
    const list = withClock(() => rows("departures_manifest"));
    const stale = list.find((r) => r.staleReservation);
    expect(stale).toMatchObject({ reservationId: 1, roomNumber: "204" });
    expect(stale.departureCategory).toMatch(/Overdue 93d/);
  });

  it("Room Discrepancy flags both directions", () => {
    const list = withClock(() => rows("room_discrepancy"));
    const types = list.map((r) => [r.type, r.roomNumber]);
    expect(types).toContainEqual(["RESERVATION_WITHOUT_STAY", "204"]);
    expect(types).toContainEqual(["STAY_WITH_CLOSED_RESERVATION", "202"]);
  });

  it("Arrivals and Reservations & Arrivals flag past arrivals / past check-outs", () => {
    for (const tab of ["arrivals_manifest", "reservations"]) {
      const list = withClock(() => rows(tab));
      const byId = new Map(list.map((r) => [r.id, r]));
      expect(byId.get(1)?.overdue).toBe("PAST_CHECK_OUT");
      expect(byId.get(1)?.status).toMatch(/Overdue: past check-out/);
      expect(byId.get(3)?.overdue).toBe("PAST_ARRIVAL");
      expect(byId.get(2)?.overdue ?? null).toBeNull();
    }
  });
});
