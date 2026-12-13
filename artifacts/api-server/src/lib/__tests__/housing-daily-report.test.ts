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
