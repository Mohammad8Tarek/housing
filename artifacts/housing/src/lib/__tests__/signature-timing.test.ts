import { describe, expect, it } from "vitest";
import {
  limitError,
  limitLabel,
  splitLimit,
  stepDueAt,
} from "../signature-timing";
import { routeChoices } from "../../pages/hosting-requests/hosting-request-helpers";

describe("signature time limits", () => {
  it("shows a limit in the largest unit that fits exactly", () => {
    expect(splitLimit(2880)).toEqual({ value: 2, unit: "days" });
    expect(splitLimit(1500)).toEqual({ value: 25, unit: "hours" });
    expect(splitLimit(90)).toEqual({ value: 90, unit: "minutes" });
    expect(limitLabel(1440, true)).toBe("يوم");
    expect(limitLabel(2880, true)).toBe("يومين");
    expect(limitLabel(180, true)).toBe("3 ساعات");
    expect(limitLabel(15 * 1440, true)).toBe("15 يوم");
    expect(limitLabel(60, false)).toBe("1 hour");
    expect(limitLabel(2880, false)).toBe("2 days");
  });

  it("accepts no limit, and 5 minutes to 60 days", () => {
    for (const ok of [null, undefined, 5, 86_400])
      expect(limitError(ok, true)).toBeNull();
    for (const bad of [0, 4, 7.5, NaN, 86_401])
      expect(limitError(bad, true)).toContain("60 يوم");
  });

  it("counts from when the request reached the step", () => {
    const waitingSince = "2027-01-02T10:00:00Z";
    expect(
      stepDueAt({ timeLimitMinutes: 120, waitingSince })?.toISOString(),
    ).toBe("2027-01-02T12:00:00.000Z");
    expect(stepDueAt({ timeLimitMinutes: null, waitingSince })).toBeNull();
    expect(stepDueAt({ timeLimitMinutes: 120, waitingSince: null })).toBeNull();
  });
});

describe("routeChoices", () => {
  it("offers each post once, under the hotel's own name for it", () => {
    const choices = routeChoices([
      { roleRequired: "hr_manager", labelAr: "شؤون العاملين", labelEn: "HR" },
    ]);
    expect(choices[0]).toMatchObject({ labelAr: "شؤون العاملين" });
    const posts = choices.map((c) => c.roleRequired);
    expect(new Set(posts).size).toBe(posts.length);
    expect(posts).toContain("housing_manager");
    expect(posts).toContain("super_admin");
    expect(posts).not.toContain("none");
  });
});
