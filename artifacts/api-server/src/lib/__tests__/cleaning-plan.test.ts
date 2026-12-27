import { describe, expect, it } from "vitest";
import { roomNeedsCleaning, roomReadiness } from "@workspace/report-rows";
import {
  byPlace,
  canClean,
  distributeRooms,
  planState,
} from "../cleaning-plan";
import { roomStatusAfterCleaning } from "../room-status";

describe("roomNeedsCleaning", () => {
  it("agrees with the shared room readiness count", () => {
    const statuses = [
      "available",
      "inspected",
      "dirty",
      "DIRTY",
      "in_cleaning",
      "occupied",
      "occupied_dirty",
      "occupied_vacation",
      "out_of_service",
      "out_of_order",
      null,
    ];
    const rooms = statuses.map((status, i) => ({ id: i + 1, status }));
    const r = roomReadiness(rooms, new Map());
    expect(statuses.filter(roomNeedsCleaning)).toHaveLength(
      r.dirty + r.occupiedDirty,
    );
  });
});

describe("roomStatusAfterCleaning", () => {
  it("makes an empty room ready and keeps a lived-in one occupied", () => {
    expect(roomStatusAfterCleaning("dirty", 0)).toBe("available");
    expect(roomStatusAfterCleaning("occupied_dirty", 2)).toBe("occupied");
    expect(roomStatusAfterCleaning("occupied_dirty", 0)).toBe("occupied");
    // Marked plain "dirty" by the bulk action while someone lives there.
    expect(roomStatusAfterCleaning("dirty", 1)).toBe("occupied");
    expect(roomStatusAfterCleaning(null, null)).toBe("available");
  });
});

describe("planState", () => {
  it("follows the room, not only the task", () => {
    expect(planState("dirty", null)).toBe("UNASSIGNED");
    expect(planState("occupied_dirty", "PENDING")).toBe("ASSIGNED");
    expect(planState("available", "DONE")).toBe("DONE");
    // Someone moved out after it was cleaned.
    expect(planState("dirty", "DONE")).toBe("UNASSIGNED");
    expect(planState("out_of_service", "PENDING")).toBe("BLOCKED");
    expect(planState("available", null)).toBeNull();
  });
});

describe("canClean", () => {
  it("takes only housekeeping workers who are at work", () => {
    const w = (specialty: string, status: string) => ({ specialty, status });
    expect(canClean(w("housekeeping", "available"))).toBe(true);
    expect(canClean(w("housekeeping", "busy"))).toBe(true);
    expect(canClean(w("housekeeping", "on_leave"))).toBe(false);
    expect(canClean(w("housekeeping", "inactive"))).toBe(false);
    expect(canClean(w("plumbing", "available"))).toBe(false);
  });
});

describe("distributeRooms", () => {
  const rooms = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

  it("shares rooms evenly, each worker a run of neighbours", () => {
    const out = distributeRooms(rooms(7), [
      { id: 1, load: 0 },
      { id: 2, load: 0 },
      { id: 3, load: 0 },
    ]);
    expect(out.get(1)).toEqual([1, 2, 3]);
    expect(out.get(2)).toEqual([4, 5]);
    expect(out.get(3)).toEqual([6, 7]);
  });

  it("gives more to whoever has fewer rooms already", () => {
    const out = distributeRooms(rooms(4), [
      { id: 1, load: 5 },
      { id: 2, load: 1 },
    ]);
    expect(out.get(1)).toEqual([]);
    expect(out.get(2)).toEqual([1, 2, 3, 4]);
  });

  it("loses no room and repeats none", () => {
    const out = distributeRooms(rooms(79), [
      { id: 1, load: 3 },
      { id: 2, load: 0 },
      { id: 3, load: 11 },
    ]);
    expect([...out.values()].flat()).toEqual(rooms(79));
    // 93 rooms in all, 31 each.
    expect([...out.values()].map((r) => r.length)).toEqual([28, 31, 20]);
  });

  it("does nothing without workers or rooms", () => {
    expect(distributeRooms(rooms(3), []).size).toBe(0);
    expect(distributeRooms([], [{ id: 1, load: 0 }]).get(1)).toEqual([]);
  });
});

describe("byPlace", () => {
  it("orders by building, floor and room number", () => {
    const place = (b: string | null, f: string, r: string) => ({
      buildingName: b,
      floorNumber: f,
      roomNumber: r,
    });
    const sorted = [
      place("B", "1", "101"),
      place("A", "10", "1001"),
      place("A", "2", "210"),
      place("A", "2", "29"),
    ].sort(byPlace);
    expect(sorted.map((p) => p.roomNumber)).toEqual([
      "29",
      "210",
      "1001",
      "101",
    ]);
  });
});
