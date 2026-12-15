import { describe, expect, it } from "vitest";
import {
  endNotBeforeStart,
  reservationBed,
  staysOverlap,
  toDay,
} from "../date-range";

describe("toDay", () => {
  it("reads plain days and ISO timestamps", () => {
    expect(toDay("2026-12-15")).toBe("2026-12-15");
    expect(toDay("2026-12-15T10:00:00.000Z")).toBe("2026-12-15");
    expect(toDay("")).toBeNull();
    expect(toDay(null)).toBeNull();
    expect(toDay("not a date")).toBeNull();
  });
});

describe("endNotBeforeStart (vacation dates)", () => {
  it("accepts the same day and later days", () => {
    expect(endNotBeforeStart("2026-12-15", "2026-12-15")).toBe(true);
    expect(endNotBeforeStart("2026-12-15", "2026-12-20")).toBe(true);
  });
  it("refuses an end before the start", () => {
    expect(endNotBeforeStart("2026-12-15", "2026-12-14")).toBe(false);
    expect(endNotBeforeStart("2026-12-15T00:00:00Z", "2026-12-01")).toBe(false);
  });
  it("does not judge a missing or unreadable date", () => {
    expect(endNotBeforeStart("2026-12-15", null)).toBe(true);
    expect(endNotBeforeStart(undefined, "2026-12-01")).toBe(true);
  });
});

describe("staysOverlap (bed reservations)", () => {
  const r = (checkIn: string, checkOut: string | null) => ({
    checkIn,
    checkOut,
  });
  it("catches overlapping periods with different arrival days", () => {
    expect(
      staysOverlap(
        r("2026-12-10", "2026-12-20"),
        r("2026-12-15", "2026-12-25"),
      ),
    ).toBe(true);
    expect(
      staysOverlap(
        r("2026-12-15", "2026-12-16"),
        r("2026-12-10", "2026-12-20"),
      ),
    ).toBe(true);
  });
  it("lets a guest arrive the day another leaves", () => {
    expect(
      staysOverlap(
        r("2026-12-10", "2026-12-15"),
        r("2026-12-15", "2026-12-20"),
      ),
    ).toBe(false);
  });
  it("treats a booking with no check-out as its arrival night", () => {
    expect(staysOverlap(r("2026-12-10", null), r("2026-12-10", null))).toBe(
      true,
    );
    expect(staysOverlap(r("2026-12-10", null), r("2026-12-11", null))).toBe(
      false,
    );
    expect(
      staysOverlap(r("2026-12-10", null), r("2026-12-01", "2026-12-31")),
    ).toBe(true);
  });
});

describe("reservationBed", () => {
  it("reads the column, else the notes tag", () => {
    expect(reservationBed({ bedNumber: "2", notes: "" })).toBe("2");
    expect(reservationBed({ bedNumber: "", notes: "[سرير رقم: 3] x" })).toBe(
      "3",
    );
    expect(reservationBed({ bedNumber: "ALL", notes: "" })).toBeNull();
    expect(reservationBed({ bedNumber: "", notes: "no bed" })).toBeNull();
  });
});
