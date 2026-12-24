import { describe, expect, it } from "vitest";
import { profileHousingBlock, returnToOldHotel } from "../eligibility";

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

describe("returnToOldHotel", () => {
  const at = (status: string, propertyId = 2) => ({
    propertyId,
    propertyName: `Hotel ${propertyId}`,
    id: propertyId * 10,
    status,
  });

  it("allows someone who checked out of the other hotel, or has no live profile", () => {
    expect(returnToOldHotel([at("TRANSFERRED", 3), at("LEFT")])).toEqual({
      from: at("LEFT"),
    });
    expect(returnToOldHotel([at("TRANSFERRED")])).toEqual({ from: null });
    expect(returnToOldHotel([])).toEqual({ from: null });
  });

  it("refuses someone still on another hotel's list, naming the hotel", () => {
    const r = returnToOldHotel([at("LEFT", 3), at("ACTIVE")]);
    expect(r).toMatchObject({ block: { code: "PROFILE_IN_OTHER_PROPERTY" } });
    expect("block" in r && r.block.error).toContain("Hotel 2");
  });

  it("refuses someone who left the company", () => {
    expect(returnToOldHotel([at("LEFT", 3), at("DEPARTED")])).toMatchObject({
      block: { code: "PROFILE_NOT_ELIGIBLE" },
    });
  });
});
