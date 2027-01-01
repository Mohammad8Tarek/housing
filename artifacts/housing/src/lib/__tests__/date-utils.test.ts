import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addDaysISO,
  calendarDaysBetween,
  extendFrom,
  formatDate,
  formatDateTime,
  getExportFileName,
  hotelDay,
  todayISO,
} from "../date-utils";
import { hotelDayRange } from "@workspace/dates";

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

describe("the day something happened, at the hotels", () => {
  afterEach(() => vi.useRealTimers());

  it("is the new day right after midnight, winter and summer", () => {
    // Winter (UTC+2): midnight is 22:00 UTC. Summer (UTC+3): 21:00 UTC.
    for (const [before, after, day] of [
      ["2026-12-31T21:59:59Z", "2026-12-31T22:00:00Z", "2027-01-01"],
      ["2026-07-14T20:59:59Z", "2026-07-14T21:00:00Z", "2026-07-15"],
    ] as const) {
      expect(hotelDay(before)).toBe(addDaysISO(day, -1));
      for (const moment of [after, new Date(after), Date.parse(after)])
        expect(hotelDay(moment)).toBe(day);
      expect(formatDate(after)).toBe(day.split("-").reverse().join("/"));
    }
  });

  it("never moves a date that has no time", () => {
    for (const day of ["2027-01-10", "2026-07-10", "1990-05-01"]) {
      const shown = day.split("-").reverse().join("/");
      expect(formatDate(day)).toBe(shown);
      expect(formatDate(shown)).toBe(shown);
      // How a picked date is saved in some columns.
      expect(formatDate(`${day}T00:00:00.000Z`)).toBe(shown);
      const [y, m, d] = day.split("-").map(Number);
      expect(formatDate(new Date(y!, m! - 1, d))).toBe(shown);
    }
  });

  it("runs from midnight to midnight, also when the clocks change", () => {
    const utc = (day: string) => {
      const { start, end } = hotelDayRange(day);
      return [start.toISOString(), new Date(end.getTime() + 1).toISOString()];
    };
    expect(utc("2027-01-01")).toEqual([
      "2026-12-31T22:00:00.000Z",
      "2027-01-01T22:00:00.000Z",
    ]);
    expect(utc("2026-07-15")).toEqual([
      "2026-07-14T21:00:00.000Z",
      "2026-07-15T21:00:00.000Z",
    ]);
    // 24 April 2026 is an hour short, 29 October 2026 an hour long.
    expect(utc("2026-04-24")).toEqual([
      "2026-04-23T22:00:00.000Z",
      "2026-04-24T21:00:00.000Z",
    ]);
    expect(utc("2026-10-29")).toEqual([
      "2026-10-28T21:00:00.000Z",
      "2026-10-29T22:00:00.000Z",
    ]);
  });

  it("starts today, and a new check-out day, at the hotels' midnight", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T22:30:00Z"));
    expect(todayISO()).toBe("2027-01-01");
    expect(extendFrom(null, 7)).toBe("2027-01-08");
    expect(extendFrom("2026-12-31", 7)).toBe("2027-01-08");
    expect(extendFrom("2027-01-10T00:00:00.000Z", 7)).toBe("2027-01-17");
    expect(calendarDaysBetween(new Date(), "2027-01-01")).toBe(0);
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
