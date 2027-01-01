import { afterEach, describe, expect, it, vi } from "vitest";
import {
  calendarDaysBetween,
  formatDate,
  formatDateTime,
  getExportFileName,
} from "../date-utils";

// AGENTS.md rule 7: dates are always Day/Month/Year.
describe("date formatting (DD/MM/YYYY)", () => {
  afterEach(() => vi.useRealTimers());

  it("formats as day/month/year", () => {
    expect(formatDate("2026-03-04")).toBe("04/03/2026");
    expect(formatDate(new Date(2026, 11, 25))).toBe("25/12/2026");
  });

  it("uses the fallback for empty or invalid input", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate("", "-")).toBe("-");
    expect(formatDate("not a date")).toBe("—");
  });

  it("names export files prefix_DD-MM-YYYY.ext", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 9, 12));
    expect(getExportFileName("Rooms Report")).toBe(
      "Rooms_Report_09-01-2026.xlsx",
    );
    expect(getExportFileName("a/b", "pdf")).toBe("a_b_09-01-2026.pdf");
  });
});

describe("formatDateTime", () => {
  it("shows a moment on the hotels' clock, winter and summer", () => {
    for (const value of [
      "2027-01-01T19:33:20.460Z",
      "2027-01-01T19:33:20.460137+00:00",
      "2027-01-01 19:33:20.460137+00",
      "2027-01-01T21:33:20+0200",
      new Date("2027-01-01T19:33:20Z"),
      Date.parse("2027-01-01T19:33:20Z"),
    ])
      expect(formatDateTime(value)).toBe("01/01/2027 21:33");
    expect(formatDateTime("2026-07-15T09:05:00Z")).toBe("15/07/2026 12:05");
  });

  it("moves to the next day with the hotels' clock", () => {
    expect(formatDateTime("2026-12-31T22:00:00Z")).toBe("01/01/2027 00:00");
  });

  it("gives a date with no time no time at all", () => {
    expect(formatDateTime("2027-01-12")).toBe("12/01/2027");
    expect(formatDateTime("12/01/2027")).toBe("12/01/2027");
  });

  it("leaves a time with no zone as it is written", () => {
    expect(formatDateTime("2027-01-01 08:15:00")).toBe("01/01/2027 08:15");
  });

  it("uses the fallback for empty or invalid input", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("", "-")).toBe("-");
    expect(formatDateTime("not a date")).toBe("—");
    expect(formatDateTime("2027-02-31 08:15")).toBe("—");
  });
});

describe("calendarDaysBetween", () => {
  it("counts days on the calendar, not 24-hour blocks", () => {
    const evening = new Date(2026, 11, 29, 19, 30);
    expect(calendarDaysBetween(evening, "2026-12-30")).toBe(1);
    expect(calendarDaysBetween(evening, "2026-12-29")).toBe(0);
    expect(calendarDaysBetween(evening, "2026-12-28")).toBe(-1);
  });

  it("gives 0 for a stay that starts and ends the same day", () => {
    expect(
      calendarDaysBetween("2026-12-29T01:00:00Z", "2026-12-29T21:00:00Z"),
    ).toBe(0);
  });

  it("is null when a date is missing", () => {
    expect(calendarDaysBetween(null, "2026-12-29")).toBeNull();
    expect(calendarDaysBetween("2026-12-29", "")).toBeNull();
  });
});
