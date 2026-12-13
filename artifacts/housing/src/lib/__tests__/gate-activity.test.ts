import { describe, expect, it } from "vitest";
import { daysSinceScan, gateActivityLabel } from "../gate-activity";

const now = new Date("2026-12-13T12:00:00Z");

describe("daysSinceScan", () => {
  it("floors to whole days and is null when never scanned", () => {
    expect(daysSinceScan("2026-12-01T12:00:00Z", now)).toBe(12);
    expect(daysSinceScan("2026-12-13T09:00:00Z", now)).toBe(0);
    expect(daysSinceScan(null, now)).toBeNull();
    expect(daysSinceScan("not a date", now)).toBeNull();
  });
});

describe("gateActivityLabel", () => {
  it("says when and which way, in Arabic and English", () => {
    expect(gateActivityLabel("2026-12-01T12:00:00Z", "OUT", true, now)).toBe(
      "آخر مرور على البوابة منذ 12 يوم (خروج)",
    );
    expect(gateActivityLabel("2026-12-11T12:00:00Z", "IN", true, now)).toBe(
      "آخر مرور على البوابة منذ يومين (دخول)",
    );
    expect(gateActivityLabel("2026-12-01T12:00:00Z", "OUT", false, now)).toBe(
      "Last gate scan 12 days ago, going out",
    );
  });

  it("says today for a scan less than a day old", () => {
    expect(gateActivityLabel("2026-12-13T09:00:00Z", "IN", true, now)).toBe(
      "آخر مرور على البوابة اليوم (دخول)",
    );
    expect(gateActivityLabel("2026-12-13T09:00:00Z", null, false, now)).toBe(
      "Last gate scan today",
    );
  });

  it("covers a resident who was never scanned", () => {
    expect(gateActivityLabel(null, null, true, now)).toBe(
      "لم يمر على البوابة منذ التسكين",
    );
    expect(gateActivityLabel(null, null, false, now)).toBe(
      "No gate scan since check-in",
    );
  });
});
