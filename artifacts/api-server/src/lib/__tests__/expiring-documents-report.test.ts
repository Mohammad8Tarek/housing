// Reports → Expiring Documents: one row per resident document (ID card,
// passport, contract) with a date, filtered by the status the bell links to.
import { describe, expect, it } from "vitest";
import {
  buildReportMaps,
  buildReportRows,
  type ReportDatasets,
  type ReportFilters,
} from "@workspace/report-rows";
import {
  documentMatchesStatus,
  residentDocuments,
  todayIn,
} from "@workspace/report-rows/processors/documents";

const TODAY = "2026-12-16";

function datasets(settings: any = {}): ReportDatasets {
  return {
    buildings: [{ id: 1, name: "A" }],
    floors: [{ id: 1, buildingId: 1, floorNumber: 1 }],
    rooms: [{ id: 10, roomNumber: "101", buildingId: 1, floorId: 1 }],
    profiles: [
      {
        id: 1,
        profileId: "E1",
        firstName: "Ali",
        lastName: "Hassan",
        status: "ACTIVE",
        department: "Front Office",
        idExpiryDate: "2026-12-01", // expired
        passportExpiryDate: "2027-01-10", // 25 days
        contractEndDate: "2027-06-30", // later
      },
      {
        id: 2,
        profileId: "E2",
        firstName: "Mona",
        lastName: "Adel",
        status: "VACATION",
        department: "Kitchen",
        contractEndDate: "2027-01-15", // 30 days
      },
      {
        id: 3,
        profileId: "E3",
        firstName: "Open",
        lastName: "Contract",
        status: "ACTIVE",
        openContract: true,
        contractEndDate: "2026-12-20",
      },
      {
        id: 4,
        profileId: "E4",
        firstName: "Gone",
        lastName: "Away",
        status: "CHECKED_OUT",
        idExpiryDate: "2026-12-02",
      },
    ],
    assignments: [{ id: 1, profileId: 1, roomId: 10, status: "ACTIVE" }],
    reservations: [],
    maintenance: [],
    hostings: [],
    equipmentInventory: [],
    gateLogs: [],
    vacations: [],
    settings,
  } as any;
}

function rows(over: Partial<ReportFilters> = {}, settings: any = {}): any[] {
  const d = datasets(settings);
  const f: ReportFilters = {
    ar: false,
    activeTab: "expiring_documents",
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
    today: TODAY,
    ...over,
  };
  return buildReportRows(f, d, buildReportMaps(d, false));
}

const key = (r: any) => `${r.profileCode}:${r.documentKind}`;

describe("expiring documents report", () => {
  it("lists current residents' dated documents, soonest first", () => {
    expect(rows().map(key)).toEqual([
      "E1:id",
      "E1:passport",
      "E2:contract",
      "E1:contract",
    ]);
  });

  it("skips open contracts and people who left", () => {
    const all = rows().map(key);
    expect(all).not.toContain("E3:contract");
    expect(all.some((k) => k.startsWith("E4"))).toBe(false);
  });

  it("filters by status like the bell link", () => {
    expect(rows({ filterStatus: "expired" }).map(key)).toEqual(["E1:id"]);
    expect(rows({ filterStatus: "due_30" }).map(key)).toEqual([
      "E1:id",
      "E1:passport",
      "E2:contract",
    ]);
    expect(rows({ filterStatus: "due_29" }).map(key)).toEqual([
      "E1:id",
      "E1:passport",
    ]);
    expect(rows({ filterStatus: "valid" }).map(key)).toEqual([
      "E1:passport",
      "E2:contract",
      "E1:contract",
    ]);
  });

  it("filters by document kind and shows days, status and room", () => {
    const [r] = rows({ filterCategory: "passport" });
    expect(key(r)).toBe("E1:passport");
    expect(r.daysRemaining).toBe(25);
    expect(r.expiryDate).toBe("10/01/2027");
    expect(r.expStatus).toBe("Expiring soon");
    expect(r.assignedRoom).toContain("101");
    const [c] = rows({
      filterCategory: "contract",
      filterStatus: "valid",
    }).filter((x) => x.profileCode === "E1");
    expect(c.expStatus).toBe("Valid");
  });

  it("uses the property's alert window for the status label", () => {
    const [c] = rows(
      { filterCategory: "contract" },
      { documentExpiryAlertDays: 200 },
    ).filter((x) => x.profileCode === "E1");
    expect(c.expStatus).toBe("Expiring soon");
  });

  it("gives every row a unique id", () => {
    const ids = rows().map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("document helpers", () => {
  it("reads camelCase or snake_case dates", () => {
    expect(
      residentDocuments({ id_expiry_date: "2027-02-01T00:00:00Z" }),
    ).toEqual([{ kind: "id", date: "2027-02-01" }]);
    expect(
      residentDocuments({
        employmentType: "THIRD_PARTY",
        contractEndDate: "2027-02-01",
      }),
    ).toEqual([]);
  });

  it("matches status filters", () => {
    expect(documentMatchesStatus(-1, "expired")).toBe(true);
    expect(documentMatchesStatus(0, "expired")).toBe(false);
    expect(documentMatchesStatus(45, "due_45")).toBe(true);
    expect(documentMatchesStatus(46, "due_45")).toBe(false);
    expect(documentMatchesStatus(46, "all")).toBe(true);
  });

  it("counts today in the given time zone", () => {
    const late = new Date("2026-12-16T23:30:00Z");
    expect(todayIn("Africa/Cairo", late)).toBe("2026-12-17");
    expect(todayIn("UTC", late)).toBe("2026-12-16");
  });
});
