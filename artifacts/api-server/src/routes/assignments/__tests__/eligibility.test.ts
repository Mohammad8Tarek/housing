import { describe, expect, it } from "vitest";
import { profileHousingBlock } from "../eligibility";

describe("profileHousingBlock", () => {
  it("lets a checked-out resident (LEFT) be housed again", () => {
    expect(profileHousingBlock("LEFT")).toBeNull();
    expect(profileHousingBlock("left")).toBeNull();
  });

  it("lets ordinary statuses through", () => {
    for (const s of [
      "ACTIVE",
      "UNASSIGNED",
      "CHECKED_OUT",
      "VACATION",
      "",
      null,
      undefined,
    ]) {
      expect(profileHousingBlock(s)).toBeNull();
    }
  });

  it("still refuses people who are no longer employees here", () => {
    for (const s of [
      "TRANSFERRED",
      "TERMINATED",
      "DEPARTED",
      "RESIGNED",
      "ARCHIVED",
    ]) {
      const block = profileHousingBlock(s);
      expect(block?.code).toBe("PROFILE_NOT_ELIGIBLE");
      expect(block?.status).toBe(409);
    }
    expect(profileHousingBlock(" resigned ")?.error).toContain("مستقيل");
    expect(profileHousingBlock("departed")?.errorEn).toContain(
      "left the company",
    );
  });
});
