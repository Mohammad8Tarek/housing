import { describe, expect, it } from "vitest";
import { computeReportAnalytics } from "@workspace/report-rows";

// Live case from 2026-12-14: 80 rooms, 79 vacant but waiting for cleaning,
// 1 occupied; 11 tickets, 10 resolved and 1 "pending".
const buildings = [{ id: 1, name: "B8" }];
const rooms = Array.from({ length: 80 }, (_, i) => ({
  id: i + 1,
  buildingId: 1,
  floorId: 1,
  capacity: 3,
  status: i === 0 ? "occupied_dirty" : "dirty",
}));
const assignments = [{ id: 1, roomId: 1, status: "ACTIVE" }];
const maintenance = [
  ...Array.from({ length: 10 }, (_, i) => ({
    id: i + 1,
    status: "resolved",
    priority: "medium",
  })),
  { id: 11, status: "pending", priority: "high" },
];

describe("computeReportAnalytics KPIs", () => {
  const { analytics } = computeReportAnalytics({
    ar: false,
    rooms,
    assignments,
    buildings,
    floors: [],
    profiles: [],
    maintenance,
    reservations: [],
    hostings: [],
  });

  it("counts vacant rooms waiting for cleaning as available, like the per-building rows and the Housing module", () => {
    expect(analytics.availableRooms).toBe(79);
    expect(analytics.byBuilding[0].availableRooms).toBe(79);
    expect(analytics.cleanReadyRooms).toBe(0);
    expect(analytics.dirtyRooms).toBe(79);
    expect(analytics.occupiedRooms).toBe(1);
  });

  it("counts a pending ticket as open, so every ticket is in a status bucket", () => {
    expect(analytics.openMaint).toBe(1);
    expect(analytics.inProg).toBe(0);
    expect(analytics.resolvedMaint).toBe(10);
    expect(
      analytics.openMaint + analytics.inProg + analytics.resolvedMaint,
    ).toBe(analytics.totalMaint);
  });
});
