import { describe, expect, it } from "vitest";
import {
  renderHousingDailyCsv,
  renderHousingDailyHtml,
  type HousingDailyReport,
} from "../housing-daily-report";

const base: HousingDailyReport = {
  propertyName: "Test Housing",
  date: "2026-12-13",
  checkIns: [],
  transfers: [],
  checkOuts: [],
  violations: [],
  summary: {
    checkIns: 0,
    transfers: 0,
    checkOuts: 0,
    occupied: 40,
    violations: 0,
    unapprovedViolations: 0,
  },
};

const withNoGate: HousingDailyReport = {
  ...base,
  noGate: {
    days: 7,
    total: 3,
    rows: [
      {
        name: "أحمد <علي>",
        nameEn: "Ahmed Ali",
        code: "E100",
        room: "101",
        building: "A",
        lastScanAt: null,
        daysSinceScan: null,
        direction: null,
      },
      {
        name: "منى",
        nameEn: "Mona",
        code: "E200",
        room: "202",
        building: "B",
        lastScanAt: "2026-12-01T08:00:00.000Z",
        daysSinceScan: 12,
        direction: "OUT",
      },
    ],
  },
};

describe("housing daily report: no gate activity section", () => {
  it("is left out when the check is off", () => {
    const html = renderHousingDailyHtml(base, "en");
    expect(html).not.toContain("No gate activity");
    expect(html).not.toContain("no gate scan");
    expect(renderHousingDailyCsv(base, "en")).not.toContain("No gate activity");
  });

  it("lists residents with when they last passed the gate (English)", () => {
    const html = renderHousingDailyHtml(withNoGate, "en");
    expect(html).toContain("Residents with no gate scan for 7+ days (3)");
    expect(html).toContain("Not since check-in");
    expect(html).toContain("12 days ago (out)");
    expect(html).toContain("Showing the first 2");
  });

  it("escapes names and uses Arabic labels", () => {
    const html = renderHousingDailyHtml(withNoGate, "ar");
    expect(html).toContain("مقيمون لم يمروا على البوابة منذ 7 يوم أو أكثر (3)");
    expect(html).toContain("أحمد &lt;علي&gt;");
    expect(html).toContain("منذ 12 يوم (خروج)");
  });

  it("adds one CSV row per listed resident", () => {
    const csv = renderHousingDailyCsv(withNoGate, "en");
    const lines = csv
      .split("\r\n")
      .filter((l) => l.includes("No gate activity"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Not since check-in");
    expect(lines[1]).toContain("2026-12-01 OUT");
  });
});

const withDocuments: HousingDailyReport = {
  ...base,
  documents: {
    days: 30,
    total: 2,
    expired: 1,
    rows: [
      {
        name: "سارة",
        nameEn: "Sara",
        code: "E300",
        room: "303",
        building: "C",
        kind: "passport",
        expiryDate: "2026-12-03",
        daysLeft: -10,
      },
      {
        name: "كريم",
        nameEn: "Karim",
        code: "E400",
        room: "—",
        building: "",
        kind: "id",
        expiryDate: "2027-01-02",
        daysLeft: 20,
      },
    ],
  },
};

describe("housing daily report: expiring documents section", () => {
  it("is left out when the alert is off or nothing is due", () => {
    const html = renderHousingDailyHtml(base, "en");
    expect(html).not.toContain("Documents due");
    const none = renderHousingDailyHtml(
      { ...base, documents: { days: 30, total: 0, expired: 0, rows: [] } },
      "en",
    );
    expect(none).not.toContain("Documents expired or expiring");
    expect(none).toContain("Documents due");
  });

  it("lists each document with its date and days (English)", () => {
    const html = renderHousingDailyHtml(withDocuments, "en");
    expect(html).toContain(
      "Documents expired or expiring within 30 days (2, 1 expired)",
    );
    expect(html).toContain("03/12/2026 (expired 10 days ago)");
    expect(html).toContain("02/01/2027 (20 days left)");
    expect(html).toContain("Passport");
  });

  it("uses Arabic labels", () => {
    const html = renderHousingDailyHtml(withDocuments, "ar");
    expect(html).toContain(
      "مستندات منتهية أو تنتهي خلال 30 يوم (2، منها 1 منتهي)",
    );
    expect(html).toContain("جواز السفر");
    expect(html).toContain("باقي 20 يوم");
  });

  it("adds one CSV row per listed document", () => {
    const csv = renderHousingDailyCsv(withDocuments, "en");
    const lines = csv.split("\r\n").filter((l) => l.includes("Documents due"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Passport 2026-12-03");
    expect(lines[1]).toContain("ID card 2027-01-02");
  });
});

describe("housing daily report: room moves", () => {
  it("reads only this property's moves from the shared log", async () => {
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const { roomMovesForDaySql } = await import("../housing-daily-report");
    const q = new PgDialect().sqlToQuery(roomMovesForDaySql(7, "2026-12-15"));
    expect(q.sql).toContain("FROM public.room_moves");
    expect(q.sql).toMatch(/WHERE property_id = \$1/);
    expect(q.params[0]).toBe(7);
    expect(q.params).toContain("2026-12-15");
  });
});
