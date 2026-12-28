import { describe, expect, it } from "vitest";
import {
  buildBuildingMap,
  classifyRoom,
  computeStats,
  daysBetween,
  floorFromRoomNumber,
  floorLevel,
  linkableProfileId,
  roomIdFromSearch,
  roomMatchesQuery,
  scopeCoversProperty,
  toOccupant,
} from "../model";

// Made-up fixture data only.
const TODAY = "2026-12-12";

const buildings = [
  { id: 2, name: "Block B", nameAr: "مبنى ب" },
  { id: 1, name: "Block A", nameAr: "مبنى أ" },
];
const floors = [
  { id: 10, buildingId: 1, floorNumber: "G" },
  { id: 11, buildingId: 1, floorNumber: "1" },
  { id: 12, buildingId: 1, floorNumber: "2" },
  { id: 20, buildingId: 2, floorNumber: "١" },
];
const rooms = [
  {
    id: 100,
    buildingId: 1,
    floorId: 10,
    roomNumber: "G10",
    capacity: 2,
    status: "available",
  },
  {
    id: 101,
    buildingId: 1,
    floorId: 10,
    roomNumber: "G2",
    capacity: 2,
    status: "dirty",
  },
  {
    id: 110,
    buildingId: 1,
    floorId: 11,
    roomNumber: "101",
    capacity: 2,
    status: "occupied",
  },
  {
    id: 111,
    buildingId: 1,
    floorId: 11,
    roomNumber: "102",
    capacity: 3,
    status: "occupied",
  },
  {
    id: 120,
    buildingId: 1,
    floorId: 12,
    roomNumber: "201",
    capacity: 1,
    status: "out_of_order",
  },
  {
    id: 121,
    buildingId: 1,
    floorId: 99,
    roomNumber: "305",
    capacity: 1,
    status: "available",
  },
  {
    id: 122,
    buildingId: 1,
    floorId: 12,
    roomNumber: "202",
    capacity: 2,
    status: "available",
    isActive: false,
  },
  {
    id: 200,
    buildingId: 2,
    floorId: 20,
    roomNumber: "11",
    capacity: 4,
    status: "occupied",
    currentOccupancy: 3,
  },
];
const assignments = [
  {
    id: 1,
    roomId: 110,
    profileId: 5,
    status: "ACTIVE",
    bedNumber: 2,
    profileFirstName: "Test",
    profileLastName: "One",
    expectedCheckOutDate: "2027-03-01",
  },
  {
    id: 2,
    roomId: 110,
    profileId: 6,
    status: "ACTIVE",
    bedNumber: 1,
    profileFirstName: "Test",
    profileLastName: "Two",
    profileDepartment: "Kitchen",
    expectedCheckOutDate: null,
  },
  {
    id: 3,
    roomId: 111,
    profileId: 7,
    status: "ACTIVE",
    bedNumber: 1,
    profileFirstName: "Test",
    profileLastName: "Three",
    expectedCheckOutDate: "2026-12-15",
  },
  {
    id: 4,
    roomId: 100,
    profileId: 8,
    status: "CHECKED_OUT",
    bedNumber: 1,
    profileFirstName: "Gone",
  },
  {
    id: 5,
    roomId: 120,
    profileId: 9,
    status: "ACTIVE",
    bedNumber: 1,
    profileFirstName: "Test",
    profileLastName: "Four",
    profileCode: "EMP-42",
  },
];

describe("daysBetween", () => {
  it("counts whole days and handles overdue and missing dates", () => {
    expect(daysBetween(TODAY, "2026-12-19")).toBe(7);
    expect(daysBetween(TODAY, "2026-12-10")).toBe(-2);
    expect(daysBetween(TODAY, "2026-12-12T09:00:00Z")).toBe(0);
    expect(daysBetween(TODAY, null)).toBeNull();
    expect(daysBetween(TODAY, "not a date")).toBeNull();
  });
});

describe("floorLevel", () => {
  it("reads ground, basement, roof and numbered floors", () => {
    expect(floorLevel("G")).toBe(0);
    expect(floorLevel("الدور الأرضي")).toBe(0);
    expect(floorLevel("B2")).toBe(-2);
    expect(floorLevel("بدروم")).toBe(-1);
    expect(floorLevel("Roof")).toBe(1000);
    expect(floorLevel("Floor 3")).toBe(3);
    expect(floorLevel("الدور ٤")).toBe(4);
    expect(floorLevel("Mezzanine")).toBeNull();
  });
});

describe("floorFromRoomNumber", () => {
  it("takes the digits before the last two", () => {
    expect(floorFromRoomNumber("205")).toBe(2);
    expect(floorFromRoomNumber("1204")).toBe(12);
    expect(floorFromRoomNumber("A-310")).toBe(3);
    expect(floorFromRoomNumber("G05")).toBe(0);
    expect(floorFromRoomNumber("12")).toBeNull();
  });
});

describe("classifyRoom", () => {
  const base = {
    capacity: 2,
    occupiedBeds: 0,
    entireRoom: false,
    soonestDaysLeft: null,
  };
  it("puts maintenance first, even when someone lives there", () => {
    expect(
      classifyRoom({ ...base, status: "out_of_service", occupiedBeds: 1 }),
    ).toBe("maintenance");
    expect(classifyRoom({ ...base, status: "OOO" })).toBe("maintenance");
  });
  it("flags stays ending within 7 days, overdue included", () => {
    expect(
      classifyRoom({
        ...base,
        status: "occupied",
        occupiedBeds: 1,
        soonestDaysLeft: 7,
      }),
    ).toBe("checkout_soon");
    expect(
      classifyRoom({
        ...base,
        status: "occupied",
        occupiedBeds: 2,
        soonestDaysLeft: -3,
      }),
    ).toBe("checkout_soon");
    expect(
      classifyRoom({
        ...base,
        status: "occupied",
        occupiedBeds: 2,
        soonestDaysLeft: 8,
      }),
    ).toBe("full");
  });
  it("separates full, partial and vacant", () => {
    expect(classifyRoom({ ...base, status: "occupied", occupiedBeds: 2 })).toBe(
      "full",
    );
    expect(
      classifyRoom({
        ...base,
        status: "occupied",
        occupiedBeds: 1,
        entireRoom: true,
      }),
    ).toBe("full");
    expect(classifyRoom({ ...base, status: "occupied", occupiedBeds: 1 })).toBe(
      "partial",
    );
    // A dirty vacant room still reads as vacant.
    expect(classifyRoom({ ...base, status: "dirty" })).toBe("vacant");
    expect(classifyRoom({ ...base, status: "available" })).toBe("vacant");
    expect(classifyRoom({ ...base, status: "occupied" })).toBe("vacant");
  });
});

describe("buildBuildingMap", () => {
  const map = buildBuildingMap({
    buildings,
    floors,
    rooms,
    assignments,
    todayISO: TODAY,
  });
  const a = map.find((b) => b.id === 1)!;

  it("orders buildings by name and floors from the top down", () => {
    expect(map.map((b) => b.nameEn)).toEqual(["Block A", "Block B"]);
    expect(a.floors.map((f) => f.label)).toEqual(["3", "2", "1", "G"]);
    expect(a.floors[0].derived).toBe(true);
  });

  it("sorts rooms naturally and drops inactive ones", () => {
    const ground = a.floors.find((f) => f.label === "G")!;
    expect(ground.rooms.map((r) => r.roomNumber)).toEqual(["G2", "G10"]);
    const second = a.floors.find((f) => f.label === "2")!;
    expect(second.rooms.map((r) => r.roomNumber)).toEqual(["201"]);
  });

  it("attaches only active stays, ordered by bed", () => {
    const r101 = a.floors.flatMap((f) => f.rooms).find((r) => r.id === 110)!;
    expect(r101.occupants.map((o) => o.nameEn)).toEqual([
      "Test Two",
      "Test One",
    ]);
    expect(r101.state).toBe("full");
    const g10 = a.floors.flatMap((f) => f.rooms).find((r) => r.id === 100)!;
    expect(g10.occupants).toHaveLength(0);
    expect(g10.state).toBe("vacant");
  });

  it("computes stats per building", () => {
    expect(a.stats.rooms).toBe(6);
    expect(a.stats.beds).toBe(11);
    expect(a.stats.occupiedBeds).toBe(4);
    expect(a.stats.occupancyPct).toBe(36);
    expect(a.stats.checkoutsSoon).toBe(1);
    expect(a.stats.byState).toEqual({
      vacant: 3,
      partial: 0,
      full: 1,
      checkout_soon: 1,
      maintenance: 1,
    });
  });

  it("falls back to stored occupancy when residents are hidden", () => {
    const hidden = buildBuildingMap({
      buildings,
      floors,
      rooms,
      assignments: null,
      todayISO: TODAY,
    });
    const b = hidden.find((x) => x.id === 2)!;
    expect(b.floors[0].label).toBe("١");
    expect(b.floors[0].rooms[0].occupiedBeds).toBe(3);
    expect(b.floors[0].rooms[0].state).toBe("partial");
    expect(computeStats(b.floors[0].rooms).occupancyPct).toBe(75);
  });
});

describe("opening a resident's profile", () => {
  it("links residents whose profile is in this property", () => {
    expect(linkableProfileId(toOccupant(assignments[0], TODAY))).toBe(5);
    expect(
      linkableProfileId(
        toOccupant({ id: 9, profileId: 5, profileCode: "EMP-1" }, TODAY),
      ),
    ).toBe(5);
  });
  it("does not link a stay with no profile or an unresolved one", () => {
    expect(
      linkableProfileId(toOccupant({ id: 9, profileFirstName: "Test" }, TODAY)),
    ).toBeNull();
    expect(
      linkableProfileId(toOccupant({ id: 9, profileId: 5 }, TODAY)),
    ).toBeNull();
  });
  it("applies a property-limited permission to the property on the map", () => {
    const check = (scopes: any, id: number | null) =>
      scopeCoversProperty(scopes, "profiles", "view", id);
    expect(check(undefined, 2)).toBe(true);
    expect(check({ "profiles.view": [] }, 2)).toBe(true);
    expect(check({ "profiles.view": [1] }, 1)).toBe(true);
    expect(check({ "profiles.view": [1] }, 2)).toBe(false);
    expect(check({ "profiles:view": [1] }, 2)).toBe(false);
    expect(check({ "profiles.view": [1] }, null)).toBe(false);
  });
  it("reads the room to reopen from the address", () => {
    expect(roomIdFromSearch("?room=110")).toBe(110);
    expect(roomIdFromSearch("")).toBeNull();
    expect(roomIdFromSearch("?room=null")).toBeNull();
    expect(roomIdFromSearch("?room=-3")).toBeNull();
  });
});

describe("roomMatchesQuery", () => {
  const map = buildBuildingMap({
    buildings,
    floors,
    rooms,
    assignments,
    todayISO: TODAY,
  });
  const all = map.flatMap((b) => b.floors.flatMap((f) => f.rooms));
  const ids = (q: string) =>
    all.filter((r) => roomMatchesQuery(r, q)).map((r) => r.id);
  it("matches room numbers, names, codes and departments", () => {
    expect(ids("201")).toEqual([120]);
    expect(ids("three")).toEqual([111]);
    expect(ids("emp-42")).toEqual([120]);
    expect(ids("kitchen")).toEqual([110]);
    expect(ids("")).toHaveLength(all.length);
  });
});
