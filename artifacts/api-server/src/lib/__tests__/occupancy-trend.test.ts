import { describe, expect, it } from "vitest";
import { occupancyTrend, trendStart } from "../occupancy-trend";

const now = new Date("2026-12-26T10:00:00Z");
const capacityByRoom = new Map([
  [1, 2],
  [2, 3],
  [3, 1],
  [4, 4],
]);
const trend = (stays: any[], days = 3) =>
  occupancyTrend({ stays, capacityByRoom, days, now });

describe("occupancyTrend", () => {
  it("shows zero for every day of an empty hotel, never an invented rate", () => {
    expect(trend([], 7).map((p) => p.occupancy)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it("counts a stay from its check-in day until the day before check-out", () => {
    const points = trend([
      {
        roomId: 1,
        status: "CHECKED_OUT",
        checkInDate: "2026-12-24T09:00:00.000Z",
        checkOutDate: "2026-12-26T08:00:00.000Z",
      },
      { roomId: 2, status: "ACTIVE", checkInDate: "2026-12-25" },
    ]);
    expect(points.map((p) => p.date)).toEqual([
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
    ]);
    expect(points.map((p) => p.occupiedBeds)).toEqual([1, 2, 1]);
    expect(points.map((p) => p.occupancy)).toEqual([25, 50, 25]);
  });

  it("counts a room once, and every bed of an entire-room stay", () => {
    const [today] = trend(
      [
        { roomId: 1, status: "ACTIVE", checkInDate: "2026-12-01" },
        { roomId: 1, status: "ACTIVE", checkInDate: "2026-12-01" },
        {
          roomId: 4,
          status: "ACTIVE",
          checkInDate: "2026-12-01",
          isEntireRoom: true,
        },
      ],
      1,
    );
    expect(today).toMatchObject({
      occupancy: 50,
      occupiedBeds: 6,
      capacity: 10,
    });
  });

  it("starts the window so that it ends today", () => {
    expect(trendStart(1, now)).toBe("2026-12-26");
    expect(trendStart(7, now)).toBe("2026-12-20");
  });
});
