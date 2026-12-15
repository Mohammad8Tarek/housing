import { describe, expect, it } from "vitest";
import { spreadsheetSafe } from "../csv-safe.js";
import { renderCsv } from "../report-schedules.js";
import { renderDailyReportCsv } from "../maintenance-daily-report.js";

describe("spreadsheetSafe", () => {
  it("turns formula-looking text into plain text", () => {
    expect(spreadsheetSafe('=HYPERLINK("http://x","y")')).toBe(
      `'=HYPERLINK("http://x","y")`,
    );
    expect(spreadsheetSafe("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(spreadsheetSafe("-2+3+cmd|x")).toBe("'-2+3+cmd|x");
    expect(spreadsheetSafe("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(spreadsheetSafe("\t=1+1")).toBe("'\t=1+1");
  });

  it("leaves ordinary values and plain numbers alone", () => {
    expect(spreadsheetSafe("Ahmed")).toBe("Ahmed");
    expect(spreadsheetSafe("أحمد")).toBe("أحمد");
    expect(spreadsheetSafe("-5")).toBe("-5");
    expect(spreadsheetSafe("+201001234567")).toBe("+201001234567");
    expect(spreadsheetSafe(12)).toBe("12");
    expect(spreadsheetSafe(null)).toBe("");
  });
});

describe("CSV writers", () => {
  it("scheduled report CSV neutralises formula cells", () => {
    const csv = renderCsv(
      [{ key: "name", label: "Name" }],
      [{ name: "=1+1" }, { name: "Mona" }],
    );
    expect(csv).toContain("\r\n'=1+1\r\n");
    expect(csv).toContain("\r\nMona");
  });

  it("maintenance daily CSV neutralises formula cells", () => {
    const csv = renderDailyReportCsv({
      rows: [
        {
          ticketNo: "MNT-1",
          location: "=HYPERLINK(1)",
          department: { ar: "", en: "" },
          service: { ar: "", en: "" },
          status: { ar: "", en: "" },
          source: "resident",
          technician: "@x",
          start: null,
          end: null,
          durationMinutes: null,
          overdue: false,
        },
      ],
    } as any);
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
    expect(csv).toContain(`"'@x"`);
  });
});
