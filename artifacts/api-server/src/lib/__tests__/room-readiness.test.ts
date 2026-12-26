import { describe, expect, it } from "vitest";
import { roomReadiness } from "@workspace/report-rows";

const rooms = (...statuses: string[]) =>
  statuses.map((status, i) => ({ id: i + 1, status }));

describe("roomReadiness", () => {
  it("does not call a dirty vacant room ready (99% ready with 80 dirty)", () => {
    const all = rooms(...Array(79).fill("dirty"), "occupied_dirty");
    expect(roomReadiness(all, new Map([[80, 1]]))).toEqual({
      total: 80,
      ready: 0,
      occupied: 1,
      dirty: 79,
      maintenance: 0,
      occupiedDirty: 1,
      rate: 0,
    });
  });

  it("puts every room in exactly one group", () => {
    const all = rooms(
      "available",
      "inspected",
      "room_vacant",
      "dirty",
      "in_cleaning",
      "occupied",
      "occupied_vacation",
      "out_of_service",
      "OUT_OF_ORDER",
      "available",
    );
    const r = roomReadiness(all, new Map([[10, 2]]));
    expect(r).toMatchObject({
      ready: 3,
      dirty: 2,
      occupied: 3,
      maintenance: 2,
      rate: 30,
    });
    expect(r.ready + r.dirty + r.occupied + r.maintenance).toBe(all.length);
  });

  it("counts hosted guests, who have no stay row, by the room's occupancy", () => {
    expect(
      roomReadiness(
        [{ id: 1, status: "available", currentOccupancy: 1 }],
        new Map(),
      ),
    ).toMatchObject({ ready: 0, occupied: 1 });
  });

  it("reads 0% for a hotel with no rooms", () => {
    expect(roomReadiness([], new Map()).rate).toBe(0);
  });
});
