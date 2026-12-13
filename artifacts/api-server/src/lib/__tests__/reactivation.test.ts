import { describe, it, expect } from "vitest";
import { canReactivateStatus } from "../reactivation.js";
import { profileHousingBlock } from "../../routes/assignments/eligibility.js";

describe("canReactivateStatus", () => {
  it("allows statuses that mean the person left the company", () => {
    for (const s of ["DEPARTED", "terminated", " Resigned ", "INACTIVE"]) {
      expect(canReactivateStatus(s)).toBe(true);
    }
  });

  it("refuses everyone else, transfers included", () => {
    for (const s of [
      "ACTIVE",
      "LEFT",
      "VACATION",
      "UNASSIGNED",
      "TRANSFERRED",
      "ARCHIVED",
      "",
      null,
      undefined,
    ]) {
      expect(canReactivateStatus(s)).toBe(false);
    }
  });

  it("a reactivated profile is no longer blocked from housing", () => {
    expect(profileHousingBlock("DEPARTED")).not.toBeNull();
    expect(profileHousingBlock("ACTIVE")).toBeNull();
  });
});
