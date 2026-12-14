import { describe, expect, it } from "vitest";
import {
  DEFAULT_CARD_VALIDITY_DAYS,
  resolveCardDeparture,
} from "../lock-card-expiry";

const now = new Date("2026-12-14T10:00:00Z");
const days = (d: Date) => Math.round((d.getTime() - now.getTime()) / 86400000);

describe("resolveCardDeparture", () => {
  it("uses the stay's checkout date when it is known", () => {
    expect(resolveCardDeparture("2027-01-31", now).toISOString()).toBe(
      "2027-01-31T00:00:00.000Z",
    );
    expect(
      resolveCardDeparture(new Date("2027-03-01T12:00:00Z"), now).toISOString(),
    ).toBe("2027-03-01T12:00:00.000Z");
  });

  it("keeps a checkout dated today", () => {
    expect(resolveCardDeparture("2026-12-14", now).toISOString()).toBe(
      "2026-12-14T00:00:00.000Z",
    );
  });

  it("never issues an open-ended card", () => {
    for (const v of [null, undefined, "", "not a date"]) {
      expect(days(resolveCardDeparture(v as any, now))).toBe(
        DEFAULT_CARD_VALIDITY_DAYS,
      );
    }
  });

  it("falls back to the bounded default for a past checkout", () => {
    expect(days(resolveCardDeparture("2026-11-01", now))).toBe(
      DEFAULT_CARD_VALIDITY_DAYS,
    );
  });
});
