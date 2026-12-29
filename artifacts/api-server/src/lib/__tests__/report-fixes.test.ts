import { describe, it, expect } from "vitest";
import { stayDaysInHouse } from "../stay-days.js";
import { computeManagerFlash } from "@workspace/report-rows/manager-flash";
import { processDailyMovement } from "@workspace/report-rows/processors/operations";
import { translateCheckoutReason } from "@workspace/report-rows/value-translators";

describe("stayDaysInHouse (Custom Reports days in house)", () => {
  const now = new Date("2026-12-15T09:00:00Z");
  it("counts an open stay up to today, not to the expected check-out", () => {
    expect(stayDaysInHouse("2026-12-13T10:00:00Z", null, "ACTIVE", now)).toBe(
      2,
    );
  });
  it("ignores a check-out date on a stay that is still open", () => {
    expect(
      stayDaysInHouse("2026-12-13T10:00:00Z", "2027-01-01", "VACATION", now),
    ).toBe(2);
  });
  it("counts a closed stay up to its check-out", () => {
    expect(
      stayDaysInHouse("2026-12-01", "2026-12-11T18:00:00Z", "CHECKED_OUT", now),
    ).toBe(10);
  });
  it("is 0 without a check-in", () => {
    expect(stayDaysInHouse(null, null, "ACTIVE", now)).toBe(0);
  });
});

describe("computeManagerFlash breakdowns", () => {
  const base = {
    reportDate: "2026-12-15",
    rooms: [],
    buildings: [],
    floors: [],
    reservations: [],
    maintenance: [],
  };
  const profiles = [
    { id: 1, department: "Kitchen", nationality: "Egypt" },
    { id: 2, department: "Kitchen", nationality: "Egyptian" },
    { id: 3, department: "Front Office", nationality: "Indian" },
    { id: 4, department: "Spa", nationality: "Egyptian" }, // not housed
  ];
  const assignments = [
    { id: 10, profileId: 1, status: "ACTIVE" },
    { id: 11, profileId: 2, status: "VACATION" },
    { id: 12, profileId: 3, status: "ACTIVE" },
    { id: 13, profileId: 3, status: "ACTIVE" }, // counted once
    { id: 14, profileId: 4, status: "CHECKED_OUT" },
  ];

  it("counts only people in house, once each", () => {
    const r = computeManagerFlash({
      ...base,
      ar: false,
      profiles,
      assignments,
    });
    const depts = Object.fromEntries(
      r.departmentBreakdown.map((d: any) => [d.name, d.count]),
    );
    expect(depts).toEqual({ Kitchen: 2, "Front Office": 1 });
    expect(r.metrics.inHouseResidents).toBe(3);
  });

  it("counts Egypt and Egyptian as one nationality in English", () => {
    const r = computeManagerFlash({
      ...base,
      ar: false,
      profiles,
      assignments,
    });
    const nats = Object.fromEntries(
      r.nationalityBreakdown.map((d: any) => [d.name, d.count]),
    );
    expect(nats).toEqual({ Egyptian: 2, Indian: 1 });
  });

  it("counts a move to another hotel on its move date", () => {
    const r = computeManagerFlash({
      ...base,
      ar: false,
      profiles,
      assignments: [
        {
          id: 20,
          profileId: 1,
          status: "TRANSFERRED",
          checkOutDate: "2026-12-15T08:00:00Z",
        },
      ],
    });
    expect(r.metrics.roomTransfers).toBe(1);
  });
});

describe("processDailyMovement", () => {
  const ctx = (assignments: any[], profiles: any[]) => ({
    ar: false,
    filterBuilding: "all",
    filterDepartment: "all",
    filterRoomType: "all",
    assignments,
    reservations: [],
    buildingMap: { 1: "A" },
    roomMap: { 5: { id: 5, roomNumber: "340", buildingId: 1 } },
    empMap: Object.fromEntries(profiles.map((p) => [p.id, p])),
    filteredBuildingIds: new Set([1]),
    applySearchAndDate: (d: any[]) => d,
  });

  const moved = {
    id: 1,
    profileId: 257,
    roomId: 5,
    status: "TRANSFERRED",
    checkInDate: "2026-12-15T07:00:00Z",
    checkOutDate: "2026-12-15T07:30:00Z",
    notes: "تم النقل إلى فندق El Waha New - الغرفة 101",
    profileFirstName: "TEST",
    profileLastName: "Claude",
    profileDepartment: "Kitchen",
  };

  it("lists a moved stay once as a transfer, not also as a check-out", () => {
    const rows = processDailyMovement(ctx([moved], []) as any);
    const kinds = rows.map((r: any) => r.typeKey).sort();
    expect(kinds).toEqual(["check_in", "transfer"]);
  });

  it("uses the stay's own name and department when the profile is archived", () => {
    const rows = processDailyMovement(ctx([moved], []) as any);
    const t = rows.find((r: any) => r.typeKey === "transfer");
    expect(t.profileName).toBe("TEST Claude");
    expect(t.department).toBe("Kitchen");
    expect(t.movementType).toBe("Property Move");
    expect(String(t.rawDate)).toBe("2026-12-15T07:30:00Z");
  });

  it("lists a room move once, without a new check-in for the new room", () => {
    const at = "2026-12-20T09:00:00.000Z";
    const rows = processDailyMovement(
      ctx(
        [
          {
            ...moved,
            checkInDate: "2026-12-01",
            checkOutDate: at,
            notes: "تم النقل إلى الغرفة 341",
          },
          {
            ...moved,
            id: 2,
            status: "ACTIVE",
            checkInDate: at,
            checkOutDate: null,
            notes: "",
          },
        ],
        [],
      ) as any,
    );
    expect(rows.map((r: any) => [r.typeKey, r.rawDate])).toEqual([
      ["transfer", at],
      ["check_in", "2026-12-01"],
    ]);
  });

  it("names an arrival from another hotel as that", () => {
    const [row] = processDailyMovement(
      ctx(
        [
          {
            ...moved,
            status: "ACTIVE",
            checkOutDate: null,
            notes: "تم النقل بين الفنادق من Taal (الغرفة 204)",
          },
        ],
        [],
      ) as any,
    );
    expect(row.movementType).toBe("Arrival From Another Hotel");
  });

  it("still lists an ordinary check-out", () => {
    const rows = processDailyMovement(
      ctx(
        [{ ...moved, status: "CHECKED_OUT", notes: "" }],
        [
          {
            id: 257,
            firstName: "TEST",
            lastName: "Claude",
            department: "Kitchen",
          },
        ],
      ) as any,
    );
    expect(rows.map((r: any) => r.typeKey).sort()).toEqual([
      "check_in",
      "check_out",
    ]);
  });
});

describe("translateCheckoutReason", () => {
  it("labels known codes", () => {
    expect(translateCheckoutReason("contract_end", false)).toBe(
      "Contract Termination / End",
    );
    expect(translateCheckoutReason("contract_end", true)).toBe(
      "انتهاء عقد العمل",
    );
  });
  it("keeps free text as written", () => {
    expect(translateCheckoutReason("سافر بلده", true)).toBe("سافر بلده");
    expect(translateCheckoutReason("", true)).toBe("");
  });
});
